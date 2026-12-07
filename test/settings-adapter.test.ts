import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
// @ts-expect-error The adapter is plain JavaScript that the settings host runs.
import { adapter } from "../src/settings-adapter.mjs";
// @ts-expect-error A plain JavaScript copy of the settings host's store.
import { JsonStore, SettingsError } from "./fixtures/host-json-store.mjs";
import { CuaImageSettings } from "../src/cua-image-settings.ts";
import { VisualSettings } from "../src/native-visuals.ts";
import { registerComputerMode } from "../src/mode.ts";
import { registerVisualPreferences } from "../src/visual-preferences.ts";
import { PreferencesController } from "../src/preferences-controller.ts";
import { readEscapeStop } from "../src/computer-settings.ts";
import { desktopActivitySettings } from "../src/desktop-activity-settings.ts";
import { readScopedPreferences, writeScopedPreference, type PreferenceKey } from "../src/scoped-preferences.ts";

vi.setConfig({ testTimeout: 30_000 });

const packageJson = JSON.parse(await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8"));

type Row = { id: string; type: string; default: unknown; scopes: string[]; reload: string; choices?: Array<{ value: string }>; min?: number; max?: number; step?: number; integer?: boolean };
type Section = { id: string; title: string; advanced?: boolean; rows: Row[] };

let root: string;
let agentDir: string;
let project: string;
const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
const globalFile = () => path.join(agentDir, "computer-use-settings.json");
const projectFile = () => path.join(project, ".pi", "computer-use-settings.json");
const legacyFile = () => path.join(project, ".pi", "computer-use.json");

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "cua-adapter-"));
  agentDir = path.join(root, "agent");
  project = path.join(root, "project");
  await mkdir(agentDir, { recursive: true });
  await mkdir(path.join(project, ".pi"), { recursive: true });
  process.env.PI_CODING_AGENT_DIR = agentDir;
});
afterEach(async () => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  await rm(root, { recursive: true, force: true });
});

const ctx = (extra: Record<string, unknown> = {}) => ({ agentDir, projectRoot: project, projectTrusted: true, home: root, JsonStore, SettingsError, ...extra });
const schema = adapter.schema(ctx());
const sections: Section[] = schema.sections;
const rows: Row[] = sections.flatMap(section => section.rows);
const row = (id: string) => rows.find(entry => entry.id === id)!;
const read = (scope: "global" | "project" = "global", extra: Record<string, unknown> = {}) => adapter.read(ctx(extra), scope);
const set = async (scope: "global" | "project", rowId: string, value: unknown, extra: Record<string, unknown> = {}) =>
  adapter.set(ctx(extra), { rowId, scope, value, expectedRevision: (await read(scope, extra)).revision });
const reset = async (scope: "global" | "project", rowId: string, extra: Record<string, unknown> = {}) =>
  adapter.reset(ctx(extra), { rowId, scope, expectedRevision: (await read(scope, extra)).revision });
const json = async (file: string): Promise<Record<string, unknown>> => JSON.parse(await readFile(file, "utf8"));
const exists = (file: string) => stat(file).then(() => true, () => false);

/** What the extension itself makes of the saved files and a session branch, through its real classes. */
async function extension(options: { branch?: unknown[]; trusted?: boolean } = {}) {
  const handlers: Array<[string, (event: unknown, ctx: ExtensionContext) => unknown]> = [];
  const pi = { on: (name: string, handler: (event: unknown, ctx: ExtensionContext) => unknown) => handlers.push([name, handler]), registerCommand: vi.fn(), appendEntry: vi.fn(), sendMessage: vi.fn() } as unknown as ExtensionAPI;
  const images = new CuaImageSettings();
  const visuals = new VisualSettings();
  registerVisualPreferences(pi, visuals);
  const mode = registerComputerMode(pi);
  const prefs = new PreferencesController(images, visuals, mode);
  const context = { cwd: project, hasUI: true, isProjectTrusted: () => options.trusted ?? true, ui: { notify: vi.fn(), setStatus: vi.fn() }, sessionManager: { getBranch: () => options.branch ?? [] } } as unknown as ExtensionContext;
  for (const [name, handler] of handlers) if (name === "session_start") await handler({}, context);
  prefs.captureBaseline(context);
  await prefs.apply(context, true, true);
  const image = images.settings();
  const escape = (await prefs.read(context)).effective.escape ?? true;
  const current = visuals.current();
  return (id: string): unknown => ({ mode: mode(), escape, cap: image.maxLongEdge, scale: image.scale, hints: image.hints, grid: image.guides?.grid, action: image.guides?.action } as Record<string, unknown>)[id] ?? (current as unknown as Record<string, unknown>)[id];
}

