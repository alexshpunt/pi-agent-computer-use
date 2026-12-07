// Settings adapter for Herdr Settings (Pierdr settings service contract v1 with amendment A2, docs/settings-service in
// the pierdr repository). Herdr Settings > Pi extensions > Computer Use edits the same files as `/computer-settings`:
// `computer-use-settings.json` in the agent folder (global) and `.pi/computer-use-settings.json` in a project.
//
// Plain data and Node built-ins on purpose: the host runs this file with plain Node, so it imports nothing from the
// extension's TypeScript. `test/settings-adapter.test.ts` checks every default and every accepted value against the
// extension's own classes and readers, so the two cannot drift apart unnoticed.
//
// Rules that mirror the extension (`src/scoped-preferences.ts`, `src/preferences-controller.ts`):
// - A key that is absent means "inherit". Reset deletes the key from that scope's file and never writes the default.
// - Computer Use refuses a settings file with any key or value it does not know, so this adapter refuses to read or
//   edit such a file (`STORE_INVALID`) instead of rewriting something the extension cannot load.
// - The old project key `escapeStop` in `.pi/computer-use.json` stays an effective project override until it is changed
//   in the panel; changing or resetting the project `escape` row removes it, like `/computer-settings` does.
// - The running session may hold a mode (`/computer-mode`) and visual preferences in its own branch. They are reported
//   in the row's `note`; the row's value stays what this scope saves, so an edit visibly takes effect.
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

const SCOPES = ["global", "project"];
const FILE = "computer-use-settings.json";
const choice = (value, label, description) => ({ value, label, ...(description ? { description } : {}) });

const bool = (id, label, description, def, reload = "reload") => ({ id, label, description, type: "boolean", default: def, reload, isValid: value => typeof value === "boolean" });
const option = (id, label, description, def, choices, reload = "reload") => ({ id, label, description, type: "enum", choices, default: def, reload, isValid: value => choices.some(entry => entry.value === value) });
const integer = (id, label, description, def, min, max, unit) => ({ id, label, description, type: "number", integer: true, min, max, step: 1, unit, default: def, reload: "reload",
  isValid: value => typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max, reason: `expected a whole number from ${min} to ${max}` });
const decimal = (id, label, description, def, min, max, step) => ({ id, label, description, type: "number", min, max, step, default: def, reload: "reload",
  isValid: value => typeof value === "number" && Number.isFinite(value) && value >= min && value <= max, reason: `expected a number from ${min} to ${max}` });

const GROUPS = [
  { id: "access", title: "Access", rows: [
    option("mode", "Access mode", "YOLO lets the agent use the whole desktop. Safe limits it to windows the session opened; it is not an OS sandbox. A mode chosen with /computer-mode stays in effect in its own session.", "yolo",
      [choice("yolo", "YOLO", "The agent can use the whole desktop."), choice("safe", "Safe", "The agent can use only windows the session opened.")]),
    bool("escape", "Triple Escape stop", "Stop computer input when you press Escape three times in a row. Restart Pi and reconnect remote machines after changing this.", true, "restart"),
  ] },
  { id: "screenshots", title: "Screenshots", rows: [
    integer("cap", "Screenshot long edge", "The longest side of a screenshot before the scale is applied. Affects future captures.", 1280, 64, 4096, "px"),
    decimal("scale", "Screenshot scale", "Multiplies the long-edge limit: 1 keeps it, 0.5 halves it.", 1, 0.05, 1, 0.01),
    bool("hints", "Screenshot hints", "Add element labels to screenshots.", true),
    bool("grid", "Grid guide", "Draw a coordinate grid on screenshots.", false),
    bool("action", "Action guide", "Mark the action point on screenshots.", false),
  ] },
  { id: "activity", title: "Desktop activity", rows: [
    bool("activity_panel", "Desktop activity list", "Show working and recently ended agents, and whether anyone is using shared input.", false),
    bool("activity_outlines", "Agent window outlines", "Mark the window each agent is working in.", false),
    bool("activity_cursors", "Labelled agent cursors", "Show each agent's labelled cursor at its last confirmed desktop position while it works.", true),
  ] },
  { id: "visuals", title: "Action visuals", advanced: true, rows: [
    option("preset", "Visual preset", "Off hides action visuals and the persistent cursor. Subtle shows activity cues, with previews off unless you turn them on. Full shows cues and previews.", "full",
      [choice("off", "Off"), choice("subtle", "Subtle"), choice("full", "Full")]),
    bool("observations", "Observation frames", "Frame the windows the agent observes.", true),
    bool("previews", "Image previews", "Show the final image of each operation. A preview does not prove that a model received it. While not set, the preset decides: Subtle turns previews off.", true),
    bool("pointer", "Pointer actions", "Show pointer action details.", true),
    bool("scroll_drag", "Scroll and drag", "Show scroll and drag details.", true),
    bool("keyboard", "Keyboard actions", "Show keyboard action details.", true),
    bool("typed_text", "Show typed text", "Show typed text when keyboard actions are on. Password fields stay private.", true),
    bool("reduced_motion", "Reduced motion", "Reduce animation in action visuals.", false),
    option("quality", "Visual quality", "Favour speed or visual quality.", "balanced", [choice("performance", "Performance"), choice("balanced", "Balanced"), choice("high", "High")]),
    decimal("opacity", "Visual opacity", "0 is transparent and 1 is fully opaque.", 0.8, 0, 1, 0.01),
  ] },
];

