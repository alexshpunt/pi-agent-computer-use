import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { runnerFiles, type CommandRunner } from "./runner.ts";
import { windowsFolder } from "./windows-system.ts";

const files = ["DesktopHost.cs", "Display.cs", "Audio.cs", "Ocr.cs", "Tray.cs"];
const flags = ["/nologo", "/platform:x64", "/optimize+", "/r:System.Core.dll", "/r:System.Web.Extensions.dll", "/r:System.Windows.Forms.dll", "/r:System.Drawing.dll",
  "/r:WPF/UIAutomationClient.dll", "/r:WPF/UIAutomationTypes.dll", "/r:WPF/WindowsBase.dll"];
const cache = new WeakMap<CommandRunner, Promise<string>>();

/** Windows-only SSH still uses its staged legacy helpers. WSL can stage files via its normal runner. */
export const supportsDesktopHelper = (runner: CommandRunner): boolean => !runner.windows || !runner.ssh;

async function build(runner: CommandRunner): Promise<string> {
  const fs = runnerFiles(runner);
  const sources = await Promise.all(files.map(name => readFile(new URL(`../native/desktop-host/${name}`, import.meta.url))));
  const hash = createHash("sha256").update(JSON.stringify(flags));
  for (const source of sources) hash.update("\0").update(source);
  const key = hash.digest("hex");
  const root = fs.join(await fs.native(await windowsFolder(runner, "LOCALAPPDATA")), "PiComputerUse", "desktop-host");
  const directory = fs.join(root, key), exe = "pi-desktop-host.exe";
  const ready = async () => (await fs.list(directory)).some(file => file.name === exe && file.bytes > 0);
  if (!await ready().catch(() => false)) {
    const stage = fs.join(root, `.staging-${randomUUID()}`);
    await fs.mkdir(stage);
    try {
      await Promise.all(files.map((name, i) => fs.write(fs.join(stage, name), sources[i])));
      const compiler = runner.windows
        ? `${process.env.SystemRoot || "C:\\Windows"}\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe`
        : "/mnt/c/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe";
      const output = await fs.windows(fs.join(stage, exe));
      const inputs = await Promise.all(files.map(name => fs.windows(fs.join(stage, name))));
      try { await runner.run(compiler, [...flags, `/out:${output}`, ...inputs], { timeoutMs: 60_000 }); }
      catch (error) { throw new Error(`Cannot build the Windows desktop helper with the Windows .NET Framework compiler: ${String(error)}`, { cause: error }); }
      // The WSL RunnerFiles.rename permits replacement; publish a directory without replacing a racing winner.
      try {
        if (runner.windows) await fs.rename(stage, directory);
        else await runner.run("mv", ["-nT", "--", stage, directory], { timeoutMs: 30_000 });
      } catch (error) { if (!await ready().catch(() => false)) throw error; }
      if (!await ready()) throw new Error("The compiled Windows desktop helper is missing.");
    } finally { await fs.remove(stage); }
  }
  return fs.join(directory, exe);
}

export function desktopHelper(runner: CommandRunner): Promise<string> {
  let pending = cache.get(runner);
  if (!pending) {
    pending = build(runner).catch(error => { cache.delete(runner); throw error; });
    cache.set(runner, pending);
  }
  return pending;
}

export async function runDesktop<T>(runner: CommandRunner, operation: string, request: object = {},
  options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<T> {
  options.signal?.throwIfAborted();
  const exe = await desktopHelper(runner);
  options.signal?.throwIfAborted();
  const output = await runner.run(exe, [operation], { ...options, input: JSON.stringify(request) });
  return JSON.parse(output) as T;
}
