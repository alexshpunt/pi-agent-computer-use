// What `agent-browser` cannot do itself: connect to browsers and programs on Windows from WSL and from another computer.
//
// They listen on the loopback address of their Windows, and nothing else reaches it. agent-browser also does not look for
// Edge, and it gives up before a person can read the question of the browser. So a bridge (browser-bridge.js) makes the
// connection, waits for the permission and gives agent-browser an address on this computer.

import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { BROWSER_IDS, bridgeFile } from "./bridge.js";
import { connectHere, hasWindows, isWsl } from "./windows.js";

/** @typedef {import("./bridge.js").Answer} Answer */
/** @typedef {import("./bridge.js").Wanted} Wanted */

const BRIDGE = fileURLToPath(new URL("./browser-bridge.js", import.meta.url));
/** How long a command waits until the user presses Allow. */
const APPROVAL_MS = 120_000;

const BROWSER_CONNECTED = `Connected to the browser that the user has open.
- Open pages with \`agent-browser tab new URL\`. \`open\` replaces the page in the tab of the user.
- \`agent-browser close\` disconnects, and the browser stays open.
- If the connection ends, run a command with --auto-connect again.`;
const PAGES_CONNECTED = `Connected to the pages of the program.
- \`agent-browser tab\` lists its windows and pages. The next commands need no port.
- \`agent-browser close\` disconnects, and the program stays open.`;

/**
 * Gives agent-browser an address that it reaches, in place of:
 * - `--auto-connect [chrome|edge]`: the browser that the user has open
 * - `--cdp PORT` and `connect PORT` in WSL, if only Windows has this port
 * - both with `--machine HOST`: the same on another computer with Windows
 * All other command lines stay as they are.
 * @param {string[]} args
 */
export async function connectToWindows(args) {
  const machine = take(args, "--machine");
  const session = take(args, "--session").value ?? process.env.AGENT_BROWSER_SESSION ?? "default";
  const { wanted, rest } = find(machine.rest);
  if (machine.found) {
    if (!/^[\w][\w.@-]*$/.test(machine.value ?? "")) stop("--machine needs the name of a computer from the SSH configuration.");
    // The commands after the first one need no address.
    if (!wanted && (await openBridgeOf(session))?.machine === machine.value) return machine.rest;
    if (!wanted) stop("--machine connects to a browser or a program that runs there. Add --auto-connect, --auto-connect edge or --cdp PORT.");
  }
  if (!wanted || (!machine.found && !hasWindows)) return args;
  if (machine.found) wanted.machine = machine.value;
  else if (wanted.port && (!isWsl || (await listensHere(wanted.port)))) return args;

  // A second connection to a browser would ask the user again, so a command uses the bridge that its session has.
  const answer = (await askBridge(session, wanted)) ?? (await startBridge(session, wanted));
  if (answer.error) stop(answer.error);
  if (answer.first) console.error(wanted.port ? PAGES_CONNECTED : BROWSER_CONNECTED);
  return ["--cdp", answer.address, ...rest];
}

/** @param {string} problem @returns {never} */
function stop(problem) {
  console.error(`✗ ${problem}`);
  process.exit(1);
}

/** The value of an option, and the arguments without the option. @param {string[]} args @param {string} name */
function take(args, name) {
  const at = args.indexOf(name);
  return at < 0 ? { found: false, rest: args } : { found: true, value: args[at + 1], rest: args.toSpliced(at, 2) };
}

/**
 * What the arguments want to connect to, and the arguments without it.
 * @param {string[]} args @returns {{ wanted?: Wanted, rest: string[] }}
 */
function find(args) {
  const auto = args.indexOf("--auto-connect");
  const value = args[auto + 1];
  if (auto >= 0 && value !== "false") {
    const browser = BROWSER_IDS.find((id) => id === value);
    const rest = args.toSpliced(auto, browser || value === "true" ? 2 : 1);
    return { wanted: { browser }, rest };
  }
  const cdp = take(args, "--cdp");
  const connect = args.indexOf("connect");
  const address = parseAddress(cdp.found ? cdp.value : connect >= 0 ? args[connect + 1] : undefined);
  if (!address) return { rest: args };
  // `connect` makes a second connection to learn the protocol, and a bridge has only one. So the command becomes `--cdp ADDRESS tab`.
  return { wanted: address, rest: cdp.found ? cdp.rest : args.toSpliced(connect, 2, "tab") };
}

/** A port of this computer: `9222`, `http://localhost:9222` or the full address of a browser. @param {string} [text] */
function parseAddress(text = "") {
  const match = /^(?:(?:http|ws):\/\/(?:localhost|127\.0\.0\.1):)?(\d{1,5})(\/devtools\/.+|\/)?$/.exec(text);
  return match && { port: Number(match[1]), target: match[2]?.length > 1 ? match[2] : undefined };
}

/** @param {number} port */
function listensHere(port) {
  return connectHere(port).then(
    (socket) => Boolean(socket.destroy()),
    () => false,
  );
}

/** @param {string} session @returns {Promise<(Wanted & { url: string }) | undefined>} */
async function openBridgeOf(session) {
  const text = await readFile(bridgeFile(session), "utf8").catch(() => undefined);
  return text && JSON.parse(text);
}

/**
 * The answer of the open bridge of a session, if it goes to the same place. It comes after the user pressed Allow.
 * @param {string} session @param {Wanted} wanted @returns {Promise<Answer | undefined>}
 */
async function askBridge(session, wanted) {
  const bridge = await openBridgeOf(session);
  if (!bridge || bridge.machine !== wanted.machine || bridge.port !== wanted.port) return undefined;
  if (wanted.browser && wanted.browser !== bridge.browser) return undefined;
  const slow = setTimeout(() => {
    if (!wanted.port) console.error("The browser asks the user to allow the connection. This waits up to 2 minutes for Allow.");
  }, 1_500);
  try {
    const answer = await fetch(bridge.url, { signal: AbortSignal.timeout(APPROVAL_MS) });
    return /** @type {any} */ (await answer.json());
  } catch (error) {
    if (!(error instanceof DOMException)) return undefined;
    return { address: "", error: "The user did not press Allow yet. The browser still asks. To wait again, run the command again." };
  } finally {
    clearTimeout(slow);
  }
}

/** @param {string} session @param {Wanted} wanted @returns {Promise<Answer>} */
async function startBridge(session, wanted) {
  const child = spawn(process.execPath, [BRIDGE, session, JSON.stringify(wanted)], {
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
  const answer = await askBridge(session, wanted);
  return answer ?? { address: "", error: "The connection stopped. Run the command again." };
}
