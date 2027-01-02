import { stat } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema, ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import manifest from "../package.json" with { type: "json" };
import { CommandError } from "./errors.ts";
import { WindowIdentity } from "./identity.ts";
import { findRuntime } from "./runtime/native-runtime.ts";
import { selectRemoteInterop } from "./runtime/remote-interop.ts";
import { prepareRemoteRuntime } from "./runtime/remote-runtime.ts";
import { remoteTransport } from "./runtime/remote-transport.ts";
import { type CommandRunner, localRunner, remoteCommand, sshRunner } from "./runtime/runner.ts";
import { shareConnection, SSH_OPTIONS } from "./runtime/ssh-connection.ts";
import {
  ensureSessionHost,
  prepareSessionHost,
  sessionSshArguments,
  windowsSshRunner,
} from "./runtime/windows-ssh.ts";

export type Data = Record<string, unknown>;

/** The answer of one driver tool. */
export interface Reply {
  text: string;
  data: Data;
  image?: Buffer;
  error: boolean;
}

/** What the desktop needs from a driver. Tests give their own. */
export interface Driver {
  call(name: string, args: Data, timeout?: number): Promise<Reply>;
  /** Changes when a new driver process starts: its element tokens and captures are gone then. */
  readonly generation: number;
  /** Proof for the driver that a window is still the same one. */
  identity?(window: { pid: number; window_id: number }): Promise<string | undefined>;
  close(): Promise<void>;
}

export interface DriverOptions {
  /** An SSH host. Without it, the desktop of this computer. */
  machine?: string;
  /** The name that people see on the desktop. */
  label: string;
  /** A second process for a recording draws nothing and does not listen for Escape. */
  silent?: boolean;
  /** The live WSL interop socket of the last caller. */
  interop: () => string | undefined;
  /** Runs after each start of a driver process. */
  started?: (driver: CuaDriver) => Promise<void>;
}

const ARGUMENTS = ["mcp", "--direct", "--embedded"];

function variables({ label, silent }: DriverOptions): Record<string, string> {
  return {
    CUA_DRIVER_RS_TELEMETRY_ENABLED: "false",
    CUA_DRIVER_RS_UPDATE_CHECK: "false",
    DO_NOT_TRACK: "1",
    CUA_DRIVER_MCP_ENVELOPES: "1",
    CUA_FOCUS_RETURN: "1",
    CUA_SHARED_INPUT_LOCK: "1",
    // Without this the driver refuses to start a program with a debugging port, which agent-browser needs for its pages.
    CUA_DRIVER_ALLOW_DEBUGGING_LAUNCH: "1",
    CUA_SESSION_LABEL: label,
    ...(silent
      ? {}
      : {
          CUA_ESCAPE_STOP: "1",
          CUA_DESKTOP_ACTIVITY: "1",
          CUA_DESKTOP_ACTIVITY_INTERACTIVE: "1",
          CUA_PERSISTENT_DESKTOP_CURSOR: "1",
        }),
  };
}

const isSocket = async (file: string | undefined) =>
  !!file && !!(await stat(file).catch(() => undefined))?.isSocket();

/** A terminal takes its interop socket with it, so the sockets of the first processes are the reserve. */
async function liveInterop(preferred: string | undefined): Promise<string> {
  for (const file of [preferred, "/run/WSL/1_interop", "/run/WSL/2_interop"])
    if (await isSocket(file)) return file!;
  throw new CommandError("WSL cannot start Windows programs now: no interop socket is alive.");
}

/** Starts small helpers on the machine of the desktop. */
export async function helperRunner({ machine, interop }: DriverOptions): Promise<CommandRunner> {
  if (!machine)
    return localRunner(process.platform === "linux" ? await liveInterop(interop()) : undefined);
  if ((await remoteTransport(machine)) === "windows") {
    const runner = windowsSshRunner(machine);
    await prepareSessionHost(runner.direct!);
    await ensureSessionHost(machine);
    return runner;
  }
  return sshRunner(machine, await selectRemoteInterop(sshRunner(machine)));
}

