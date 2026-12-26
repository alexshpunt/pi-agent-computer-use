import { expect, test, vi } from "vitest";
import { ComputerSession, type Driver } from "../src/session.ts";
import type { MachineHost } from "../src/machine-host.ts";
import type { TrayButton } from "../src/tray.ts";

const button: TrayButton = { pid: 12, window_id: 72, surface: "overflow", name: "TrayLab", automation_id: "NotifyItemIcon", runtime_id: "3.72.1" };
function fixture() {
  let mode: "safe" | "yolo" = "yolo";
  const driver: Driver = { platform: "windows", windowClaims: true, close: vi.fn(async () => {}),
    identity: vi.fn<Driver["identity"]>().mockResolvedValue("private-marker"),
    call: vi.fn<Driver["call"]>(async name => ({ content: [], structuredContent: { status: name === "claim_window" ? "claimed" : "released" } })) };
  const trayList = vi.fn(async () => [button]);
  const trayInvoke = vi.fn(async () => true);
  const session = new ComputerSession(driver, () => mode, undefined, undefined, undefined, { trayList, trayInvoke } as unknown as MachineHost);
  return { session, driver, trayList, trayInvoke, safe() { mode = "safe"; } };
}

test("tray refs are private to one list, verify without creation and claim only for the invocation", async () => {
  const { session, driver, trayInvoke } = fixture();
  const old = (await session.tray()).items![0];
  expect(Object.keys(old).sort()).toEqual(["name", "ref", "surface"]);
  const listed = await session.tray();
  expect(JSON.stringify(listed)).not.toMatch(/private-marker|runtime_id|window_id|3\.72\.1/);
  expect((await session.tray(old.ref)).status).toBe("refused");
  const item = (await session.tray()).items![0];
  expect((await session.tray(item.ref)).status).toBe("delivered");
  expect(driver.identity).toHaveBeenLastCalledWith({ pid: 12, window_id: 72 }, false, undefined);
  expect(trayInvoke).toHaveBeenCalledExactlyOnceWith(button, "private-marker", undefined);
  expect(vi.mocked(driver.call).mock.calls.map(([n]) => n)).toEqual(["claim_window", "release_window"]);
  expect((await session.tray(item.ref)).status).toBe("refused");
  expect(trayInvoke).toHaveBeenCalledOnce();
});

test("tray discovery is denied outside local YOLO and after revocation", async () => {
  const f = fixture(); f.safe();
  expect((await f.session.tray()).status).toBe("refused");
  const remote = fixture(); remote.driver.sourceDomain = "windows-remote";
  expect((await remote.session.tray()).status).toBe("refused");
  expect(f.trayList).not.toHaveBeenCalled(); expect(remote.trayList).not.toHaveBeenCalled();
  const revoked = fixture();
  revoked.trayList.mockImplementationOnce(async () => { revoked.safe(); return [button]; });
  expect(JSON.stringify(await revoked.session.tray())).not.toContain(button.name);
  expect(revoked.driver.identity).not.toHaveBeenCalled();
});

test.each(["identity", "human_stop", "window_claimed", "cancel", "revoked"])('%s prevents tray invocation', async reason => {
  const f = fixture(), item = (await f.session.tray()).items![0], abort = new AbortController();
  if (reason === "identity") vi.mocked(f.driver.identity).mockResolvedValueOnce({ reason: "marker_missing" });
  else if (reason === "cancel") abort.abort();
  else if (reason === "revoked") vi.mocked(f.driver.call).mockImplementationOnce(async () => {
    f.safe(); return { content: [], structuredContent: { status: "claimed" } };
  });
  else vi.mocked(f.driver.call).mockResolvedValueOnce({ content: [], isError: true, structuredContent: { code: reason } });
  expect((await f.session.tray(item.ref, abort.signal)).status).toBe("refused");
  expect(f.trayInvoke).not.toHaveBeenCalled();
});

test("stale UIA match refuses; transport loss after dispatch stays unknown with no retry", async () => {
  const f = fixture();
  f.trayInvoke.mockResolvedValueOnce(false).mockRejectedValueOnce(Error("timeout"));
  for (const status of ["refused", "unknown"]) {
    const item = (await f.session.tray()).items![0];
    expect((await f.session.tray(item.ref)).status).toBe(status);
    expect(f.driver.call).toHaveBeenLastCalledWith("release_window", { window_id: 72 });
  }
  expect(f.trayInvoke).toHaveBeenCalledTimes(2);
});
