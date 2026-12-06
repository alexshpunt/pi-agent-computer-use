import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { hasPreviewCoverage, inheritPreview, lastImage, markPreview, previewSource } from "../src/desktop-activity-preview.ts";
import type { ComputerResult, Content } from "../src/session.ts";
import { DesktopActivity, type DesktopActivityMessage } from "../src/desktop-activity.ts";
import { HumanStop } from "../src/human-stop.ts";
import { VisualSettings } from "../src/native-visuals.ts";

const background = { kind: "type" as const, location: "desktop" as const, delivery: "unknown" as const };
function fixture(persistent = false, stop?: HumanStop, richStatus = false, cardPreviews = false) {
  const settings = new VisualSettings();
  const activity = new DesktopActivity(settings, () => "Editor agent", stop);
  const send = vi.fn(async (_args: DesktopActivityMessage) => true);
  const connection = { send, persistent, richStatus, cardPreviews };
  activity.attach(connection);
  return { settings, activity, connection, send, messages: () => send.mock.calls.map(([message]) => message) };
}

describe("Persistent card previews", () => {
  const target = { window_id: 4, pid: 40, identity: "target" };
  const makeImage = async (): Promise<Extract<Content, { type: "image" }>> => ({
    type: "image",
    mimeType: "image/png",
    data: (await sharp({ create: { width: 640, height: 360, channels: 3, background: "#369af0" } }).png().toBuffer()).toString("base64"),
  });
  const result = (content: Content[] = []): ComputerResult => ({ content, details: { status: "observed", mode: "safe" } });

  it("uses only the final image and preserves provenance on a derived crop", async () => {
    const source = await makeImage(), later = { ...source }, crop = { ...source };
    markPreview(source, "window");
    expect(lastImage(result([source, { type: "text", text: "note" }, later]))).toBe(later);
    expect(previewSource(later)).toBeUndefined();
    expect(previewSource(inheritPreview(crop, result([source])))).toBe("window");
    expect(JSON.stringify(crop)).not.toContain("window");
  });

  it("excludes incomplete, projected and password-sensitive frames", () => {
    const safe = { elements_complete: true, elements: [{ role: "Edit", is_password: false }, { role: "Text" }] };
    expect(hasPreviewCoverage(safe, false)).toBe(true);
    expect(hasPreviewCoverage(safe, true)).toBe(false);
    expect(hasPreviewCoverage({ ...safe, elements_complete: false }, false)).toBe(false);
    expect(hasPreviewCoverage({ ...safe, truncated: true }, false)).toBe(false);
    expect(hasPreviewCoverage({ ...safe, elements: [{ role: "Edit" }] }, false)).toBe(false);
    expect(hasPreviewCoverage({ ...safe, elements: [{ role: "Text", is_password: true }] }, false)).toBe(false);
  });

  it("sends a bounded JPEG off the action path, retains it on text-only results and clears it on a later unqualified image", async () => {
    const { activity, messages, settings } = fixture(true, undefined, true, true);
    const image = await makeImage();
    const shown = result([image]);
    const previewMessages = () => messages().filter(message => message.operation === "preview_update");
    try {
      expect(await activity.run(background, undefined, async () => shown, undefined, { preview: () => ({ image, target }) })).toBe(shown);
      expect(previewMessages()).toHaveLength(0);
      await vi.waitFor(() => expect(previewMessages()).toHaveLength(1));
      const preview = previewMessages()[0]!.preview!;
      expect(preview.target).toEqual(target);
      expect(preview.data.length).toBeLessThanOrEqual(48 * 1024);
      expect(await sharp(Buffer.from(preview.data, "base64")).metadata()).toMatchObject({ format: "jpeg", width: 320, height: 180 });
      await activity.run(background, undefined, async () => result());
      expect(previewMessages()).toHaveLength(1);
      await activity.run(background, undefined, async () => shown, undefined, { preview: () => null });
      expect(previewMessages().at(-1)?.preview).toBeUndefined();
      settings.update({ previews: false });
      expect(previewMessages()).toHaveLength(3);
      expect(previewMessages().at(-1)?.preview).toBeUndefined();
    } finally { activity.dispose(); }
  });

  it("cannot republish queued pixels after revocation or from an old driver connection", async () => {
    const { activity, messages, settings, connection } = fixture(true, undefined, true, true);
    const image = await makeImage();
    const accept = () => activity.run(background, undefined, async () => result([image]), undefined, { preview: () => ({ image, target }) });
    try {
      await accept();
      settings.clear();
      expect(messages().at(-1)?.operation).toBe("clear_status");
      await new Promise(resolve => setImmediate(resolve));
      expect(messages().some(message => message.operation === "preview_update")).toBe(false);
      await accept();
      activity.detach(connection);
      activity.attach(connection);
      await new Promise(resolve => setImmediate(resolve));
      expect(messages().some(message => message.operation === "preview_update")).toBe(false);
    } finally { activity.dispose(); }
  });
});

