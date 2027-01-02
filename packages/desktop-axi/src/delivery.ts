import type { Data, Driver, Reply } from "./driver.ts";
import { CommandError } from "./errors.ts";

/** One way to send an action. The ways are ordered: the first ones do not disturb a person at the computer. */
export interface Way {
  tool: string;
  args: Data;
  /** Arguments that are good for one call only. */
  fresh?: () => Promise<Data>;
  /** The person sees this way: the window comes to the front, and a click uses the real pointer. */
  real?: boolean;
  /** How long the driver can need for it, in milliseconds. */
  wait?: number;
}

export interface Delivery {
  way: Way;
  reply: Reply;
  /** False when Windows only took the message, and the program can ignore it. */
  confirmed: boolean;
  /** The program took the action and did not come back from it, such as a button that shows a dialog. */
  busy: boolean;
  /** An error came after input could have been sent. */
  uncertain: boolean;
}

/** These codes mean that nothing was sent. */
const REFUSED = new Set([
  "invalid_action_target",
  "invalid_arguments",
  "stale_element_token",
  "conflicting_element_target",
  "background_unavailable",
  "background_occluded",
  "background_uipi_blocked",
  "semantic_pattern_unsupported",
  "input_busy",
  "window_claimed",
  "human_stop",
  "window_minimized",
  "pointer_target_occluded",
  "target_occluded",
]);

const NOTHING = /nothing was (changed|sent)/i;

/** Only here another way can help. */
const NEXT_WAY = new Set([
  "background_unavailable",
  "background_occluded",
  // A program that takes only a real pointer, such as one with WPF, lies below another window.
  "target_occluded",
  "semantic_pattern_unsupported",
]);

/** A program that needs longer for an action is busy with it. */
const ANSWER_MS = 4000;

export function codeOf(reply: Reply): string | undefined {
  const refusal = reply.data.refusal as Data | undefined;
  const code = reply.data.code ?? refusal?.code;
  if (typeof code === "string") return code;
  return /\b(human_stop|window_claimed|input_busy|stale_element_token|background_unavailable|window_minimized|foreground_lost|(?:pointer_)?target_occluded)\b/.exec(
    reply.text,
  )?.[1];
}

export function isRefusal(reply: Reply): boolean {
  const { status, effect } = reply.data;
  return (
    status === "refused" ||
    effect === "refused" ||
    REFUSED.has(codeOf(reply) ?? "") ||
    NOTHING.test(reply.text)
  );
}

/** The reason of the driver, without its advice for callers of its own interface. */
export function reasonOf(reply: Reply): string {
  const refusal = reply.data.refusal as Data | undefined;
  const text =
    [reply.data.detail, reply.data.message, refusal?.message, reply.text].find(
      (part): part is string => typeof part === "string" && part !== "",
    ) ?? "";
  const line = text.split("\n")[0]!.replace(/^[^\p{L}\p{N}"'(]+|^set_value: /gu, "");
  return (
    line.replace(/; nothing was changed\./i, ".").slice(0, 500) ||
    codeOf(reply) ||
    "The driver gave no reason."
  );
}

function refusalError(reply: Reply): CommandError {
  const code = codeOf(reply);
  if (code === "window_claimed")
    return new CommandError(
      `Another agent uses this window: ${reasonOf(reply)}`,
      "Use a different window, or wait until that agent is done.",
      code,
    );
  if (code === "window_minimized")
    return new CommandError(
      "The window is minimized, and it takes no keys and clicks so. Nothing was sent.",
      "desktop-axi restore WINDOW",
      code,
    );
  if (code === "input_busy")
    return new CommandError("Another agent sends input now. Nothing was sent.", "Try again.", code);
  if (code === "pointer_target_occluded" || code === "target_occluded")
    return new CommandError(
      `Another window covers this place. Nothing was sent. ${reasonOf(reply)}`,
      undefined,
      code,
    );
  return new CommandError(`Nothing was sent: ${reasonOf(reply)}`, undefined, code ?? "refused");
}

/**
 * Sends an action once. The next way comes only after a refusal that sent nothing, so a click never happens twice.
 */
export async function deliver(driver: Driver, ways: Way[]): Promise<Delivery> {
  for (const [index, way] of ways.entries()) {
    const accessibility = way.args.uia_only === true;
    const args = { ...way.args, ...(await way.fresh?.()) };
    const reply = await driver.call(way.tool, args, accessibility ? ANSWER_MS : way.wait);
    if (accessibility && codeOf(reply) === "no_answer")
      return { way, reply, confirmed: true, uncertain: false, busy: true };
    if (isRefusal(reply)) {
      if (index < ways.length - 1 && NEXT_WAY.has(codeOf(reply) ?? "")) continue;
      throw refusalError(reply);
    }
    const { status, effect, route } = reply.data;
    const uncertain =
      reply.error || [status, effect].some((value) => value === "unknown" || value === "partial");
    const confirmed =
      !uncertain &&
      effect !== "suspected_noop" &&
      (way.real === true || accessibility || route === "accessibility" || effect === "confirmed");
    return { way, reply, confirmed, uncertain, busy: false };
  }
  throw new CommandError("No way to send this action.");
}
