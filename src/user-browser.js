// `agent-browser --auto-connect` for the browsers on Windows, also from WSL.
//
// agent-browser itself cannot do this from WSL: the browser listens on the loopback address of Windows, and WSL has its
// own. It also does not look for Edge, and it gives up before a person can read the question of the browser. So a bridge
// (browser-bridge.js) makes the connection, waits for the permission and gives agent-browser an address in WSL.

import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { BROWSER_IDS, bridgeFile } from "./bridge.js";
import { hasWindows } from "./windows.js";

/** @typedef {import("./bridge.js").Answer} Answer */

const BRIDGE = fileURLToPath(new URL("./browser-bridge.js", import.meta.url));
/** How long a command waits until the user presses Allow. */
const APPROVAL_MS = 120_000;

const CONNECTED = `Connected to the browser that the user has open.
- Open pages with \`agent-browser tab new URL\`. \`open\` replaces the page in the tab of the user.
- \`agent-browser close\` disconnects, and the browser stays open.
- If the connection ends, run a command with --auto-connect again.`;

/**
 * Replaces `--auto-connect [chrome|edge]` with the address of the browser that the user has open.
 * All other command lines stay as they are, also on computers without Windows.
 * @param {string[]} args
 */
export async function connectUserBrowser(args) {
  const at = args.indexOf("--auto-connect");
  if (at < 0 || !hasWindows()) return args;
  const value = args[at + 1];
  if (value === "false") return args;
  const browser = BROWSER_IDS.find((id) => id === value);
  const rest = args.toSpliced(at, browser || value === "true" ? 2 : 1);

  const session = option(args, "--session") ?? process.env.AGENT_BROWSER_SESSION ?? "default";
  // A second connection would ask the user again, so a command uses the bridge that its session has.
  const answer = (await askBridge(session, browser)) ?? (await startBridge(session, browser));
  if (answer.error) {
    console.error(`✗ ${answer.error}`);
    process.exit(1);
  }
  if (answer.first) console.error(CONNECTED);
  return ["--cdp", answer.address, ...rest];
}

/** @param {string[]} args @param {string} name */
function option(args, name) {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
}

/**
 * The answer of the open bridge of a session. It comes after the user pressed Allow.
 * @param {string} session @param {string} [browser] @returns {Promise<Answer | undefined>}
 */
async function askBridge(session, browser) {
  const slow = setTimeout(() => console.error("The browser asks the user to allow the connection. This waits up to 2 minutes for Allow."), 1_500);
  try {
    const bridge = JSON.parse(await readFile(bridgeFile(session), "utf8"));
    if (browser && bridge.browser !== browser) return undefined;
    const answer = await fetch(bridge.url, { signal: AbortSignal.timeout(APPROVAL_MS) });
    return /** @type {any} */ (await answer.json());
  } catch (error) {
    if (!(error instanceof DOMException)) return undefined;
    return { address: "", error: "The user did not press Allow yet. The browser still asks. To wait again, run the command again." };
  } finally {
    clearTimeout(slow);
  }
}

/** @param {string} session @param {string} [browser] @returns {Promise<Answer>} */
async function startBridge(session, browser) {
  const child = spawn(process.execPath, [BRIDGE, session, ...(browser ? [browser] : [])], {
    detached: true,
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  child.unref();
  for await (const line of child.stdout) {
    const failure = String(line).trim();
    if (failure) return { address: "", error: failure };
    break;
  }
  const answer = await askBridge(session, browser);
  return answer ?? { address: "", error: "The connection to the browser stopped. Run the command again." };
}
