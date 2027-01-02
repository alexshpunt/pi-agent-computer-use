import type { Point } from "./desktop.ts";
import type { Data } from "./driver.ts";
import { CommandError } from "./errors.ts";
import { chordOf } from "./keys.ts";

/** Input at exact times. The driver sends it in one call and releases everything at its end. */
export interface Timeline {
  events: Data[];
  /** The points of the last screenshot that the input goes to. */
  points: Point[];
  duration: number;
}

const MAX_EVENTS = 5_000;
const MAX_MS = 120_000;

const wrong = (message: string, help?: string) => new CommandError(message, help, "usage");

function checked(timeline: Timeline): Timeline {
  if (timeline.events.length > MAX_EVENTS || timeline.duration > MAX_MS)
    throw wrong(
      `This is too long for one command: ${timeline.events.length} events in ${Math.ceil(timeline.duration / 1000)} s. At most ${MAX_EVENTS} events and ${MAX_MS / 1000} s.`,
      "Divide it into several commands.",
    );
  return timeline;
}

// A hand moves a pen so, and programs draw each pixel between two points of it.
const PEN_STEP_PIXELS = 6;
const PEN_STEP_MS = 5;
const PEN_LIFT_MS = 60;
const PEN_FORM = "pen WINDOW x,y,PRESSURE x,y,PRESSURE ... [lift x,y,PRESSURE ...]";

type PenPoint = [x: number, y: number, pressure: number, tiltX: number, tiltY: number];

function penPointOf(text: string): PenPoint {
  const numbers = text.split(",").map((part) => (part.trim() === "" ? Number.NaN : Number(part)));
  const [x = 0, y = 0, pressure = 0.5, tiltX = 0, tiltY = 0] = numbers;
  if (![2, 3, 5].includes(numbers.length) || !numbers.every(Number.isFinite))
    throw wrong(
      `${JSON.stringify(text)} is not a point of a pen. Nothing was sent.`,
      `Write it so: desktop-axi ${PEN_FORM}`,
    );
  if (pressure < 0 || pressure > 1)
    throw wrong(`The pressure in ${text} must be from 0 to 1. Nothing was sent.`);
  if (Math.abs(tiltX) > 90 || Math.abs(tiltY) > 90)
    throw wrong(`The tilt in ${text} must be from -90 to 90 degrees. Nothing was sent.`);
  return [x, y, pressure, tiltX, tiltY];
}

/** The points on the way from one point to the next one, without the first. Pressure and tilt change evenly. */
function between(from: PenPoint, to: PenPoint): PenPoint[] {
  const distance = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const steps = Math.max(1, Math.ceil(distance / PEN_STEP_PIXELS));
  return Array.from(
    { length: steps },
    (_, step) =>
      from.map((value, index) => value + ((to[index]! - value) * (step + 1)) / steps) as PenPoint,
  );
}

/** Reads strokes such as `10,10,0.2 90,90,1 lift 50,50`. */
export function strokesOf(
  args: string[],
  pen: { eraser?: boolean; barrel?: boolean } = {},
): Timeline & { strokes: number } {
  const strokes: PenPoint[][] = [[]];
  for (const arg of args)
    if (arg === "lift") strokes.push([]);
    else strokes.at(-1)!.push(penPointOf(arg));
  if (strokes.some((stroke) => !stroke.length)) throw wrong(`Write it so: desktop-axi ${PEN_FORM}`);

  const events: Data[] = [];
  let at = 0;
  const add = (type: string, [x, y, pressure, tiltX, tiltY]: PenPoint) =>
    events.push({
      at_ms: at,
      type,
      x,
      y,
      pressure,
      tilt_x: Math.round(tiltX),
      tilt_y: Math.round(tiltY),
      ...pen,
    });
  for (const stroke of strokes) {
    add("pen_down", stroke[0]!);
    for (const [index, point] of stroke.entries())
      for (const step of index ? between(stroke[index - 1]!, point) : []) {
        at += PEN_STEP_MS;
        add("pen_move", step);
      }
    at += PEN_STEP_MS;
    add("pen_up", stroke.at(-1)!);
    at += PEN_LIFT_MS;
  }
  const points = strokes.flat().map(([x, y]) => ({ x, y }));
  return { ...checked({ events, points, duration: at }), strokes: strokes.length };
}