const ROWS = new Map(GROUPS.flatMap(group => group.rows.map(row => [row.id, { ...row, section: group.id }])));
const VISUAL_KEYS = GROUPS.find(group => group.id === "activity").rows.concat(GROUPS.find(group => group.id === "visuals").rows).map(row => row.id);

const schema = {
  version: 1,
  extension: {
    id: "pi-agent-computer-use",
    title: "Computer Use",
    description: "Choose what the agent may control on your desktop, how its screenshots look and which cues you see.",
    storage: "computer-use-settings.json in the agent folder, and .pi/computer-use-settings.json in a project",
    icon: "shield",
  },
  scopes: SCOPES,
  sections: GROUPS.map(group => ({
    id: group.id,
    title: group.title,
    ...(group.advanced ? { advanced: true } : {}),
    rows: group.rows.map(({ id, label, description, type, default: def, choices, min, max, step, integer: whole, unit, reload }) => ({
      id, label, description, type, default: def, scopes: SCOPES, reload,
      ...(choices ? { choices } : {}), ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}),
      ...(step !== undefined ? { step } : {}), ...(whole ? { integer: true } : {}), ...(unit ? { unit } : {}),
    })),
  })),
};

const fail = (ctx, code, message, details) => {
  const Error_ = ctx.SettingsError;
  if (!Error_) throw Object.assign(new Error(message), { code });
  throw new Error_(code, message, details);
};

function requireStore(ctx) {
  if (typeof ctx.JsonStore !== "function") {
    // A host older than this adapter cannot give it the shared store; refuse instead of writing without the lock.
    throw Object.assign(new Error("The settings host is too old for this adapter."), { code: "ADAPTER_INCOMPATIBLE" });
  }
}

function requireScope(ctx, scope) {
  if (scope !== "global" && !(scope === "project" && ctx.projectRoot)) fail(ctx, "SCOPE_UNAVAILABLE", "This target has no project folder, or the scope is unknown.", { scope });
}

function requireWritable(ctx, scope) {
  requireScope(ctx, scope);
  if (scope === "project" && !ctx.projectTrusted) fail(ctx, "TARGET_UNTRUSTED", "Trust this project in Pi before changing its settings.");
}

const storeFile = (ctx, scope) => scope === "global" ? path.join(ctx.agentDir, FILE) : path.join(ctx.projectRoot, ".pi", FILE);
const legacyFile = ctx => path.join(ctx.projectRoot, ".pi", "computer-use.json");

/** Computer Use parses with `JSON.parse` and no BOM handling, so a file with a byte order mark is unreadable for it. */
async function hasBom(file) {
  try { return (await readFile(file, "utf8")).charCodeAt(0) === 0xFEFF; } catch { return false; }
}

/** The facts of one settings file, refusing what Computer Use itself would refuse. */
async function loadScope(ctx, scope) {
  const store = new ctx.JsonStore(storeFile(ctx, scope));
  let state;
  try { state = await store.read(); }
  catch (error) {
    if (error?.code === "STORE_INVALID") fail(ctx, "STORE_INVALID", `Computer Use cannot read its ${scope} settings file; fix or delete it first. Nothing was changed.`, { scope });
    throw error;
  }
  if (state.exists && await hasBom(storeFile(ctx, scope))) fail(ctx, "STORE_INVALID", `Computer Use cannot read its ${scope} settings file (it starts with a byte order mark); fix or delete it first. Nothing was changed.`, { scope });
  checkObject(ctx, scope, state.object);
  return { store, ...state };
}

