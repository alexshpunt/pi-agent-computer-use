import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { assistantMessage, getToolExecution, getToolExecutions, getToolResultText, PiIntegrationTest,
  testArtifactsDir, text, toolCall } from "pi-coding-agent-test";
import { expect, test } from "vitest";
import { nestedCalls, SCRIPT_HELPERS } from "./fixtures/standalone-computer.ts";
import { expectAttemptParity, SCRIPT_ATTEMPTS } from "./fixtures/action-attempt-receipts.ts";

test("real Pi distinguishes direct native delivery, a clean retry and outcomes that are unsafe to replay", async () => {
  await mkdir(".tmp/cua-gestures", { recursive: true });
  const cwd = await mkdtemp(path.resolve(".tmp/cua-gestures/pi-contract-")); const log = path.join(cwd, "calls.jsonl");
  await mkdir(path.join(cwd, ".pi"));
  await writeFile(path.join(cwd, ".pi/computer-use.json"), JSON.stringify({
    command: process.execPath, args: [path.resolve("test/fixtures/complete-input-driver.mjs"), log],
  }));
  const code = `${SCRIPT_HELPERS}${SCRIPT_ATTEMPTS}
const opened = await openApp("Notepad");
if (opened.outcome !== "observed" || !opened.window || !opened.observation) throw Error("Open returned no window and observation");
if (!(await windows()).includes(opened.window)) throw Error("Discovery lost the opened window");
const press = (key, extra) => tools.computer_press({window:opened.window,key,...extra});
for (const [key, mode, operation] of [["a", "background", "press_key"], ["shift+b", "background", "hotkey"], ["c", "foreground", "press_key"]]) {
 const done = await press(key, { foreground: mode === "foreground" });
 const [sent] = attempts(done, 1);
 if (done.outcome !== "delivered" || sent.operation !== operation || sent.step !== 0 || sent.attempt !== 0 ||
     sent.requested_route !== "native_input" || sent.observed_route !== "native_input" ||
     sent.requested_delivery !== mode || sent.observed_delivery !== mode || sent.outcome !== "delivered")
  throw Error("Wrong direct key attempt: " + JSON.stringify(sent));
}
const drag = await tools.computer_drag({window:opened.window,from:{x:30,y:40},to:{x:100,y:80},duration_ms:100});
if (drag.outcome !== "delivered" || attempts(drag, 1)[0].operation !== "drag") throw Error("Drag receipt missing: " + drag.text);
const partial = await press("escape");
if (partial.outcome !== "unknown" || partial.effect !== "unknown" || attempts(partial, 1)[0].outcome !== "unknown")
 throw Error("Partial key reported as " + partial.outcome);
const refused = await press("delete");
if (refused.outcome !== "refused" || refused.effect !== "not-applied") throw Error("Native refusal reported as " + refused.outcome);
const [first, retry] = attempts(refused, 2);
if (first.outcome !== "refused" || first.attempt !== 0 || first.step !== 0 || first.requested_delivery !== "background" ||
    retry.outcome !== "refused" || retry.attempt !== 1 || retry.step !== 0 || retry.requested_delivery !== "foreground" ||
    retry.observed_delivery !== "unknown") throw Error("Clean retry was not reported within the same step");
const blocked = await press("F12");
const [barrier] = attempts(blocked, 1);
if (blocked.outcome !== "refused" || blocked.effect !== "not-applied" || barrier.code !== "background_uipi_blocked" ||
    barrier.observed_route !== "unknown" || barrier.observed_delivery !== "unknown" || barrier.outcome !== "refused")
 throw Error("Integrity refusal acquired false delivery evidence or a retry");
text("Complete input attempts passed");`;
  try {
    const result = await new PiIntegrationTest({
      testName: "complete-input", artifactsDir: testArtifactsDir(import.meta.filename), cwd,
      extensions: [path.resolve("test/fixtures/display-extension.ts")], isolateUserResources: true,
      tools: ["codemode", "computer_delete"],
      conversation: [
        assistantMessage([toolCall({ id: "sequence", name: "codemode", arguments: { code } })], { stopReason: "toolUse" }),
        assistantMessage([toolCall({ id: "close", name: "computer_delete", arguments: { path: "computer:session" } })], { stopReason: "toolUse" }),
        assistantMessage([text("Done")]),
      ],
    }).run("Send fixture keys and a drag over synthetic MCP. Never use a real desktop or replay uncertain input.");
    expect(getToolExecution(result, "sequence").isError, getToolResultText(result, "sequence")).toBe(false);
    expect(getToolResultText(result, "sequence")).toContain("Complete input attempts passed");
    expectAttemptParity(getToolExecutions(result), "sequence", 7);
    const nested = nestedCalls(getToolExecutions(result), "sequence");
    const [opened, discovery] = nested;
    expect(discovery.computer.state.windows[0].source_identity).toEqual(opened.computer.source_identity);
    expect(opened.computer.source.identity.session_id).toBe(opened.computer.source_identity.identity.session_id);
    expect(opened.computer.source.membership).toMatchObject({ monitor_id: null, virtual_desktop_id: null });
    const presses = nested.filter(call => call.name === "computer_press").map(call => call.computer);
    expect(presses.map(item => item.status)).toEqual(["delivered", "delivered", "delivered", "unknown", "refused", "refused"]);
    expect(presses[4].action_capability).toMatchObject({ background: "unavailable", foreground: "suggested" });
    const calls = (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line));
    const input = calls.filter(c => ["press_key", "hotkey", "drag"].includes(c.name));
    expect(input.map(c => c.name)).toEqual(["press_key", "hotkey", "press_key", "drag", "press_key", "press_key", "press_key", "press_key"]);
    expect(input.map(c => c.arguments.key ?? c.arguments.keys)).toEqual(["a", ["shift", "b"], "c", undefined, "escape", "delete", "delete", "f12"]);
    expect(input.map(c => c.arguments.target)).toEqual(Array(8).fill({ kind: "window", pid: 42, window_id: 91 }));
    // Only the clean background refusal for Delete is eligible for a foreground retry.
    expect(input.map(c => c.arguments.delivery_mode)).toEqual(["background", "background", "foreground", "background", "background", "background", "foreground", "background"]);
    expect(calls.some(c => c.name === "bring_to_front")).toBe(false);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});
