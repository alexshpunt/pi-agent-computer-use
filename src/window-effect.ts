/**
 * Cross-window effect classification for keyboard actions. These are observations sampled around the action, not
 * proof of causality: a window that appears after a shortcut is evidence, not a delivered cause. The classes cover
 * what the available primitives can tell apart; see {@link classifyWindowEffect} for what is deliberately folded.
 */
export type WindowEffect = "new_window" | "window_closed" | "app_exited" | "focus_moved" | "no_observable_change" | "unknown";

/** A foreground window as the native host reports it: owning process, its name, and the window handle. */
export interface ForegroundSample { pid: number; name: string; window?: number }

export interface WindowEffectSample {
  /** Whether a before/after sample was actually taken around the action. */
  sampled: boolean;
  /** The call was cancelled part way, so the outcome is not known. */
  aborted: boolean;
  /** Titles of same-process sibling windows that appeared. */
  appeared: string[];
  /** Titles of same-process sibling windows that closed or became hidden. */
  disappeared: string[];
  /** The target window itself is no longer in the window list. */
  targetClosed: boolean;
  /** Whether the target process still exists; undefined means "could not check", never "exited". */
  processAlive: boolean | undefined;
  foregroundBefore?: ForegroundSample;
  foregroundAfter?: ForegroundSample;
}

/**
 * Classify what a keyboard action did across windows, most specific first. Ordered by confidence:
 *  - `app_exited` beats everything: the process is gone, so every vanished window belongs to it.
 *  - `new_window` beats `window_closed`: a shortcut that opens a second window is the signal agents act on.
 *  - `focus_moved` only when both foreground samples exist and differ; a same-process dialog also shows as new_window.
 *  - `no_observable_change` requires a real sample; `unknown` means the sample is missing, the call was cancelled,
 *    or a window vanished while process liveness could not be verified (so `app_exited` cannot be ruled out).
 *
 * Deliberately not separate classes: `dialog_opened` (a dialog is a same-process window, so it reports as
 * `new_window`) and `window_hidden_to_tray` (a window gone with the process alive is indistinguishable from a
 * closed window with the available primitives, so it reports as `window_closed`).
 */
export function classifyWindowEffect(s: WindowEffectSample): WindowEffect {
  if (!s.sampled || s.aborted) return "unknown";
  if (s.processAlive === false) return "app_exited";
  if (s.appeared.length > 0) return "new_window";
  // A vanished window is only `window_closed` when the process is verified alive; if liveness could not be checked
  // we cannot rule out `app_exited`, so report `unknown` rather than assume the process survived.
  if (s.targetClosed || s.disappeared.length > 0) return s.processAlive === true ? "window_closed" : "unknown";
  const b = s.foregroundBefore, a = s.foregroundAfter;
  if (b && a && (b.pid !== a.pid || b.window !== a.window || b.name !== a.name)) return "focus_moved";
  return "no_observable_change";
}

/** A short, stable label for a foreground sample, for receipts. The handle is compared, not shown. */
export function formatForeground(fg: ForegroundSample | undefined): string | undefined {
  return fg ? `${fg.name} (pid ${fg.pid})` : undefined;
}

/** Plain-language rendering of each effect class for receipts. */
export const WINDOW_EFFECT_TEXT: Record<WindowEffect, string> = {
  new_window: "a new window of the same process appeared",
  window_closed: "a window closed or became hidden",
  app_exited: "the app's process exited",
  focus_moved: "keyboard focus moved to a different window",
  no_observable_change: "no observable cross-window change",
  unknown: "the outcome is unknown (no reliable sample)",
};
