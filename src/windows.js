// What the bridge needs from Windows, from a Node on Windows and from a Node in WSL.

import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import net from "node:net";
import { Duplex } from "node:stream";
import { promisify } from "node:util";

const POWERSHELL = "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";
const run = promisify(execFile);
const native = process.platform === "win32";

/** True on Windows and in WSL. */
export function hasWindows() {
  return native || (process.platform === "linux" && existsSync("/proc/sys/fs/binfmt_misc/WSLInterop") && existsSync(POWERSHELL));
}

/** The folder where browsers keep the data of the user. */
export async function localAppData() {
  if (native) return process.env.LOCALAPPDATA ?? "";
  const script = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; $env:LOCALAPPDATA";
  const { stdout } = await run(POWERSHELL, powershell(script));
  return (await run("wslpath", ["-u", stdout.trim()])).stdout.trim();
}

/** The name by which a program on Windows opens the file. @param {string} file */
export async function windowsPath(file) {
  return native ? file : (await run("wslpath", ["-w", file])).stdout.trim();
}

/** Opens a connection to a port on the loopback address of Windows. @param {number} port @returns {Promise<Duplex>} */
export function connect(port) {
  if (native) {
    return new Promise((done, fail) => {
      const socket = net.connect(port, "127.0.0.1", () => done(socket.off("error", fail).on("error", () => socket.destroy())));
      socket.once("error", fail);
    });
  }
  // Only a process on Windows reaches that address, so PowerShell passes the bytes on.
  const child = spawn(
    POWERSHELL,
    powershell(`
      $ErrorActionPreference = 'Stop'
      $socket = New-Object Net.Sockets.TcpClient('127.0.0.1', ${port})
      $socket.NoDelay = $true
      $page = $socket.GetStream()
      $output = [Console]::OpenStandardOutput()
      $output.WriteByte(1)
      $sent = [Console]::OpenStandardInput().CopyToAsync($page)
      $received = $page.CopyToAsync($output)
      [void][Threading.Tasks.Task]::WaitAny([Threading.Tasks.Task[]]@($sent, $received))
      [Environment]::Exit(0)`),
    { stdio: ["pipe", "pipe", "ignore"] },
  );
  const socket = Duplex.from({ readable: child.stdout, writable: child.stdin });
  socket.on("error", () => socket.destroy());
  child.once("exit", () => socket.destroy());
  return new Promise((done, fail) => {
    child.once("error", fail);
    child.once("exit", () => fail(new Error("The port does not answer.")));
    socket.once("readable", () => {
      if (socket.read(1)) done(socket);
    });
  });
}

/** @param {string} script */
function powershell(script) {
  return ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];
}