async function transport(options: DriverOptions): Promise<StdioClientTransport> {
  const env = variables(options);
  const { machine } = options;
  if (machine) {
    await shareConnection(machine);
    if ((await remoteTransport(machine)) === "windows") {
      const runner = windowsSshRunner(machine);
      await prepareSessionHost(runner.direct!);
      await ensureSessionHost(machine);
      const file = await prepareRemoteRuntime(runner);
      const args = sessionSshArguments(machine, { file, args: ARGUMENTS, env });
      return new StdioClientTransport({ command: "ssh", args, stderr: "pipe" });
    }
    const interop = await selectRemoteInterop(sshRunner(machine));
    const file = await prepareRemoteRuntime(sshRunner(machine, interop));
    const remote = remoteCommand(file, ARGUMENTS, {
      ...env,
      WSLENV: Object.keys(env).join(":"),
      WSL_INTEROP: interop,
    });
    return new StdioClientTransport({
      command: "ssh",
      args: [...SSH_OPTIONS, machine, remote],
      stderr: "pipe",
    });
  }
  const interop = process.platform === "linux" ? await liveInterop(options.interop()) : undefined;
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  return new StdioClientTransport({
    command: await findRuntime(interop),
    args: ARGUMENTS,
    stderr: "pipe",
    env: {
      ...inherited,
      ...env,
      ...(interop
        ? {
            WSL_INTEROP: interop,
            WSLENV: [process.env.WSLENV, ...Object.keys(env)].filter(Boolean).join(":"),
          }
        : {}),
    },
  });
}

/** Our fork of Cua Driver as a child process. It starts with the first call and again after it ended. */
export class CuaDriver implements Driver {
  generation = 0;
  tools = new Set<string>();
  private client?: Client;
  private starting?: Promise<Client>;
  private stderr = "";

  private readonly options: DriverOptions;
  private readonly identities: WindowIdentity;

  constructor(options: DriverOptions) {
    this.options = options;
    this.identities = new WindowIdentity(() => helperRunner(options));
  }

  identity(window: { pid: number; window_id: number }): Promise<string | undefined> {
    return this.identities.of(window);
  }

  private connect(): Promise<Client> {
    if (this.client) return Promise.resolve(this.client);
    this.starting ??= this.start().finally(() => (this.starting = undefined));
    return this.starting;
  }

  private async start(): Promise<Client> {
    const pipe = await transport(this.options);
    this.stderr = "";
    pipe.stderr?.on("data", (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-2000);
    });
    const client = new Client({ name: "desktop-axi", version: manifest.version });
    client.onclose = () => {
      if (this.client === client) this.client = undefined;
    };
    try {
      await client.connect(pipe, { timeout: 30_000 });
      const { tools } = await client.listTools({}, { timeout: 15_000 });
      this.tools = new Set(tools.map((tool) => tool.name));
    } catch (error) {
      await client.close().catch(() => undefined);
      const reason = error instanceof Error ? error.message : String(error);
      throw new CommandError(`The driver did not start: ${reason} ${this.stderr}`.trim());
    }
    this.client = client;
    this.generation++;
    await this.options.started?.(this);
    return client;
  }

  async call(name: string, args: Data, timeout?: number): Promise<Reply> {
    const client = await this.connect();
    const wait = timeout ?? (name === "launch_app" ? 90_000 : 30_000);
    let raw;
    try {
      raw = await client.callTool({ name, arguments: args }, undefined, { timeout: wait });
    } catch (error) {
      if (!(error instanceof McpError) || error.code !== ErrorCode.RequestTimeout) throw error;
      // The program holds the driver, such as with a dialog that its button opened. A new driver is free.
      void this.end();
      const text = `The program gave no answer in ${wait / 1000} s.`;
      return { text, data: { code: "no_answer" }, error: true };
    }
    const result = CallToolResultSchema.parse(raw);
    const text = result.content.flatMap((block) => (block.type === "text" ? [block.text] : []));
    const image = result.content.find((block) => block.type === "image");
    return {
      text: text.join("\n"),
      data: result.structuredContent ?? {},
      ...(image?.type === "image" ? { image: Buffer.from(image.data, "base64") } : {}),
      error: result.isError === true,
    };
  }

  async close(): Promise<void> {
    await Promise.all([this.end(), this.identities.close()]);
  }

  private async end(): Promise<void> {
    const client = this.client;
    this.client = undefined;
    await client?.close();
  }
}