/** Computer Use throws on any key it does not list and on any value it rejects. */
function checkObject(ctx, scope, object) {
  const bad = Object.entries(object).filter(([key, value]) => !(ROWS.has(key) && ROWS.get(key).isValid(value)));
  if (bad.length) fail(ctx, "STORE_INVALID", `Computer Use cannot use its ${scope} settings file; fix or delete it first. Nothing was changed.`,
    { scope, rowIds: bad.map(([key]) => key).filter(key => ROWS.has(key)), unknownKeys: bad.filter(([key]) => !ROWS.has(key)).length });
}

/** `.pi/computer-use.json` `escapeStop`, as `readLegacyEscapeStop` sees it. */
async function loadLegacy(ctx) {
  const file = legacyFile(ctx);
  const store = new ctx.JsonStore(file);
  let state;
  try { state = await store.read(); }
  catch (error) { if (error?.code === "STORE_INVALID") return { invalid: true, store }; throw error; }
  if (state.exists && await hasBom(file)) return { invalid: true, store };
  const value = state.object.escapeStop;
  if (value !== undefined && typeof value !== "boolean") return { invalid: true, store };
  return { exists: state.exists, value, store };
}

const legacyInvalid = ctx => fail(ctx, "STORE_INVALID", "Computer Use cannot read .pi/computer-use.json in this project; fix or delete it first. Nothing was changed.", { scope: "project" });

/** Removes the old key like `writeEscapeStop(cwd, undefined)`: nothing to do when the file or the key is missing. */
async function removeLegacy(ctx) {
  const legacy = await loadLegacy(ctx);
  if (legacy.invalid) legacyInvalid(ctx);
  if (!legacy.exists || legacy.value === undefined) return;
  await legacy.store.update(undefined, object => { delete object.escapeStop; });
}

// ---- The session branch -------------------------------------------------------------------------------------------

const VISUAL_DEFAULTS = Object.fromEntries([...ROWS.values()].filter(row => VISUAL_KEYS.includes(row.id)).map(row => [row.id, row.default]));
const MAX_ENTRIES = 1_000_000;
const KEEP_LINE = 256 * 1024;
const HEAD_BYTES = 4096;
const TAIL_BYTES = 1024;
const OWN_ENTRY = /^\{"type":"custom","customType":"(computer-use-mode|computer-use-visuals)"/;
const HEAD_IDS = /^\{"type":"[A-Za-z_]+","id":"([^"\\]{1,128})","parentId":(null|"[^"\\]{1,128}")/;
const TAIL_IDS = /"id":"([^"\\]{1,128})","parentId":(null|"[^"\\]{1,128}")(?:,"timestamp":"[^"\\]*")?\}\s*$/;

/**
 * Feeds `onLine(head, tail, whole)` for every line of the file without holding more than a bounded part of any line:
 * the first and last bytes always, the whole line only while it stays small (`whole` is undefined otherwise).
 */
async function scanLines(file, onLine) {
  let head = Buffer.alloc(0);
  let tail = Buffer.alloc(0);
  let parts = [];
  let size = 0;
  let overflow = false;
  let open = false;
  const add = piece => {
    open = true;
    if (head.length < HEAD_BYTES) head = Buffer.concat([head, piece.subarray(0, HEAD_BYTES - head.length)]);
    tail = Buffer.concat([tail, piece.subarray(Math.max(0, piece.length - TAIL_BYTES))]).subarray(-TAIL_BYTES);
    if (!overflow) {
      if (size + piece.length > KEEP_LINE) { overflow = true; parts = []; }
      else { parts.push(Buffer.from(piece)); size += piece.length; }
    }
  };
  const finish = () => {
    if (open) onLine(head.toString("utf8"), tail.toString("utf8"), overflow ? undefined : Buffer.concat(parts).toString("utf8"));
    head = Buffer.alloc(0); tail = Buffer.alloc(0); parts = []; size = 0; overflow = false; open = false;
  };
  for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 })) {
    let start = 0;
    for (;;) {
      const end = chunk.indexOf(0x0a, start);
      if (end === -1) { if (start < chunk.length) add(chunk.subarray(start)); break; }
      if (end > start) add(chunk.subarray(start, end));
      finish();
      start = end + 1;
    }
  }
  finish();
}

/**
 * What the session branch holds for Computer Use: the last `computer-use-mode` entry with a valid mode and the last
 * `computer-use-visuals` entry, on the branch of the active leaf. Only entries with those two custom types are read;
 * of every other line the parser takes the entry id and its parent id and nothing else. `undefined` means unknown.
 */
