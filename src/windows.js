// What the bridge needs from Windows: on this computer, from a Node on Windows or in WSL, and on another one over SSH.

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { Duplex } from "node:stream";

/**
 * @typedef {object} Windows
 * @property {(file: string) => Promise<string>} readAppData The text of a file in the local data folder of the user, or nothing.
 * @property {(port: number) => Promise<Duplex>} connect Opens a connection to a port on the loopback address.
 * @property {(file: string) => Promise<string>} uploadPath The path by which a program on Windows opens a file of this computer.
 * @property {() => Promise<unknown>} close Removes what the connection left.
 */

/** Where WSL has PowerShell. A login over SSH does not have it in PATH. */
const WSL_POWERSHELL = "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";
const SSH = ["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15"];

export const isWsl = process.platform === "linux" && existsSync("/proc/sys/fs/binfmt_misc/WSLInterop") && existsSync(WSL_POWERSHELL);
/** True on Windows and in WSL. */
export const hasWindows = process.platform === "win32" || isWsl;

/** The Windows of this computer, or of the computer with this name in the SSH configuration. @param {string} [machine] */
export async function openWindows(machine) {
  if (machine) return remoteWindows(machine);
  return isWsl ? wslWindows() : nativeWindows;
}

/** @type {Windows} */
const nativeWindows = {
  readAppData: (file) => readFile(path.join(process.env.LOCALAPPDATA ?? "", file), "utf8").catch(() => ""),
  connect: connectHere,
  uploadPath: async (file) => file,
  close: async () => {},
};

/** @returns {Windows} */
function wslWindows() {
  return {
    ...throughPowerShell((args) => [WSL_POWERSHELL, ...args], STREAMS),
    uploadPath: (file) => output(["wslpath", "-w", file]),
    close: async () => {},
  };
}

/** @param {string} machine @returns {Promise<Windows>} */
async function remoteWindows(machine) {
  /** @param {string} program @returns {(args: string[]) => string[]} */
  const ssh = (program) => (args) => ["ssh", ...SSH, "--", machine, [program, ...args].join(" ")];
  // The login is in Windows itself or in WSL.
  let command = ssh("powershell.exe");
  let streams = OVERLAPPED_STREAMS;
  await output(command(powershell("1"))).catch(async (error) => {
    command = ssh(WSL_POWERSHELL);
    streams = STREAMS;
    if (error.code === 255) throw new Error(`No SSH connection to ${machine}: ${error.message}`);
    await output(command(powershell("1"))).catch(() => {
      throw new Error(`${machine} is not a computer with Windows.`);
    });
  });

  const folder = `pi-agent-computer-use-${randomUUID()}`;
  let copied = false;
  return {
    ...throughPowerShell(command, streams),
    uploadPath: async (file) => {
      copied = true;
      return output(
        command(
          powershell(`${streams}
            $folder = Join-Path $env:TEMP '${folder}\\${randomUUID()}'
            [void](New-Item -ItemType Directory $folder)
            $path = Join-Path $folder ${quote(path.basename(file))}
            $file = [IO.File]::Create($path)
            $in.CopyTo($file)
            $file.Close()
            $path`),
        ),
        createReadStream(file),
      );
    },
    close: async () => {
      if (copied) await output(command(powershell(`Remove-Item -Recurse -Force (Join-Path $env:TEMP '${folder}')`)));
    },
  };
}

/** @param {(args: string[]) => string[]} command @param {string} streams @returns {Pick<Windows, "readAppData" | "connect">} */
function throughPowerShell(command, streams) {
  return {
    readAppData: (file) =>
      output(command(powershell(`Get-Content -Raw -ErrorAction SilentlyContinue (Join-Path $env:LOCALAPPDATA ${quote(file)}); exit 0`))),
    connect: (port) => pump(command(powershell(streams + PUMP(port)))),
  };
}

/** @param {number} port @returns {Promise<Duplex>} */
export function connectHere(port) {
  return new Promise((done, fail) => {
    const socket = net.connect(port, "127.0.0.1", () => done(socket.off("error", fail).on("error", () => socket.destroy())));
    socket.once("error", fail);
  });
}

const STREAMS = "$in = [Console]::OpenStandardInput(); $out = [Console]::OpenStandardOutput();";
/**
 * The SSH server of Windows gives its programs pipes for overlapped I/O. The streams of the console read them in the
 * ordinary way, and then they never see the bytes that come after the read began.
 */
const OVERLAPPED_STREAMS = `
  $handle = [Console].Assembly.GetType('Microsoft.Win32.Win32Native').GetMethod('GetStdHandle', [Reflection.BindingFlags]'NonPublic, Static')
  $in, $out = @(-10, 'Read'), @(-11, 'Write') | ForEach-Object {
    $file = New-Object Microsoft.Win32.SafeHandles.SafeFileHandle($handle.Invoke($null, @($_[0])), $false)
    New-Object IO.FileStream($file, $_[1], 1, $true)
  }`;

/** Passes bytes between a port and the process that started PowerShell. The first byte tells that the port answered. @param {number} port */
const PUMP = (port) => `
  $socket = New-Object Net.Sockets.TcpClient('127.0.0.1', ${port})
  $socket.NoDelay = $true
  $page = $socket.GetStream()
  $out.WriteByte(1)
  $out.Flush()
  $sent = $in.CopyToAsync($page)
  $received = $page.CopyToAsync($out)
  [void][Threading.Tasks.Task]::WaitAny([Threading.Tasks.Task[]]@($sent, $received))
  [Environment]::Exit(0)`;

/** @param {string[]} command @returns {Promise<Duplex>} */
function pump([program, ...args]) {
  const child = spawn(program, args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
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

/** What a command prints. @param {string[]} command @param {import("node:stream").Readable} [input] @returns {Promise<string>} */
function output([program, ...args], input) {
  return new Promise((done, fail) => {
    const child = spawn(program, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let text = "";
    let problem = "";
    child.stdout.setEncoding("utf8").on("data", (part) => (text += part));
    child.stderr.setEncoding("utf8").on("data", (part) => (problem += part));
    child.stdin.on("error", () => {});
    child.once("error", fail);
    child.once("close", (code) => (code ? fail(Object.assign(new Error(problem.trim()), { code })) : done(text.trim())));
    if (input) input.once("error", fail).once("error", () => child.kill()).pipe(child.stdin);
    else child.stdin.end();
  });
}

/** @param {string} script */
function powershell(script) {
  const text = `$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}`;
  return ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(text, "utf16le").toString("base64")];
}

/** @param {string} text */
function quote(text) {
  return `'${text.replaceAll("'", "''")}'`;
}
