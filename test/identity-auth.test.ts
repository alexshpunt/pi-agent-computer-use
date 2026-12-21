import { createServer, type AddressInfo, type Socket } from "node:net";
import { expect, test } from "vitest";
import { createInterface } from "node:readline";
import { acceptRelaySocket } from "../src/relay-auth.ts";
import { McpDriver } from "../src/driver.ts";
import { identityUnavailableText, remoteIdentityPeer, WindowIdentity } from "../src/window-identity.ts";

test("Sandbox identity uses its own credential and keeps one persistent peer until close", async () => {
  const auth = { session: "sandbox-test", key: "cd".repeat(32) };
  const sockets = new Set<Socket>(); let accepted = 0, requests = 0, closed = 0;
  let reportClosed: () => void;
  const peerClosed = new Promise<void>(resolve => { reportClosed = resolve; });
  const server = createServer(socket => {
    accepted++; sockets.add(socket); socket.on("error", () => {});
    socket.on("close", () => { sockets.delete(socket); closed++; reportClosed(); });
    void acceptRelaySocket(socket, auth, { channel: "identity", role: "client" }).then(() => {
      createInterface({ input: socket }).on("line", line => {
        const request = JSON.parse(line); requests++;
        socket.write(JSON.stringify({ identity: request.window_id === 123 && request.pid === 456 ? "private-marker" : null }) + "\n");
      });
    }, () => socket.destroy());
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const driver = new McpDriver({ command: "unused.exe", endpoint: { url: "http://127.0.0.1:1/mcp", token: "unused",
    identityPort: (server.address() as AddressInfo).port, identityAuth: auth, relay: { session: auth.session, key: "ef".repeat(32) } } });
  try {
    expect(await driver.identity({ window_id: 123, pid: 456 }, true)).toBe("private-marker");
    expect(await driver.identity({ window_id: 123, pid: 456 }, false)).toBe("private-marker");
    expect(await driver.identity({ window_id: 124, pid: 456 }, true)).toBeUndefined();
    expect(accepted).toBe(1); expect(requests).toBe(3);
    await driver.close(); await peerClosed; expect(closed).toBe(1);
  } finally {
    await driver.close(); sockets.forEach(s => s.destroy());
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test("target refusals stay on one peer, but malformed replies reject and close it", async () => {
  let accepted = 0;
  const server = createServer(socket => {
    accepted++;
    createInterface({ input: socket }).on("line", line => {
      const { window_id } = JSON.parse(line);
      const unavailable = window_id === 5 ? { reason: "marker_write_failed", operation: "SetProp", win32_error: 5 }
        : window_id === 0 ? { reason: "marker_write_failed", operation: "SetProp", win32_error: 0 } : undefined;
      const response = unavailable ? { identity: null, unavailable } : window_id === 1 ? { identity: "good" } : { identity: 42 };
      socket.write(JSON.stringify(response) + "\n");
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const identity = new WindowIdentity(remoteIdentityPeer((server.address() as AddressInfo).port));
  const identify = (window_id: number) => identity.identify({ pid: 456, window_id }, true);
  try {
    for (let i = 0; i < 2; i++) {
      expect(await identify(5)).toEqual({ reason: "marker_write_failed", operation: "SetProp", win32_error: 5 });
      expect(await identify(0)).toEqual({ reason: "marker_write_failed", operation: "SetProp", win32_error: 0 });
      expect(await identify(1)).toBe("good");
    }
    expect(accepted).toBe(1);
    await expect(identify(2)).rejects.toThrow("Invalid window identity response");
    expect(await identify(1)).toBe("good");
    expect(accepted).toBe(2);
  } finally {
    await identity.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test("a false Sandbox identity endpoint receives no window request before proving its identity", async () => {
  const sockets = new Set<Socket>(), received: Buffer[] = [];
  const server = createServer(socket => {
    sockets.add(socket); socket.on("close", () => sockets.delete(socket)); socket.on("error", () => {});
    socket.write(JSON.stringify({ version: 1, nonce: "ab".repeat(32) }) + "\n");
    socket.on("data", chunk => { received.push(chunk); socket.end(JSON.stringify({ proof: "00".repeat(32) }) + "\n"); });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const driver = new McpDriver({ command: "unused.exe", endpoint: { url: "http://127.0.0.1:1/mcp", token: "unused", identityPort: port,
    identityAuth: { session: "sandbox-test", key: "cd".repeat(32) } } });
  try {
    await expect(driver.identity({ window_id: 123, pid: 456 }, true)).rejects.toBeInstanceOf(Error);
    expect(Buffer.concat(received).toString()).not.toContain('"window_id"');
  } finally {
    await driver.close();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test("a SetProp denial carries the integrity context that explains it", async () => {
  const server = createServer(socket => {
    createInterface({ input: socket }).on("line", () => {
      socket.write(JSON.stringify({ identity: null, unavailable: {
        reason: "marker_write_failed", operation: "SetProp", win32_error: 5,
        target_integrity: "High", target_elevated: true, host_integrity: "Medium" } }) + "\n");
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const identity = new WindowIdentity(remoteIdentityPeer((server.address() as AddressInfo).port));
  try {
    expect(await identity.identify({ pid: 456, window_id: 7 }, true)).toEqual({
      reason: "marker_write_failed", operation: "SetProp", win32_error: 5,
      target_integrity: "High", target_elevated: true, host_integrity: "Medium" });
  } finally {
    await identity.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test("the denial text explains the UIPI boundary for an access-denied property write", () => {
  const denied = { reason: "marker_write_failed" as const, operation: "SetProp" as const, win32_error: 5 };
  expect(identityUnavailableText(denied)).toContain("Win32 5: access denied");
  // An access denial is explained as UIPI even when no integrity context could be read; an unreadable target
  // token from a lower-integrity host is itself evidence of an equal or higher level.
  expect(identityUnavailableText(denied)).toContain("UIPI");
  expect(identityUnavailableText(denied)).toContain("could not be read");
  // With a readable context, both sides are named.
  const explained = identityUnavailableText({ ...denied, target_integrity: "High", target_elevated: true, host_integrity: "Medium" });
  expect(explained).toContain("High integrity (elevated)");
  expect(explained).toContain("Medium integrity");
  // A non-access-denied failure does not get the UIPI explanation.
  expect(identityUnavailableText({ reason: "marker_write_failed" as const, operation: "SetProp" as const, win32_error: 0 })).not.toContain("UIPI");
});
