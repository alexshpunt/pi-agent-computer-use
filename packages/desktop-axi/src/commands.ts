import { isReference, numberOf, pointOf, targetOf, type Options } from "./arguments.ts";
import type { Desktop, Point, Result } from "./desktop.ts";
import { CommandError } from "./errors.ts";
import { chordOf } from "./keys.ts";
import { stepsOf, strokesOf } from "./timeline.ts";

export interface Request {
  command: string;
  args: string[];
  /** What comes after `--`. */
  rest: string[];
  options: Options;
}

const usage = (text: string) =>
  new CommandError(`Write it so: desktop-axi ${text}`, undefined, "usage");

function need(value: string | undefined, form: string): string {
  if (value === undefined || value === "") throw usage(form);
  return value;
}

function points(args: string[], form: string): Point[] {
  const found = args.map(pointOf);
  if (found.length < 2 || found.includes(undefined)) throw usage(form);
  return found as Point[];
}

/** Runs one command on a desktop. */
export async function run(
  desktop: Desktop,
  { command, args, rest, options }: Request,
): Promise<Result> {
  const real = options.real === true;
  const [first] = args;
  switch (command) {
    case "":
    case "list":
    case "windows":
      return desktop.list();
    case "open":
      return desktop.open(need(first, "open PROGRAM"), [...args.slice(1), ...rest]);
    case "snapshot":
      return desktop.snapshot(need(first, "snapshot WINDOW"), {
        all: options.all === true,
        interactive: options.interactive === true,
        ...(options.find ? { find: options.find } : {}),
        limit: numberOf("--limit", options.limit, 300, 5000),
      });
    case "text":
    case "get": {
      const reference = args.find(isReference);
      return desktop.text(need(reference, "text @e5"));
    }
    case "screenshot":
      return desktop.screenshot(need(first, "screenshot WINDOW FILE.png"), {
        full: options.full === true,
        ...(options.region ? { region: options.region } : {}),
      });
    case "click":
    case "dblclick": {
      const { target } = targetOf(args);
      const keys = options.hold ? chordOf(`${options.hold}+x`).modifiers : [];
      const button = options.right ? "right" : options.middle ? "middle" : "left";
      const count = options.double || command === "dblclick" ? 2 : 1;
      return desktop.click(target, { button, count, keys, real });
    }
    case "fill": {
      const form = 'fill @e5 "TEXT"';
      if (!isReference(first) || args.length < 2) throw usage(form);
      return desktop.fill(first!, args.slice(1).join(" "), real);
    }
    case "type": {
      const target = targetOf(args.slice(0, 1)).target;
      return desktop.type(target, need(args.slice(1).join(" "), 'type WINDOW "TEXT"'), real);
    }
    case "press": {
      const { target, rest: keys } = targetOf(args);
      return desktop.press(target, need(keys[0], "press WINDOW Control+s"), real);
    }
    case "select":
      if (!isReference(first)) throw usage("select @e5 [OPTION]");
      return desktop.select(first!, args.length > 1 ? args.slice(1).join(" ") : undefined);
    case "check":
    case "uncheck":
      if (!isReference(first)) throw usage(`${command} @e5`);
      return desktop.check(first!, command === "check");
    case "scroll": {
      const { target, rest: way } = targetOf(args);
      const [direction = "", amount] = way;
      if (!["up", "down", "left", "right"].includes(direction))
        throw usage("scroll WINDOW [x,y] down [3]");
      return desktop.scroll(target, direction, numberOf("The amount", amount, 3, 50), real);
    }
    case "drag":
      return desktop.drag(
        need(first, "drag WINDOW x,y x,y"),
        points(args.slice(1), "drag WINDOW x,y x,y"),
        {
          ...(options.right ? { button: "right" } : options.middle ? { button: "middle" } : {}),
          real,
        },
      );
    case "pen":
      return desktop.pen(
        need(first, "pen WINDOW x,y,PRESSURE x,y,PRESSURE"),
        strokesOf(args.slice(1), {
          ...(options.eraser ? { eraser: true } : {}),
          ...(options.right ? { barrel: true } : {}),
        }),
      );
    case "play":
      return desktop.play(need(first, "play WINDOW hold:w wait:500 Space"), stepsOf(args.slice(1)));
    case "hover":
      return desktop.hover(targetOf(args).target);
    case "menu": {
      const path = args
        .slice(1)
        .join(" > ")
        .split(/\s*>\s*/)
        .filter(Boolean);
      if (!path.length) throw usage('menu WINDOW "File > Save as"');
      return desktop.menu(first!, path);
    }
    case "focus":
    case "minimize":
    case "maximize":
    case "restore":
    case "close":
      return desktop.manage(need(first, `${command} WINDOW`), command);
    case "move": {
      const point = pointOf(args[1]);
      if (!point) throw usage("move WINDOW x,y");
      return desktop.manage(first!, "move", { ...point });
    }
    case "resize": {
      const size = /^(\d+)[x,](\d+)$/.exec(args[1] ?? "");
      if (!size) throw usage("resize WINDOW 1200x800");
      return desktop.manage(first!, "resize", { width: Number(size[1]), height: Number(size[2]) });
    }
    case "wait": {
      const { text, gone, closed } = options;
      const seconds = numberOf("--timeout", options.timeout, 10, 600);
      const condition = {
        ...(text ? { text } : {}),
        ...(gone ? { gone } : {}),
        closed: closed === true,
      };
      return desktop.wait(need(first, 'wait WINDOW --text "Saved"'), condition, seconds * 1000);
    }
    case "tray": {
      if (!first) return desktop.list();
      return desktop.pressIcon(args.join(" "), options.right === true);
    }
    case "resume":
      return desktop.resume();
    default:
      throw new CommandError(
        `There is no command ${JSON.stringify(command)}.`,
        "For all commands: desktop-axi --help",
        "usage",
      );
  }
}
