import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve, win32 } from "node:path";
import { pathToFileURL } from "node:url";

export const scenarios = Object.freeze({
  "native-form": {
    surface: "winforms-sandbox",
    task: "Publish a request named Orchid Relay for the South region.",
    starting: "Request name is blank, North is selected, and nothing has been published.",
  },
  "browser-form": {
    surface: "edge-temporary-profile",
    task: "Submit a reservation for Juniper Parcel with Express delivery.",
    starting: "Reservation name is blank, Standard is selected, and nothing has been submitted.",
  },
  "custom-control": {
    surface: "winforms-sandbox",
    task: "Turn the Signal on.",
    starting: "Signal is off.",
  },
  "canvas-gesture": {
    surface: "winforms-sandbox",
    task: "Draw one continuous stroke starting inside the green dot and ending inside the blue dot.",
    starting: "The canvas has two colored dots and no stroke.",
  },
});

function scenario(id) {
  if (typeof id !== "string" || !Object.hasOwn(scenarios, id)) throw new Error("Specify a scenario from list.");
  return scenarios[id];
}

function checkRun(run) {
  if (typeof run !== "string" || !/^[a-f0-9]{32}$/.test(run)) throw new Error("Use a fresh run ID from new-run.");
}

export const newRun = () => randomUUID().replaceAll("-", "");
export const titleFor = (id, run) => `Structured Input / ${id} / ${run}`;

export function nativeLaunch(id, run, script, journal) {
  if (scenario(id).surface !== "winforms-sandbox") throw new Error("Use serve for the browser form.");
  checkRun(run);
  for (const path of [script, journal]) {
    if (typeof path !== "string" || !/^[A-Z]:\\/i.test(path)) throw new Error("Give absolute paths as seen inside Windows Sandbox.");
  }
  return {
    path: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", win32.normalize(script),
      "-Scenario", id, "-Run", run, "-Journal", win32.normalize(journal)],
    title: titleFor(id, run),
  };
}

function succeeded(id, state) {
  switch (id) {
    case "native-form": return state.committed?.name === "Orchid Relay" && state.committed.region === "South";
    case "browser-form": return state.committed?.name === "Juniper Parcel" && state.committed.delivery === "Express";
    case "custom-control": return state.enabled === true;
    case "canvas-gesture": return state.drawing === false && state.stroke?.start === "green"
      && state.stroke.end === "blue" && state.stroke.crossedMiddle === true;
    default: throw new Error("Unknown scenario.");
  }
}

/** Check the app's latest complete state record only. Input receipts and UI reports are not inputs to this oracle. */
export async function verify(id, run, journal) {
  scenario(id);
  checkRun(run);
  const base = { scenario: id, run };
  const missing = { ...base, passed: false, reason: "no_app_state" };
  let contents;
  try { contents = await readFile(journal, "utf8"); }
  catch (error) { if (error.code === "ENOENT") return missing; throw error; }
  // An append in progress is not evidence that the previous record still describes the app.
  if (!contents.length) return missing;
  if (!contents.endsWith("\n")) return { ...base, passed: false, reason: "app_state_incomplete" };
  const record = JSON.parse(contents.trimEnd().split("\n").at(-1));
  if (record.scenario !== id || record.run !== run) return { ...base, passed: false, reason: "app_state_mismatch" };
  if (!record.state || typeof record.state !== "object" || Array.isArray(record.state))
    throw new Error("Malformed app state.");
  const passed = succeeded(id, record.state);
  return { ...base, passed, reason: passed ? "goal_met" : "goal_not_met", state: record.state };
}

const escape = text => text.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