async function readSession(ctx) {
  if (typeof ctx.sessionFile !== "string" || !ctx.sessionFile) return undefined;
  const parents = new Map();
  const own = new Map();
  let last;
  let overflowed = false;
  const note = (id, parent) => {
    if (parents.size >= MAX_ENTRIES) { overflowed = true; return false; }
    parents.set(id, parent === "null" ? null : JSON.parse(parent));
    last = id;
    return true;
  };
  try {
    await scanLines(ctx.sessionFile, (head, tail, whole) => {
      const kind = OWN_ENTRY.exec(head)?.[1];
      if (kind && whole !== undefined) {
        let entry;
        try { entry = JSON.parse(whole); } catch { entry = undefined; }
        if (entry && typeof entry.id === "string" && (entry.parentId === null || typeof entry.parentId === "string") && entry.type === "custom") {
          if (note(entry.id, JSON.stringify(entry.parentId))) own.set(entry.id, { kind, data: entry.data });
          return;
        }
      }
      const ids = (kind ? undefined : HEAD_IDS.exec(head)) ?? TAIL_IDS.exec(tail);
      if (ids) note(ids[1], ids[2]);
    });
  } catch { return undefined; }
  if (overflowed || last === undefined) return undefined;

  const chainFrom = leaf => {
    const chain = [];
    const seen = new Set();
    for (let id = leaf; id !== null && id !== undefined && parents.has(id) && !seen.has(id); id = parents.get(id)) { seen.add(id); chain.push(id); }
    return chain;
  };
  let chain = chainFrom(last);
  // The label's leaf is as old as its last publication. Newer entries win, unless the person moved to another branch
  // without sending anything: then the label's leaf is not an ancestor of the last entry.
  if (typeof ctx.sessionLeaf === "string" && parents.has(ctx.sessionLeaf) && !chain.includes(ctx.sessionLeaf)) chain = chainFrom(ctx.sessionLeaf);

  const session = {};
  for (const id of chain) {
    const entry = own.get(id);
    if (!entry) continue;
    if (entry.kind === "computer-use-mode") {
      const mode = entry.data?.mode;
      if (session.mode === undefined && (mode === "safe" || mode === "yolo")) session.mode = mode;
    } else if (!session.visual) session.visual = { data: entry.data };
  }
  return session;
}

/** What `VisualSettings.restore` makes of a branch's last visuals entry; an entry it rejects turns everything off. */
function visualBaseline(data) {
  const attempt = patch => {
    if (!patch || typeof patch !== "object" || Array.isArray(patch) || Object.keys(patch).some(key => !Object.hasOwn(VISUAL_DEFAULTS, key))) throw new Error("unknown");
    const next = { ...VISUAL_DEFAULTS, ...patch };
    for (const key of VISUAL_KEYS) if (!ROWS.get(key).isValid(next[key])) throw new Error("invalid");
    if (patch.preset === "subtle" && patch.previews === undefined) next.previews = false;
    if (patch.preset === "full" && patch.previews === undefined) next.previews = true;
    return next;
  };
  try { return attempt(data); } catch { return attempt({ preset: "off" }); }
}

const shown = value => typeof value === "boolean" ? (value ? "on" : "off") : String(value);

// ---- Values ---------------------------------------------------------------------------------------------------------

