import { execFile } from "node:child_process";
import { copyFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { Crop } from "./capture.ts";
import { CommandError } from "./errors.ts";

async function ffmpeg(command: string, args: string[]): Promise<void> {
  try {
    await promisify(execFile)("ffmpeg", ["-y", "-loglevel", "error", ...args]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new CommandError(`${command} needs ffmpeg, and it is not in PATH.`);
    throw new CommandError(
      `ffmpeg failed: ${(error as { stderr?: string }).stderr?.slice(0, 300) ?? String(error)}`,
    );
  }
}

const cropFilter = ({ x, y, width, height }: Crop) => `crop=${width}:${height}:${x}:${y}:exact=1`;

export async function cropPicture(file: string, crop: Crop): Promise<void> {
  const whole = `${file}.whole.png`;
  await rename(file, whole);
  try {
    await ffmpeg("--region", ["-i", whole, "-vf", cropFilter(crop), file]);
  } finally {
    await rm(whole, { force: true });
  }
}

/** Writes the sound in the format of the target. */
export async function convertSound(file: string, target: string): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true });
  if (target.toLowerCase().endsWith(".wav")) await copyFile(file, target);
  else await ffmpeg("A sound that is not WAV", ["-i", file, target]);
}

/** Makes a film from pictures with their times, so it runs as fast as the window did. */
export async function film(
  frames: { file: string; at: number }[],
  target: string,
  crop?: Crop,
): Promise<string> {
  const lines = ["ffconcat version 1.0"];
  for (const [index, frame] of frames.entries()) {
    const next = frames[index + 1]?.at ?? frame.at + 100;
    lines.push(`file '${frame.file}'`, `duration ${((next - frame.at) / 1000).toFixed(3)}`);
  }
  const list = path.join(path.dirname(frames[0]!.file), "frames.txt");
  await writeFile(list, lines.join("\n"));
  await mkdir(path.dirname(target), { recursive: true });
  // Most players need this color format, and it needs even sides.
  const gif = target.toLowerCase().endsWith(".gif");
  const filters = [
    ...(crop ? [cropFilter(crop)] : []),
    ...(gif ? [] : ["pad=ceil(iw/2)*2:ceil(ih/2)*2"]),
  ];
  const input = ["-f", "concat", "-safe", "0", "-i", list, "-fps_mode", "vfr"];
  await ffmpeg("record", [
    ...input,
    ...(filters.length ? ["-vf", filters.join(",")] : []),
    ...(gif ? [] : ["-pix_fmt", "yuv420p"]),
    target,
  ]);
  const last = frames.at(-1)!;
  return `${target}: ${frames.length} pictures in ${(last.at / 1000).toFixed(1)} s`;
}
