import { expect, test } from "vitest";
import { connectToWindows } from "../src/connection.js";

test.each([
  [["open", "example.com"]],
  [["--auto-connect", "false", "open", "example.com"]],
  [["--cdp", "wss://browser.example.com/session", "snapshot"]],
  [["connect", "wss://browser.example.com/session"]],
])("agent-browser gets %j as it is", async (args) => {
  expect(await connectToWindows(args)).toEqual(args);
});