async function readValues(ctx, scope) {
  const global = await loadScope(ctx, "global");
  const project = scope === "project" ? await loadScope(ctx, "project") : undefined;
  const own = scope === "global" ? global : project;
  const legacy = scope === "project" ? await loadLegacy(ctx) : undefined;
  const session = await readSession(ctx);
  // What Computer Use applies: a trusted project's values over the global ones.
  let applied = { ...global.object };
  if (ctx.projectRoot && ctx.projectTrusted) {
    const trusted = project ?? await loadScope(ctx, "project").catch(() => undefined);
    applied = { ...applied, ...(trusted?.object ?? {}) };
  }
  const chain = scope === "global" ? [["global", global.object]] : [["project", project.object], ["global", global.object]];
  const found = key => { for (const [name, object] of chain) if (Object.hasOwn(object, key)) return { origin: name, value: object[key] }; return undefined; };
  const visualEntry = session?.visual;
  const baseline = visualEntry ? visualBaseline(visualEntry.data) : undefined;
  const legacyPreview = typeof visualEntry?.data?.previews === "boolean";

  const values = {};
  for (const row of ROWS.values()) {
    const notes = [];
    const saved = found(row.id);
    let entry = saved
      ? { value: saved.value, origin: saved.origin, overridden: saved.origin === scope }
      : { value: row.default, origin: "default", overridden: false };

    if (row.id === "previews" && !saved) {
      // `PreferencesController.apply`: with no saved previews value, the saved preset decides.
      const preset = found("preset");
      if (preset?.value === "subtle") {
        entry = { value: false, origin: preset.origin, overridden: false };
        notes.push("Follows the visual preset: Subtle turns previews off unless you set this.");
      }
    }
    if (row.id === "escape" && scope === "project" && !Object.hasOwn(own.object, "escape")) {
      if (legacy.invalid) notes.push("Computer Use cannot read .pi/computer-use.json in this project, so it may not apply these settings until that file is fixed. Changing this setting is refused until then.");
      else if (legacy.value !== undefined) {
        entry = { value: legacy.value, origin: "legacy", overridden: true };
        notes.push("This comes from escapeStop in .pi/computer-use.json. Changing or resetting it here replaces that value.");
      }
    }
    if (scope === "project" && !ctx.projectTrusted && entry.overridden) notes.push("This project is not trusted in Pi, so Computer Use ignores its settings.");

    if (row.id === "mode" && session?.mode) {
      notes.push(`This session uses ${session.mode === "safe" ? "Safe" : "YOLO"}, chosen with /computer-mode. The saved value applies in new sessions.`);
    }
    if (baseline && VISUAL_KEYS.includes(row.id)) {
      // `captureBaseline` + `apply`: a saved value beats the session's; the session's is the fallback where none is saved.
      const decidedByPreset = row.id === "previews" && !legacyPreview && (applied.preset === "subtle" || applied.preset === "full");
      if (!Object.hasOwn(applied, row.id) && !decidedByPreset && baseline[row.id] !== entry.value) {
        notes.push(`This session branch keeps ${shown(baseline[row.id])} for this setting. It applies here until a value is saved; a saved value takes over after Pi reloads.`);
      }
    }
    values[row.id] = { ...entry, ...(notes.length ? { note: notes.join(" ") } : {}) };
  }
  return { revision: own.revision, values };
}

/** Delete keys from a scope's file, writing nothing when none of them is there. */
async function removeRows(ctx, scope, ids, expectedRevision) {
  requireWritable(ctx, scope);
  const withLegacy = scope === "project" && ids.includes("escape");
  if (withLegacy && (await loadLegacy(ctx)).invalid) legacyInvalid(ctx);
  const state = await loadScope(ctx, scope);
  let revision = state.revision;
  if (ids.some(id => Object.hasOwn(state.object, id))) {
    ({ revision } = await state.store.update(expectedRevision, object => {
      checkObject(ctx, scope, object);
      for (const id of ids) delete object[id];
    }));
  } else if (expectedRevision !== undefined && expectedRevision !== state.revision) {
    fail(ctx, "STALE_REVISION", "The settings changed since they were read.", { currentRevision: state.revision });
  }
  if (withLegacy) await removeLegacy(ctx);
  return { revision };
}

export const adapter = {
  contract: 1,
  schema: () => schema,

  async read(ctx, scope) {
    requireStore(ctx);
    requireScope(ctx, scope);
    return readValues(ctx, scope);
  },

  async set(ctx, { rowId, scope, value, expectedRevision }) {
    requireStore(ctx);
    requireWritable(ctx, scope);
    const row = ROWS.get(rowId);
    if (!row) fail(ctx, "ROW_NOT_FOUND", "Unknown setting.", { rowId });
    if (!row.isValid(value)) fail(ctx, "INVALID_VALUE", `Invalid value for ${rowId}.`, { rowId, reason: row.reason ?? (row.type === "boolean" ? "expected true or false" : "not one of the allowed choices") });
    const withLegacy = scope === "project" && rowId === "escape";
    if (withLegacy && (await loadLegacy(ctx)).invalid) legacyInvalid(ctx);
    const state = await loadScope(ctx, scope);
    const { revision } = await state.store.update(expectedRevision, object => {
      checkObject(ctx, scope, object);
      object[rowId] = value;
    });
    // The old key would come back once the new one is reset, so it goes when the new one is written.
    if (withLegacy) await removeLegacy(ctx);
    return { revision };
  },

  async reset(ctx, { rowId, scope, expectedRevision }) {
    requireStore(ctx);
    if (!ROWS.has(rowId)) fail(ctx, "ROW_NOT_FOUND", "Unknown setting.", { rowId });
    return removeRows(ctx, scope, [rowId], expectedRevision);
  },

  async resetSection(ctx, { sectionId, scope, expectedRevision }) {
    requireStore(ctx);
    const group = GROUPS.find(entry => entry.id === sectionId);
    if (!group) fail(ctx, "SECTION_NOT_FOUND", "Unknown section.", { sectionId });
    return removeRows(ctx, scope, group.rows.map(row => row.id), expectedRevision);
  },
};

export default adapter;
