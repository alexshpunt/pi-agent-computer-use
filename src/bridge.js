import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, get } from "node:http";
import os from "node:os";
import path from "node:path";
import { uploadPaths } from "./upload-paths.js";

/** How long agent-browser has to come after the user pressed Allow. The command can have stopped before that. */
const PICKUP_MS = 5 * 60_000;

const BROWSERS = {
  chrome: { name: "Chrome", folder: "Google/Chrome/User Data", page: "chrome://inspect/#remote-debugging" },
  edge: { name: "Edge", folder: "Microsoft/Edge/User Data", page: "edge://inspect/#remote-debugging" },
};

/** @typedef {keyof typeof BROWSERS} BrowserId */
/** @typedef {import("node:stream").Duplex} Duplex */
/** @typedef {import("./windows.js").Windows} Windows */
/**
 * What agent-browser wants to control: a browser that the user has open, or the pages behind a port.
 * @typedef {{ machine?: string, browser?: BrowserId, port?: number, target?: string }} Wanted
 */
/** @typedef {{ name: string, browser?: BrowserId, socket: Duplex, port: number, target: string }} Found */
/** @typedef {{ address: string, first?: boolean, error?: string }} Answer The address for agent-browser, or why there is none. */

/** The browsers that a person can name. */
export const BROWSER_IDS = /** @type {BrowserId[]} */ (Object.keys(BROWSERS));

/** The file that tells the commands of a session about its open bridge. @param {string} session */
export function bridgeFile(session) {
  return path.join(os.tmpdir(), `pi-agent-computer-use-${os.userInfo().username}`, `${encodeURIComponent(session)}.json`);
}

/**
 * Connects to a browser or a program, and waits in the background for the permission of the user.
 * It fails at once if nothing listens. `ended` resolves when the connection is over.
 * @param {string} session
 * @param {Wanted} wanted
 * @param {Windows} windows
 */
export async function openBridge(session, wanted, windows) {
  const { name, browser, socket, port: upstreamPort, target } = await (wanted.port ? findPages(wanted, windows) : findBrowser(wanted, windows));
  const permission = handshake(socket, upstreamPort, target, name);
  const secret = `/${randomBytes(16).toString("hex")}`;
  const file = bridgeFile(session);
  /** @type {PromiseWithResolvers<void>} */
  const end = Promise.withResolvers();
  // The permission is for one connection.
  let taken = false;

  const server = createServer(async (request, response) => {
    if (request.url !== secret) return response.writeHead(404).end();
    /** @type {Answer} */
    const answer = await permission.then(
      () => ({ address: `ws://127.0.0.1:${port}${target}`, first: !taken }),
      (error) => ({ address: "", error: error.message }),
    );
    response.end(JSON.stringify(answer));
  });
  server.on("upgrade", async (request, client, head) => {
    if (request.url !== target || taken) return client.destroy();
    taken = true;
    // agent-browser is gone at "end". The browser can answer later, and until then a new command must not come here.
    for (const event of ["end", "close", "error"]) client.on(event, () => end.resolve());
    const early = await permission;
    client.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(String(request.headers["sec-websocket-key"]))}\r\n\r\n`,
    );
    client.write(early);
    client.unshift(head);
    client.pipe(uploadPaths(windows.uploadPath)).on("error", () => end.resolve()).pipe(socket);
    socket.pipe(client);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", () => done(undefined)));
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  const url = `http://127.0.0.1:${port}${secret}`;
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify({ ...wanted, browser, url }), { mode: 0o600 });

  permission.then(
    () => {
      socket.once("close", () => end.resolve());
      setTimeout(() => taken || end.resolve(), PICKUP_MS).unref();
    },
    // The waiting command still gets the reason.
    () => setTimeout(end.resolve, 1_000),
  );
  const ended = end.promise.then(async () => {
    // The session can have a newer bridge.
    if ((await readFile(file, "utf8").catch(() => "")).includes(url)) await rm(file, { force: true });
    socket.destroy();
    server.close();
    await windows.close().catch(() => {});
  });
  return { ended };
}

