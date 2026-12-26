import type { InputStep } from "./complete-input.ts";
import type { DesktopWindow } from "./desktop-activity.ts";
import type { ScreenRect } from "./highlight-geometry.ts";
import type { UiCondition, Verdict } from "./ui-conditions.ts";
import type { WebAction } from "./web-browser.ts";
import type { PageMark } from "./web-geometry.ts";

/** One visible step on the desktop. The driver keeps it in memory only and draws it. */
export interface DesktopMark {
  kind: "act" | "look" | "wait";
  /** At most 200 characters and no typed secret. The driver adds the agent and window names. */
  label: string;
  window?: DesktopWindow;
  window_name?: string;
  /** Bounds of the observed window that `rect` and `point` come from. */
  window_rect?: ScreenRect;
  rect?: ScreenRect;
  point?: { x: number; y: number };
  /** Bounds of the display that is read. */
  display?: ScreenRect;
  ripple?: boolean;
  /** `rect` and `point` are physical pixels from the top-left of the browser's page area. */
  viewport?: boolean;
}
export type MarkResult = "done" | "seen" | "verified" | "not_met" | "refused" | "unknown" | "stopped";

/** The element a step concerns, as far as the observation knows it. */
export interface MarkElement { name?: string | null; uia_name?: string; role?: string | null; password?: boolean; enabled?: boolean | null }

const LIMIT = 200;
const clip = (text: string, limit: number) => {
  const shown = [...text.replace(/\p{Cc}+/gu, " ").trim()];
  return shown.length > limit ? `${shown.slice(0, limit - 1).join("")}…` : shown.join("");
};
const quoted = (text: string | null | undefined) => {
  const shown = clip(text ?? "", 60);
  return shown ? ` "${shown}"` : "";
};
export const markLabel = (label: string) => clip(label, LIMIT);
export const elementName = (element: MarkElement | undefined) => element?.name || element?.uia_name || undefined;

const KEY_NAMES: Record<string, string> = { control: "Ctrl", escape: "Esc", return: "Enter", meta: "Win", pageup: "Page Up", pagedown: "Page Down" };
const keyName = (key: string) => KEY_NAMES[key.toLowerCase()] ?? (key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1).toLowerCase());
const chordName = (chord: string) => chord.split("+").map(keyName).join("+");

export const clickName = (button: string | undefined, count: number | undefined, action = "click") =>
  action === "double_click" || (count ?? 1) > 1 ? "Double-click" : action === "right_click" || button === "right" ? "Right-click" : "Click";
export const clickLabel = (click: string, name: string | undefined) => markLabel(click + quoted(name));
export const typeLabel = (text: string | undefined, password: boolean, shown: boolean) =>
  markLabel(password ? "Types a password" : shown && text ? `Type${quoted(text)}` : "Types text");
export const selectLabel = (name: string | undefined) => markLabel(`Select${quoted(name)}`);
export const scrollLabel = (direction: string | undefined) => markLabel(direction ? `Scroll ${direction}` : "Scroll");
export const keyLabel = (chord: string | undefined) => markLabel(chord ? `Press ${chordName(chord)}` : "Press a key");

const scrollDirection = (step: InputStep) => step.direction ??
  (step.delta_y ? step.delta_y > 0 ? "down" : "up" : step.delta_x ? step.delta_x > 0 ? "right" : "left" : undefined);
const CHOICES = /combo|list|check|radio|select|menu item|tab item|option/i;

/** The label of one native input step. `detail` is the key or chord that may be shown, if any. */
export function inputLabel(step: InputStep, element: MarkElement | undefined, detail: string | undefined, typedShown: boolean): string {
  const name = elementName(element), password = !!element?.password;
  switch (step.action) {
    case "click": case "right_click": case "double_click": case "invoke":
      return clickLabel(clickName(step.button, step.count, step.action), name);
    case "type_text": return typeLabel(step.text, password, typedShown);
    case "set_value": return !password && CHOICES.test(element?.role ?? "") ? selectLabel(step.text) : typeLabel(step.text, password, typedShown);
    case "select": return selectLabel(name);
    case "menu": return selectLabel(step.path?.join(" > "));
    case "scroll": return scrollLabel(scrollDirection(step));
    case "select_all": return keyLabel("ctrl+a");
    case "key": case "hotkey": return keyLabel(password ? undefined : detail);
    case "hold": return markLabel(detail && !password ? `Hold ${chordName(detail.split(" + ")[0])}` : "Holds keys");
    case "timeline": return "Plays timed input";
    case "drag": return "Drag";
    default: return clip(`Move${quoted(name)}`, LIMIT);
  }
}

