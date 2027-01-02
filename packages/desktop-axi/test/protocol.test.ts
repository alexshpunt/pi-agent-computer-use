import assert from "node:assert/strict";
import { test } from "node:test";
import { nameFor } from "../src/protocol.ts";

const named = (title: string, number = "t33n3") =>
  nameFor({ DESKTOP_AXI_TITLE: title, DESKTOP_AXI_NUMBER: number, HC_TERMINAL_ID: "t9" });

test("the name of an agent is its title and its number", () => {
  assert.equal(named("Fix the login"), "Fix the login · t33n3");
  assert.equal(named("Fix the login", ""), "Fix the login");
  assert.equal(named(""), "Agent t33n3");
  assert.equal(nameFor({ HC_TERMINAL_ID: "t9" }), "Agent t9");
});

test("the driver accepts each name: the title is cut and the number stays", () => {
  const long = named("Почини вход 🎪 ".repeat(10));
  assert.equal([...long].length, 48);
  assert.match(long, /… · t33n3$/);
  assert.equal(named("Fix\n\tthe \u202elogin\u0007"), "Fix the login · t33n3");
});
