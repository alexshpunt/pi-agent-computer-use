import type { getToolExecutions } from "pi-coding-agent-test";
import { expect } from "vitest";

/** Validate the value the engine gave to the script, including failed actions. */
export const SCRIPT_ATTEMPTS = `
const attempts = (receipt, count) => {
 if (receipt.action_attempts?.length !== count)
  throw Error("Expected " + count + " action attempts: " + JSON.stringify(receipt));
 if (receipt.application_effect !== "unverified") throw Error("Delivery claimed application verification");
 return receipt.action_attempts;
};
`;

/** Compare the real tool's model-facing text blocks with the Codemode return value. */
export function expectAttemptParity(executions: ReturnType<typeof getToolExecutions>, parent: string, count: number) {
  const dispatched = executions.filter(call => call.toolCallId.startsWith(`${parent}/`)).flatMap(call => {
    const result = call.result as { content?: { type: string; text?: string }[]; structuredContent?: { action_attempts?: unknown[] } } | undefined;
    const attempts = result?.structuredContent?.action_attempts;
    if (!attempts?.length) return [];
    return [{ name: call.toolName, attempts, model: result?.content?.filter(block => block.type === "text").map(block => block.text).join("\n") }];
  });
  expect(dispatched).toHaveLength(count);
  for (const { name, attempts, model } of dispatched) {
    const line = model?.split("\n").find(line => line.startsWith("action_attempts: "));
    expect(line, name).toBeDefined();
    expect(JSON.parse(line!.slice("action_attempts: ".length)), name).toEqual(attempts);
  }
}
