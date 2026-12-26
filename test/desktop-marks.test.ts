import { describe, expect, test, vi } from "vitest";
import { DesktopActivity, type DesktopActivityMessage } from "../src/desktop-activity.ts";
import { inputLabel, pageLabel, targetName } from "../src/desktop-marks.ts";
import { VisualSettings } from "../src/native-visuals.ts";
import { inView, physicalBox } from "../src/web-geometry.ts";

test("a password field never shows its text or keys", () => {
  const password = { name: "Password", password: true };
  expect(inputLabel({ action: "type_text", text: "hunter2" }, password, undefined, true)).not.toContain("hunter2");
  expect(inputLabel({ action: "set_value", text: "hunter2", element_token: "t" }, password, undefined, true)).not.toContain("hunter2");
  expect(inputLabel({ action: "key", key: "h" }, password, "h", true)).toBe("Press a key");
  expect(pageLabel({ action: "fill", target: { css: "#p" }, text: "hunter2" }, false, { password: true }, undefined, true)).not.toContain("hunter2");
  expect(pageLabel({ action: "press", key: "Enter" }, false, { password: true }, "Enter", true)).toBe("Press a key");
  // Without knowing the element, a browser page's typed text and keys are not shown.
  expect(pageLabel({ action: "press", key: "Enter" }, false, undefined, "Enter", true)).toBe("Press a key");
  expect(pageLabel({ action: "type", target: { css: "#p" }, text: "hunter2" }, false, undefined, undefined, true)).not.toContain("hunter2");
});

test("a wait on a locator finds its element by name, not by the role", () => {
  expect(targetName("getByRole('button', { name: 'Save' })")).toBe("Save");
  expect(targetName('role=button[name="Delete"]')).toBe("Delete");
  expect(targetName("getByText('Refreshed')")).toBe("Refreshed");
});

test("page positions follow display scale, browser zoom and pinch zoom", () => {
  const box = { x: 100, y: 50, width: 80, height: 20 };
  expect(physicalBox(box, { dpr: 1, zoom: 1, left: 0, top: 0 })).toEqual(box);
  // Windows 150% with Ctrl + zoom at 125%: the device pixel ratio holds both.
  expect(physicalBox(box, { dpr: 1.875, zoom: 1, left: 0, top: 0 })).toEqual({ x: 188, y: 94, width: 150, height: 38 });
  expect(physicalBox(box, { dpr: 1, zoom: 2, left: 40, top: 10 })).toEqual({ x: 120, y: 80, width: 160, height: 40 });
});

test("an element the action scrolls first has no certain position", () => {
  const view = { width: 800, height: 600 };
  expect(inView({ x: 0, y: 580, width: 100, height: 20.4 }, view)).toBe(true);
  expect(inView({ x: 0, y: 590, width: 100, height: 30 }, view)).toBe(false);
  expect(inView({ x: 0, y: -40, width: 100, height: 30 }, view)).toBe(false);
});

describe("marks on the desktop", () => {
  test("input does not wait for a mark whose drawing hangs", async () => {
    const messages: DesktopActivityMessage[] = [];
    const activity = new DesktopActivity(new VisualSettings(), () => "agent");
    activity.attach({ persistent: true, marks: true, send: message => {
      messages.push(message);
      return message.operation.startsWith("mark") ? new Promise<boolean>(() => {}) : Promise.resolve(true);
    } });
    const input = vi.fn(async () => ({ details: { status: "delivered" } }));
    const started = performance.now();
    await activity.run({ kind: "click", location: "desktop", delivery: "unknown" }, undefined, async () => {
      const mark = activity.mark({ kind: "act", label: "Click" });
      const result = await input();
      mark?.end("done");
      return result;
    });
    expect(performance.now() - started).toBeLessThan(90);
    expect(input).toHaveBeenCalledOnce();
    expect(messages.map(message => message.operation)).toEqual(expect.arrayContaining(["mark_start", "mark_end"]));
  });
});
