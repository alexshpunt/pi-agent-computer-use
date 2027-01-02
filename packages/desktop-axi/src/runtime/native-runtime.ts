import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { homedir } from "node:os";
import shippedPins from "./runtime-pins.json" with { type: "json" };

/** The only native target this extension ships: Windows x64, also controlled from WSL. */
export type NativeTarget = "win32-x64";
/** Exact runtime release evidence pinned in the extension; files are checked before every start. */
export interface RuntimePins {
  format: 2;
  source: string;
  version: string;
  /** Base URL of the release assets, ending in a slash. */
  url: string;
  files: Record<string, string>;
}
/** Verified owned-child runtime selection. Never accepted from an agent tool argument. */
export interface BundledRuntime {
  command: string;
  root: string;
  target: NativeTarget;
  source: string;
  version: string;
  driverVersion: string;
  files: Record<string, string>;
}

/** Every runtime carries cua-spacesd beside the driver, so background work such as live window streams never finds it missing. */
export const REQUIRED = [
  "cua-driver.exe",
  "cua-cursor-theme.exe",
  "cua-driver-uia.exe",
  "cua-spacesd.exe",
  "LICENSE.md",
  "THIRD_PARTY_NOTICES.md",
  "cua-spacesd-LICENSE.txt",
  "cua-spacesd-THIRD_PARTY_NOTICES.md",
];
/** Where the downloaded runtime stays on this computer. */
export const PACKAGED_RUNTIME = path.join(
  process.env.LOCALAPPDATA ?? path.join(homedir(), ".cache"),
  "desktop-axi",
  "runtime",
  shippedPins.source,
);

/** Keep Windows-host control in WSL; other platforms have no shipped runtime. */
export function executionTarget(platform: string, arch: string, wsl: boolean): NativeTarget {
  const target = `${platform === "linux" && wsl ? "win32" : platform}-${arch}`;
  if (target !== "win32-x64")
    throw new Error(
      `desktop-axi works on Windows x64 and in WSL, not on ${target}. Use --machine with the SSH name of a Windows computer.`,
    );
  return target;
}

/** Detect WSL without treating ordinary Linux or an unavailable interop endpoint as Windows. */
export async function isWsl(): Promise<boolean> {
  if (process.platform !== "linux") return false;
  const release = await readFile("/proc/sys/kernel/osrelease", "utf8").catch(() => "");
  return /microsoft/i.test(release);
}

/** Read and validate the pins shipped with the extension. */
export async function readRuntimePins(): Promise<RuntimePins> {
  const pins = shippedPins as RuntimePins;
  if (
    pins.format !== 2 ||
    !/^[0-9a-f]{40}$/.test(pins.source) ||
    !/^https:\/\/.+\/$/.test(pins.url) ||
    Object.keys(pins.files).sort().join("\n") !== [...REQUIRED].sort().join("\n") ||
    !Object.values(pins.files).every((hash) => /^[0-9a-f]{64}$/.test(hash))
  )
    throw new Error("native_runtime_pin_invalid");
  return pins;
}

/** Recheck all pinned runtime companions before starting a native process; stream large files. */
export async function verifyBundledRuntime(
  runtime: BundledRuntime,
  signal?: AbortSignal,
  interop?: string,
): Promise<void> {
  if (Object.keys(runtime.files).sort().join("\n") !== [...REQUIRED].sort().join("\n"))
    throw new Error("native_runtime_files_mismatch");
  const directory = path.join(runtime.root, "runtime");
  const files = REQUIRED.map((name) => path.join(directory, name));
  for (const [index, file] of files.entries()) {
    signal?.throwIfAborted();
    if (!(await stat(file).catch(() => undefined))?.isFile())
      throw new Error(`native_runtime_file_missing: ${REQUIRED[index]}`);
    if ((await realpath(file)) !== file)
      throw new Error(`native_runtime_symlink_refused: ${REQUIRED[index]}`);
  }
  const hashes = await sha256Files(files, signal, interop);
  for (const [index, name] of REQUIRED.entries())
    if (hashes[index] !== runtime.files[name])
      throw new Error(
        `The file ${name} of the driver was changed. Remove the folder ${runtime.root}, then the next command downloads it again.`,
      );
  signal?.throwIfAborted();
}

/** A WSL path on a mounted Windows drive, as its Windows path; undefined elsewhere. */
export function windowsDrivePath(file: string): string | undefined {
  const match = /^\/mnt\/([a-z])(\/.*)?$/.exec(file);
  return match ? `${match[1].toUpperCase()}:${(match[2] ?? "/").replace(/\//g, "\\")}` : undefined;
}

