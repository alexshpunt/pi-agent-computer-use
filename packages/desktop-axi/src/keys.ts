import { CommandError } from "./errors.ts";

const MODIFIERS: Record<string, string> = {
  control: "ctrl",
  ctrl: "ctrl",
  alt: "alt",
  option: "alt",
  shift: "shift",
  meta: "win",
  win: "win",
  windows: "win",
  super: "win",
  cmd: "win",
};

const KEYS: Record<string, string> = {
  enter: "return",
  esc: "escape",
  arrowup: "up",
  arrowdown: "down",
  arrowleft: "left",
  arrowright: "right",
  del: "delete",
  spacebar: "space",
  " ": "space",
  pgup: "pageup",
  pgdn: "pagedown",
};

/** Reads keys such as `Enter`, `a`, `Control+s` or `Control++`. */
export function chordOf(text: string): { modifiers: string[]; key: string; name: string } {
  const parts = text === "+" ? ["+"] : text.replace(/\+\+$/, "+plus").split("+");
  const last = parts.pop()!;
  const modifiers = parts.map((part) => {
    const modifier = MODIFIERS[part.trim().toLowerCase()];
    if (!modifier)
      throw new CommandError(
        `${JSON.stringify(part)} is not a key that you can hold.`,
        "Such as Control+Shift+s",
      );
    return modifier;
  });
  const lower = last.trim().toLowerCase() || " ";
  const held = MODIFIERS[lower];
  if (held && !modifiers.length) return { modifiers: [], key: held, name: text };
  const key = lower === "plus" ? "+" : (KEYS[lower] ?? lower);
  return { modifiers, key, name: text };
}
