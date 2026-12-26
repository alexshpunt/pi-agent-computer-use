import { connect, type Socket } from "node:net";
import { connectRelay, type RelayCredentials } from "./relay-auth.ts";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { WindowTarget } from "./session.ts";
import { powershellOf, type CommandRunner } from "./runner.ts";
import { identityScriptPath } from "./windows-ssh.ts";
import { desktopHelper, supportsDesktopHelper } from "./windows-desktop-helper.ts";

/** A line-oriented connection to one window identity peer. Ending input makes the peer remove its markers and exit. */
export interface IdentityChannel {
  input: Writable;
  output: Readable;
  /** Called once when the peer is gone. */
  onExit(listener: () => void): void;
  /** Stop forcibly after a graceful end did not finish. */
  kill(): void;
  /** Recent diagnostic output, if any. */
  diagnostics(): string;
}
export type IdentityConnector = () => Promise<IdentityChannel>;

export type IdentityUnavailable =
  | { reason: "window_unavailable" | "owner_mismatch" | "marker_missing" }
  | { reason: "marker_write_failed"; operation: "SetProp"; win32_error?: number;
      /** Integrity of the target window's process when readable, e.g. "High"; explains a UIPI denial. */
      target_integrity?: string; target_elevated?: boolean;
      /** Integrity of this host's process when readable, e.g. "Medium". */
      host_integrity?: string };
/** Undefined is an unspecified refusal (legacy peers) or an unsupported lifetime backend. */
export type IdentityResult = string | IdentityUnavailable | undefined;

function decodeIdentity(line: string): IdentityResult {
  const state = JSON.parse(line);
  const invalid = () => new Error("Invalid window identity response.");
  if (!state || typeof state !== "object" || Array.isArray(state)) throw invalid();
  const { identity, unavailable, error } = state;
  if (error !== undefined) {
    if (typeof error !== "string" || !error || identity !== undefined || unavailable !== undefined) throw invalid();
    throw new Error(error);
  }
  if (typeof identity === "string" && identity && unavailable === undefined) return identity;
  if (identity !== null) throw invalid();
  if (unavailable === undefined) return undefined; // Legacy PowerShell/guest protocol.
  if (!unavailable || typeof unavailable !== "object" || Array.isArray(unavailable)) throw invalid();
  const { reason, operation, win32_error, target_integrity, target_elevated, host_integrity } = unavailable;
  switch (reason) {
    case "window_unavailable": case "owner_mismatch": case "marker_missing": return { reason };
    case "marker_write_failed": {
      if (operation !== "SetProp") throw invalid();
      if (win32_error !== undefined && !(Number.isInteger(win32_error) && win32_error >= 0 && win32_error <= 0xffffffff)) throw invalid();
      return { reason, operation, win32_error,
        ...(typeof target_integrity === "string" && target_integrity ? { target_integrity } : {}),
        ...(typeof target_elevated === "boolean" ? { target_elevated } : {}),
        ...(typeof host_integrity === "string" && host_integrity ? { host_integrity } : {}) };
    }
  }
  throw invalid();
}

export function identityUnavailableText(failure?: IdentityUnavailable): string {
  switch (failure?.reason) {
    case "window_unavailable": return "The window no longer resolves to a Windows owner.";
    case "owner_mismatch": return "The window is owned by a different process than the one discovered.";
    case "marker_missing": return "The window lifetime marker is missing.";
    case "marker_write_failed": {
      let text = `Windows refused to establish window identity (${failure.operation}${failure.win32_error
        ? `, Win32 ${failure.win32_error}${failure.win32_error === 5 ? ": access denied" : ""}` : ", no extended error"}).`;
      // An access-denied property write is typically a UIPI integrity boundary. Explain it even when the target's
      // own token is unreadable: a lower-integrity host being denied is itself evidence the target sits at an equal
      // or higher level. Never assert a specific level that was not actually read.
      if (failure.win32_error === 5) {
        const target = failure.target_integrity
          ? `the target window runs at ${failure.target_integrity} integrity${failure.target_elevated ? " (elevated)" : ""}`
          : "the target's integrity level could not be read from this session, itself consistent with an equal or higher (often elevated) level";
        const host = failure.host_integrity ? `this session runs at ${failure.host_integrity} integrity` : "this session's integrity level could not be read";
        text += ` ${target[0].toUpperCase()}${target.slice(1)}; ${host}. This is typically Windows UIPI, which blocks writing window properties from a lower to a higher integrity level, so this window cannot carry a lifetime marker and cannot be safely targeted without elevation.`;
      }
      return text;
    }
    default: return "Cannot establish window lifetime identity.";
  }
}

