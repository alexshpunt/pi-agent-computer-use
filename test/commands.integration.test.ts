import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { assistantMessage, getToolResultText, PiIntegrationTest, testArtifactsDir, text, toolCall } from "pi-coding-agent-test";
import { afterEach, beforeEach, expect, test } from "vitest";

const checkout = path.resolve(import.meta.dirname, "..");
/** The release candidate is installed as `pi install` does it, and this test then runs with that copy. */
const installation = process.env.PI_COMPUTER_USE_TEST_INSTALLATION;
const root = installation ? path.join(installation, "node_modules/pi-agent-computer-use") : checkout;

let cwd: string;
beforeEach(async () => {
  await mkdir(path.join(checkout, ".tmp"), { recursive: true });
  cwd = await mkdtemp(path.join(checkout, ".tmp/commands-"));
});
afterEach(() => rm(cwd, { recursive: true, force: true }));

/** Lets the agent of a real Pi run the command in its shell, and returns what the agent sees. */
async function runInShell(command: string): Promise<string> {
  const result = await new PiIntegrationTest({
    testName: "commands", artifactsDir: testArtifactsDir(import.meta.filename), cwd, isolateUserResources: true,
    extensions: [path.join(root, "src/index.ts")], tools: ["bash"],
    conversation: [
      assistantMessage([toolCall({ id: "run", name: "bash", arguments: { command } })], { stopReason: "toolUse" }),
      assistantMessage([text("Done.")]),
    ],
  }).run("Run the command.");
  return getToolResultText(result, "run");
}

test("the agent runs the fixed versions of both programs", async () => {
  const manifest = JSON.parse(await readFile(path.join(root, "package.json"), "utf8")) as { dependencies: Record<string, string> };

  const output = await runInShell("agent-browser --version && desktop-axi --version");

  expect(output).toContain(manifest.dependencies["agent-browser"]);
  expect(manifest.dependencies["@alexshpunt/desktop-axi"]).toContain(`/v${output.trim().split(/\s+/).at(-1)}/`);
});

test("each session has its own browser and its own name on the desktop", async () => {
  const command = 'echo "$AGENT_BROWSER_SESSION|$DESKTOP_AXI_SESSION|$DESKTOP_AXI_TITLE|${PWD##*/}"';

  const [browser, desktop, title, folder] = (await runInShell(command)).trim().split("|");
  const [otherBrowser] = (await runInShell(command)).trim().split("|");

  expect(browser).toMatch(/^[\w-]+$/);
  expect(desktop).toBe(browser);
  expect(title).toBe(folder);
  expect(otherBrowser).not.toBe(browser);
});