const TUI_ROWS = ["mode", "escape", "cap", "scale", "hints", "grid", "action", "preset", "observations", "previews", "pointer", "scroll_drag", "keyboard", "typed_text", "reduced_motion", "quality", "opacity", ...desktopActivitySettings.map(([key]) => key)];

describe("schema", () => {
  it("is declared in package.json and ships in the package", () => {
    expect(packageJson.herdrSettings).toEqual({ contract: 1, adapter: "./src/settings-adapter.mjs" });
    expect(packageJson.files).toContain("src/");
  });

  it("is a valid v1 schema: stable ids, scopes, reload levels and defaults that satisfy their own rows", () => {
    expect(adapter.contract).toBe(1);
    expect(schema).toMatchObject({ version: 1, scopes: ["global", "project"], extension: { id: "pi-agent-computer-use", title: "Computer Use" } });
    expect(schema.extension.id).toMatch(/^[a-z0-9@][a-z0-9@._/-]{0,127}$/);
    expect(typeof schema.extension.description).toBe("string");
    expect(typeof schema.extension.storage).toBe("string");
    expect(sections.map(section => section.id)).toEqual(["access", "screenshots", "activity", "visuals"]);
    expect(sections.find(section => section.id === "visuals")!.advanced).toBe(true);
    const ids = rows.map(entry => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of rows) {
      expect(entry.id).toMatch(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/);
      expect(entry.scopes).toEqual(["global", "project"]);
      expect(["live", "reload", "restart"]).toContain(entry.reload);
      if (entry.type === "boolean") expect(typeof entry.default).toBe("boolean");
      if (entry.type === "enum") expect(entry.choices!.map(choice => choice.value)).toContain(entry.default);
      if (entry.type === "number") {
        expect(typeof entry.default).toBe("number");
        expect(entry.default as number).toBeGreaterThanOrEqual(entry.min!);
        expect(entry.default as number).toBeLessThanOrEqual(entry.max!);
        if (entry.integer) expect(Number.isInteger(entry.default)).toBe(true);
      }
    }
  });

  it("lists exactly the settings /computer-settings edits through PreferencesController", () => {
    expect([...rows.map(entry => entry.id)].sort()).toEqual([...TUI_ROWS].sort());
    for (const unwanted of ["resume", "reset-images"]) expect(rows.map(entry => entry.id)).not.toContain(unwanted);
  });

  it("promises a restart only where Computer Use needs one, and never a live change", () => {
    expect(rows.filter(entry => entry.reload === "restart").map(entry => entry.id)).toEqual(["escape"]);
    expect(rows.filter(entry => entry.reload === "live")).toEqual([]);
  });
});

describe("defaults", () => {
  it("equal what Computer Use uses when nothing is saved", async () => {
    const effective = await extension();
    const { values } = await read();
    for (const entry of rows) {
      expect(values[entry.id], entry.id).toEqual({ value: entry.default, origin: "default", overridden: false });
      expect(effective(entry.id), entry.id).toEqual(entry.default);
    }
    expect(await readEscapeStop(project)).toBe(row("escape").default);
    const defaults = new CuaImageSettings().settings();
    expect([row("cap").default, row("scale").default]).toEqual([defaults.maxLongEdge, defaults.scale]);
  });

  it("agree on the project scope too, with nothing saved anywhere", async () => {
    const { values } = await read("project");
    for (const entry of rows) expect(values[entry.id], entry.id).toEqual({ value: entry.default, origin: "default", overridden: false });
  });
});

