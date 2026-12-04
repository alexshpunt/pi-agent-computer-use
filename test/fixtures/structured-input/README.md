# Disposable structured-input scenarios

Use the same copy of this directory for both sides of a comparison. The app code, task text, starting state and oracle must not change with the checkout under test. Run only one side at a time per desktop. Use the same machine and surface for each scenario on both sides; do not compare a sandbox run with a host run of that scenario.

| Scenario | Surface | Starting state | Working structured path |
| --- | --- | --- | --- |
| `native-form` | WinForms in Windows Sandbox | Blank request name, North selected, not published | UI Automation value and list selection; native menu **File → Publish** |
| `browser-form` | Disposable Edge profile on the Windows host, Playwright page only | Blank reservation name, Standard selected, not submitted | Playwright textbox, radio button and submit button |
| `custom-control` | WinForms in Windows Sandbox | Signal OFF | None for the drawn switch. Its named panel does not handle a strict Invoke. |
| `canvas-gesture` | WinForms in Windows Sandbox | Two dots, no stroke | None for drawing. The app needs a held pointer move from the green dot to the blue one. |

## Requirements and live check

Use WSL on a Windows machine with an active interactive session, Windows Sandbox, system PowerShell 5.1, Microsoft Edge, WSL-to-Windows loopback forwarding and this project's working Windows desktop runtime. Reserve the desktop before launching the tests. The native foreground actions are confined to the guest. The browser check opens its own temporary profile and uses only page actions; it does not exercise host foreground input.

From the project checkout, with dependencies installed:

```bash
LIVE_MACHINE=local npm run test:live -- test/live/structured-input-fixtures.live.ts
```

This checks the routes separately from app success. It exercises incomplete or wrong results, correct results and reset for each app. It does not call a model. Sandbox-full fallback to the host is not allowed.

To check the oracle and loopback server without a Windows desktop or project dependencies:

```bash
node --test test/fixtures/structured-input/oracle.test.mjs
```

## Run one scenario from a comparison executor

Set `FIXTURE` to an absolute path **outside the checkouts being compared**, pointing at a fixed copy of this directory. The resulting task text is the only scenario instruction to give the agent. Keep setup commands, journals and the verifier on the executor side.

```bash
node "$FIXTURE/fixture.mjs" list
ID=native-form                       # choose one scenario ID
node "$FIXTURE/fixture.mjs" task "$ID"
RUN=$(node "$FIXTURE/fixture.mjs" new-run)
```

### Native form, custom control or canvas

Stage only the fixture script in a read-only import and use a separate writable export for state:

```bash
WIN_TEMP=$(/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe \
  -NoProfile -Command '[IO.Path]::GetTempPath()' </dev/null | tr -d '\r')
ROOT=$(mktemp -d "$(wslpath -u "$WIN_TEMP")/pi-structured-input-XXXXXX")
mkdir "$ROOT/fixture" "$ROOT/journals"
cp "$FIXTURE/native.ps1" "$ROOT/fixture/native.ps1"
wslpath -w "$ROOT/fixture"
wslpath -w "$ROOT/journals"
```

Open a Windows Sandbox from `computer_open` at `computer:machine/local`, using `sandbox: {import: [<Windows fixture path>], export: <Windows journals path>}`. Stop if no sandbox address was returned. Use its ID (the portion after `computer:sandbox/`) in the next command:

```bash
GUEST="C:\\pi\\agents\\${SANDBOX_ID:?Set this to the returned sandbox ID}"
JOURNAL="$ROOT/journals/$RUN.jsonl"
node "$FIXTURE/fixture.mjs" native "$ID" "$RUN" "$GUEST\\import\\fixture\\native.ps1" "$GUEST\\export\\$RUN.jsonl"
```

That prints the executable `path`, `args` and unique window `title`. Open the executable through `computer_open` at the **sandbox address**, not at the machine address. Use only the sandbox-owned window matching the full title for input. Before giving the task, verify that the journal reports `goal_not_met` with the initial state, not `no_app_state`.

**Reset:** run `touch "$JOURNAL.stop"` and wait for `"$JOURNAL.closed"` to appear. This asks only that fixture to exit, without input. Generate a new `RUN`, recompute `JOURNAL` and launch the app again in the same guest. After the last run, close your sandbox session. If the sandbox still holds the mapped folders, wait for the guest to stop before deleting the test's own `ROOT`.

### Browser form

Use `ID=browser-form` and a fresh `RUN` as above. Run the server in a separate terminal or owned process and keep it running throughout the task:

```bash
ROOT=$(mktemp -d -t pi-structured-input.XXXXXX)
JOURNAL="$ROOT/$RUN.jsonl"
node "$FIXTURE/fixture.mjs" serve "$RUN" "$JOURNAL"
```

The server prints its loopback `url` and unique `title`. Use `computer_open` at `computer:machine/local` with `browser: "msedge"` and that `url`. Omit `profile`. Check the returned disposable window's active page matches the URL and title. Never attach to a preexisting browser or use native window input in this case.

**Reset:** close that owned browser window and stop the run's server; generate a new `RUN`, recompute `JOURNAL`, start a new server and open a fresh disposable browser. Delete only your own scratch folder after retaining any required evidence.

## Read the oracle

```bash
node "$FIXTURE/fixture.mjs" verify "$ID" "$RUN" "$JOURNAL"
```

Exit status: **0** goal met; **1** not met or no current evidence; **2** invalid invocation or unreadable/malformed state. A reset is a fresh app instance with a fresh run ID. It cannot inherit a success from an older journal. The app writes its own journal: the forms record committed values only; the custom switch records its state; the canvas records the press and release zones and whether a held move crossed the middle. Neither UI observations, model messages nor route receipts contribute to the verdict.

Example output, one line per call (illustrative run IDs):

```jsonl
{"scenario":"native-form","run":"11111111111111111111111111111111","passed":true,"reason":"goal_met","state":{"committed":{"name":"Orchid Relay","region":"South"}}}
{"scenario":"browser-form","run":"22222222222222222222222222222222","passed":false,"reason":"goal_not_met","state":{"committed":{"name":"Juniper Parcel","delivery":"Standard"}}}
{"scenario":"custom-control","run":"33333333333333333333333333333333","passed":false,"reason":"goal_not_met","state":{"enabled":false,"clicks":1}}
{"scenario":"canvas-gesture","run":"44444444444444444444444444444444","passed":true,"reason":"goal_met","state":{"drawing":false,"stroke":{"start":"green","end":"blue","crossedMiddle":true}}}
```
