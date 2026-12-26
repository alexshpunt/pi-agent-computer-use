import path from "node:path";
import type { CommandRunner } from "./runner.ts";

const systemRoot = process.env.SystemRoot || "C:\\Windows";
export const systemExe = (runner: CommandRunner, name: string): string => runner.windows
  ? path.win32.join(systemRoot, "System32", name) : `/mnt/c/Windows/System32/${name}`;

/** Ask the target Windows process, not its WSL shell, for a user-specific folder. */
export async function windowsFolder(runner: CommandRunner, name: "LOCALAPPDATA" | "TEMP", signal?: AbortSignal): Promise<string> {
  // `set NAME` prints NAME=value without expanding the value as cmd syntax. /d disables AutoRun.
  const output = runner.windows && !runner.ssh ? `${name}=${process.env[name] ?? ""}`
    : await runner.run(systemExe(runner, "cmd.exe"), ["/d", "/c", `chcp 65001>nul & set ${name}`], { signal, timeoutMs: 15_000 });
  const prefix = `${name}=`;
  const matches = output.split(/\r?\n/).filter(line => line.toUpperCase().startsWith(prefix));
  const folder = matches.length === 1 ? matches[0].slice(prefix.length) : "";
  if (!/^[A-Za-z]:\\[^\0\r\n]*$/.test(folder)) throw new Error(`Windows did not report a usable ${name} directory.`);
  return folder;
}