/** Start the identity peer on the controlled desktop. Windows-only SSH still stages its legacy peer. */
export function hostIdentityPeer(runner: CommandRunner): IdentityConnector {
  return async () => {
    const child = supportsDesktopHelper(runner) ? runner.spawn(await desktopHelper(runner), ["identity"])
      : runner.spawn(powershellOf(runner), ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", identityScriptPath(runner.ssh!)]);
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-2000); });
    return {
      input: child.stdin, output: child.stdout,
      onExit: listener => { child.on("error", listener); child.on("exit", listener); },
      kill: () => child.kill(),
      diagnostics: () => stderr,
    };
  };
}

/** Reach an identity peer that a sandbox guest starts for each TCP connection. */
export function remoteIdentityPeer(port: number, host = "127.0.0.1", relay?: RelayCredentials): IdentityConnector {
  return async () => {
    const socket = relay
      ? await connectRelay(port, relay, { channel: "identity", role: "client" }, host)
      : await new Promise<Socket>((resolve, reject) => {
        const socket = connect({ host, port }, () => { socket.off("error", reject); resolve(socket); });
        socket.once("error", reject);
      });
    let diagnostic = "";
    socket.on("error", error => { diagnostic = error.message; });
    return { input: socket, output: socket, onExit: listener => socket.on("close", listener),
      kill: () => socket.destroy(), diagnostics: () => diagnostic };
  };
}

/** One owned identity peer binds references to window lifetimes, not just reusable HWNDs. */
export class WindowIdentity {
  private channel?: IdentityChannel;
  private exited?: Promise<void>;
  private pending?: { resolve(value: IdentityResult): void; reject(error: Error): void };

  constructor(private readonly connect: IdentityConnector) {}

  private async start(): Promise<void> {
    if (this.channel) return;
    const channel = await this.connect();
    this.channel = channel;
    const fail = (error: Error) => { this.pending?.reject(error); this.pending = undefined; };
    this.exited = new Promise(resolve => channel.onExit(() => {
      if (this.channel === channel) {
        this.channel = undefined;
        fail(new Error(`Window identity peer exited. ${channel.diagnostics()}`));
      }
      resolve();
    }));
    createInterface({ input: channel.output }).on("line", (line) => {
      if (this.channel !== channel) return;
      const pending = this.pending;
      if (!pending) return;
      try { pending.resolve(decodeIdentity(line)); }
      catch (error) {
        pending.reject(error instanceof SyntaxError || !(error instanceof Error) ? new Error("Invalid window identity response.") : error);
      }
    });
  }

  /** Create a private lifetime marker on discovery, or check one without recreating it. Calls must be serialized. */
  async identify(target: WindowTarget, create: boolean, signal?: AbortSignal): Promise<IdentityResult> {
    if (signal?.aborted) throw new Error("Cancelled before window identity check.");
    await this.start();
    if (signal?.aborted) throw new Error("Cancelled before window identity check.");
    if (this.pending) throw new Error("Concurrent window identity requests are not supported.");
    try {
      return await new Promise<IdentityResult>((resolve, reject) => {
        let finished = false;
        const finish = (error?: Error, value?: IdentityResult) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
          this.pending = undefined;
          if (error) reject(error); else resolve(value);
        };
        const abort = () => finish(new Error("Cancelled during window identity check."));
        const timer = setTimeout(() => finish(new Error("Window identity check timed out.")), 15_000);
        this.pending = { resolve: value => finish(undefined, value), reject: error => finish(error) };
        signal?.addEventListener("abort", abort, { once: true });
        this.channel!.input.write(JSON.stringify({ ...target, create }) + "\n", error => {
          if (error) finish(error);
        });
      });
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  /** End input so the peer removes its surviving markers and exits; never kills applications. */
  async close(): Promise<void> {
    const channel = this.channel;
    const exited = this.exited;
    this.channel = undefined;
    if (!channel) return;
    this.pending?.reject(new Error("Window identity peer closed."));
    this.pending = undefined;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => { channel.kill(); resolve(); }, 5000);
      void exited?.then(() => { clearTimeout(timer); resolve(); });
      channel.input.end();
    });
  }
}
