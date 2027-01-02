import { parseArgs } from "node:util";
import type { Point, Target } from "./desktop.ts";
import { CommandError } from "./errors.ts";

const OPTIONS = {
  help: { type: "boolean", short: "h" },
  version: { type: "boolean" },
  json: { type: "boolean" },
  machine: { type: "string" },
  interactive: { type: "boolean", short: "i" },
  all: { type: "boolean" },
  find: { type: "string" },
  limit: { type: "string" },
  full: { type: "boolean" },
  real: { type: "boolean" },
  double: { type: "boolean" },
  right: { type: "boolean" },
  middle: { type: "boolean" },
  eraser: { type: "boolean" },
  hold: { type: "string" },
  text: { type: "string" },
  gone: { type: "string" },
  closed: { type: "boolean" },
  timeout: { type: "string" },
  seconds: { type: "string" },
  fps: { type: "string" },
  region: { type: "string" },
} as const;

export type Options = {
  -readonly [K in keyof typeof OPTIONS]?: (typeof OPTIONS)[K]["type"] extends "string"
    ? string
    : boolean;
};

export function parseCommand(argv: string[]) {
  // The text of an action can start with a minus sign, such as `type w3 -5` or `scroll w3 -- -1`.
  const split = argv.indexOf("--");
  const own = split < 0 ? argv : argv.slice(0, split);
  const rest = split < 0 ? [] : argv.slice(split + 1);
  try {
    const { values, positionals } = parseArgs({
      args: own,
      options: OPTIONS,
      allowPositionals: true,
    });
    const [command = "", ...args] = positionals;
    return {
      command,
      args: command === "open" ? args : [...args, ...rest],
      rest,
      options: values as Options,
    };
  } catch (error) {
    const text = error instanceof Error ? error.message.split(". ")[0]! : String(error);
    throw new CommandError(
      `${text}.`,
      "For all commands: desktop-axi --help. Put text that starts with - after --",
      "usage",
    );
  }
}

const POINT = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/;

export function pointOf(text: string | undefined): Point | undefined {
  const match = POINT.exec(text ?? "");
  return match ? { x: Number(match[1]), y: Number(match[2]) } : undefined;
}

export const numbersOf = (text: string, separator: string) => text.split(separator).map(Number);

/** A region is `x,y,width,height` in pixels of the last screenshot. */
export function regionOf(text: string | undefined): [number, number, number, number] | undefined {
  if (text === undefined) return undefined;
  const [x = -1, y = -1, width = 0, height = 0, ...more] = numbersOf(text, ",");
  if (!(x >= 0 && y >= 0 && width >= 1 && height >= 1 && !more.length))
    throw new CommandError("Write a region so: --region X,Y,WIDTH,HEIGHT", undefined, "usage");
  return [x, y, width, height];
}

export const isReference = (text: string | undefined) => /^@?e\d+$/.test(text ?? "");

/** Reads `@e5`, `w3` or `w3 120,80`, and gives the arguments after it. */
export function targetOf(args: string[]): { target: Target; rest: string[] } {
  const [first, second, ...others] = args;
  if (first === undefined)
    throw new CommandError("This command needs an element or a window.", undefined, "usage");
  if (isReference(first)) return { target: { reference: first }, rest: args.slice(1) };
  const point = pointOf(second);
  return point
    ? { target: { window: first, point }, rest: others }
    : { target: { window: first }, rest: args.slice(1) };
}

export function numberOf(
  name: string,
  text: string | undefined,
  standard: number,
  max: number,
): number {
  if (text === undefined) return standard;
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0 || value > max)
    throw new CommandError(`${name} must be a number from 1 to ${max}.`, undefined, "usage");
  return value;
}