function browserPage(title, committed) {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>${title}</title>
<style>
body { max-width:32rem; margin:4rem auto; padding:0 1rem; color:#152039; background:#f2f5f9; font: 1.125rem system-ui; }
main { background:white; border:1px solid #d5deeb; border-radius:.75rem; padding:1.75rem; }
h1 { margin-top:0; } input, button { font:inherit; }
#reservation { display:block; box-sizing:border-box; width:100%; margin:.35rem 0 1rem; padding:.45rem; }
fieldset { margin:0 0 1rem; } fieldset label { display:block; padding:.25rem; }
button { padding:.5rem 1rem; color:white; background:#234f96; border:0; border-radius:.3rem; }
</style>
<main>
<h1>Reservations</h1>
<form method="post">
  <label for="reservation">Reservation name</label>
  <input id="reservation" name="name" maxlength="80" value="${escape(committed?.name ?? "")}" required>
  <fieldset>
    <legend>Delivery</legend>
    <label><input type="radio" name="delivery" value="Standard"${committed?.delivery !== "Express" ? " checked" : ""}> Standard</label>
    <label><input type="radio" name="delivery" value="Express"${committed?.delivery === "Express" ? " checked" : ""}> Express</label>
  </fieldset>
  <button type="submit">Submit reservation</button>
</form>
<p role="status">${committed ? `Submitted: ${escape(committed.name)} / ${committed.delivery}` : "Not submitted"}</p>
</main>
</html>`;
}

export async function serveBrowser(run, journal) {
  checkRun(run);
  const id = "browser-form", title = titleFor(id, run), route = `/${run}/`;
  let committed = null;
  let writes = Promise.resolve();
  const record = value => JSON.stringify({ scenario: id, run, state: { committed: value } }) + "\n";
  await writeFile(journal, record(committed), { flag: "wx" });

  const server = createServer(async (request, response) => {
    try {
      if (request.url !== route || !["GET", "POST"].includes(request.method)) {
        response.writeHead(404).end();
        return;
      }
      if (request.method === "POST") {
        let body = "";
        for await (const chunk of request) {
          body += chunk;
          if (body.length > 4096) { response.writeHead(413).end(); return; }
        }
        const form = new URLSearchParams(body);
        const name = form.get("name");
        const delivery = form.get("delivery");
        if (!name || name.length > 80 || !["Standard", "Express"].includes(delivery)) {
          response.writeHead(400).end("Invalid reservation");
          return;
        }
        // Persist what the real form submitted before displaying success.
        const submission = { name, delivery };
        const written = writes.then(async () => { await appendFile(journal, record(submission)); committed = submission; });
        writes = written.catch(() => {});
        await written;
        response.writeHead(303, { Location: route }).end();
        return;
      }
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
      }).end(browserPage(title, committed));
    } catch (error) {
      response.writeHead(500).end("Could not save the reservation");
      console.error(error.message);
    }
  });
  const ready = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await ready;
  return { title, url: `http://127.0.0.1:${server.address().port}${route}`, close: () => new Promise((ok, fail) =>
    server.close(error => error ? fail(error) : ok())) };
}

async function main([command, ...args]) {
  const count = { list: 0, "new-run": 0, task: 1, native: 4, serve: 2, verify: 3 };
  if (!Object.hasOwn(count, command) || args.length !== count[command]) {
    throw new Error("Usage: fixture.mjs list | new-run | task SCENARIO | native SCENARIO RUN GUEST_SCRIPT GUEST_JOURNAL | serve RUN JOURNAL | verify SCENARIO RUN JOURNAL");
  }
  switch (command) {
    case "list": console.log(JSON.stringify(scenarios, null, 2)); break;
    case "new-run": console.log(newRun()); break;
    case "task": console.log(scenario(args[0]).task); break;
    case "native": console.log(JSON.stringify(nativeLaunch(...args))); break;
    case "serve": {
      const { title, url } = await serveBrowser(...args);
      console.log(JSON.stringify({ title, url }));
      break;
    }
    case "verify": {
      const verdict = await verify(...args);
      console.log(JSON.stringify(verdict));
      process.exitCode = verdict.passed ? 0 : 1;
      break;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 2; }
}
