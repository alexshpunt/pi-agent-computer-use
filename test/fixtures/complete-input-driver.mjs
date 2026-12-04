import { appendFileSync } from "node:fs";
import sharp from "sharp";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { agentCursor } from "./agent-cursor.mjs";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

// Deterministic MCP input receipts, not evidence of native application behavior.
const log = process.argv[2];
const captureDrag = process.argv[3] === "capture-drag";
let resize = false;
const semantic = process.argv[3] === "semantic";
let fieldValue = "initial fixture value";
let capture; let captureCount = 0;
const image = await sharp({ create: { width: 500, height: 350, channels: 3, background: "white" } }).png().toBuffer();
const windows = [];
const server = new Server({ name: "cua-driver", version: "0.33.2" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [] }));
server.setRequestHandler(CallToolRequestSchema, async ({ params: { name, arguments: args = {} } }) => {
  const cursor = agentCursor(name, args); if (cursor) return cursor;
  appendFileSync(log, JSON.stringify({ name, arguments: args }) + "\n");
  let state; let pixels;
  if (name === "fixture_identity") state = { identity: "owned-lifetime" };
  else if (name === "list_apps") state = { apps: [{ name: "Notepad", launch_path: "fixture-notepad" }] };
  else if (name === "launch_app") { windows.push({ pid: 42, window_id: 91, app_name: "Notepad", bounds: { x: 10, y: 20, width: 1000, height: 700 } }); state = { pid: 42 }; }
  else if (name === "list_windows") {
    if (resize) { windows[0].bounds.width = 1200; resize = false; }
    state = { windows };
  }
  else if (name === "get_window_state") {
    state = { window_bounds: windows[0].bounds, screenshot_width: 500, screenshot_height: 350, capture_id: "once",
      elements: [{ element_token: "field", role: "textbox", label: "Field", actions: ["type_text"],
        ...(semantic ? { value: fieldValue, enabled: true, screenshot_frame: { x: 40, y: 30, w: 100, h: 20 } } : {}) }] };
    if (semantic) {
      state.elements_complete = true;
      state.elements.push({ element_token: "plain", role: "button", label: "Plain button", enabled: true,
        screenshot_frame: { x: 40, y: 70, w: 100, h: 20 } });
    }
    pixels = args.include_screenshot === false ? undefined : image;
    if (captureDrag) {
      capture = { id: `capture-${++captureCount}`, width: windows[0].bounds.width };
      state.capture_id = capture.id;
    }
  } else if (semantic && name === "click") {
    state = args.uia_only ? args.element_token === "plain"
      ? { effect: "refused", code: "background_unavailable" }
      : { effect: "unverifiable", route: "accessibility", delivery: { mode: "background" } }
      : { effect: "unverifiable", route: "posted", delivery: { mode: args.delivery_mode } };
  } else if (semantic && name === "semantic_action") {
    if (args.operation === "set_value" && args.value !== "provider-failure") fieldValue = args.value;
    state = args.value === "provider-failure"
      ? { status: "unknown", code: "semantic_provider_failed", attempted: true, route: "accessibility", fallback: false }
      : { operation: args.operation, pattern: args.operation === "select" ? "selection_item" : args.operation === "set_value" ? "value" : "invoke",
        route: "accessibility", effect: "unverifiable", delivery: { mode: "background" } };
  } else if (name === "fixture_key_hold") { state = {
    effect: args.keys.includes("escape") ? "partial" : "unverifiable",
    summary: args.keys.includes("escape") ? "Windows key hold: pressed=[escape], keys_released=false, pointer_prefix=[(1, true, false)]." : "Windows key hold: pressed=[shift,w], keys_released=true, duration_ms=500, held_ms=501.",
  };
  } else if (name === "fixture_held_path") { state = {
    effect: "partial", delivery: { delivered_count: 2 }, summary: "2/4 points; pressed=true released=true",
  };
  } else if (captureDrag && name === "drag") {
    state = !capture || args.capture_id !== capture.id
      ? { effect: "refused", code: "capture_not_found" }
      : capture.width !== windows[0].bounds.width
        ? { effect: "refused", code: "capture_frame_mismatch" }
        : { effect: "unverifiable", route: "synthetic_events", delivery: { mode: args.delivery_mode } };
    if (state.effect !== "refused") capture = undefined;
  } else if (semantic && name === "press_key" && args.key === "return" && args.element_token === "field") {
    fieldValue = "submitted " + fieldValue;
    state = { effect: "unverifiable", route: "synthetic_events", delivery: { mode: args.delivery_mode } };
  } else if (name === "press_key" && args.key === "f12") {
    state = { effect: "refused", code: "background_uipi_blocked", escalation: { recommended: "foreground" } };
  } else if (["press_key", "hotkey", "type_text", "drag"].includes(name)) state = {
    effect: args.key === "escape" ? "partial" : args.key === "delete" ? "refused" : "unverifiable",
    ...(args.key === "delete" ? { code: "background_unavailable", event_kind: "keystroke", escalation: { recommended: "foreground" } }
      : { route: "synthetic_events", delivery: { mode: args.delivery_mode } }),
  };
  else throw Error("Unexpected dispatch " + name);
  // The window grows outside the agent's input: the next window listing after "r" applies it, after every capture of the press.
  if (captureDrag && name === "press_key" && args.key === "r") resize = true;
  return { structuredContent: state, content: [{ type: "text", text: JSON.stringify(state) },
    ...(pixels ? [{ type: "image", data: pixels.toString("base64"), mimeType: "image/png" }] : [])] };
});
await server.connect(new StdioServerTransport());