describe("values", () => {
  const candidates = (entry: Row): unknown[] => entry.type === "boolean" ? [true, false]
    : entry.type === "enum" ? entry.choices!.map(choice => choice.value)
    : [entry.min, entry.max, entry.default, entry.integer ? Math.round((entry.min! + entry.max!) / 2) : (entry.min! + entry.max!) / 2];

  it("every accepted value is read back as saved and takes effect in Computer Use", async () => {
    for (const entry of rows) {
      for (const value of candidates(entry)) {
        await set("global", entry.id, value);
        expect((await read()).values[entry.id], `${entry.id}=${String(value)}`).toEqual({ value, origin: "global", overridden: true });
        expect((await readScopedPreferences(project)).global, entry.id).toMatchObject({ [entry.id]: value });
        expect(await (await extension())(entry.id), `${entry.id}=${String(value)}`).toEqual(value);
      }
      await reset("global", entry.id);
    }
  });

  it("refuses what Computer Use would refuse, without writing and without echoing the value", async () => {
    const bad: Array<[string, unknown]> = [["cap", 63], ["cap", 4097], ["cap", 100.5], ["cap", "1000"], ["scale", 0.04], ["scale", 1.01], ["scale", "0.5"], ["opacity", -0.01], ["opacity", 1.01], ["opacity", null],
      ["mode", "Safe"], ["mode", true], ["preset", "loud"], ["quality", "ultra"], ["escape", "yes"], ["hints", 1], ["activity_cursors", "switch-7431"], ["typed_text", null]];
    for (const [rowId, value] of bad) {
      const error = await adapter.set(ctx(), { rowId, scope: "global", value, expectedRevision: undefined }).catch((caught: unknown) => caught) as { code: string; message: string; details: { rowId: string; reason: string } };
      expect(error.code, rowId).toBe("INVALID_VALUE");
      expect(error.details).toMatchObject({ rowId });
      expect(typeof error.details.reason).toBe("string");
      if (typeof value === "string") expect(JSON.stringify([error.message, error.details])).not.toContain(value);
    }
    expect(await exists(globalFile())).toBe(false);
    await expect(adapter.set(ctx(), { rowId: "nope", scope: "global", value: true })).rejects.toMatchObject({ code: "ROW_NOT_FOUND" });
  });

  it("the preset decides previews while they are not saved, as PreferencesController.apply does", async () => {
    for (const preset of ["off", "subtle", "full"]) {
      await set("global", "preset", preset);
      const shown = (await read()).values.previews;
      expect(shown.value, preset).toBe(await (await extension())("previews"));
      expect(shown.overridden).toBe(false);
    }
    await set("global", "preset", "subtle");
    expect((await read()).values.previews).toMatchObject({ value: false, overridden: false });
    expect((await read()).values.previews.note).toBeTruthy();
    await set("global", "previews", true);
    expect((await read()).values.previews).toMatchObject({ value: true, origin: "global", overridden: true });
    expect(await (await extension())("previews")).toBe(true);
  });
});