/**
 * SHA-256 of each file, in order. From WSL, files on a Windows drive are hashed by Windows in one bounded call:
 * reading tens of megabytes through the drive mount takes about 25 s per driver executable and can fail with ENOMEM.
 * Other files, and a Windows hash that fails, are streamed here.
 */
export async function sha256Files(
  files: readonly string[],
  signal?: AbortSignal,
  interop?: string,
): Promise<string[]> {
  const windows = process.platform === "linux" ? files.map(windowsDrivePath) : [];
  if (
    files.length &&
    windows.length === files.length &&
    windows.every((file) => file !== undefined)
  ) {
    const hashed = await windowsSha256(windows as string[], signal, interop).catch(() => undefined);
    if (hashed) return hashed;
  }
  const hashes: string[] = [];
  for (const file of files) {
    const hash = createHash("sha256");
    for await (const block of createReadStream(file)) {
      signal?.throwIfAborted();
      hash.update(block);
    }
    hashes.push(hash.digest("hex"));
  }
  return hashes;
}

const WINDOWS_HASH_TIMEOUT_MS = 60_000;
async function windowsSha256(
  files: readonly string[],
  signal?: AbortSignal,
  interop?: string,
): Promise<string[]> {
  const quoted = files.map((file) => `'${file.replace(/'/g, "''")}'`).join(",");
  const { stdout } = await promisify(execFile)(
    "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe",
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `foreach ($f in @(${quoted})) { (Get-FileHash -Algorithm SHA256 -LiteralPath $f).Hash.ToLowerInvariant() }`,
    ],
    {
      timeout: WINDOWS_HASH_TIMEOUT_MS,
      maxBuffer: 65_536,
      signal,
      env: { ...process.env, ...(interop ? { WSL_INTEROP: interop } : {}) },
    },
  );
  const hashes = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (hashes.length !== files.length || !hashes.every((hash) => /^[0-9a-f]{64}$/.test(hash)))
    throw new Error("native_runtime_windows_hash_failed");
  return hashes;
}

/** Describe the pinned runtime in one directory and check every file, without executing it. */
export async function loadBundledRuntime(
  directory: string,
  pins: RuntimePins,
): Promise<BundledRuntime> {
  const root = await realpath(directory);
  const runtime = {
    root,
    command: path.join(root, "runtime", "cua-driver.exe"),
    target: "win32-x64" as const,
    source: pins.source,
    version: pins.version,
    driverVersion: pins.version,
    files: { ...pins.files },
  };
  await verifyBundledRuntime(runtime);
  return runtime;
}

/**
 * Download the pinned release files into `directory/runtime` when they are absent, and name their source in
 * `directory/runtime.source`. Each file must match its pinned hash before the set is moved into place. A download of
 * another source, left by a Git checkout before its pins changed, is moved aside to `runtime-<source>` and kept; any
 * other existing directory is never replaced.
 */
export async function fetchRuntime(
  directory: string,
  pins: RuntimePins,
  signal?: AbortSignal,
): Promise<void> {
  const target = path.join(directory, "runtime"),
    marker = path.join(directory, "runtime.source");
  if (await lstat(target).catch(() => undefined)) {
    const earlier = (await readFile(marker, "utf8").catch(() => "")).trim();
    if (!/^[0-9a-f]{40}$/.test(earlier) || earlier === pins.source) return;
    let aside = path.join(directory, `runtime-${earlier.slice(0, 8)}`);
    for (let n = 2; await lstat(aside).catch(() => undefined); n++)
      aside = path.join(directory, `runtime-${earlier.slice(0, 8)}-${n}`);
    await rename(target, aside);
  }
  await mkdir(directory, { recursive: true });
  const staging = await mkdtemp(path.join(directory, ".staging-"));
  try {
    await mkdir(path.join(staging, "runtime"));
    for (const [name, expected] of Object.entries(pins.files)) {
      const response = await fetch(new URL(name, pins.url), { signal });
      if (!response.ok)
        throw new Error(
          `Cannot download the driver of desktop-axi: ${response.url} answered with HTTP ${response.status}.`,
        );
      const bytes = Buffer.from(await response.arrayBuffer());
      if (createHash("sha256").update(bytes).digest("hex") !== expected)
        throw new Error(`The downloaded file ${response.url} is damaged. Repeat the command.`);
      await writeFile(path.join(staging, "runtime", name), bytes);
    }
    try {
      await rename(path.join(staging, "runtime"), target);
    } catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? ""))
        throw error;
      return;
    }
    await writeFile(marker, `${pins.source}\n`);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** Whether `fetchRuntime` works on this directory now. */
