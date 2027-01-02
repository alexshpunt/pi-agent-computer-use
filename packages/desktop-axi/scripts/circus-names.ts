// Circus runs this program as a command of `circus`. With `CIRCUS_NAMES=1`, the build puts the names of these commands into the
// texts of the program, so that an agent can copy each command that it reads.
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const NAMES = {
  "agent-browser": "circus browser",
  "desktop-axi": "circus desktop",
  "gh-axi": "circus github",
  "linear-axi": "circus linear",
};
const DIST = fileURLToPath(new URL("../dist/", import.meta.url));

/** Changes a name in a text. A name in a path, or a text that is only the name, belongs to the code. */
export function withCircusNames(code: string): string {
  const before = String.raw`(?<=\\[nt]|(?<![\w/@.-]))`;
  const isAlone = String.raw`(?<=["'])`;
  for (const [name, command] of Object.entries(NAMES)) {
    const text = new RegExp(`${before}(?!${isAlone}${name}["'])${name}(?![\\w/-]|\\.\\w)`, "gu");
    code = code.replaceAll(text, command);
    // The start page of a program tells how to run it. Here this is not the path of its file.
    code = code.replaceAll(new RegExp(`\\bbin: [^\\n]*?"${name}"\\)?`, "gu"), `bin: "${command}"`);
  }
  return code;
}

if (process.env.CIRCUS_NAMES === "1") {
  const files = await readdir(DIST, { recursive: true });
  for (const file of files.filter((file) => file.endsWith(".js"))) {
    const target = path.join(DIST, file);
    await writeFile(target, withCircusNames(await readFile(target, "utf8")));
  }
}
