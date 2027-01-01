import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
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
/** @typedef {{ address: string, first?: boolean, error?: string }} Answer The address for agent-browser, or why there is none. */

/** The browsers that a person can name. */
export const BROWSER_IDS = /** @type {BrowserId[]} */ (Object.keys(BROWSERS));

/** The file that tells the commands of a session about its open bridge. @param {string} session */
export function bridgeFile(session) {
  return path.join(os.tmpdir(), `pi-agent-computer-use-${os.userInfo().username}`, `${encodeURIComponent(session)}.json`);
}

/**
 * Connects to a browser that the user has open, and waits in the background for the permission of the user.
 * It fails at once if no browser listens. `ended` resolves when the connection is over.
 * @param {string} session
 * @param {string | undefined} browser
 * @param {Pick<typeof import("./windows.js"), "localAppData" | "connect" | "windowsPath">} windows
 */
export async function openBridge(session, browser, windows) {
  const { id, socket, port: browserPort, target } = await findBrowser(browser, windows);
  const permission = handshake(socket, browserPort, target, BROWSERS[id].name);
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
    client.on("error", () => end.resolve()).once("close", () => end.resolve());
    const early = await permission;
    client.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(String(request.headers["sec-websocket-key"]))}\r\n\r\n`,
    );
    client.write(early);
    client.unshift(head);
    client.pipe(uploadPaths(windows.windowsPath)).on("error", () => end.resolve()).pipe(socket);
    socket.pipe(client);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", () => done(undefined)));
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify({ browser: id, url: `http://127.0.0.1:${port}${secret}` }), { mode: 0o600 });

  permission.then(
    () => {
      socket.once("close", () => end.resolve());
      setTimeout(() => taken || end.resolve(), PICKUP_MS).unref();
    },
    // The waiting command still gets the reason.
    () => setTimeout(end.resolve, 1_000),
  );
  const ended = end.promise.then(async () => {
    await rm(file, { force: true });
    socket.destroy();
    server.close();
  });
  return { ended };
}

/** The first browser that listens. @param {string | undefined} wanted @param {Pick<typeof import("./windows.js"), "localAppData" | "connect">} windows */
async function findBrowser(wanted, windows) {
  const ids = BROWSER_IDS.filter((id) => !wanted || id === wanted);
  const data = await windows.localAppData();
  for (const id of ids) {
    // The browser writes this file when the user turns remote debugging on, and a crash can leave it behind.
    const text = await readFile(path.join(data, BROWSERS[id].folder, "DevToolsActivePort"), "utf8").catch(() => "");
    const [port, target] = text.trim().split(/\s+/);
    if (!port || !target) continue;
    const socket = await windows.connect(Number(port)).catch(() => undefined);
    if (socket) return { id, socket, port, target };
  }
  const pages = ids.map((id) => `${BROWSERS[id].page} in ${BROWSERS[id].name}`).join(" or ");
  throw new Error(
    `No open browser of the user accepts connections. Ask the user to open ${pages} and to turn on "Allow remote debugging for this browser instance". The browser remembers this. Then run the command again.`,
  );
}

/**
 * Asks the browser for a WebSocket. The browser answers only after the user pressed Allow. There is no time limit: the
 * browser shows its question also after the connection is gone, and then the button Allow does nothing.
 * Returns the bytes that came after the answer.
 * @param {Duplex} socket @param {string} port @param {string} target @param {string} name @returns {Promise<Buffer>}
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
