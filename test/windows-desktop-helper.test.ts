import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vitest";
import { MachineHost } from "../src/machine-host.ts";
import { localRunner, type CommandRunner } from "../src/runner.ts";
import { desktopHelper } from "../src/windows-desktop-helper.ts";
import { windowsFolder } from "../src/windows-system.ts";
import { hostIdentityPeer, WindowIdentity } from "../src/window-identity.ts";

const noPowerShell = (file: string) => {
  if (/powershell|\bpwsh(?:\.exe)?$/i.test(file)) throw new Error(`Unexpected shell: ${file}`);
};

test("WSL folder discovery reads just the requested Windows variable without shell interpolation", async () => {
  const run = vi.fn<CommandRunner["run"]>().mockResolvedValue("Active code page: 65001\r\nLOCALAPPDATAX=ignored\r\nLOCALAPPDATA=C:\\Users\\A & É\\AppData\\Local\r\n");
  const runner = { run, spawn: vi.fn() };
  expect(await windowsFolder(runner, "LOCALAPPDATA")).toBe("C:\\Users\\A & É\\AppData\\Local");
  expect(run).toHaveBeenCalledWith("/mnt/c/Windows/System32/cmd.exe", ["/d", "/c", "chcp 65001>nul & set LOCALAPPDATA"], expect.anything());
  run.mockResolvedValue("LOCALAPPDATA=relative\\path\r\n");
  await expect(windowsFolder(runner, "LOCALAPPDATA")).rejects.toThrow("usable LOCALAPPDATA");
});

test.skipIf(process.platform !== "win32" || process.arch !== "x64")("Windows builds and runs the desktop and identity helpers without PowerShell", async () => {
  const local = localRunner();
  const run = vi.fn<CommandRunner["run"]>((file, args, options) => { noPowerShell(file); return local.run(file, args, options); });
  const runner = { ...local, run, spawn: (file: string, args: readonly string[]) => { noPowerShell(file); return local.spawn(file, args); } };
  const appData = process.env.LOCALAPPDATA;
  const root = await mkdtemp(path.join(tmpdir(), "desktop host test "));
  const host = new MachineHost(runner);
  const identity = new WindowIdentity(hostIdentityPeer(runner));
  try {
    // A fresh cache exercises compilation as well as invoking the resulting exe from a path with spaces.
    process.env.LOCALAPPDATA = root;
    const [one, two] = await Promise.all([desktopHelper(runner), desktopHelper(runner)]);
    expect(one).toBe(two);
    expect((await stat(one)).isFile()).toBe(true);
    expect(run.mock.calls.filter(([file]) => /csc\.exe$/i.test(file))).toHaveLength(1);
    expect(await host.displayModes.remoteSession()).toBeTypeOf("boolean");
    expect(await host.processHealth(process.pid)).toMatchObject({ pid: process.pid, name: "node", memory_mb: expect.any(Number) });
    expect(await host.processAlive(process.pid)).toBe(true);
    // Our own token is always openable, so this is readable; the level depends on how the test was started.
    expect(await host.processSecurity(process.pid)).toMatchObject({ pid: process.pid, readable: true, integrity: expect.stringMatching(/^(Low|Medium|High|System|Unknown)$/) });
    expect(await host.closeWindow(process.pid, 1, 500)).toBe("closed"); // No window at this handle belongs to the test process.
    expect(await identity.identify({ pid: process.pid, window_id: 1 }, false)).toEqual({ reason: "window_unavailable" });
    const fixture = path.join(root, "identity-window.exe");
    const [compiler] = run.mock.calls.find(([file]) => /csc\.exe$/i.test(file))!;
    await runner.run(compiler, ["/nologo", "/platform:x64", "/r:System.Windows.Forms.dll", `/out:${fixture}`,
      fileURLToPath(new URL("./fixtures/identity-window.cs", import.meta.url))], { timeoutMs: 10_000 });
    const child = runner.spawn(fixture, []);
    const exited = once(child, "close");
    const lines = createInterface({ input: child.stdout });
    try {
      const [line] = await Promise.race([once(lines, "line"), exited.then(() => { throw Error("Hidden window fixture exited early."); })]);
      const window = { pid: child.pid!, window_id: Number(line) };
      expect(await identity.identify({ ...window, pid: process.pid }, true)).toEqual({ reason: "owner_mismatch" });
      for (let i = 0; i < 2; i++)
        expect(await identity.identify(window, false)).toEqual({ reason: "marker_missing" });
      const marker = await identity.identify(window, true);
      expect(marker).toBeTypeOf("string");
      expect(await identity.identify(window, false)).toBe(marker);
      await identity.close();
      expect(await identity.identify(window, false)).toEqual({ reason: "marker_missing" });
    } finally {
      lines.close();
      child.stdin.end();
      await exited;
    }
    const file = "probe.bin", bytes = Buffer.from([0, 1, 255]);
    await host.put(file, bytes);
    expect(await host.get(file)).toEqual(bytes);
  } finally {
    if (appData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = appData;
    await identity.close();
    await host.removeFiles();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
