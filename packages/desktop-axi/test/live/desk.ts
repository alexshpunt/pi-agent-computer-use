/** The test window of one agent on a real Windows desktop, and desktop-axi as this agent runs it. */
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const MAIN = path.join(import.meta.dirname, "../../dist/main.js");
const ON_WINDOWS = process.platform === "win32";
const POWERSHELL = `${ON_WINDOWS ? "C:" : "/mnt/c"}/Windows/System32/WindowsPowerShell/v1.0/powershell.exe`;
const run = promisify(execFile);

export interface Answer {
  text: string;
  failed: boolean;
}

const windowsPath = async (file: string) =>
  ON_WINDOWS ? file : (await run("wslpath", ["-w", file])).stdout.trim();

export const powershell = (script: string) => run(POWERSHELL, ["-NoProfile", "-Command", script]);

/** Windows must reach the log files, so the folder is below the working folder. */
export async function withFolder(act: (folder: string) => Promise<void>): Promise<void> {
  const folder = await mkdtemp(path.join(process.cwd(), ".parity-"));
  try {
    await act(folder);
  } finally {
    await delay(500);
    await rm(folder, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** A window that writes what it receives into a file. */
export class LogWindow {
  private readonly file: string;
  private child?: ChildProcess;

  constructor(folder: string, name: string) {
    this.file = path.join(folder, `${name}.log`);
  }

  async start(script: string, ...options: string[]): Promise<void> {
    const file = await windowsPath(path.join(import.meta.dirname, script));
    const log = ["-LogFile", await windowsPath(this.file)];
    const args = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file, ...options, ...log];
    this.child = spawn(POWERSHELL, args, { stdio: "ignore" });
  }

  read(): Promise<string> {
    return readFile(this.file, "utf8").catch(() => "");
  }

  /** Whether the log has the pattern after this many characters. */
  async has(pattern: RegExp, from = 0, timeout = 2500): Promise<boolean> {
    for (const end = Date.now() + timeout; ; await delay(100)) {
      if (pattern.test((await this.read()).slice(from))) return true;
      if (Date.now() > end) return false;
    }
  }

  close(): void {
    this.child?.kill();
  }
}

/** One agent with its own background process, driver and test window. */
export class Agent {
  readonly window: LogWindow;
  /** The name of the window for the commands. */
  name: string;
  private readonly session: string;

  private readonly folder: string;
  readonly label: string;
  private readonly driver: string;

  constructor(folder: string, label: string, driver: string) {
    this.folder = folder;
    this.label = label;
    this.driver = driver;
    this.window = new LogWindow(folder, label);
    this.name = `Desktop axi parity ${label}`;
    this.session = `p${process.pid}-${label}`;
  }

  async start(): Promise<Answer> {
    await this.window.start("window.ps1", "-Title", this.name);
    const open = await this.axi("wait", "WINDOW", "--timeout", "40");
    this.name = /\bw\d+\b/.exec(open.text)?.[0] ?? this.name;
    // Until it is a part of the window, it takes the focus.
    await this.window.has(/inner window is there/, 0, 20_000);
    return open;
  }

  /** Runs one command. The word WINDOW stands for the test window. */
  readonly axi = (...args: string[]): Promise<Answer> =>
    run(process.execPath, [MAIN, ...args.map((arg) => (arg === "WINDOW" ? this.name : arg))], {
      env: {
        ...process.env,
        DESKTOP_AXI_SESSION: this.session,
        DESKTOP_AXI_DRIVER: this.driver,
        XDG_RUNTIME_DIR: this.folder,
      },
      timeout: 90_000,
    }).then(
      ({ stdout }) => ({ text: stdout.trim(), failed: false }),
      (error: { stderr?: string; message: string }) => ({
        text: (error.stderr || error.message).trim(),
        failed: true,
      }),
    );

  /** The reference of the first element with this role and name. */
  readonly ref = async (role: string, wanted: string): Promise<string> => {
    const { text } = await this.axi("snapshot", "WINDOW", "--all", "--limit", "1000");
    const row = text
      .split("\n")
      .find((line) => line.trim().startsWith(`- ${role} ${JSON.stringify(wanted)}`));
    const found = /\[ref=(e\d+)\]/.exec(row ?? "")?.[1];
    if (!found) throw new Error(`the snapshot has no ${role} ${wanted}`);
    return `@${found}`;
  };

  async close(): Promise<void> {
    this.window.close();
    // The background process would keep its driver for 30 minutes.
    const own = `Get-CimInstance Win32_Process -Filter "Name='node.exe' and CommandLine like '%${this.session}%'"`;
    await (
      ON_WINDOWS
        ? powershell(`${own} | ForEach-Object { Stop-Process -Force -Id $_.ProcessId }`)
        : run("pkill", ["-f", `Agent ${this.session}`])
    ).catch(() => undefined);
  }
}

/** Opens a window over all others, which stands for the work of a person. It has the foreground. */
export async function openCover(folder: string, label: string, driver: string): Promise<LogWindow> {
  const cover = new LogWindow(folder, `${label}-cover`);
  // Windows does not give the foreground to a new window of a hidden console.
  const helper = new Agent(folder, `${label}-helper`, driver);
  try {
    await cover.start("cover.ps1");
    await helper.axi("wait", "Desktop axi cover", "--timeout", "40");
    const { text } = await helper.axi("focus", "Desktop axi cover");
    if (!(await cover.has(/has the focus/))) throw new Error(`the cover has no focus: ${text}`);
    return cover;
  } catch (error) {
    cover.close();
    throw error;
  } finally {
    await helper.close();
  }
}
