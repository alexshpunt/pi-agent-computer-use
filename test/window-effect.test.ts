import { describe, expect, it } from "vitest";
import { classifyWindowEffect, formatForeground, WINDOW_EFFECT_TEXT, type WindowEffect, type WindowEffectSample } from "../src/window-effect.ts";

/** A baseline sample where nothing changed and both foregrounds agree. */
const base = (over: Partial<WindowEffectSample> = {}): WindowEffectSample => ({
  sampled: true, aborted: false, appeared: [], disappeared: [], targetClosed: false, processAlive: true,
  foregroundBefore: { pid: 1, name: "app", window: 10 }, foregroundAfter: { pid: 1, name: "app", window: 10 },
  ...over,
});

describe("classifyWindowEffect", () => {
  it("is unknown when there was no sample or the call was cancelled", () => {
    expect(classifyWindowEffect(base({ sampled: false }))).toBe("unknown");
    expect(classifyWindowEffect(base({ aborted: true }))).toBe("unknown");
  });

  it("reports app_exited when the process is gone, ahead of any vanished windows", () => {
    expect(classifyWindowEffect(base({ processAlive: false, disappeared: ["Doc"], targetClosed: true }))).toBe("app_exited");
  });

  it("treats an unchecked process as alive, not exited", () => {
    expect(classifyWindowEffect(base({ processAlive: undefined }))).toBe("no_observable_change");
  });

  it("reports unknown when a window vanished but process liveness could not be verified", () => {
    expect(classifyWindowEffect(base({ processAlive: undefined, targetClosed: true }))).toBe("unknown");
    expect(classifyWindowEffect(base({ processAlive: undefined, disappeared: ["Palette"] }))).toBe("unknown");
  });

  it("reports new_window when a same-process window appeared", () => {
    expect(classifyWindowEffect(base({ appeared: ["Result"] }))).toBe("new_window");
  });

  it("reports new_window ahead of a closed window", () => {
    expect(classifyWindowEffect(base({ appeared: ["Result"], disappeared: ["Old"], targetClosed: true }))).toBe("new_window");
  });

  it("reports window_closed when the target window vanished but the app lives", () => {
    expect(classifyWindowEffect(base({ targetClosed: true }))).toBe("window_closed");
  });

  it("reports window_closed when only a sibling window vanished", () => {
    expect(classifyWindowEffect(base({ disappeared: ["Palette"] }))).toBe("window_closed");
  });

  it("reports focus_moved when foreground changes to another window with no window-set change", () => {
    expect(classifyWindowEffect(base({ foregroundAfter: { pid: 1, name: "app", window: 11 } }))).toBe("focus_moved");
    expect(classifyWindowEffect(base({ foregroundAfter: { pid: 2, name: "other", window: 20 } }))).toBe("focus_moved");
  });

  it("reports no_observable_change when a real sample shows nothing", () => {
    expect(classifyWindowEffect(base())).toBe("no_observable_change");
  });

  it("does not claim focus_moved when a foreground sample is missing", () => {
    expect(classifyWindowEffect(base({ foregroundAfter: undefined }))).toBe("no_observable_change");
    expect(classifyWindowEffect(base({ foregroundBefore: undefined }))).toBe("no_observable_change");
  });

  it("has plain-language text for every class", () => {
    const classes: WindowEffect[] = ["new_window", "window_closed", "app_exited", "focus_moved", "no_observable_change", "unknown"];
    for (const c of classes) expect(WINDOW_EFFECT_TEXT[c]).toBeTruthy();
  });
});

describe("formatForeground", () => {
  it("labels a sample by name and pid, hiding the handle", () => {
    expect(formatForeground({ pid: 7, name: "notepad", window: 999 })).toBe("notepad (pid 7)");
    expect(formatForeground(undefined)).toBeUndefined();
  });
});
