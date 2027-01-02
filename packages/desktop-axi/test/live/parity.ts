/**
 * Runs each command of desktop-axi on the test window with several drivers, and prints one table.
 *
 *   node test/live/parity.ts released=  new=/mnt/c/drivers/cua-driver.exe  [--only click]
 *
 * It runs in WSL. It uses the real mouse and keyboard, so nobody must work at the computer. The test window writes what it
 * receives into a file, so a command counts only if the program saw it, whatever the driver says.
 */
import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const ROOT = path.join(import.meta.dirname, "../..");
const MAIN = path.join(ROOT, "dist/main.js");
const POWERSHELL = "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";
const run = promisify(execFile);

interface Answer {
  text: string;
  failed: boolean;
}

interface Scene {
  /** Runs one command. The word WINDOW stands for the test window. */
  axi: (...args: string[]) => Promise<Answer>;
  /** The reference of the first element with this role and name. */
  ref: (role: string, name: string) => Promise<string>;
  /** What the window received since the case began. */
  log: () => Promise<string>;
}

interface Case {
  name: string;
  /** Its result must match the pattern in the log of the window or, with `answer`, in the text of the command. */
  act: (scene: Scene) => Promise<Answer>;
  /** It opens the dialog of the window, which must not stay open after a fault. */
  dialog?: true;
  log?: RegExp;
  answer?: RegExp;
}

const element =
  (command: string, role: string, name: string, ...rest: string[]) =>
  async ({ axi, ref }: Scene) =>
    axi(command, await ref(role, name), ...rest);
const window =
  (command: string, ...rest: string[]) =>
  ({ axi }: Scene) =>
    axi(command, "WINDOW", ...rest);
/** A point of the canvas: the script takes a screenshot first, because points refer to it. */
const point =
  (command: string, at: string, ...rest: string[]) =>
  async ({ axi }: Scene) => {
    const shot = await axi("screenshot", "WINDOW", path.join(folder, "point.png"));
    return shot.failed ? shot : axi(command, "WINDOW", at, ...rest);
  };

