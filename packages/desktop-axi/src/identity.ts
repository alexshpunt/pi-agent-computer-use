import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { type CommandRunner, powershellOf } from "./runtime/runner.ts";
import { identityScriptPath } from "./runtime/windows-ssh.ts";

/** The place of the package is one folder above the bundle and above the sources. */
const SCRIPT = new URL("../scripts/window-identity.ps1", import.meta.url);

/**
 * Marks windows with a value that ends with the window. Windows gives the number of a closed window to a new one, and
 * the driver draws at a window only with proof that it is the same one. A small helper on the machine sets the values
 * and removes them when it ends.
 */
export class WindowIdentity {
  private helper?: Promise<ChildProcessWithoutNullStreams>;
  private readonly waiting: ((line: string) => void)[] = [];
  private readonly runner: () => Promise<CommandRunner>;

  constructor(runner: () => Promise<CommandRunner>) {
    this.runner = runner;
  }

  private async start(): Promise<ChildProcessWithoutNullStreams> {
    const runner = await this.runner();
    const options = ["-NoLogo", "-NoProfile", "-NonInteractive"];
    const args =
      runner.windows && runner.ssh
        ? [...options, "-ExecutionPolicy", "Bypass", "-File", identityScriptPath(runner.ssh)]
        : [
            ...options,
            "-EncodedCommand",
            Buffer.from(await readFile(SCRIPT, "utf8"), "utf16le").toString("base64"),
          ];
    const helper = runner.spawn(powershellOf(runner), args);
    const gone = () => {
      this.helper = undefined;
      for (const answer of this.waiting.splice(0)) answer("{}");
    };
    helper.on("error", gone);
    helper.on("exit", gone);
    helper.stdin.on("error", () => undefined);
    createInterface({ input: helper.stdout }).on("line", (line) => this.waiting.shift()?.(line));
    return helper;
  }

  /** Nothing when the window is gone or the helper cannot run. */
  async of(window: { pid: number; window_id: number }): Promise<string | undefined> {
    this.helper ??= this.start();
    try {
      const helper = await this.helper;
      const { pid, window_id } = window;
      const line = await new Promise<string>((resolve) => {
        this.waiting.push(resolve);
        helper.stdin.write(`${JSON.stringify({ pid, window_id, create: true })}\n`);
      });
      return (JSON.parse(line) as { identity?: string }).identity ?? undefined;
    } catch {
      this.helper = undefined;
      return undefined;
    }
  }

  /** The end of its input makes the helper remove its values and end. */
  async close(): Promise<void> {
    const { helper } = this;
    this.helper = undefined;
    (await helper?.catch(() => undefined))?.stdin.end();
  }
}
