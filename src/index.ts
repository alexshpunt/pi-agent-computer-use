import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const COMMANDS = fileURLToPath(new URL("../bin", import.meta.url));

const GUIDE = `Two shell commands use the computer: \`desktop-axi\` controls the windows of Windows programs, and \`agent-browser\` controls web pages in a browser of its own. Before you use one for the first time, run \`desktop-axi --help\` or \`agent-browser skills get core\`. To work in the browser that the user has open, with the logins of the user, add \`--auto-connect\` to the first \`agent-browser\` command, or \`--auto-connect edge\` for Edge. For the pages inside an Electron program, start it with \`desktop-axi open PROGRAM -- --remote-debugging-port=PORT\` and use \`agent-browser --cdp PORT\`. For a browser or a program on another computer with Windows, add \`--machine HOST\`, with a name from the SSH configuration, to all these commands.`;

/** Gives the agent the commands `desktop-axi` and `agent-browser` in its shell. */
export default function computerUse(pi: ExtensionAPI) {
  addToPath(COMMANDS);
  // By default the browser of an agent stays open after the agent is gone.
  process.env.AGENT_BROWSER_IDLE_TIMEOUT_MS ??= String(30 * 60_000);

  // A Pi that another agent started inherits its variables, so these are always set again.
  pi.on("session_start", (_event, ctx) => {
    const session = ctx.sessionManager.getSessionId();
    process.env.DESKTOP_AXI_SESSION = session;
    process.env.AGENT_BROWSER_SESSION = session;
    showName(pi.getSessionName(), ctx.cwd);
  });
  pi.on("session_info_changed", (event, ctx) => showName(event.name, ctx.cwd));

  pi.on("before_agent_start", (event) => {
    event.systemPromptOptions.sections = { ...event.systemPromptOptions.sections, computer_use: GUIDE };
  });
}

function addToPath(folder: string) {
  const folders = (process.env.PATH ?? "").split(path.delimiter);
  if (!folders.includes(folder)) process.env.PATH = [folder, ...folders].join(path.delimiter);
}

/** The name that people see on the desktop next to what the agent does there. */
function showName(session: string | undefined, cwd: string) {
  process.env.DESKTOP_AXI_TITLE = session ?? path.basename(cwd);
}
