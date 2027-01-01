// The process between agent-browser and a browser or a program on Windows. It lives as long as their connection.
// Its first line is the reason why it found nothing. The line is empty if it found something: then it answers over HTTP,
// at the address in the file of its session, as soon as the user decided.

import { openBridge } from "./bridge.js";
import { openWindows } from "./windows.js";

const [session, wish] = process.argv.slice(2);
/** @param {string} line */
const report = (line) => new Promise((done) => process.stdout.write(`${line}\n`, done));
try {
  const wanted = JSON.parse(wish);
  const { ended } = await openBridge(session, wanted, await openWindows(wanted.machine));
  await report("");
  await ended;
} catch (error) {
  await report(error instanceof Error ? error.message : String(error));
}
process.exit();
