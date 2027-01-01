// The process between agent-browser and a browser on Windows. It lives as long as their connection.
// Its first line is the reason why it found no browser. The line is empty if it found one: then it answers over HTTP, at
// the address in the file of its session, as soon as the user decided.

import { openBridge } from "./bridge.js";
import * as windows from "./windows.js";

const [session = "default", browser] = process.argv.slice(2);
/** @param {string} line */
const report = (line) => new Promise((done) => process.stdout.write(`${line}\n`, done));
try {
  const closed = await openBridge(session, browser, windows);
  await report("");
  await closed.ended;
} catch (error) {
  await report(error instanceof Error ? error.message : String(error));
}
process.exit();
