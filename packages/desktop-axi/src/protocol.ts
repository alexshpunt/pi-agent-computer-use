import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import type { Request } from "./commands.ts";

/** One line of JSON to the background process. */
export interface Call {
  version: string;
  request: Request;
  /** What people see on the desktop. */
  name: string;
  interop?: string;
}

/** One line of JSON back. */
export interface Answer {
  ok: boolean;
  text: string;
  data?: Record<string, unknown>;
  image?: string;
  code?: string;
  help?: string;
}

/** Agents are told apart by the session that their program puts into the environment. */
export function ownerOf(env: NodeJS.ProcessEnv): string {
  const id =
    env.DESKTOP_AXI_SESSION ??
    env.HC_TERMINAL_ID ??
    env.CLAUDE_CODE_SESSION_ID ??
    env.CODEX_THREAD_ID ??
    env.TMUX_PANE ??
    env.WT_SESSION;
  return id ? `Agent ${id.replace(/[^\w.-]/g, "").slice(0, 20)}` : "Agent";
}

/** The driver refuses a longer name, and one with characters that it cannot draw. */
const NAME_LENGTH = 48;
const NOT_DRAWN = /[\p{Cc}\u202a-\u202e\u2066-\u2069\s]+/gu;

/** People know an agent by the title of its chat. The number stays complete, because titles can be the same. */
export function nameFor(env: NodeJS.ProcessEnv): string {
  const clean = (text = "") => text.replace(NOT_DRAWN, " ").trim();
  const title = [...clean(env.DESKTOP_AXI_TITLE)];
  const number = clean(env.DESKTOP_AXI_NUMBER).slice(0, 20);
  if (!title.length) return number ? `Agent ${number}` : ownerOf(env);
  const end = number && ` · ${number}`;
  const room = NAME_LENGTH - end.length;
  const short =
    title.length > room
      ? `${title
          .slice(0, room - 1)
          .join("")
          .trimEnd()}…`
      : title.join("");
  return short + end;
}

function folder(): string {
  const base =
    process.env.XDG_RUNTIME_DIR ?? path.join(tmpdir(), `desktop-axi-${userInfo().username}`);
  const own = path.join(base, "desktop-axi");
  mkdirSync(own, { recursive: true, mode: 0o700 });
  return own;
}

const idOf = (owner: string) => createHash("sha256").update(owner).digest("hex").slice(0, 12);

export function addressOf(owner: string): string {
  return process.platform === "win32"
    ? `\\\\.\\pipe\\desktop-axi-${userInfo().username}-${idOf(owner)}`
    : path.join(folder(), `${idOf(owner)}.sock`);
}

export const memoryFile = (owner: string) => path.join(folder(), `${idOf(owner)}.json`);
