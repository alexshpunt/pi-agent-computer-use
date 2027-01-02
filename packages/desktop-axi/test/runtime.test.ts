import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fetchRuntime, findRuntime, isFetching } from "../src/runtime/native-runtime.ts";

test("isFetching is true only while the driver is downloaded", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "desktop-axi-runtime-"));
  const during: boolean[] = [];
  const server = createServer(async (_, response) => {
    during.push(await isFetching(directory));
    response.end("driver");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    assert.equal(await isFetching(directory), false);
    await fetchRuntime(directory, {
      format: 2,
      source: "a".repeat(40),
      version: "1.0.0",
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
      files: { "driver.exe": createHash("sha256").update("driver").digest("hex") },
    });
    assert.deepEqual(during, [true]);
    assert.equal(await isFetching(directory), false);
    assert.equal(await readFile(path.join(directory, "runtime", "driver.exe"), "utf8"), "driver");
  } finally {
    server.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("DESKTOP_AXI_DRIVER starts an own build of the driver, and a wrong path is an error", async () => {
  process.env.DESKTOP_AXI_DRIVER = import.meta.filename;
  try {
    assert.equal(await findRuntime(), import.meta.filename);
    process.env.DESKTOP_AXI_DRIVER = "/no/cua-driver.exe";
    await assert.rejects(findRuntime(), /names no file: \/no\/cua-driver\.exe/);
  } finally {
    delete process.env.DESKTOP_AXI_DRIVER;
  }
});
