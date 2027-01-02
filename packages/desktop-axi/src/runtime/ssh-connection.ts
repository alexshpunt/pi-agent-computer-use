import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

/** OpenSSH options: keys and host trust stay in the user's SSH config; never prompt. */
const OPTIONS = [
  "-T",
  "-o",
  "BatchMode=yes",
  "-o",
  "StrictHostKeyChecking=yes",
  "-o",
  "ConnectTimeout=10",
  "-o",
  "ServerAliveInterval=15",
  "-o",
  "ServerAliveCountMax=3",
];

/** OpenSSH for Windows cannot share a connection. A path in the temporary folder of macOS is too long for a socket. */
const folder = process.platform === "win32" ? undefined : `/tmp/desktop-axi-ssh-${process.pid}`;
const SHARED = folder ? ["-o", `ControlPath=${folder}/%C`] : [];

/** A call uses the shared connection of its machine if there is one, and its own if not. */
export const SSH_OPTIONS = [...OPTIONS, "-o", "ControlMaster=no", ...SHARED];

const connections = new Map<string, ChildProcess>();

/**
 * Opens one connection to a machine for all calls of this process, because each connection costs a login. It ends with
 * this process.
 */
export async function shareConnection(alias: string): Promise<void> {
  if (!folder || connections.has(alias)) return;
  if (!connections.size) {
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { mode: 0o700 });
  }
  const before = readdirSync(folder).length;
  const args = ["-N", ...OPTIONS, "-o", "ControlMaster=yes", ...SHARED, alias];
  const child = spawn("ssh", args, { stdio: "ignore" });
  connections.set(alias, child);
  const gone = () => connections.delete(alias);
  child.on("error", gone);
  child.on("exit", gone);
  process.once("exit", () => {
    child.kill();
    rmSync(folder, { recursive: true, force: true });
  });
  for (let waited = 0; waited < 5000 && connections.has(alias); waited += 50) {
    if (readdirSync(folder).length > before) return;
    await delay(50);
  }
}