describe("Windows desktop activity", () => {
  it("requires an explicit begin, forwards the three settings independently and never forwards typed results", async () => {
    const { settings, activity, connection, messages } = fixture();
    const result = { details: { status: "delivered" }, content: [{ type: "text", text: "SENSITIVE" }] };
    expect(await activity.run(background, undefined, async () => result)).toBe(result);
    expect(messages()).toEqual([]);
    expect(await activity.begin("Update the form")).toBe("begun");
    expect(messages()).toEqual([
      { operation: "configure", label: expect.stringContaining("Editor agent"), panel: false, outline: false, point: false },
      { operation: "begin", intent: "Update the form" },
    ]);
    settings.update({ activity_panel: true, activity_cursors: true });
    const privateAction = { ...background, typed_text: "SENSITIVE" };
    await activity.run(privateAction, undefined, async () => {
      expect(activity.id(connection)).toBe(1);
      return result;
    });
    expect(await activity.end("completed")).toBe("ended");
    expect(messages().slice(2)).toEqual([
      { operation: "configure", label: expect.stringContaining("Editor agent"), panel: true, outline: false, point: true },
      { operation: "action_start", id: 1, ...background },
      { operation: "action_end", id: 1, outcome: "completed" },
      { operation: "end", outcome: "completed" },
    ]);
    activity.dispose();
  });

  it("correlates parallel calls only with the owning native connection and never with browser or guest work", async () => {
    const { activity, connection, messages } = fixture();
    await activity.begin("Compare views");
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const work = (kind: "desktop" | "browser" | "separate_desktop", check: (id: number | undefined) => void, wait?: Promise<void>) =>
      activity.run({ ...background, location: kind }, undefined, async () => {
        check(activity.id(connection));
        expect(activity.id({ send: connection.send })).toBeUndefined();
        await wait;
        check(activity.id(connection));
        return undefined;
      });
    const first = work("desktop", id => expect(id).toBe(1), hold);
    await work("desktop", id => expect(id).toBe(2));
    await work("browser", id => expect(id).toBeUndefined());
    await work("separate_desktop", id => expect(id).toBeUndefined());
    release();
    await first;
    expect(messages().flatMap(message => message.operation === "action_end" ? [message.id] : [])).toEqual([2, 3, 4, 1]);
    activity.dispose();
  });

  it("ends an aborted action's session and does not reopen activity on a replacement connection", async () => {
    const { activity, connection, send, messages } = fixture();
    await activity.begin("Check the form");
    const controller = new AbortController();
    await activity.run(background, controller.signal, async () => { controller.abort(); return undefined; });
    expect(messages().slice(-2)).toEqual([
      { operation: "action_end", id: 1, outcome: "interrupted" },
      { operation: "end", outcome: "interrupted" },
    ]);
    await activity.begin("Check the preview");
    activity.detach(connection);
    const replacement = { send };
    activity.attach(replacement);
    send.mockClear();
    await activity.run(background, undefined, async () => { expect(activity.id(replacement)).toBeUndefined(); return undefined; });
    expect(messages()).toEqual([]);
    expect(await activity.end("completed")).toBe("inactive");
    activity.dispose();
  });

  it("turns a cue off without ending the session or turning off another cue", async () => {
    const { settings, activity, messages } = fixture();
    settings.update({ activity_panel: true, activity_outlines: true, activity_cursors: true });
    await activity.begin("Review layout");
    settings.update({ activity_outlines: false });
    expect(messages().at(-1)).toMatchObject({ operation: "configure", panel: true, outline: false, point: true });
    expect(activity.active).toBe(true);
    activity.dispose();
  });

  it("hides the persistent cursor with the off preset and restores the cursor preference afterwards", async () => {
    const { settings, activity, messages } = fixture(true);
    settings.update({ preset: "off", activity_panel: true });
    try {
      await activity.begin("Review layout");
      expect(messages()[0]).toMatchObject({ operation: "configure", panel: true, point: false });
      settings.update({ preset: "subtle" });
      expect(messages().at(-1)).toMatchObject({ operation: "configure", panel: true, point: true });
      settings.update({ activity_cursors: false });
      expect(messages().at(-1)).toMatchObject({ operation: "configure", panel: true, point: false });
      expect(activity.active).toBe(true);
    } finally { activity.dispose(); }
  });

  it("retires the cursor on human stop and blocks implicit activity until resume", async () => {
    const stop = new HumanStop();
    const { activity, messages, connection } = fixture(true, stop);
    const run = vi.fn(async () => {
      expect(activity.id(connection)).toBeUndefined();
      return { details: { status: "refused" } };
    });
    try {
      await activity.begin("Read the fixture");
      stop.stop();
      expect(await activity.end("interrupted")).toBe("ended");
      const count = messages().length;
      expect((await activity.run(background, undefined, run)).details.status).toBe("refused");
      expect(run).toHaveBeenCalledOnce();
      expect(messages()).toHaveLength(count);
      stop.resume();
      await activity.run(background, undefined, async () => {
        expect(activity.id(connection)).toBeDefined();
        return { details: { status: "delivered" } };
      });
      expect(messages().slice(count)).toContainEqual({ operation: "begin", generation: 2, intent: "Working on the desktop" });
    } finally { activity.dispose(); }
  });

  it("does not correlate or cancel a new session from a previous session's running action", async () => {
    const { activity, connection } = fixture();
    const controller = new AbortController();
    await activity.begin("Check the first page");
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void;
    const running = new Promise<void>(resolve => { entered = resolve; });
    const old = activity.run(background, controller.signal, async () => {
      expect(activity.id(connection)).toBe(1);
      entered();
      await held;
      expect(activity.id(connection)).toBeUndefined();
      return undefined;
    });
    await running;
    await activity.end("completed");
    expect(await activity.begin("Check the second page")).toBe("begun");
    controller.abort();
    release();
    await old;
    expect(activity.active).toBe(true);
    activity.dispose();
  });

  it("does not start or refresh a persistent session for guest, page, or cached work", async () => {
    const { activity, messages, connection } = fixture(true);
    for (const location of ["browser", "separate_desktop", "desktop"] as const) {
      await activity.run({ ...background, location }, undefined, async () => {
        expect(activity.id(connection)).toBeUndefined();
        return undefined;
      }, undefined, { eligible: location !== "desktop" });
    }
    expect(messages()).toEqual([]);
    await activity.run(background, undefined, async () => ({ details: { status: "delivered" } }));
    const count = messages().length;
    await activity.run({ ...background, location: "browser" }, undefined, async () => undefined);
    expect(messages()).toHaveLength(count);
    activity.dispose();
  });

  it("drops late results across explicit end and publishes only delivery-confirmed pointer outcomes", async () => {
    const { activity, messages } = fixture(true);
    const click = { ...background, kind: "click" as const };
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let enter!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const old = activity.run(click, undefined, async () => {
      enter();
      await held;
      return { details: { status: "delivered" } };
    });
    await entered;
    expect(await activity.begin("Inspect the form")).toBe("active");
    expect(messages().at(-1)).toMatchObject({ operation: "status_update", generation: 1, sequence: 2, intent: "Inspect the form" });
    await activity.end("completed");
    for (const status of ["unknown", "refused", "observed", "delivered"])
      await activity.run(click, undefined, async () => ({ details: { status } }));
    release();
    await old;
    expect(messages().filter(message => message.operation === "begin").map(message => message.generation)).toEqual([1, 2]);
    expect(messages().filter(message => message.operation === "action_end").map(message => [message.id, message.outcome]))
      .toEqual([[2, "unknown"], [3, "refused"], [4, "unknown"], [5, "completed"]]);
    activity.dispose();
  });

  it("keeps final receipts distinct from verification and projects only approved metadata", async () => {
    const { activity, messages } = fixture(true, undefined, true);
    const target = { window_id: 91, pid: 42, identity: "PiComputerUse.0123456789abcdef0123456789abcdef:42:1" };
    const caption = () => ({ target, title: "Scratch", app: "Editor" });
    try {
      await activity.run(background, undefined, async () => ({
        details: { status: "delivered", verification: { verdict: "satisfied" }, raw: "INTERNAL_INPUT" },
      }), undefined, { caption });
      await activity.run({ ...background, kind: "wait" }, undefined, async () => ({
        details: { status: "observed", verification: { verdict: "satisfied" } },
      }));
      await activity.run({ ...background, kind: "wait" }, undefined, async () => ({
        details: { status: "observed", verification: { verdict: "unknown" } },
      }));
      for (const status of ["refused", "unknown", "listed", "observed"]) {
        await activity.run({ ...background, kind: "read" }, undefined, async () => ({ details: { status } }));
      }
      const updates = messages().filter(message => message.operation === "status_update");
      expect(updates.flatMap(message => message.last_action ? [message.last_action.receipt] : []))
        .toEqual(["delivered", "verified", "unknown", "refused", "unknown", "listed", "observed"]);
      expect(updates[1]).toMatchObject({ window_caption: caption(), last_action: { kind: "type", receipt: "delivered" } });
      expect(updates[1]).not.toHaveProperty("window");
      expect(JSON.stringify(messages())).not.toContain("INTERNAL_INPUT");
    } finally { activity.dispose(); }
  });

  it("does not restore cleared metadata or replace a newer result with an older one", async () => {
    const { activity, settings, messages } = fixture(true, undefined, true);
    try {
      await activity.begin("Inspect");
      const hold = () => {
        let release!: () => void, entered!: () => void;
        const running = new Promise<void>(resolve => { entered = resolve; });
        const pending = new Promise<void>(resolve => { release = resolve; });
        const action = activity.run(background, undefined, async () => {
          entered(); await pending;
          return { details: { status: "delivered" } };
        });
        return { running, async finish() { release(); await action; } };
      };
      const older = hold(); await older.running;
      await activity.run(background, undefined, async () => ({ details: { status: "refused" } }));
      await older.finish();
      const revoked = hold(); await revoked.running;
      settings.clear();
      await revoked.finish();
      expect(messages().flatMap(message => message.operation === "status_update" && message.last_action ? [message.sequence] : []))
        .toEqual([2]);
      expect(messages()).toContainEqual({ operation: "clear_status", generation: 1, sequence: 3 });
    } finally { activity.dispose(); }
  });

  it("keeps native input usable when start telemetry fails or times out", async () => {
    const { activity, connection, send } = fixture();
    await activity.begin("Read the form");
    const action = vi.fn(async () => { expect(activity.id(connection)).toBeUndefined(); return undefined; });
    send.mockRejectedValueOnce(new Error("side channel failure"));
    await activity.run(background, undefined, action);
    send.mockImplementationOnce(() => new Promise(() => {}));
    await activity.run(background, undefined, action);
    expect(action).toHaveBeenCalledTimes(2);
    activity.dispose();
  });
});
