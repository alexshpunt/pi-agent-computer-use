import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { assistantMessage, getToolExecution, getToolExecutions, getToolResultText, PiIntegrationTest, testArtifactsDir, text, toolCall } from "pi-coding-agent-test";
import { expect, test } from "vitest";
import { nestedCalls, SCRIPT_HELPERS } from "./fixtures/standalone-computer.ts";
import { expectAttemptParity, SCRIPT_ATTEMPTS } from "./fixtures/action-attempt-receipts.ts";

// Protects the real Pi schema/Codemode/session/MCP boundary and observes a synthetic control's state independently.
test("real Pi distinguishes UIA, fallback and separate submit steps without claiming an app effect", async () => {
  await mkdir(".tmp/lpt-626", { recursive: true });
  const cwd = await mkdtemp(path.resolve(".tmp/lpt-626/pi-semantic-")); const log = path.join(cwd, "calls.jsonl");
  await mkdir(path.join(cwd, ".pi"));
  await writeFile(path.join(cwd, ".pi/computer-use.json"), JSON.stringify({ command: process.execPath,
    args: [path.resolve("test/fixtures/complete-input-driver.mjs"), log, "semantic"] }));
  // The peer names its semantic control with the fixed native token "field".
  const code = `${SCRIPT_HELPERS}${SCRIPT_ATTEMPTS}
const opened=await openApp("Notepad");
const readUI=async()=>{
 const view=await tools.computer_read({path:opened.window,views:["ui"]});
 if(typeof view!=="string")throw Error("UI-only returned pixels");
 return view;
};
const ref=async()=>hints(await readUI())[0];
// computer_select without values selects the element; computer_type with replace sets its value.
const steps=[["computer_select",{}],["computer_type",{text:"new value",replace:true}]];
for(const [tool,args] of steps) {
 const target=await ref();
 const done=await tools[tool]({window:opened.window,target,...args});
 if(done.outcome!=="delivered")throw Error("Semantic completion lost: "+done.text);
 const [semantic]=attempts(done,1);
 if(semantic.operation!=="semantic_action"||semantic.requested_route!=="native_uia"||semantic.observed_route!=="native_uia"||
    semantic.requested_delivery!=="not_applicable"||semantic.observed_delivery!=="background"||semantic.outcome!=="delivered")
  throw Error("Wrong semantic attempt: "+JSON.stringify(semantic));
 const replay=await tools[tool]({window:opened.window,target,...args});
 if(replay.outcome!=="refused"||replay.action_attempts?.length)throw Error("Spent ref replayed");
}
const target=await ref();
const failed=await tools.computer_type({window:opened.window,target,text:"provider-failure",replace:true});
const [unknown]=attempts(failed,1);
if(failed.outcome!=="unknown"||failed.effect!=="unknown"||unknown.outcome!=="unknown"||unknown.code!=="semantic_provider_failed"||
 unknown.observed_route!=="native_uia"||unknown.observed_delivery!=="unknown"||(await tools.computer_type({window:opened.window,target,text:"provider-failure",replace:true})).outcome!=="refused")
 throw Error("Provider uncertainty was lost or replayed");
const before=await readUI();
if(!before.includes("| Field | new value |"))throw Error("Fresh read did not see the fixture value");
const clicked=await tools.computer_click({window:opened.window,target:hints(before)[0]});
const [uia]=attempts(clicked,1);
if(clicked.outcome!=="delivered"||uia.operation!=="click"||uia.requested_route!=="native_uia"||uia.observed_route!=="native_uia")
 throw Error("Missing UIA click delivery");
const fallback=await tools.computer_click({window:opened.window,target:hints(await readUI())[1]});
const [refused,retry]=attempts(fallback,2);
if(fallback.outcome!=="delivered"||refused.step!==0||refused.attempt!==0||refused.requested_route!=="native_uia"||
 refused.observed_route!=="unknown"||refused.observed_delivery!=="unknown"||refused.code!=="background_unavailable"||refused.outcome!=="refused"||
 retry.step!==0||retry.attempt!==1||retry.requested_route!=="native_input"||retry.observed_route!=="native_input"||
 retry.observed_delivery!=="background"||retry.outcome!=="delivered")throw Error("Fallback was not recorded as two attempts of one step");
const mixed=await tools.computer_type({window:opened.window,target:await ref(),text:"mixed value",replace:true,submit:true});
const [replace,submit]=attempts(mixed,2);
if(mixed.outcome!=="delivered"||replace.step!==0||replace.attempt!==0||replace.observed_route!=="native_uia"||
 submit.step!==1||submit.attempt!==0||submit.observed_route!=="native_input"||submit.operation!=="press_key")
 throw Error("Submit was not recorded as a separate step");
if(!(await readUI()).includes("| Field | submitted mixed value |"))throw Error("Fresh read did not see the submitted fixture state");
text("Strict semantic intents, ordered attempts and independent readback passed");`;
  try {
    const result = await new PiIntegrationTest({ testName: "strict-semantic-actions", artifactsDir: testArtifactsDir(import.meta.filename), cwd,
      extensions: [path.resolve("test/fixtures/semantic-actions-extension.ts")], isolateUserResources: true,
      tools: ["codemode", "computer_delete"],
      conversation: [assistantMessage([toolCall({ id: "semantic", name: "codemode", arguments: { code } })], { stopReason: "toolUse" }),
        assistantMessage([toolCall({ id: "close", name: "computer_delete", arguments: { path: "computer:session" } })], { stopReason: "toolUse" }),
        assistantMessage([text("Done")])],
    }).run("Exercise ordered attempts and readback on synthetic MCP controls only. Never use a real desktop.");
    expect(getToolExecution(result, "semantic").isError, getToolResultText(result, "semantic")).toBe(false);
    expect(getToolResultText(result, "semantic")).toContain("Strict semantic intents, ordered attempts and independent readback passed");
    expectAttemptParity(getToolExecutions(result), "semantic", 6);
    const dispatched = nestedCalls(getToolExecutions(result), "semantic").filter(call => call.computer.action_capability?.native_tool === "semantic_action").map(call => call.computer);
    expect(dispatched.map(item => item.status)).toEqual(["delivered", "delivered", "unknown"]);
    for (const item of dispatched.slice(0, 2)) expect(item.action_capability.semantic.app_effect).toBe("unverified");
    expect(dispatched[2].state.attempted).toBe(true);
    const calls = (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line));
    const actions = calls.filter(c => !["list_apps", "list_windows", "launch_app", "fixture_identity", "get_window_state"].includes(c.name));
    expect(actions.map(c => c.name)).toEqual(["semantic_action", "semantic_action", "semantic_action", "click", "click", "click", "semantic_action", "press_key"]);
    expect(actions.slice(0, 3).map(c => c.arguments)).toEqual(["select", "set_value", "set_value"].map((operation, i) => ({
      pid: 42, window_id: 91, element_token: "field", operation,
      ...(operation === "set_value" ? { value: i === 2 ? "provider-failure" : "new value" } : {}),
    })));
    expect(actions.slice(3).map(c => c.arguments)).toEqual([
      expect.objectContaining({ uia_only: true, element_token: "field", delivery_mode: "background" }),
      expect.objectContaining({ uia_only: true, element_token: "plain", delivery_mode: "background" }),
      expect.objectContaining({ delivery_mode: "background" }),
      expect.objectContaining({ operation: "set_value", value: "mixed value", element_token: "field" }),
      expect.objectContaining({ key: "return", element_token: "field", delivery_mode: "background" }),
    ]);
    expect(actions[5].arguments).not.toHaveProperty("uia_only");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});
