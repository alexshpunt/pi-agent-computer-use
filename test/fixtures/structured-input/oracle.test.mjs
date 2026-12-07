import assert from "node:assert/strict";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { nativeLaunch, newRun, serveBrowser, verify } from "./fixture.mjs";

async function journal(t) {
  const root = await mkdtemp(join(tmpdir(), "pi-structured-oracle-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return join(root, "state.jsonl");
}

test("the latest complete record must be app state for this scenario and run", async t => {
  const file = await journal(t);
  const scenario = "custom-control", run = newRun();
  const verdict = (id = run) => verify(scenario, id, file);
  assert.equal((await verdict()).reason, "no_app_state");
  const record = (state, id = run) => JSON.stringify({ scenario, run: id, state });
  await writeFile(file, record({ enabled: true }) + "\n");
  assert.equal((await verdict()).passed, true);
  assert.equal((await verdict(newRun())).reason, "app_state_mismatch");
  assert.equal((await verify("canvas-gesture", run, file)).reason, "app_state_mismatch");
  await appendFile(file, record({ enabled: false }));
  assert.equal((await verdict()).reason, "app_state_incomplete");
  await appendFile(file, "\n");
  assert.equal((await verdict()).reason, "goal_not_met");
  await appendFile(file, "broken state\n");
  await assert.rejects(verdict(), SyntaxError);
});

test("canvas requires one completed stroke in the requested direction with a held middle move", async t => {
  const file = await journal(t);
  const scenario = "canvas-gesture", run = newRun();
  const valid = { start: "green", end: "blue", crossedMiddle: true };
  for (const [state, expected] of [
    [{ drawing: false, stroke: null }, false],
    [{ drawing: true, stroke: valid }, false],
    [{ drawing: false, stroke: { ...valid, start: "blue", end: "green" } }, false],
    [{ drawing: false, stroke: { ...valid, crossedMiddle: false } }, false],
    [{ drawing: false, stroke: valid }, true],
  ]) {
    await writeFile(file, JSON.stringify({ scenario, run, state }) + "\n");
    assert.equal((await verify(scenario, run, file)).passed, expected);
  }
});

test("the browser oracle reads committed form data rather than a route claim", async t => {
  const file = await journal(t);
  const run = newRun();
  const browser = await serveBrowser(run, file);
  t.after(browser.close);
  const verdict = () => verify("browser-form", run, file);
  const submit = delivery => fetch(browser.url, {
    method: "POST", redirect: "manual", body: new URLSearchParams({ name: "Juniper Parcel", delivery }),
  });
  assert.equal((await verdict()).reason, "goal_not_met");
  assert.equal((await submit("Unlisted")).status, 400);
  assert.deepEqual((await verdict()).state, { committed: null });
  assert.equal((await submit("Standard")).status, 303);
  assert.equal((await verdict()).passed, false);
  assert.equal((await submit("Express")).status, 303);
  assert.equal((await verdict()).passed, true);
  await assert.rejects(serveBrowser(newRun(), file), { code: "EEXIST" });
});

test("the native launcher rejects unsupported targets and emits literal argument boundaries", () => {
  const run = newRun();
  assert.throws(() => nativeLaunch("browser-form", run, "x", "y"), /Use serve/);
  const script = "C:\\Fixture Folder\\native.ps1";
  const file = "C:\\App Export\\state.jsonl";
  const launch = nativeLaunch("native-form", run, script, file);
  assert.equal(launch.title, `Structured Input / native-form / ${run}`);
  assert.deepEqual(launch.args.slice(5), ["-File", script, "-Scenario", "native-form", "-Run", run, "-Journal", file]);
});
