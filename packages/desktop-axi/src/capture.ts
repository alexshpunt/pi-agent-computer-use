import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { numbersOf } from "./arguments.ts";
import { helperRunner, type DriverOptions } from "./driver.ts";
import { CommandError } from "./errors.ts";
import { powershellOf } from "./runtime/runner.ts";

/** Points and regions are pixels of a picture with this long edge. */
export const LONG_EDGE = 1280;

export interface Crop {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The place of a region in a picture that has all its pixels. */
export function cropOf(
  [x, y, width, height]: [number, number, number, number],
  wide: number,
  high: number,
): Crop {
  const scale = Math.max(1, Math.max(wide, high) / LONG_EDGE);
  const left = Math.round(x * scale);
  const top = Math.round(y * scale);
  if (left >= wide || top >= high)
    throw new CommandError(
      `The region is outside the picture, which is ${Math.round(wide / scale)}x${Math.round(high / scale)}.`,
      undefined,
      "bad_region",
    );
  return {
    x: left,
    y: top,
    width: Math.min(wide - left, Math.round(width * scale)),
    height: Math.min(high - top, Math.round(height * scale)),
  };
}

/** Reads the script from the first line of its input. Its input stays open, because the end of it means "stop". */
const LOADER =
  "$ProgressPreference='SilentlyContinue'; $a=[Console]::In.ReadLine() | ConvertFrom-Json; $p=@{}; $a.parameters.PSObject.Properties | ForEach-Object { $p[$_.Name]=$_.Value }; try { & ([ScriptBlock]::Create($a.script)) @p } catch { [Console]::Error.WriteLine($_.Exception.GetBaseException().Message); exit 1 }";

/** Runs one of our scripts on the desktop of the machine and gives each line that it writes. */
async function runScript(
  options: DriverOptions,
  name: "screen" | "sound",
  parameters: Record<string, unknown>,
  timeout: number,
  take: (line: string) => Promise<void> | void,
): Promise<void> {
  const script = await readFile(new URL(`../scripts/${name}.ps1`, import.meta.url), "utf8");
  const runner = await helperRunner(options);
  const child = runner.spawn(powershellOf(runner), [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    LOADER,
  ]);
  let errors = "";
  child.stderr.on("data", (chunk: Buffer) => (errors = (errors + String(chunk)).slice(-2000)));
  child.stdin.on("error", () => undefined);
  const ended = new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  const timer = setTimeout(() => child.kill(), timeout);
  try {
    child.stdin.write(`${JSON.stringify({ script, parameters })}\n`);
    for await (const line of createInterface({ input: child.stdout })) if (line) await take(line);
    const code = await ended;
    if (code !== 0) throw new CommandError(errors.trim() || `Windows did not capture the ${name}.`);
  } finally {
    clearTimeout(timer);
    child.stdin.end();
  }
}

export interface ScreenPicture {
  at: number;
  width: number;
  height: number;
  image: Buffer;
}

/** The main screen or a region of it. Without `seconds`, one PNG. With them, JPEG pictures one after the other. */
export async function captureScreen(
  options: DriverOptions,
  wish: { region?: string; seconds?: number; fps?: number; edge: number },
  take: (picture: ScreenPicture) => Promise<void> | void,
): Promise<void> {
  const { region = "", seconds = 0, fps = 1, edge } = wish;
  const parameters = { Seconds: seconds, Fps: fps, Edge: edge, Unit: LONG_EDGE, Region: region };
  await runScript(options, "screen", parameters, (seconds + 60) * 1000, (line) => {
    const [at, size = "", , data = ""] = line.split(" ");
    const [width = 0, height = 0] = numbersOf(size, "x");
    return take({ at: Number(at), width, height, image: Buffer.from(data, "base64") });
  });
}

/** What the speakers of the computer play, as a WAV file. */
export async function captureSound(options: DriverOptions, seconds: number): Promise<Buffer> {
  let sound: Buffer | undefined;
  try {
    await runScript(options, "sound", { Seconds: seconds }, (seconds + 60) * 1000, (line) => {
      sound = Buffer.from(line, "base64");
    });
  } catch (error) {
    if (error instanceof CommandError && /0x80070490/.test(error.message))
      throw new CommandError("This computer has no active playback device, so it plays no sound.");
    throw error;
  }
  if (!sound) throw new CommandError("Windows gave no sound.");
  return sound;
}
