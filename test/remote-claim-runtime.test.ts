import path from "node:path";
import { expect, test } from "vitest";
import { McpDriver } from "../src/driver.ts";

// The remote machine factory supplies a pinned profile after preparing the bundled runtime over SSH.
// Runtime admission must not depend on whether Pi itself owns a local BundledRuntime descriptor.
test.each([
  { command: "C:\\cache\\cua-driver.exe", runtime: "windows-desktop" as const, ssh: "office-win", sshWindows: true as const },
  { command: "/mnt/c/cache/cua-driver.exe", runtime: "windows-desktop" as const, ssh: "office-wsl", interop: "/run/WSL/1_interop" },
])("the verified remote desktop profile admits window claims", async config => {
  const driver = new McpDriver(config);
  try { expect(driver.windowClaims).toBe(true); }
  finally { await driver.close(); }
});

test("unqualified profiles cannot claim and changed pinned bytes cannot dispatch a claim", async () => {
  for (const runtime of [undefined, "windows-held-paths", "windows-window-restore"] as const) {
    const driver = new McpDriver({ command: path.resolve("LICENSE"), runtime });
    try { expect(driver.windowClaims).toBe(false); }
    finally { await driver.close(); }
  }
  // A trusted profile alone cannot authorize a substituted executable: the adapter verifies its bytes first.
  const driver = new McpDriver({ command: path.resolve("LICENSE"), runtime: "windows-desktop" });
  try {
    expect(driver.windowClaims).toBe(true);
    await expect(driver.call("claim_window", { pid: 10, window_id: 7, holder: "test" })).rejects.toThrow(/hash mismatch/);
  } finally { await driver.close(); }
});