describe("scopes", () => {
  it("a project value overrides the global one per setting, and reset restores inheritance", async () => {
    await set("global", "cap", 900);
    await set("global", "hints", false);
    expect((await read("project")).values.cap).toEqual({ value: 900, origin: "global", overridden: false });
    await set("project", "cap", 700);
    expect((await read("project")).values.cap).toEqual({ value: 700, origin: "project", overridden: true });
    expect((await read("project")).values.hints).toEqual({ value: false, origin: "global", overridden: false });
    expect((await read("global")).values.cap).toEqual({ value: 900, origin: "global", overridden: true });
    expect(await (await extension())("cap")).toBe(700);
    expect(await json(projectFile())).toEqual({ cap: 700 });
    await reset("project", "cap");
    expect(await json(projectFile())).toEqual({});
    expect((await read("project")).values.cap).toEqual({ value: 900, origin: "global", overridden: false });
    expect(await (await extension())("cap")).toBe(900);
    expect(await json(globalFile())).toEqual({ cap: 900, hints: false });
  });

  it("a project without a folder, or one that is not trusted, cannot be written", async () => {
    await expect(adapter.read(ctx({ projectRoot: undefined }), "project")).rejects.toMatchObject({ code: "SCOPE_UNAVAILABLE" });
    await expect(adapter.set(ctx({ projectRoot: undefined }), { rowId: "cap", scope: "project", value: 700 })).rejects.toMatchObject({ code: "SCOPE_UNAVAILABLE" });
    await expect(adapter.set(ctx({ projectTrusted: false }), { rowId: "cap", scope: "project", value: 700 })).rejects.toMatchObject({ code: "TARGET_UNTRUSTED" });
    await expect(adapter.reset(ctx({ projectTrusted: false }), { rowId: "cap", scope: "project" })).rejects.toMatchObject({ code: "TARGET_UNTRUSTED" });
    expect(await exists(projectFile())).toBe(false);
  });

  it("says when a project's own values are ignored because the project is not trusted", async () => {
    await set("project", "cap", 700);
    const trusted = (await read("project")).values;
    expect(trusted.cap.note).toBeUndefined();
    const untrusted = (await read("project", { projectTrusted: false })).values;
    expect(untrusted.cap).toMatchObject({ value: 700, overridden: true });
    expect(untrusted.cap.note).toBeTruthy();
    expect(untrusted.hints.note).toBeUndefined();
    expect(await (await extension({ trusted: false }))("cap")).toBe(1280);
  });

  it("the revision of a scope is the revision of its own file", async () => {
    const before = (await read("project")).revision;
    expect(before).toMatch(/^r1:[0-9a-f]{24}$/);
    await set("global", "cap", 900);
    expect((await read("project")).revision).toBe(before);
    await set("project", "cap", 700);
    expect((await read("project")).revision).not.toBe(before);
  });
});

