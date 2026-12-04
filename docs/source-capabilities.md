# Windows source identity and action evidence

Window discovery rows, observations and native action receipts include `source_identity`. Captures also include the same fields in `source`, alongside image geometry and read/input scope.

- `domain: "windows-host"` names the current backend, not a sandbox.
- `identity.session_id` names this agent's ComputerSession. It is not a Windows login/session ID.
- `identity.window_ref` is this session's reference to a native window lifetime. PID/HWND describe the native target; models still address the window by its reference.
- Window `membership.windows_session_id` and `monitor_id` remain null. `virtual_desktop_id` is known only from a validated native shell sample; older runtimes leave it unknown. See [shell desktop membership](shell-desktop-membership.md) for timestamps, independent failures and qualification status. An exact [selected-display read](selected-displays.md) reports its explicit native monitor ID; this is not evidence about nearby windows. Negative coordinates, desktop position and the `primary` capture alias do not establish membership.
- Movement or resizing changes geometry, not lifetime. Closing/reusing a native handle retires the reference. Reload/close retires all session resources.

These fields describe an address. They do not grant input. Input still needs the latest authorized window overview. Display, detail and temporal pixels remain read-only. Foreign-session references or observations cannot authorize another agent's input.

## Read action receipts, not toolkit promises

A native action receipt includes `action_capability`. In a bounded input sequence, each attempted row in `state.sequence.steps` has its own projection. There is no batch-wide capability promise.

The projection applies only to that attempted action:

- `operation`, `native_tool` and `requested_delivery` identify the attempt.
- `actual_delivery` comes from native `delivery.mode`. Missing evidence stays `unknown`; requested mode does not fill the gap.
- `background` / `foreground` say `delivered` only for a delivered native result with explicit matching mode. Partial, uncertain or suspected-no-op input does not establish support.
- A native background refusal makes `background: "unavailable"`. Native foreground escalation makes `foreground: "suggested"`, not proven foreground-only support. Foreground may also fail.
- `unsupported: true` records a known held-path/key-hold runtime refusal. False means no such evidence, not guaranteed support.
- `route`, `event_kind` and `code` retain explicit native labels or null.

Pre-dispatch validation failures have no native action capability receipt. Neither native delivery nor this projection proves that the app handled the input or repainted. Observe again. Never cache one successful action as permission or support for the whole app, auto-promote to foreground, or replay an uncertain prefix.

## Ordered dispatch evidence

Native input and Playwright page actions that reach a backend call include an ordered `action_attempts` array in Codemode. The model-facing receipt shows the same array on its `action_attempts:` line. The array is omitted when no action dispatch was attempted, such as a request rejected by validation. It records adapter calls, not internal steps of a Windows driver tool or Playwright action.

| Field | Values |
| --- | --- |
| `step` | Zero-based action step. Enter after typing, for example, has a different step than the typing. |
| `attempt` | Zero-based within the step. An index greater than zero is an adapter retry, not a separate step. |
| `operation` | Backend operation, such as `semantic_action`, `click`, `press_key` or `timeline`. |
| `requested_route`, `observed_route` | `native_uia`, `native_input`, `browser_locator`, `browser_command`, `browser_input` or `unknown`. |
| `requested_delivery`, `observed_delivery` | `background`, `foreground`, `not_applicable` or `unknown`. |
| `outcome` | `delivered`, `refused` or `unknown`, for this attempt only. |
| `code` | Result code, if reported, or `null`. |

For native actions, `requested_delivery` comes from the driver call; an operation that takes no delivery argument uses `not_applicable`. The observed route and mode come from the reply. A missing or unrecognized route or mode stays `unknown`, even when the request named it. A native input request can still be handled internally by UI Automation if the driver reports that route. For Playwright, a successful worker reply establishes the route selected by the operation: a locator action, a dedicated command such as navigation, or page input such as a point click or untargeted keypress. A failed worker reply does not establish an observed route. Playwright does not use native delivery modes. An action in a browser's `space: "window"` instead uses the native path.

A refused UI Automation attempt can precede a delivered ordinary attempt for the same step. Conversely, an overall refusal can follow a delivered step: check the whole array before deciding what ran. Unknown outcomes never establish safe replay. `application_effect` remains `unverified`; observe the app independently. The older `action_capability` and sequence fields keep their meanings.

## Native basis and limits

The public window state carries PID/HWND, screenshot/window bounds, snapshot tokens and UIA pattern names. Monitors come from [selected displays](selected-displays.md) and Task View desktops from [shell desktop membership](shell-desktop-membership.md); internal virtual-screen coordinate checks are not Windows virtual-desktop membership.

CUA's validated action result publishes route, effect and actual delivery. Background refusal publishes a code and optional foreground escalation. The adapter projects these fields without predicting capabilities from app names or UIA pattern labels.

This contract does not cover virtual-desktop management or concurrent input arbitration.