const TAP_MS = 50;
const AFTER_MS = 30;
const MOVE_STEP_MS = 10;
const STEP_HELP =
  "A step is KEY, KEY:MS, hold:KEY, release:KEY, wait:MS, to:x,y, by:dx,dy, by:dx,dy:MS or wheel:N. Such as: hold:w wait:500 Space wait:500 release:w";

const BUTTONS: Record<string, string> = {
  "mouse-left": "left",
  "mouse-right": "right",
  "mouse-middle": "middle",
  "mouse-x1": "x1",
  "mouse-x2": "x2",
};

/**
 * The keys as they are on the keyboard. The driver takes an unknown name for its first letter and does not add Shift for
 * `!`, so these names must not get there.
 */
const KEY =
  /^(?:[a-z0-9\-=[\]\\;',./`]|return|tab|escape|space|backspace|delete|insert|home|end|pageup|pagedown|up|down|left|right|f[1-9]|f1[0-2]|ctrl|shift|alt|win|capslock|numlock)$/u;

function keysOf(text: string, step: string): string[] {
  // chordOf reads an empty text as the space bar.
  const { modifiers, key } = chordOf(text || "nothing");
  if (!(key in BUTTONS) && !KEY.test(key))
    throw wrong(`There is no key for ${JSON.stringify(step)}. Nothing was sent.`, STEP_HELP);
  return [...modifiers, key];
}

/** Reads steps such as `hold:w wait:500 Space release:w`. Each step starts when the one before it ends. */
export function stepsOf(args: string[]): Timeline {
  const events: Data[] = [];
  const points: Point[] = [];
  const held = new Set<string>();
  let at = 0;
  const add = (type: string, data: Data) => events.push({ at_ms: at, type, ...data });

  const change = (key: string, down: boolean, step: string) => {
    if (held.has(key) === down)
      throw wrong(`${step}: ${key} is ${down ? "already" : "not"} down there. Nothing was sent.`);
    if (down) held.add(key);
    else held.delete(key);
    const button = BUTTONS[key];
    const way = down ? "down" : "up";
    if (button) add(`button_${way}`, { button });
    else add(`key_${way}`, { key });
  };
  const press = (keys: string[], ms: number, step: string) => {
    for (const key of keys) change(key, true, step);
    at += ms;
    for (const key of keys.toReversed()) change(key, false, step);
    at += AFTER_MS;
  };
  const moveBy = (dx: number, dy: number, ms: number) => {
    const count = Math.max(1, Math.round(ms / MOVE_STEP_MS));
    const start = at;
    for (let index = 1; index <= count; index++) {
      const part = (all: number) =>
        Math.round((all * index) / count) - Math.round((all * (index - 1)) / count);
      at = start + Math.round((ms * index) / count);
      if (part(dx) || part(dy)) add("move_relative", { dx: part(dx), dy: part(dy) });
    }
  };

  for (const step of args) {
    const [, verb, value] = /^(hold|release|wait|to|by|wheel):(.+)$/u.exec(step) ?? [];
    if (verb === "hold" || verb === "release") {
      const keys = keysOf(value!, step);
      for (const key of verb === "hold" ? keys : keys.toReversed())
        change(key, verb === "hold", step);
    } else if (verb) {
      const numbers = value!.split(/[,:]/u).map(Number);
      const [first = 0, second = 0, ms = 0] = numbers;
      const form = value!.replaceAll(/-?\d+(?:\.\d+)?/gu, "N");
      if (verb === "wait" && form === "N" && first >= 0) at += Math.round(first);
      else if (verb === "to" && form === "N,N") {
        points.push({ x: first, y: second });
        add("move", { x: first, y: second });
      } else if (verb === "by" && (form === "N,N" || form === "N,N:N") && ms >= 0)
        moveBy(first, second, ms);
      else if (
        verb === "wheel" &&
        form === "N" &&
        Number.isInteger(first) &&
        first &&
        Math.abs(first) <= 50
      )
        add("wheel", { dy: first });
      else throw wrong(`${step} is not a step. Nothing was sent.`, STEP_HELP);
    } else {
      const [, name = step, ms] = /^(.+):(\d+)$/u.exec(step) ?? [];
      press(keysOf(name, step), ms === undefined ? TAP_MS : Number(ms), step);
    }
  }
  if (!events.length) throw wrong("There is nothing to play.", STEP_HELP);
  // The driver ends at the last event, so `hold:w wait:500` needs one after the wait.
  for (const key of [...held].toReversed()) change(key, false, "the end");
  return checked({ events, points, duration: at });
}