const CASES: Case[] = [
  { name: "list", act: ({ axi }) => axi("list"), answer: /Desktop axi parity/ },
  { name: "snapshot", act: window("snapshot"), answer: /button "Ask"/ },
  { name: "snapshot: text and disabled", act: window("snapshot"), answer: /"Locked".*disabled/ },
  { name: "snapshot --all", act: window("snapshot", "--all"), answer: /"Item 90"/ },
  { name: "text", act: element("text", "textbox", "Name"), answer: /^/ },
  {
    name: "screenshot",
    act: ({ axi }) => axi("screenshot", "WINDOW", path.join(folder, "a.png")),
    answer: /\d+x\d+/,
  },
  { name: "fill", act: element("fill", "textbox", "Name", "filled"), log: /name filled/ },
  { name: "type", act: element("type", "textbox", "Name", "typed"), log: /name .*typed/ },
  {
    name: "type --real",
    act: element("type", "textbox", "Name", "real", "--real"),
    log: /name .*real/,
  },
  { name: "press Enter", act: element("press", "textbox", "Name", "Enter"), log: /key Return/ },
  {
    name: "press Control+b",
    act: element("press", "textbox", "Name", "Control+b"),
    log: /key B, Control/,
  },
  {
    name: "press --real",
    act: element("press", "textbox", "Name", "Control+b", "--real"),
    log: /key B, Control/,
  },
  { name: "check", act: element("check", "checkbox", "Agree"), log: /agree True/ },
  { name: "uncheck", act: element("uncheck", "checkbox", "Agree"), log: /agree False/ },
  { name: "click button", act: element("click", "button", "Slow"), log: /slow work is ready/ },
  {
    name: "click --real",
    act: element("click", "checkbox", "Agree", "--real"),
    log: /agree True/,
  },
  { name: "click list item", act: element("click", "listitem", "Item 3"), log: /list Item 3/ },
  {
    name: "click --real list item",
    act: element("click", "listitem", "Item 5", "--real"),
    log: /list Item 5/,
  },
  { name: "select list item", act: element("select", "listitem", "Item 4"), log: /list Item 4/ },
  {
    name: "select option",
    act: element("select", "combobox", "Color", "Green"),
    log: /color Green/,
  },
  { name: "click tree item", act: element("click", "treeitem", "Root"), log: /tree Root/ },
  {
    name: "click opens a dialog",
    act: async (scene) => {
      const click = await element("click", "button", "Ask")(scene);
      if (click.failed) return click;
      const answer = await scene.axi("snapshot", "Question");
      const yes = /button "(?:Yes|&Yes|Да|&Да)" \[ref=(e\d+)\]/.exec(answer.text)?.[1];
      return yes ? scene.axi("click", `@${yes}`) : { text: answer.text, failed: true };
    },
    dialog: true,
    log: /answer Yes/,
  },
  { name: "click point", act: point("click", "600,150"), log: /down Left .* x1/ },
  { name: "click point --double", act: point("click", "600,150", "--double"), log: /x2/ },
  { name: "click point --right", act: point("click", "600,150", "--right"), log: /down Right/ },
  { name: "click point --real", act: point("click", "620,160", "--real"), log: /down Left/ },
  {
    name: "click --hold Control",
    act: point("click", "620,160", "--hold", "Control", "--real"),
    log: /down Left .*Control/,
  },
  { name: "drag", act: point("drag", "560,120", "700,250"), log: /down Left[^]*up Left/ },
  {
    name: "drag --real",
    act: point("drag", "560,120", "700,250", "--real"),
    log: /down Left[^]*up Left/,
  },
  {
    name: "scroll element",
    act: element("scroll", "list", "Items", "down", "3"),
    answer: /scroll/,
  },
  { name: "scroll point", act: point("scroll", "620,160", "down", "3"), log: /wheel -/ },
  {
    name: "scroll point --real",
    act: point("scroll", "620,160", "down", "3", "--real"),
    log: /wheel -/,
  },
  { name: "hover", act: point("hover", "380,350"), log: /mouse enters the tree/ },
  { name: "pen", act: point("pen", "560,120,0.2", "700,250,0.9"), log: /down Left[^]*up Left/ },
  {
    name: "play",
    act: async (scene) => {
      const ref = await scene.ref("textbox", "Name");
      const focus = await scene.axi("click", ref, "--real");
      return focus.failed ? focus : scene.axi("play", "WINDOW", "q", "wait:100", "w:50");
    },
    log: /name .*qw/,
  },
  { name: "menu", act: window("menu", "File > Save as"), log: /menu save as/ },
  { name: "wait --text", act: window("wait", "--text", "Locked"), answer: /^/ },
  { name: "move", act: window("move", "120,90"), log: /at \d+,\d+/ },
  { name: "resize", act: window("resize", "940x660"), log: /state Normal 9\d\dx6\d\d/ },
  { name: "maximize", act: window("maximize"), log: /state Maximized/ },
  { name: "restore", act: window("restore"), log: /state Normal/ },
  { name: "minimize", act: window("minimize"), log: /state Minimized/ },
  {
    name: "screenshot of a minimized window",
    act: ({ axi }) => axi("screenshot", "WINDOW", path.join(folder, "b.png")),
    answer: /\d+x\d+/,
  },
  { name: "restore a minimized window", act: window("restore"), log: /state Normal/ },
  { name: "focus", act: window("focus"), answer: /^/ },
  { name: "tray", act: ({ axi }) => axi("list"), answer: /^Tray: /m },
  {
    name: "close",
    act: async (scene) => {
      await element("fill", "textbox", "Name", "")(scene);
      return scene.axi("close", "WINDOW");
    },
    answer: /^/,
  },
];

/** Answers "No" in the dialog of the test window. An open dialog blocks the window, and then all later cases fail. */
const answerNo = `
$user = Add-Type -PassThru -Name User -Namespace Parity -MemberDefinition '
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string kind, string title);
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);'
$dialog = $user::FindWindow('#32770', 'Question')
if ($dialog -ne [IntPtr]::Zero) { [void]$user::PostMessage($dialog, 0x111, [IntPtr]7, [IntPtr]::Zero) }`;

const windowsPath = async (file: string) => (await run("wslpath", ["-w", file])).stdout.trim();

let folder = "";

