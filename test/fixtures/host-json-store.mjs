// Stand-in for the settings host's own store, which hands every adapter `ctx.JsonStore` and `ctx.SettingsError`.
// It is a copy of `settings-host/src/json-store.mjs` in the Pierdr repository (lock directory `<file>.lock`, the same
// convention as proper-lockfile that Computer Use uses; revision = content hash; compare-and-swap under the lock; atomic
// replace) with the host's `SettingsError` reduced to what an adapter sees. Keep it in step with the host when that changes.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rmdir, stat, open, unlink } from "node:fs/promises";
import path from "node:path";

export class SettingsError extends Error {
  constructor(code, message, details) {
    super(message);
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const revisionOf = text => "r1:" + createHash("sha256").update(text ?? "").digest("hex").slice(0, 24);

const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 3_000;

const isStale = async dir => Date.now() - (await stat(dir)).mtimeMs > LOCK_STALE_MS;

async function breakStale(lockDir) {
  const breakDir = lockDir + ".break";
  try { await mkdir(breakDir); }
  catch (error) {
    if (error?.code !== "EEXIST") throw error;
    try {
      if (await isStale(breakDir)) {
        const grave = `${breakDir}.${randomUUID()}.old`;
        await rename(breakDir, grave).then(() => rmdir(grave), () => {});
      }
    } catch { /* the breaker finished meanwhile */ }
    return;
  }
  try {
    if (await isStale(lockDir)) await rmdir(lockDir);
  } catch { /* gone, or replaced by a fresh lock: nothing to break */ }
  finally { await rmdir(breakDir).catch(() => {}); }
}

async function acquire(lockDir) {
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try { await mkdir(lockDir); return; }
    catch (error) {
      if (error?.code !== "EEXIST") throw new SettingsError("WRITE_FAILED", "The settings file cannot be locked.");
      try {
        if (await isStale(lockDir)) { await breakStale(lockDir); continue; }
      } catch { continue; }
      if (Date.now() > deadline) throw new SettingsError("LOCKED", "Another writer holds the settings file; try again.");
      await new Promise(resolve => setTimeout(resolve, 15 + Math.random() * 25));
    }
  }
}

export class JsonStore {
  constructor(file, io = {}) {
    this.file = file;
    this.rename = io.rename ?? rename;
  }

  async read() {
    let text;
    try { text = await readFile(this.file, "utf8"); }
    catch (error) {
      if (error?.code === "ENOENT") return { exists: false, object: {}, revision: revisionOf("") };
      throw new SettingsError("STORE_INVALID", "The settings file cannot be read.", { code: error?.code });
    }
    let object;
    try { object = JSON.parse(text.replace(/^\uFEFF/, "")); } catch { throw new SettingsError("STORE_INVALID", "The settings file is not valid JSON; nothing was changed."); }
    if (!object || typeof object !== "object" || Array.isArray(object)) throw new SettingsError("STORE_INVALID", "The settings file is not a JSON object; nothing was changed.");
    return { exists: true, object, revision: revisionOf(text) };
  }

  async update(expectedRevision, mutate) {
    const lockDir = this.file + ".lock";
    await mkdir(path.dirname(this.file), { recursive: true });
    await acquire(lockDir);
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      const current = await this.read();
      if (expectedRevision !== undefined && current.revision !== expectedRevision) {
        throw new SettingsError("STALE_REVISION", "The settings changed since they were read.", { currentRevision: current.revision });
      }
      const next = structuredClone(current.object);
      mutate(next);
      const text = JSON.stringify(next, null, 2) + "\n";
      let mode = 0o600;
      try { mode = (await stat(this.file)).mode & 0o777; } catch { /* new file */ }
      const handle = await open(temporary, "wx", mode);
      try { await handle.writeFile(text); await handle.sync(); } finally { await handle.close(); }
      try { await this.rename(temporary, this.file); }
      catch (error) { throw new SettingsError("WRITE_FAILED", "The settings file could not be replaced; the previous value is kept.", { code: error?.code }); }
      return { revision: revisionOf(text), object: next };
    } finally {
      await unlink(temporary).catch(() => {});
      await rmdir(lockDir).catch(() => {});
    }
  }
}
