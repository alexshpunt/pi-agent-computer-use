import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { expect, test, vi } from "vitest";
import { connectLive } from "./remote.ts";
import { pressPlan } from "../../src/computer-tools.ts";
import { presentComputerResult } from "../../src/provider.ts";

// Real desktop. English Windows 11, no pre-opened overflow. Never invoke any existing app icon.
test.skipIf(process.platform !== "win32" || process.env.LIVE_MACHINE !== "local" || process.env.LIVE_TRAY !== "1")(
  "standard-user notification icon → popup → Ctrl+V → same-process result", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "tray-lab-"));
    const exe = path.join(dir, "TrayLab.exe"), label = `TrayLab ${randomUUID().slice(0, 10)}`;
    const live = await connectLive();
    const tray = (ref?: string) => live.resources.tray(live.cwd, ref);
    const events = async () => (await readFile(path.join(dir, "events.txt"), "utf8")).trim().split(/\r?\n/);
    let exited: Promise<unknown> | undefined, expanded = false;
    try {
      await promisify(execFile)(path.join(process.env.SystemRoot!, "Microsoft.NET/Framework64/v4.0.30319/csc.exe"),
        ["/nologo", "/target:winexe", "/platform:x64", "/r:System.Windows.Forms.dll", "/r:System.Drawing.dll", `/out:${exe}`, path.resolve("test/fixtures/tray-lab.cs")]);
      const child = spawn(exe, [label], { stdio: "ignore" });
      exited = once(child, "exit");
      await vi.waitFor(async () => expect(await events()).toEqual(["ready"]), { timeout: 5000 });
      const find = async (suffix: string) => {
        const rows = (await live.search(live.windows, `regex:^${label} ${suffix}$`)).details.state!.windows as { pid: number; window_ref: string }[];
        expect(rows).toHaveLength(1);
        expect(rows[0].pid).toBe(child.pid);
        expect(rows[0].window_ref).toBeTruthy();
        return `computer:window/${rows[0].window_ref}`;
      };
      let list = await tray();
      expect(list.status).toBe("listed");
      expect(list.items!.some(item => item.surface === "overflow")).toBe(false);
      if (!list.items!.some(item => item.name === label)) {
        const buttons = list.items!.filter(i => i.surface === "taskbar" && i.name === "Show Hidden Icons");
        expect(buttons).toHaveLength(1);
        expect((await tray(buttons[0].ref)).status).toBe("delivered");
        expanded = true;
        list = await tray();
      }
      const matches = list.items!.filter(item => item.name === label);
      expect(matches.length, `matching fixture buttons, overflow count: ${list.items!.filter(i => i.surface === "overflow").length}`).toBe(1);
      console.log("TrayLab surface:", matches[0].surface);
      expect((await tray(matches[0].ref)).status).toBe("delivered");
      await vi.waitFor(async () => expect(await events()).toEqual(["ready", "tray-left"]), { timeout: 3000 });
      const popup = await find("popup");
      const address = live.resources.address(popup);
      expect((await live.resources.claim(address, live.cwd, true)).details.status).toBe("delivered");
      try {
        const read = await live.read(popup, ["full"]);
        expect(presentComputerResult(read)).toContain("Open test window: Ctrl+V");
        const pressed = await live.resources.input(address, live.cwd, pressPlan({ window: popup, key: "ctrl+v" }));
        expect(pressed.details.status, presentComputerResult(pressed)).toBe("delivered");
        expect(await events()).toEqual(["ready", "tray-left", "Ctrl+V"]);
        const result = await live.read(await find("result"), ["ui"]);
        expect(presentComputerResult(result)).toContain("Shortcut received");
        expect(pressed.details.window_changes?.effect).toBe("new_window");
        expect(pressed.details.window_changes?.appeared).toEqual([`${label} result`]);
        expect(pressed.details.window_changes?.disappeared).toEqual([]);
        expect(presentComputerResult(pressed)).toContain(`${label} result`);
      } finally { await live.resources.claim(address, live.cwd, false); }
    } finally {
      if (exited) { await writeFile(path.join(dir, "stop"), ""); await exited; }
      if (expanded) {
        const list = await tray();
        const hide = list.items?.filter(i => i.surface === "taskbar" && i.name === "Show Hidden Icons Hide");
        if (hide?.length === 1 && list.items?.some(i => i.surface === "overflow")) await tray(hide[0].ref);
      }
      await live.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