async function tryDriver(
  label: string,
  driver: string,
  only: string,
): Promise<Map<string, string>> {
  const title = `Desktop axi parity ${label}`;
  const logFile = path.join(folder, `${label}.log`);
  const env = {
    ...process.env,
    DESKTOP_AXI_SESSION: `p${process.pid}-${label}`,
    DESKTOP_AXI_DRIVER: driver,
    XDG_RUNTIME_DIR: folder,
  };
  const read = () => readFile(logFile, "utf8").catch(() => "");
  const script = await windowsPath(path.join(import.meta.dirname, "window.ps1"));
  const child = spawn(
    POWERSHELL,
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      script,
      "-Title",
      title,
      "-LogFile",
      await windowsPath(logFile),
    ],
    { stdio: "ignore" },
  );
  let name = title;
  const axi = (...args: string[]): Promise<Answer> =>
    run(process.execPath, [MAIN, ...args.map((arg) => (arg === "WINDOW" ? name : arg))], {
      env,
      timeout: 90_000,
    }).then(
      ({ stdout }) => ({ text: stdout.trim(), failed: false }),
      (error: { stderr?: string; message: string }) => ({
        text: (error.stderr || error.message).trim(),
        failed: true,
      }),
    );
  const ref = async (role: string, wanted: string) => {
    const { text } = await axi("snapshot", "WINDOW", "--all", "--limit", "1000");
    const row = text
      .split("\n")
      .find((line) => line.trim().startsWith(`- ${role} ${JSON.stringify(wanted)}`));
    const found = /\[ref=(e\d+)\]/.exec(row ?? "")?.[1];
    if (!found) throw new Error(`the snapshot has no ${role} ${wanted}`);
    return `@${found}`;
  };
  const results = new Map<string, string>();
  try {
    const open = await axi("wait", "WINDOW", "--timeout", "40");
    if (open.failed) return new Map([["start", open.text]]);
    name = /\bw\d+\b/.exec(open.text)?.[0] ?? title;
    for (const { name: step, act, dialog, log, answer } of CASES) {
      if (only && !step.includes(only)) continue;
      const before = (await read()).length;
      const news = async () => (await read()).slice(before);
      const begin = performance.now();
      const result = await act({ axi, ref, log: news }).catch((error: Error) => ({
        text: error.message,
        failed: true,
      }));
      const time = `${Math.round(performance.now() - begin)} ms`;
      let seen = !log;
      for (let waited = 0; !result.failed && !seen && waited < 2500; waited += 100) {
        seen = log!.test(await news());
        if (!seen) await delay(100);
      }
      const line = result.text.split("\n")[0]!.replaceAll("|", "/").slice(0, 160);
      const works = !result.failed && seen && (!answer || answer.test(result.text));
      const fault = result.failed ? line : `no effect: ${line}`;
      results.set(step, works ? `works, ${time}` : `**fails**, ${time}: ${fault}`);
      console.error(`${label} | ${step} | ${results.get(step)}`);
      if (dialog && !works) await run(POWERSHELL, ["-NoProfile", "-Command", answerNo]);
    }
  } finally {
    child.kill();
    // The background process would keep its driver for 30 minutes.
    await run("pkill", ["-f", `Agent ${env.DESKTOP_AXI_SESSION}`]).catch(() => undefined);
  }
  return results;
}

const args = process.argv.slice(2);
const at = args.indexOf("--only");
const only = at < 0 ? "" : args.splice(at, 2)[1]!;
// Windows must reach the log file, so the folder is below the working folder.
folder = await mkdtemp(path.join(process.cwd(), ".parity-"));
try {
  const columns: [string, Map<string, string>][] = [];
  for (const arg of args) {
    const [label = "", driver = ""] = arg.split("=");
    columns.push([label, await tryDriver(label, driver, only)]);
  }
  console.log(`| Command | ${columns.map(([label]) => label).join(" | ")} |`);
  console.log(`| --- | ${columns.map(() => "---").join(" | ")} |`);
  const steps = new Set(columns.flatMap(([, results]) => [...results.keys()]));
  for (const step of steps)
    console.log(`| ${step} | ${columns.map(([, r]) => r.get(step) ?? "not run").join(" | ")} |`);
} finally {
  await delay(500);
  await rm(folder, { recursive: true, force: true }).catch(() => undefined);
}