/** The first browser that listens. @param {Wanted} wanted @param {Windows} windows @returns {Promise<Found>} */
async function findBrowser({ machine, browser: wanted }, windows) {
  const ids = BROWSER_IDS.filter((id) => !wanted || id === wanted);
  for (const browser of ids) {
    const { name, folder } = BROWSERS[browser];
    // The browser writes this file when the user turns remote debugging on, and a crash can leave it behind.
    const [port, target] = (await windows.readAppData(`${folder}/DevToolsActivePort`)).trim().split(/\s+/);
    if (!port || !target) continue;
    const socket = await windows.connect(Number(port)).catch(() => undefined);
    if (socket) return { name, browser, socket, port: Number(port), target };
  }
  const pages = ids.map((id) => `${BROWSERS[id].page} in ${BROWSERS[id].name}`).join(" or ");
  throw new Error(
    `No open browser of the user accepts connections${machine ? ` on ${machine}` : ""}. Ask the user to open ${pages}${machine ? " there" : ""} and to turn on "Allow remote debugging for this browser instance". The browser remembers this. Then run the command again.`,
  );
}

/** The program that has its pages behind a port. @param {Wanted} wanted @param {Windows} windows @returns {Promise<Found>} */
async function findPages({ machine, port = 0, target }, windows) {
  const name = `Port ${port} of ${machine ?? "Windows"}`;
  const connect = () =>
    windows.connect(port).catch(() => {
      throw new Error(`${name} does not answer. Start the program with its port: desktop-axi ${machine ? `--machine ${machine} ` : ""}open PROGRAM -- --remote-debugging-port=${port}. It must not run already. Chrome and Edge also need a --user-data-dir of their own. A WebView2 program takes the port from the variable WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=${port}: start it from the shell, in WSL with the name of the variable in WSLENV.`);
    });
  target ??= await browserTarget(await connect(), port);
  if (!target) throw new Error(`${name} answers, but it is not the debugging port of a browser or a program with web pages.`);
  return { name, socket: await connect(), port, target };
}

/** Asks a debugging port for the address of its browser. @param {Duplex} socket @param {number} port @returns {Promise<string | undefined>} */
function browserTarget(socket, port) {
  return new Promise((done) => {
    const signal = AbortSignal.timeout(10_000);
    const createConnection = () => /** @type {import("node:net").Socket} */ (socket);
    get({ host: "127.0.0.1", port, path: "/json/version", createConnection, signal }, async (response) => {
      try {
        const { webSocketDebuggerUrl } = JSON.parse((await response.toArray()).join(""));
        done(new URL(webSocketDebuggerUrl).pathname);
      } catch {
        done(undefined);
      }
    }).once("error", () => done(undefined));
  }).finally(() => socket.destroy());
}

/**
 * Asks the browser for a WebSocket. The browser answers only after the user pressed Allow. There is no time limit: the
 * browser shows its question also after the connection is gone, and then the button Allow does nothing.
 * Returns the bytes that came after the answer.
 * @param {Duplex} socket @param {number} port @param {string} target @param {string} name @returns {Promise<Buffer>}
 */
function handshake(socket, port, target, name) {
  const key = randomBytes(16).toString("base64");
  socket.write(
    `GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
  );
  return new Promise((done, fail) => {
    let answer = Buffer.alloc(0);
    const refused = () => fail(new Error(`${name} refused the connection. The user can have pressed Cancel.`));
    socket.once("close", refused);
    /** @param {Buffer} bytes */
    const read = (bytes) => {
      answer = Buffer.concat([answer, bytes]);
      const end = answer.indexOf("\r\n\r\n");
      if (end < 0) return;
      socket.pause().off("data", read).off("close", refused);
      if (answer.toString("latin1", 0, end).startsWith("HTTP/1.1 101")) done(answer.subarray(end + 4));
      else refused();
    };
    socket.on("data", read);
  });
}

/** @param {string} key */
function acceptKey(key) {
  return createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
}