describe("store safety", () => {
  it("refuses a stale revision and keeps the file as it was", async () => {
    await set("global", "cap", 900);
    const text = await readFile(globalFile(), "utf8");
    const error = await adapter.set(ctx(), { rowId: "hints", scope: "global", value: false, expectedRevision: "r1:000000000000000000000000" }).catch((caught: unknown) => caught) as { code: string; details: { currentRevision: string } };
    expect(error.code).toBe("STALE_REVISION");
    expect(error.details.currentRevision).toBe((await read()).revision);
    await expect(adapter.reset(ctx(), { rowId: "cap", scope: "global", expectedRevision: "r1:000000000000000000000000" })).rejects.toMatchObject({ code: "STALE_REVISION" });
    await expect(adapter.resetSection(ctx(), { sectionId: "screenshots", scope: "global", expectedRevision: "r1:000000000000000000000000" })).rejects.toMatchObject({ code: "STALE_REVISION" });
    expect(await readFile(globalFile(), "utf8")).toBe(text);
  });

  it("a reset of something that is not saved is a no-op that still checks the revision and creates no file", async () => {
    const { revision } = await read();
    await expect(adapter.reset(ctx(), { rowId: "cap", scope: "global", expectedRevision: revision })).resolves.toEqual({ revision });
    await expect(adapter.reset(ctx(), { rowId: "cap", scope: "global", expectedRevision: "r1:000000000000000000000000" })).rejects.toMatchObject({ code: "STALE_REVISION" });
    expect(await exists(globalFile())).toBe(false);
  });

  const unusable: Array<[string, string]> = [
    ["broken JSON", "{ nope"],
    ["an array", "[]"],
    ["null", "null"],
    ["a value Computer Use rejects", JSON.stringify({ cap: 2 })],
    ["a key Computer Use does not know", JSON.stringify({ cap: 900, futureKey: { keep: true } })],
    ["a byte order mark", "\uFEFF" + JSON.stringify({ cap: 900 })],
  ];
  for (const [name, text] of unusable) {
    it(`refuses to read or edit a file with ${name}, exactly like Computer Use, and leaves it alone`, async () => {
      await writeFile(globalFile(), text);
      await expect(readScopedPreferences(project)).rejects.toThrow();
      await expect(read()).rejects.toMatchObject({ code: "STORE_INVALID" });
      await expect(adapter.set(ctx(), { rowId: "hints", scope: "global", value: false, expectedRevision: undefined })).rejects.toMatchObject({ code: "STORE_INVALID" });
      await expect(adapter.reset(ctx(), { rowId: "cap", scope: "global", expectedRevision: undefined })).rejects.toMatchObject({ code: "STORE_INVALID" });
      await expect(adapter.resetSection(ctx(), { sectionId: "screenshots", scope: "global", expectedRevision: undefined })).rejects.toMatchObject({ code: "STORE_INVALID" });
      await expect(read("project")).rejects.toMatchObject({ code: "STORE_INVALID" });
      expect(await readFile(globalFile(), "utf8")).toBe(text);
    });
  }

  it("an unusable project file does not stop the global page", async () => {
    await writeFile(projectFile(), "{ nope");
    await expect(read("global")).resolves.toBeTruthy();
    await expect(read("project")).rejects.toMatchObject({ code: "STORE_INVALID" });
  });

  it("keeps the other saved settings and the file mode when it writes", async () => {
    await set("global", "cap", 900);
    await set("global", "mode", "safe");
    await set("global", "cap", 1000);
    expect(await json(globalFile())).toEqual({ cap: 1000, mode: "safe" });
    expect(((await stat(globalFile())).mode & 0o777)).toBe(0o600);
  });

  it("resets a whole section and nothing else", async () => {
    await set("global", "cap", 900);
    await set("global", "grid", true);
    await set("global", "mode", "safe");
    await adapter.resetSection(ctx(), { sectionId: "screenshots", scope: "global", expectedRevision: (await read()).revision });
    expect(await json(globalFile())).toEqual({ mode: "safe" });
    await expect(adapter.resetSection(ctx(), { sectionId: "nope", scope: "global" })).rejects.toMatchObject({ code: "SECTION_NOT_FOUND" });
  });

  it("works together with Computer Use's own writer: two writers lose no update", async () => {
    const mine: Array<[string, unknown]> = [["cap", 900], ["scale", 0.5], ["hints", false], ["grid", true], ["action", true], ["observations", false]];
    const theirs: Array<[string, unknown]> = [["mode", "safe"], ["escape", false], ["preset", "subtle"], ["pointer", false], ["keyboard", false], ["quality", "high"]];
    for (const scope of ["global", "project"] as const) {
      await Promise.all([
        ...mine.map(([rowId, value]) => adapter.set(ctx(), { rowId, scope, value, expectedRevision: undefined })),
        ...theirs.map(([key, value]) => writeScopedPreference(project, scope, key as PreferenceKey, value as never)),
      ]);
      const saved = (await readScopedPreferences(project))[scope];
      expect(saved).toEqual(Object.fromEntries([...mine, ...theirs]));
      // Resetting through the adapter while the extension writes keeps the extension's keys.
      await Promise.all([
        ...mine.map(([rowId]) => adapter.reset(ctx(), { rowId, scope, expectedRevision: undefined })),
        writeScopedPreference(project, scope, "opacity", 0.4),
      ]);
      expect((await readScopedPreferences(project))[scope]).toEqual({ ...Object.fromEntries(theirs), opacity: 0.4 });
    }
    expect(await exists(globalFile() + ".lock")).toBe(false);
  });
});

