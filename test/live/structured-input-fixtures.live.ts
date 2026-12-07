import { access, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { computerSource } from "../../src/computer-address.ts";
import type { InputPlan } from "../../src/computer-resources.ts";
import { clickPlan, dragPlan, selectPlan, typePlan } from "../../src/computer-tools.ts";
import { runnerFiles } from "../../src/runner.ts";
import type { ComputerResult } from "../../src/session.ts";
import { nativeLaunch, newRun, serveBrowser, verify, type NativeScenarioId, type ScenarioId } from "../fixtures/structured-input/fixture.mjs";
import { at, connectLive, text } from "./remote.ts";

type Run = { id: ScenarioId; run: string; journal: string; window: string };

describe.runIf(process.env.LIVE_MACHINE === "local" && process.platform === "linux")("disposable structured-input scenarios on the Windows host of this WSL", () => {
  let live: Awaited<ReturnType<typeof connectLive>> | undefined;
  let scratch: string | undefined;
  let sandbox: string | undefined;
  let guestRoot: string | undefined;
  const connection = () => {
    if (!live) throw new Error("Live setup did not run.");
    return live;
  };
  const hostDir = () => {
    if (!scratch) throw new Error("No fixture scratch folder.");
    return scratch;
  };

  beforeAll(async () => {
    live = await connectLive();
    const files = runnerFiles(live.runner);
    const temp = await files.native((await live.powershell("[IO.Path]::GetTempPath()")).trim());
    scratch = await mkdtemp(join(temp, "pi-structured-input-"));
    const scripts = join(scratch, "fixture"), journals = join(scratch, "journals");
    await mkdir(scripts);
    await mkdir(journals);
    await copyFile(new URL("../fixtures/structured-input/native.ps1", import.meta.url), join(scripts, "native.ps1"));
    const opened = await live.insert(live.machine, {
      action: "open_sandbox", import: [await files.windows(scripts)], export: await files.windows(journals),
    });
    expect(opened.details.status, text(opened)).toBe("delivered");
    expect(opened.details.sandbox_ref, text(opened)).toBeTruthy(); // Never accept a host desktop fallback.
    sandbox = computerSource("sandbox", opened.details.sandbox_ref!);
    guestRoot = `C:\\pi\\agents\\${opened.details.sandbox_ref}`;
  });

  afterAll(async () => {
    try {
      const closed = await live?.close();
      if (closed) expect(closed.details.status, text(closed)).toBe("closed");
    } finally {
      // A shared Sandbox can keep its mappings until the last guest leaves and the watchdog stops it.
      if (scratch) await rm(scratch, { recursive: true, force: true }).catch(error => {
        if (!["EACCES", "EBUSY", "EPERM"].includes(error.code)) throw error;
        console.warn(`Sandbox mapping still holds ${scratch}; remove this scratch folder after the sandbox stops.`);
      });
    }
  });

  const mustDeliver = (result: ComputerResult) => expect(result.details.status, text(result)).toBe("delivered");
  const action = (window: string, plan: InputPlan) => connection().resources.input(at(window), connection().cwd, plan);

  async function check(run: Run, phase: string, reason: "goal_met" | "goal_not_met", state: Record<string, unknown>) {
    const read = () => verify(run.id, run.run, run.journal);
    await expect.poll(async () => {
      const current = await read();
      return { reason: current.reason, state: current.state };
    }, { timeout: 5000 }).toMatchObject({ reason, state });
    const verdict = await read();
    expect(verdict.passed).toBe(reason === "goal_met");
    console.log("oracle", phase, JSON.stringify(verdict));
  }

  async function native(id: NativeScenarioId, use: (run: Run) => Promise<void>) {
    if (!sandbox || !guestRoot) throw new Error("No isolated guest, no native input.");
    const source = sandbox, address = at(source);
    if (address.kind !== "sandbox") throw new Error("The fixture requires a sandbox address.");
    const run = newRun();
    const name = `${run}.jsonl`;
    const launch = nativeLaunch(id, run, `${guestRoot}\\import\\fixture\\native.ps1`, `${guestRoot}\\export\\${name}`);
    const host = connection();
    const opened = await host.insert(source, { action: "open", path: launch.path, args: launch.args });
    const pid = opened.details.target?.pid ?? opened.details.state?.pid;
    expect(typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0, text(opened)).toBe(true);
    expect(opened.details.sandbox, text(opened)).toBe(address.ref);
    const journal = join(hostDir(), "journals", name);
    try {
      let ref: string | undefined;
      // PowerShell can initially return its console. Only discover the fixture window of the exact guest process we launched.
      await expect.poll(async () => {
        const listed = await host.search(source, launch.title);
        const rows = listed.details.state?.windows;
        const matching = (Array.isArray(rows) ? rows as Record<string, unknown>[] : [])
          .filter(row => row.pid === pid && (row.name ?? row.title) === launch.title && typeof row.window_ref === "string");
        if (matching.length > 1) throw Error("The launched fixture has more than one matching window.");
        ref = matching[0]?.window_ref as string | undefined;
        return ref;
      }, { timeout: 35000 }).toBeDefined();
      const window = computerSource("window", ref!);
      const claim = await host.resources.claim(at(window), host.cwd, true);
      mustDeliver(claim);
      expect(claim.details.sandbox, text(claim)).toBe(address.ref);
      await use({ id, run, journal, window });
    } catch (error) {
      const fixtureError = await readFile(`${journal}.error`, "utf8").catch(() => undefined);
      if (fixtureError) console.error(fixtureError);
      throw error;
    } finally {
      await writeFile(`${journal}.stop`, "", { flag: "wx" });
      await expect.poll(() => access(`${journal}.closed`).then(() => true, () => false), { timeout: 5000 }).toBe(true);
    }
  }

  async function element(window: string, name: string, views = ["ui"]) {
    const view = await connection().read(window, views);
    const target = view.details.ui?.elements.find(item => item.name === name);
    expect(target, JSON.stringify(view.details.ui?.elements ?? text(view))).toBeDefined();
    return { view, target: target! };
  }

  async function semantic(window: string, name: string, command: Record<string, unknown>) {
    const { view, target } = await element(window, name);
    return connection().insert(`computer:observation/${view.details.observation_id}?hint=${encodeURIComponent(target.hint)}`, command);
  }

  async function points(window: string, name: string, ...locations: [number, number][]) {
    const { target } = await element(window, name, ["full"]);
    const rect = target.bounds.window_image;
    expect(rect, name).toBeDefined();
    return locations.map(([x, y]) => ({ x: Math.round(rect!.x + x * rect!.width), y: Math.round(rect!.y + y * rect!.height) }));
  }

  test("native form: authorize success only after apps publish the right values", async () => {
    const starting = async ({ window }: Run) => {
      const field = (await element(window, "Request name")).view.details.ui!.elements.find(e => e.name === "Request name" && e.role === "Edit");
      expect(field).toBeDefined();
      expect(field?.value ?? "").toBe("");
      expect((await element(window, "North")).target.selected).toBe(true);
      expect((await element(window, "File")).target.role).toBe("MenuItem");
    };
    await native("native-form", async run => {
      const { window } = run;
      await starting(run);
      await check(run, "start", "goal_not_met", { committed: null });
      const { view } = await element(window, "Request name");
      const field = view.details.ui!.elements.find(e => e.name === "Request name" && e.role === "Edit")!;
      const fill = await connection().insert(`computer:observation/${view.details.observation_id}?hint=${encodeURIComponent(field.hint)}`,
        { action: "set_value", text: "Orchid Relay" });
      mustDeliver(fill);
      await check(run, "edited without publishing", "goal_not_met", { committed: null });
      const publish = () => action(window, selectPlan({ window, menu: ["File", "Publish"] }));
      mustDeliver(await publish());
      await check(run, "published wrong region", "goal_not_met", { committed: { name: "Orchid Relay", region: "North" } });
      mustDeliver(await semantic(window, "South", { action: "select" }));
      expect((await element(window, "South")).target.selected).toBe(true);
      mustDeliver(await publish());
      console.log("structured paths", "UIA Edit.set_value; UIA South.select; native menu File > Publish");
      await check(run, "published right region", "goal_met", { committed: { name: "Orchid Relay", region: "South" } });
    });
    await native("native-form", async run => {
      await starting(run);
      await check(run, "reset", "goal_not_met", { committed: null });
    });
  });

  test("custom control: the named panel has no Invoke but its drawn ON area handles pointer input", async () => {
    await native("custom-control", async run => {
      const { window } = run;
      await check(run, "start", "goal_not_met", { enabled: false, clicks: 0 });
      const attempt = await semantic(window, "Signal surface", { action: "invoke" });
      expect(attempt.details.status, text(attempt)).toBe("refused");
      expect(attempt.details.action_capability?.code, text(attempt)).toBe("semantic_pattern_unsupported");
      console.log("strict invoke refusal", attempt.details.action_capability?.code);
      await check(run, "after refused Invoke", "goal_not_met", { enabled: false, clicks: 0 });
      const [off, on] = await points(window, "Signal surface", [0.25, 0.5], [0.75, 0.5]);
      mustDeliver(await action(window, clickPlan({ window, ...off, foreground: true })));
      await check(run, "clicked OFF", "goal_not_met", { enabled: false, clicks: 1 });
      mustDeliver(await action(window, clickPlan({ window, ...on, foreground: true })));
      await check(run, "clicked ON", "goal_met", { enabled: true, clicks: 2 });
    });
    await native("custom-control", run => check(run, "reset", "goal_not_met", { enabled: false, clicks: 0 }));
  });

  test("canvas: a tap and backwards stroke fail; a held move from green to blue succeeds", async () => {
    await native("canvas-gesture", async run => {
      const { window } = run;
      await check(run, "start", "goal_not_met", { drawing: false, stroke: null });
      const [green, blue] = await points(window, "Stroke surface", [75 / 440, 0.5], [365 / 440, 0.5]);
      mustDeliver(await action(window, clickPlan({ window, ...green, foreground: true })));
      await check(run, "tap", "goal_not_met", { stroke: { start: "green", end: "green", crossedMiddle: false } });
      mustDeliver(await action(window, dragPlan({ window, from: blue, to: green, duration_ms: 550, foreground: true })));
      await check(run, "backwards", "goal_not_met", { stroke: { start: "blue", end: "green", crossedMiddle: true } });
      mustDeliver(await action(window, dragPlan({ window, from: green, to: blue, duration_ms: 550, foreground: true })));
      await check(run, "green to blue", "goal_met", { drawing: false, stroke: { start: "green", end: "blue", crossedMiddle: true } });
    });
    await native("canvas-gesture", run => check(run, "reset", "goal_not_met", { drawing: false, stroke: null }));
  });

  test("canvas: default and explicit foreground drags report dispatch separately from held motion", async () => {
    for (const delivery of ["background", "foreground"] as const) {
      await native("canvas-gesture", async run => {
        const { window } = run;
        await check(run, delivery + " start", "goal_not_met", { drawing: false, stroke: null });
        const [from, to] = await points(window, "Stroke surface", [75 / 440, 0.5], [365 / 440, 0.5]);
        const receipt = await action(window, dragPlan({ window, from, to, duration_ms: 800, ...(delivery === "foreground" ? { foreground: true } : {}) }));
        console.log("drag receipt", delivery, JSON.stringify({ status: receipt.details.status, attempts: receipt.details.action_attempts,
          capability: receipt.details.action_capability, state: receipt.details.state }));
        mustDeliver(receipt);
        expect(receipt.details.action_attempts).toMatchObject([{ requested_delivery: delivery, outcome: "delivered" }]);
        const oracle = () => verify(run.id, run.run, run.journal);
        await expect.poll(async () => (await oracle()).state, { timeout: 5000 }).toMatchObject({
          drawing: false, stroke: { start: "green", end: "blue" },
        });
        const verdict = await oracle();
        console.log("oracle", delivery + " completed", JSON.stringify(verdict));
        if (delivery === "foreground") {
          expect(receipt.details.action_attempts?.[0].observed_delivery).toBe("foreground");
          expect(verdict.passed).toBe(true);
        } else if (!verdict.passed) {
          expect(receipt.details.action_capability?.limitation).toBe("posted_drag_motion_unverified");
        }
      });
    }
  });

  test("browser form: only the right real form submission passes, with a new Edge profile on reset", async () => {
    const browser = async (use: (run: Run) => Promise<void>) => {
      const host = connection();
      const run = newRun();
      const journal = join(hostDir(), `${run}.jsonl`);
      const server = await serveBrowser(run, journal);
      try {
        const opened = await host.insert(host.machine, { action: "open_browser", browser: "msedge", url: server.url });
        expect(opened.details.status, text(opened)).toBe("observed");
        expect(text(opened)).toContain("disposable profile");
        expect(opened.details.window_ref).toBeTruthy();
        const window = computerSource("window", opened.details.window_ref!);
        try {
          const dom = await host.read(window, ["dom"]);
          expect(dom.details.dom?.tabs.find(tab => tab.active), text(dom)).toMatchObject({ title: server.title, url: server.url });
          expect(text(dom)).toMatch(/textbox "Reservation name"/);
          expect(text(dom)).toMatch(/radio "Standard" \[checked\]/);
          expect(text(dom)).toMatch(/radio "Express"/);
          expect(text(dom)).toMatch(/button "Submit reservation"/);
          expect(text(dom)).toMatch(/status(?: \[ref=[^\]]+\])?: Not submitted/);
          await use({ id: "browser-form", run, journal, window });
        } finally {
          const closed = await host.insert(window, { action: "close" });
          expect(closed.details.status, text(closed)).toBe("closed");
        }
      } finally { await server.close(); }
    };
    await browser(async run => {
      const { window } = run;
      const name = 'getByRole("textbox", { name: "Reservation name" })';
      const express = 'getByRole("radio", { name: "Express" })';
      const submit = 'getByRole("button", { name: "Submit reservation" })';
      await check(run, "start", "goal_not_met", { committed: null });
      mustDeliver(await action(window, typePlan({ window, target: name, text: "Juniper Parcel", replace: true })));
      await check(run, "filled without submitting", "goal_not_met", { committed: null });
      mustDeliver(await action(window, clickPlan({ window, target: submit })));
      await check(run, "submitted Standard", "goal_not_met", { committed: { name: "Juniper Parcel", delivery: "Standard" } });
      mustDeliver(await action(window, clickPlan({ window, target: express })));
      mustDeliver(await action(window, clickPlan({ window, target: submit })));
      console.log("structured paths", "Playwright textbox fill; Express radio click; Submit reservation button click");
      await check(run, "submitted Express", "goal_met", { committed: { name: "Juniper Parcel", delivery: "Express" } });
    });
    await browser(run => check(run, "reset", "goal_not_met", { committed: null }));
  });
});