const REFUSALS: Record<string, string> = {
  background_occluded: "covered by another window", window_claimed: "another agent holds the window",
  stale_element_token: "the element is gone", background_unavailable: "needs the foreground", human_stop: "stopped by you",
};
/** What the mark says after a step that did not succeed; `undefined` keeps its label. */
export function failedLabel(label: string, result: MarkResult, element: MarkElement | undefined, code: unknown): string | undefined {
  if (result === "unknown") return markLabel(`${label}: result unknown`);
  if (result !== "refused" && result !== "stopped") return undefined;
  const name = elementName(element);
  if (element?.enabled === false) return markLabel(`Refused:${quoted(name) || " the element"} is disabled`);
  const reason = result === "stopped" ? REFUSALS.human_stop
    : typeof code === "string" && code ? REFUSALS[code] ?? code.replaceAll("_", " ") : undefined;
  return markLabel(reason ? `Refused: ${reason}` : `Refused: ${label}`);
}

/** The label of one browser page action; `undefined` for a wait, which draws no step. */
export function pageLabel(action: WebAction, pageImage: boolean, shown: PageMark | undefined, detail: string | undefined, typedShown: boolean): string | undefined {
  const name = shown?.name ?? targetName(action.target), password = !!shown?.password;
  if (pageImage) return clickLabel("Click", undefined);
  switch (action.action) {
    case "click": return clickLabel(clickName(action.button, action.click_count), name);
    case "hover": return markLabel(`Hover${quoted(name)}`);
    case "fill": case "type": return typeLabel(action.text, password, typedShown && !!shown);
    // Without knowing where the focus is, the key may go into a password field.
    case "press": return keyLabel(!shown || password ? undefined : detail);
    case "check": return selectLabel(name);
    case "uncheck": return markLabel(`Clear${quoted(name)}`);
    case "select": return selectLabel(password ? undefined : action.values?.join(", "));
    case "focus": return markLabel(`Focus${quoted(name)}`);
    case "scroll": return scrollLabel(action.delta_y ? action.delta_y > 0 ? "down" : "up" : action.delta_x ? action.delta_x > 0 ? "right" : "left" : undefined);
    case "upload": return "Upload files";
    case "navigate": return markLabel(`Open ${action.url ?? "a page"}`);
    case "wait": case "wait_load": case "wait_download": case "cancel_download": return;
    default: return markLabel(action.action[0].toUpperCase() + action.action.slice(1).replaceAll("_", " "));
  }
}

export const readsLabel = (app: string | undefined) => markLabel(`Reads ${clip(app ?? "", 60) || "window"}`);
export const readsDisplayLabel = (display: string | number) => markLabel(`Reads display ${display}`);
export const looksLabel = (name: string | undefined) => markLabel(`Looks at${quoted(name) || " an element"}`);

/** The public name of a wait target: a locator string, or the name, text or label of a JSON target. */
export function targetName(target: unknown): string | undefined {
  if (typeof target === "string") {
    // A `name:` option wins over the first argument, which in `getByRole('button', { name: 'Save' })` is the role.
    const quotedValue = (pattern: RegExp) => pattern.exec(target)?.slice(1).find(Boolean);
    return quotedValue(/\bname(?::\s*|=)(?:"([^"]+)"|'([^']+)')/)
      ?? quotedValue(/(?:getBy\w+\(\s*|text=|label=|^)(?:"([^"]+)"|'([^']+)')/) ?? target;
  }
  if (!target || typeof target !== "object") return undefined;
  const fields = target as Record<string, unknown>;
  for (const key of ["name", "text", "label", "role", "testid"]) if (typeof fields[key] === "string") return fields[key] as string;
  return undefined;
}
function conditionText(condition: UiCondition): string {
  if (condition.title !== undefined) return `title${quoted(condition.title)}`;
  if (condition.url_contains !== undefined) return `address contains${quoted(condition.url_contains)}`;
  const name = targetName(condition.target), subject = quoted(name).trim() || "the element";
  if (condition.is) return `${subject} is ${condition.is === "exists" ? "there" : condition.is === "absent" ? "gone" : condition.is}`;
  if (condition.value !== undefined) return `${subject} is${quoted(condition.value)}`;
  if (condition.contains !== undefined) return `${subject} contains${quoted(condition.contains)}`;
  if (condition.count !== undefined) return `${condition.count} of ${subject}`;
  return `${subject} matches`;
}
export const waitsLabel = (conditions: UiCondition[]) => markLabel(
  `Waits: ${conditions.length ? conditionText(conditions[0]) : "a condition"}${conditions.length > 1 ? ` and ${conditions.length - 1} more` : ""}`);
export const verdictLabel = (label: string, verdict: Verdict) =>
  markLabel(label.replace(/^Waits:/, verdict === "satisfied" ? "Verified:" : verdict === "unsatisfied" ? "Not met:" : "Result unknown:"));