describe("legacy escapeStop", () => {
  const writeLegacy = (value: unknown) => writeFile(legacyFile(), typeof value === "string" ? value : JSON.stringify(value));

  it("shows the old project value as the effective one, the way Computer Use applies it", async () => {
    await writeLegacy({ command: "driver", escapeStop: false });
    const shown = (await read("project")).values.escape;
    expect(shown).toMatchObject({ value: false, origin: "legacy", overridden: true });
    expect(shown.note).toBeTruthy();
    expect(await (await extension())("escape")).toBe(false);
    expect((await read("global")).values.escape).toEqual({ value: true, origin: "default", overridden: false });
  });

  it("is ignored once the project file has its own escape value", async () => {
    await writeLegacy({ escapeStop: false });
    await writeFile(projectFile(), JSON.stringify({ escape: true }));
    expect((await read("project")).values.escape).toEqual({ value: true, origin: "project", overridden: true });
    expect(await (await extension())("escape")).toBe(true);
  });

  it("setting it writes the project file, drops the old key and keeps the rest of the old file", async () => {
    await writeLegacy({ command: "driver", escapeStop: false });
    await set("project", "escape", true);
    expect(await json(projectFile())).toEqual({ escape: true });
    expect(await json(legacyFile())).toEqual({ command: "driver" });
    expect((await read("project")).values.escape).toEqual({ value: true, origin: "project", overridden: true });
    expect(await (await extension())("escape")).toBe(true);
  });

  it("setting another project value leaves the old key alone", async () => {
    await writeLegacy({ escapeStop: false });
    await set("project", "cap", 700);
    expect(await json(legacyFile())).toEqual({ escapeStop: false });
    expect((await read("project")).values.escape.origin).toBe("legacy");
  });

  it("setting it creates no old file when there is none", async () => {
    await set("project", "escape", false);
    expect(await exists(legacyFile())).toBe(false);
    expect(await json(projectFile())).toEqual({ escape: false });
  });

  it("resetting when only the old value exists removes it and creates no project file", async () => {
    await writeLegacy({ command: "driver", escapeStop: false });
    const { revision } = await read("project");
    await expect(adapter.reset(ctx(), { rowId: "escape", scope: "project", expectedRevision: "r1:000000000000000000000000" })).rejects.toMatchObject({ code: "STALE_REVISION" });
    expect(await json(legacyFile())).toEqual({ command: "driver", escapeStop: false });
    await expect(adapter.reset(ctx(), { rowId: "escape", scope: "project", expectedRevision: revision })).resolves.toEqual({ revision });
    expect(await json(legacyFile())).toEqual({ command: "driver" });
    expect(await exists(projectFile())).toBe(false);
    expect((await read("project")).values.escape).toEqual({ value: true, origin: "default", overridden: false });
    expect(await (await extension())("escape")).toBe(true);
  });

  it("resetting removes both the project value and the old one, and the access section does too", async () => {
    await writeLegacy({ escapeStop: false });
    await writeFile(projectFile(), JSON.stringify({ escape: true, mode: "safe", cap: 700 }));
    await reset("project", "escape");
    expect(await json(projectFile())).toEqual({ mode: "safe", cap: 700 });
    expect(await json(legacyFile())).toEqual({});
    await writeLegacy({ escapeStop: true });
    await adapter.resetSection(ctx(), { sectionId: "access", scope: "project", expectedRevision: (await read("project")).revision });
    expect(await json(projectFile())).toEqual({ cap: 700 });
    expect(await json(legacyFile())).toEqual({});
  });

  for (const [name, text] of [["unreadable JSON", "{ nope"], ["a non-boolean escapeStop", JSON.stringify({ escapeStop: "no" })], ["a non-object file", "[]"]] as const) {
    it(`with ${name} the escape row says so, every other row works and a write to escape is refused`, async () => {
      await writeLegacy(text);
      const { values } = await read("project");
      expect(values.escape).toMatchObject({ value: true, origin: "default", overridden: false });
      expect(values.escape.note).toBeTruthy();
      for (const entry of rows) if (entry.id !== "escape") expect(values[entry.id].note, entry.id).toBeUndefined();
      await set("project", "cap", 700);
      await expect(set("project", "escape", true)).rejects.toMatchObject({ code: "STORE_INVALID" });
      await expect(reset("project", "escape")).rejects.toMatchObject({ code: "STORE_INVALID" });
      expect(await json(projectFile())).toEqual({ cap: 700 });
      expect(await readFile(legacyFile(), "utf8")).toBe(text);
      // A global value is not affected by the project's old file.
      await set("global", "escape", false);
    });
  }
});