export async function isFetching(directory: string): Promise<boolean> {
  const names = await readdir(directory).catch((): string[] => []);
  return !names.includes("runtime") && names.some((name) => name.startsWith(".staging-"));
}

/** Copy checked Windows files to a source-specific host cache. Never replace an existing runtime. */
export async function cacheWindowsRuntime(
  runtime: BundledRuntime,
  base: string,
  signal?: AbortSignal,
  interop?: string,
): Promise<BundledRuntime> {
  if (!/^[0-9a-f]{40}$/.test(runtime.source))
    throw new Error("native_runtime_cache_target_mismatch");
  await verifyBundledRuntime(runtime, signal, interop);
  const parent = path.join(base, runtime.source);
  const root = path.join(parent, runtime.target);
  const cached = { ...runtime, root, command: path.join(root, "runtime", "cua-driver.exe") };
  const checkCache = async () => {
    if ((await realpath(root)) !== root) throw new Error("native_runtime_cache_symlink_refused");
    await verifyBundledRuntime(cached, signal, interop);
    return cached;
  };
  if (
    await lstat(root).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    })
  )
    return checkCache();
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(path.join(parent, ".staging-"));
  try {
    await mkdir(path.join(staging, "runtime"));
    for (const name of REQUIRED) {
      signal?.throwIfAborted();
      await copyFile(path.join(runtime.root, "runtime", name), path.join(staging, "runtime", name));
    }
    await verifyBundledRuntime({ ...runtime, root: staging }, signal, interop);
    try {
      await rename(staging, root);
    } catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? ""))
        throw error;
    }
    return await checkCache();
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** The Windows user's Local Application Data folder as a WSL path, through a bounded system query; never guessed. */
export async function windowsLocalAppData(interop?: string): Promise<string> {
  const run = promisify(execFile);
  const { stdout } = await run(
    "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe",
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "[Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)",
    ],
    {
      timeout: 10_000,
      maxBuffer: 16_384,
      env: { ...process.env, ...(interop ? { WSL_INTEROP: interop } : {}) },
    },
  );
  const local = stdout.trim();
  if (!/^[A-Za-z]:\\/.test(local) || /[\r\n]/.test(local))
    throw new Error("native_runtime_windows_cache_unavailable");
  const mapped = (
    await run("wslpath", ["-u", local], { timeout: 5_000, maxBuffer: 16_384 })
  ).stdout.trim();
  if (!path.isAbsolute(mapped)) throw new Error("native_runtime_windows_cache_unavailable");
  return mapped;
}

async function windowsCacheDirectory(interop?: string): Promise<string> {
  return path.join(await windowsLocalAppData(interop), "PiComputerUse", "native-runtimes");
}

/** An own build of the driver, for people who work on it. It is not checked. */
const ownDriver = async (file: string): Promise<string> => {
  if ((await stat(file).catch(() => undefined))?.isFile()) return file;
  throw new Error(`DESKTOP_AXI_DRIVER names no file: ${file}`);
};

/**
 * The driver to start. The first use downloads the pinned release with hash checks. From WSL the files run from a
 * folder of the Windows user. A folder gets its name only after all its files passed the check, so a later start
 * does not read 160 MB again.
 */
export async function findRuntime(interop?: string): Promise<string> {
  const own = process.env.DESKTOP_AXI_DRIVER;
  if (own) return ownDriver(own);
  executionTarget(process.platform, process.arch, await isWsl());
  const pins = await readRuntimePins();
  const command = path.join("win32-x64", "runtime", "cua-driver.exe");
  const wsl = process.platform === "linux";
  const cache = wsl ? await windowsCacheDirectory(interop) : undefined;
  if (cache) {
    const ready = path.join(cache, pins.source, command);
    if ((await stat(ready).catch(() => undefined))?.isFile()) return ready;
  }
  await fetchRuntime(PACKAGED_RUNTIME, pins, AbortSignal.timeout(600_000));
  const runtime = await loadBundledRuntime(PACKAGED_RUNTIME, pins);
  return cache
    ? (await cacheWindowsRuntime(runtime, cache, undefined, interop)).command
    : runtime.command;
}
