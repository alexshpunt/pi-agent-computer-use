import assert from "node:assert/strict";
import { test } from "node:test";
import { CommandError } from "../src/errors.ts";
import { stepsOf, strokesOf } from "../src/timeline.ts";

const usage = (error: unknown) => error instanceof CommandError && error.code === "usage";
const played = (...steps: string[]) =>
  stepsOf(steps).events.map(({ at_ms, type, ...rest }) =>
    [at_ms, type, ...Object.values(rest)].join(" "),
  );

test("the pressure of a pen changes evenly between two points", () => {
  const { events } = strokesOf(["0,0,0", "600,0,1"]);
  assert.equal(events[0]!.type, "pen_down");
  assert.equal(events.at(-1)!.type, "pen_up");
  for (const { x, pressure } of events)
    assert.ok(Math.abs(Number(pressure) - Number(x) / 600) < 1e-9);
  const xs = events.map(({ x }) => Number(x));
  for (const [index, x] of xs.slice(1).entries()) {
    assert.ok(x >= xs[index]! && x - xs[index]! <= 10);
    assert.ok(Number(events[index + 1]!.at_ms) > Number(events[index]!.at_ms));
  }
});

test("a stroke goes through each of its points, and lift starts the next stroke", () => {
  const { events, points, strokes } = strokesOf(["10,10", "90,10", "90,90", "lift", "50,50,1"]);
  assert.equal(strokes, 2);
  assert.deepEqual(
    events.filter(({ type }) => type !== "pen_move").map(({ type, x, y }) => [type, x, y]),
    [
      ["pen_down", 10, 10],
      ["pen_up", 90, 90],
      ["pen_down", 50, 50],
      ["pen_up", 50, 50],
    ],
  );
  assert.ok(events.some(({ x, y }) => x === 90 && y === 10));
  assert.equal(points.length, 4);
});

test("a pen has a tilt, an eraser and a button", () => {
  const { events } = strokesOf(["10,10,0.5,-30,40", "20,10,0.5,-30,40"], {
    eraser: true,
    barrel: true,
  });
  for (const { tilt_x, tilt_y, eraser, barrel } of events)
    assert.deepEqual([tilt_x, tilt_y, eraser, barrel], [-30, 40, true, true]);
});

test("a wrong stroke is refused", () => {
  for (const wrong of [
    "",
    "10",
    "10,x",
    "10,,1",
    "10,10,2",
    "10,10,-0.1",
    "10,10,1,5",
    "10,10,1,91,0",
    "lift",
    "10,10 lift",
    "0,0 90000,0",
  ])
    assert.throws(() => strokesOf(wrong.split(" ")), usage, wrong);
});

test("a key stays down while others are pressed", () => {
  assert.deepEqual(played("hold:w", "wait:500", "Space:100", "release:w"), [
    "0 key_down w",
    "500 key_down space",
    "600 key_up space",
    "630 key_up w",
  ]);
});

test("everything that is still held is released after the last wait", () => {
  assert.deepEqual(played("hold:Shift", "hold:mouse-left", "wait:300"), [
    "0 key_down shift",
    "0 button_down left",
    "300 button_up left",
    "300 key_up shift",
  ]);
});

test("the keys of a chord go down in order and up in the other order", () => {
  assert.deepEqual(played("Control+mouse-right:200"), [
    "0 key_down ctrl",
    "0 button_down right",
    "200 button_up right",
    "200 key_up ctrl",
  ]);
});

test("a slow move of the mouse has the exact distance and time", () => {
  const { events } = stepsOf(["by:301,-7:400", "a"]);
  const moves = events.filter(({ type }) => type === "move_relative");
  const sum = (axis: string) => moves.reduce((all, move) => all + Number(move[axis]), 0);
  assert.deepEqual([sum("dx"), sum("dy")], [301, -7]);
  assert.ok(moves.length > 10);
  assert.equal(events.find(({ type }) => type === "key_down")!.at_ms, 400);
});

test("the mouse goes to a point and turns its wheel", () => {
  assert.deepEqual(played("to:120,80", "wheel:-3"), ["0 move 120 80", "0 wheel -3"]);
  assert.deepEqual(stepsOf(["to:120,80"]).points, [{ x: 120, y: 80 }]);
});

test("a wrong step is refused", () => {
  for (const wrong of [
    "",
    "wait:500",
    "wait:x a",
    "foo",
    "hold:500",
    "F13",
    "!",
    "w:fast",
    "to:5",
    "to:1,2:300",
    "by:1,2,3",
    "wheel:0",
    "wheel:1.5",
    "wheel:51",
    "hold:w w",
    "release:w",
    "hold:w wait:200000",
  ])
    assert.throws(() => stepsOf(wrong.split(" ")), usage, wrong);
});
