import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import { afterEach, beforeEach, expect, test } from "vitest";
import { bridgeFile, openBridge } from "../src/bridge.js";

const TARGET = "/devtools/browser/one";

let data: string;
let session: string;
let servers: Server[];
beforeEach(async () => {
  data = await mkdtemp(path.join(os.tmpdir(), "bridge-"));
  session = randomUUID();
  servers = [];
});
afterEach(async () => {
  for (const server of servers) server.close();
  await rm(data, { recursive: true, force: true });
  await rm(bridgeFile(session), { force: true });
});

const windows = {
  readAppData: (file: string) => readFile(path.join(data, file), "utf8").catch(() => ""),
  close: async () => {},
  uploadPath: async (file: string) => `\\\\wsl${file}`,
  connect: (port: number) =>
    new Promise<Duplex>((done, fail) => {
      const socket = net.connect(port, "127.0.0.1", () => done(socket));
      socket.once("error", fail);
    }),
};

/** A browser that asks its user about each connection, and answers each message with the same text. */
async function openBrowser(folder: string) {
  const questions: { allow(): void; cancel(): void; closed: Promise<void> }[] = [];
  const server = createServer((request, response) => {
    if (request.url === "/json/version") response.end(JSON.stringify({ webSocketDebuggerUrl: `ws://${request.headers.host}${TARGET}` }));
    else response.writeHead(404).end();
  });
  servers.push(server);
  server.on("upgrade", (request, socket) => {
    const key = createHash("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`);
    questions.push({
      allow: () => {
        socket.write(
          `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key.digest("base64")}\r\n\r\n`,
        );
        socket.on("data", (frame) => {
          const closing = (frame[0] & 0xf) === 8;
          if (closing) socket.end(Buffer.from([0x88, 0]));
          else socket.write(textFrame(unmask(frame)));
        });
      },
      cancel: () => socket.destroy(),
      closed: new Promise((done) => socket.once("close", done)),
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await remember(folder, port);
  return Object.assign(questions, { port });
}

async function remember(folder: string, port: number) {
  await mkdir(path.join(data, folder), { recursive: true });
  await writeFile(path.join(data, folder, "DevToolsActivePort"), `${port}\n${TARGET}`);
}

function unmask(frame: Buffer): Buffer {
  const start = (frame[1] & 0x7f) === 126 ? 4 : 2;
  return Buffer.from(frame.subarray(start + 4).map((byte, index) => byte ^ frame[start + (index % 4)]));
}

function textFrame(text: Buffer): Buffer {
  const head = text.length < 126 ? [0x81, text.length] : [0x81, 126, text.length >> 8, text.length & 0xff];
  return Buffer.concat([Buffer.from(head), text]);
}

async function ask(): Promise<{ address: string; error?: string }> {
  const { url } = JSON.parse(await readFile(bridgeFile(session), "utf8")) as { url: string };
  return (await fetch(url)).json() as Promise<{ address: string; error?: string }>;
}

async function connectTo(address: string) {
  const client = new WebSocket(address);
  await new Promise((done, fail) => {
    client.onopen = done;
    client.onerror = fail;
  });
  return {
    close: () => client.close(),
    send: (message: object) =>
      new Promise<unknown>((done) => {
        client.onmessage = ({ data: answer }) => done(JSON.parse(String(answer)));
        client.send(JSON.stringify(message));
      }),
  };
}

test("all commands of a session share one question to the user, and closing gives the browser back", async () => {
  const questions = await openBrowser("Google/Chrome/User Data");
  const { ended } = await openBridge(session, {}, windows);
  const answers = Promise.all([ask(), ask()]);
  await expect.poll(() => questions.length).toBe(1);

  questions[0].allow();
  const [first, second] = await answers;
  const client = await connectTo(first.address);

  expect(second.address).toBe(first.address);
  expect(await client.send({ id: 1, method: "Page.enable" })).toEqual({ id: 1, method: "Page.enable" });
  expect(questions).toHaveLength(1);

  client.close();
  await ended;
  await questions[0].closed;
  await expect(access(bridgeFile(session))).rejects.toThrow();
});

test("a page gets files by the paths that Windows knows", async () => {
  const questions = await openBrowser("Microsoft/Edge/User Data");
  await openBridge(session, { browser: "edge" }, windows);
  questions[0].allow();
  const client = await connectTo((await ask()).address);
  const upload = (files: string[]) => ({ id: 2, method: "DOM.setFileInputFiles", params: { files, backendNodeId: 7 } });

  expect(await client.send(upload(["/a.txt"]))).toEqual(upload(["\\\\wsl/a.txt"]));
  const long = `/${"ж".repeat(200)}.txt`;
  expect(await client.send(upload([long, "/b.txt"]))).toEqual(upload([`\\\\wsl${long}`, "\\\\wsl/b.txt"]));
  client.close();
});

test("a page gets a file that only its own computer has by the path of the agent", async () => {
  const questions = await openBrowser("Google/Chrome/User Data");
  const uploadPath = () => Promise.reject(new Error("no such file"));
  await openBridge(session, {}, { ...windows, uploadPath });
  questions[0].allow();
  const client = await connectTo((await ask()).address);
  const upload = { id: 3, method: "DOM.setFileInputFiles", params: { files: ["C:\\a.txt"] } };

  expect(await client.send(upload)).toEqual(upload);
  client.close();
});

test("the pages of a program are behind its port", async () => {
  const program = await openBrowser("Program");
  await openBridge(session, { port: program.port }, windows);
  await expect.poll(() => program.length).toBe(1);
  program[0].allow();

  const client = await connectTo((await ask()).address);

  expect(await client.send({ id: 1, method: "Page.enable" })).toEqual({ id: 1, method: "Page.enable" });
  client.close();
});

test("a port without pages is an error at once", async () => {
  const silent = createServer((_request, response) => response.end("hello"));
  servers.push(silent);
  await new Promise<void>((done) => silent.listen(0, "127.0.0.1", done));
  const { port } = silent.address() as AddressInfo;

  await expect(openBridge(session, { port }, windows)).rejects.toThrow(String(port));
  await expect(openBridge(session, { port: 1 }, windows)).rejects.toThrow("--remote-debugging-port=1");
});

test("the old connection of a session does not hide the new one", async () => {
  const chrome = await openBrowser("Google/Chrome/User Data");
  const edge = await openBrowser("Microsoft/Edge/User Data");
  const old = await openBridge(session, { browser: "chrome" }, windows);
  await openBridge(session, { browser: "edge" }, windows);

  chrome[0].cancel();
  await old.ended;

  const answer = ask();
  edge[0].allow();
  expect((await answer).address).toBeTruthy();
  (await connectTo((await answer).address)).close();
});

test("the command hears that the user refused", async () => {
  const questions = await openBrowser("Google/Chrome/User Data");
  const { ended } = await openBridge(session, {}, windows);
  const answer = ask();
  await expect.poll(() => questions.length).toBe(1);

  questions[0].cancel();

  expect((await answer).error).toBeTruthy();
  await ended;
});

test("a browser that a crash left behind in its file does not hide the open one", async () => {
  await remember("Google/Chrome/User Data", 1);
  const questions = await openBrowser("Microsoft/Edge/User Data");

  await openBridge(session, {}, windows);

  await expect.poll(() => questions.length).toBe(1);
  questions[0].cancel();
});

test("without an open browser the user learns where to turn the connection on", async () => {
  await expect(openBridge(session, {}, windows)).rejects.toThrow("edge://inspect/#remote-debugging");
  await expect(openBridge(session, { browser: "chrome" }, windows)).rejects.toThrow("chrome://inspect/#remote-debugging");
});