describe("session overrides", () => {
  const stamp = "2026-12-07T09:00:00.000Z";
  type Node = { id: string; parent: string | null; customType?: string; data?: unknown };
  const lineOf = (node: Node) => node.customType
    ? JSON.stringify({ type: "custom", customType: node.customType, data: node.data, id: node.id, parentId: node.parent, timestamp: stamp })
    : JSON.stringify({ type: "message", id: node.id, parentId: node.parent, timestamp: stamp, message: { role: "user", content: "hello" } });
  const header = JSON.stringify({ type: "session", version: 3, id: "01a24fe8-604e-7051-808a-71df4047c10f", timestamp: stamp, cwd: project });
  let sessionFile: string;
  const session = async (nodes: Node[], extra: string[] = []) => {
    sessionFile = path.join(root, "session.jsonl");
    await writeFile(sessionFile, [header, ...nodes.map(lineOf), ...extra].join("\n") + "\n");
    return sessionFile;
  };
  const withSession = (extra: Record<string, unknown> = {}) => ({ sessionFile, ...extra });
  const modeEntry = (id: string, parent: string | null, mode: unknown): Node => ({ id, parent, customType: "computer-use-mode", data: { mode } });
  const branchOf = (nodes: Node[], leaf: string) => {
    const byId = new Map(nodes.map(node => [node.id, node]));
    const chain: unknown[] = [];
    for (let node = byId.get(leaf); node; node = node.parent ? byId.get(node.parent) : undefined) chain.unshift(node.customType ? { type: "custom", customType: node.customType, data: node.data } : { type: "message" });
    return chain;
  };

  it("claims nothing without a session file, or with one that cannot be read", async () => {
    expect((await read("global")).values.mode.note).toBeUndefined();
    expect((await read("global", { sessionFile: path.join(root, "missing.jsonl") })).values.mode.note).toBeUndefined();
    expect((await read("global", { sessionFile: root })).values.mode.note).toBeUndefined();
    await session([{ id: "a", parent: null }]);
    expect((await read("global", withSession())).values.mode.note).toBeUndefined();
  });

  it("reports the mode a session chose without changing the row, and Computer Use agrees the session wins", async () => {
    const nodes = [{ id: "a", parent: null }, modeEntry("b", "a", "safe"), { id: "c", parent: "b" }];
    await session(nodes);
    await set("global", "mode", "yolo");
    const shown = (await read("global", withSession())).values.mode;
    expect(shown).toMatchObject({ value: "yolo", origin: "global", overridden: true });
    expect(shown.note).toMatch(/Safe/);
    expect(await (await extension({ branch: branchOf(nodes, "c") }))("mode")).toBe("safe");
    expect((await read("project", withSession())).values.mode.note).toMatch(/Safe/);
  });

  it("the last mode entry on the branch wins and an invalid entry is skipped", async () => {
    const nodes = [{ id: "a", parent: null }, modeEntry("b", "a", "safe"), modeEntry("c", "b", "yolo"), modeEntry("d", "c", "paranoid"), { id: "e", parent: "d" }];
    await session(nodes);
    expect((await read("global", withSession())).values.mode.note).toMatch(/YOLO/);
    expect(await (await extension({ branch: branchOf(nodes, "e") }))("mode")).toBe("yolo");
  });

  it("follows the branch of the active leaf, and the label's leaf only when it is not an ancestor of the last entry", async () => {
    // a - b(safe) - c      and      a - d(yolo), appended last
    const nodes = [{ id: "a", parent: null }, modeEntry("b", "a", "safe"), { id: "c", parent: "b" }, modeEntry("d", "a", "yolo")];
    await session(nodes);
    expect((await read("global", withSession())).values.mode.note).toMatch(/YOLO/);
    expect((await read("global", withSession({ sessionLeaf: "d" }))).values.mode.note).toMatch(/YOLO/);
    expect((await read("global", withSession({ sessionLeaf: "a" }))).values.mode.note).toMatch(/YOLO/);
    expect((await read("global", withSession({ sessionLeaf: "unknown" }))).values.mode.note).toMatch(/YOLO/);
    const moved = (await read("global", withSession({ sessionLeaf: "c" }))).values.mode.note;
    expect(moved).toMatch(/Safe/);
    expect(await (await extension({ branch: branchOf(nodes, "c") }))("mode")).toBe("safe");
    expect(await (await extension({ branch: branchOf(nodes, "d") }))("mode")).toBe("yolo");
  });

  it("a visual value in the session branch is the fallback only where nothing is saved", async () => {
    const data = { preset: "full", observations: true, previews: true, pointer: false, scroll_drag: true, keyboard: true, typed_text: true, opacity: 0.3, quality: "balanced", reduced_motion: false, activity_panel: false, activity_outlines: false, activity_cursors: true };
    const nodes = [{ id: "a", parent: null }, { id: "b", parent: "a", customType: "computer-use-visuals", data }];
    await session(nodes);
    await set("global", "pointer", true);
    const { values } = await read("global", withSession());
    expect(values.pointer).toEqual({ value: true, origin: "global", overridden: true });
    expect(values.opacity).toMatchObject({ value: 0.8, origin: "default", overridden: false });
    expect(values.opacity.note).toMatch(/0\.3/);
    expect(values.quality.note).toBeUndefined();
    expect(values.cap.note).toBeUndefined();
    const effective = await extension({ branch: branchOf(nodes, "b") });
    expect(effective("pointer")).toBe(true);
    expect(effective("opacity")).toBe(0.3);
    // The same value saved in the other scope also beats the session.
    await set("project", "opacity", 0.6);
    expect((await read("global", withSession())).values.opacity.note).toBeUndefined();
    expect((await extension({ branch: branchOf(nodes, "b") }))("opacity")).toBe(0.6);
  });

  it("an unusable visuals entry turns everything off, as Computer Use restores it", async () => {
    const nodes = [{ id: "a", parent: null }, { id: "b", parent: "a", customType: "computer-use-visuals", data: { preset: "loud" } }];
    await session(nodes);
    expect((await read("global", withSession())).values.preset.note).toMatch(/off/);
    expect((await extension({ branch: branchOf(nodes, "b") }))("preset")).toBe("off");
  });

  it("an older previews value in the session branch beats the preset rule, as Computer Use applies it", async () => {
    const data = { preset: "full", previews: true };
    const nodes = [{ id: "a", parent: null }, { id: "b", parent: "a", customType: "computer-use-visuals", data }];
    await session(nodes);
    await set("global", "preset", "subtle");
    const shown = (await read("global", withSession())).values.previews;
    expect(shown.value).toBe(false);
    expect(shown.note).toMatch(/keeps on/);
    expect((await extension({ branch: branchOf(nodes, "b") }))("previews")).toBe(true);
  });

  it("copes with a huge file with garbage lines and never reads the content of other entries", async () => {
    const filler: Node[] = [{ id: "m0", parent: null }];
    for (let index = 1; index <= 20_000; index += 1) filler.push({ id: `m${index}`, parent: `m${index - 1}` });
    const secret = "SECRET-TOKEN-0451";
    const big = `{"type":"message","id":"big","parentId":"m20000","timestamp":"${stamp}","message":{"role":"user","content":"${"A".repeat(2_000_000)}"}}`;
    const other = `{"type":"custom","customType":"other-extension","data":{"mode":"safe","token":"${secret}"},"id":"other","parentId":"big","timestamp":"${stamp}"}`;
    const quoted = `{"type":"message","id":"quoted","parentId":"other","timestamp":"${stamp}","message":{"role":"assistant","content":${JSON.stringify(JSON.stringify({ type: "custom", customType: "computer-use-mode", data: { mode: "safe" } }))}}}`;
    const oversized = `{"type":"custom","customType":"computer-use-mode","data":{"mode":"safe","pad":"${"x".repeat(300_000)}"},"id":"huge","parentId":"quoted","timestamp":"${stamp}"}`;
    const valid = lineOf(modeEntry("good", "huge", "safe"));
    await session(filler, ["not json at all", '{"type":"message","id":"tru', big, other, quoted, "", oversized, valid, "{"]);
    const result = await read("global", withSession());
    expect(result.values.mode.note).toMatch(/Safe/);
    expect(JSON.stringify(result)).not.toContain(secret);
    // Without the valid entry, nothing the garbage or other entries hold is taken for a mode.
    await session(filler, [big, other, quoted, oversized]);
    expect((await read("global", withSession())).values.mode.note).toBeUndefined();
  });

  it("every message and error it gives is free of session content", async () => {
    await session([{ id: "a", parent: null }, modeEntry("b", "a", "safe")]);
    await writeFile(globalFile(), "{ nope");
    const error = await read("global", withSession()).catch((caught: unknown) => caught) as { message: string; details: unknown };
    expect(JSON.stringify([error.message, error.details])).not.toContain(sessionFile);
  });
});
