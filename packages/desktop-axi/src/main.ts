import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import manifest from "../package.json" with { type: "json" };
import { numberOf, parseCommand } from "./arguments.ts";
import type { Request } from "./commands.ts";
import { serve } from "./daemon.ts";
import { CommandError } from "./errors.ts";
import type { Crop } from "./capture.ts";
import { convertSound, cropPicture, film } from "./film.ts";
import { HELP } from "./help.ts";
import { addressOf, nameFor, ownerOf, type Answer, type Call } from "./protocol.ts";
import { isFetching, PACKAGED_RUNTIME } from "./runtime/native-runtime.ts";

const VERSION = manifest.version;
const SELF = fileURLToPath(import.meta.url);
/** A new build ends the background process of the old one. */
const BUILD = `${VERSION}-${statSync(SELF).mtimeMs}`;

function send(address: string, call: Call): Promise<Answer | undefined> {
  return new Promise((resolve, reject) => {
    let connected = false;
    let text = "";
    const socket = connect(address, () => {
      connected = true;
      socket.write(`${JSON.stringify(call)}\n`);
    });
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => (text += String(chunk)));
    socket.on("error", (error) => (connected ? reject(error) : resolve(undefined)));
    socket.on("close", () => {
      if (!connected) return resolve(undefined);
      if (text) return resolve(JSON.parse(text) as Answer);
      reject(
        new CommandError(
          "The background process of desktop-axi ended before it answered.",
          "Look at the window before you repeat an action.",
        ),
      );
    });
  });
}

async function ask(request: Request): Promise<Answer> {
  const owner = ownerOf(process.env);
  const address = addressOf(owner);
  const interop = process.env.WSL_INTEROP;
  const name = nameFor(process.env);
  const call: Call = { version: BUILD, request, name, ...(interop ? { interop } : {}) };
  for (let attempt = 0, started = false; attempt < 150; attempt++) {
    // Without this line, the first command looks as if it hangs.
    const notice = setTimeout(async () => {
      if (await isFetching(PACKAGED_RUNTIME))
        console.error("Downloading the driver of desktop-axi. This happens once.");
    }, 3_000);
    const answer = await send(address, call).finally(() => clearTimeout(notice));
    if (answer && answer.code !== "outdated") return answer;
    if (!started || answer) {
      started = true;
      spawn(process.execPath, [SELF, "--serve", owner, BUILD], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      }).unref();
    }
    await delay(100);
  }
  throw new CommandError("The background process of desktop-axi did not start.");
}

async function save(file: string, image: Buffer): Promise<string> {
  const target = path.resolve(file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, image);
  return target;
}

async function main(argv: string[]): Promise<void> {
  const { command, args, rest, options } = parseCommand(argv);
  if (options.version) return console.log(VERSION);
  if (options.help || command === "help") return console.log(HELP.trimEnd());
  const file = command === "screenshot" || command === "record" ? args[1] : undefined;
  if (command === "screenshot" && !file?.toLowerCase().endsWith(".png"))
    throw new CommandError(
      "Write it so: desktop-axi screenshot WINDOW FILE.png",
      undefined,
      "usage",
    );
  if (command === "record") {
    if (!file || !options.seconds)
      throw new CommandError(
        "Write it so: desktop-axi record WINDOW FILE.mp4 --seconds 5. In place of a window: screen, or sound with FILE.wav",
        undefined,
        "usage",
      );
    numberOf("--seconds", options.seconds, 5, 300);
    numberOf("--fps", options.fps, 8, 30);
  }
  const answer = await ask({ command, args, rest, options });
  if (!answer.ok) throw new CommandError(answer.text, answer.help, answer.code);
  let { text } = answer;
  const data = { ...answer.data };
  if (answer.image) {
    data.file = await save(file!, Buffer.from(answer.image, "base64"));
    if (data.crop) await cropPicture(String(data.file), data.crop as Crop);
    delete data.crop;
    text = `${file} ${text}`;
  }
  if (command === "record") {
    const folder = String(data.folder);
    const frames = data.frames as { file: string; at: number }[] | undefined;
    const target = path.resolve(file!);
    try {
      if (frames) text = await film(frames, target, data.crop as Crop | undefined);
      else {
        await convertSound(String(data.sound), target);
        text = `${target}: ${options.seconds} s of what the computer plays`;
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
    for (const name of ["folder", "sound", "crop"]) delete data[name];
    if (frames) data.frames = frames.length;
    data.file = target;
  }
  if (!command && !options.json) {
    const next = /^w\d+/m.exec(text)?.[0];
    text += `\n\nNext: desktop-axi ${next ? `snapshot ${next}` : "open PROGRAM"}. For all commands: desktop-axi --help`;
  }
  console.log(options.json ? JSON.stringify(data) : text);
}

const argv = process.argv.slice(2);
if (argv[0] === "--serve") await serve(argv[1] ?? "Agent", argv[2] ?? "");
else
  try {
    await main(argv);
  } catch (error) {
    const { message, help, code } = error as CommandError;
    if (argv.includes("--json"))
      console.log(JSON.stringify({ error: message, code, ...(help ? { help } : {}) }));
    else console.error([`Error: ${message}`, help].filter(Boolean).join("\n"));
    process.exitCode = 1;
  }
