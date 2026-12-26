# Native computer visuals

`/computer-settings` controls human-only presentation on the machine that executes computer use. Native visuals require a driver advertising both `set_agent_visuals` and `present_agent_activity`. The adapter uses that driver's renderer and theme. It starts no viewer, HTTP listener or separate overlay process.

A driver without these capabilities keeps the legacy cursor behavior described in [complete input](complete-input.md). A version number alone does not enable native presentation.

## Human controls

Open `/computer-settings` to view the current settings and choose a visual preset:

- `off` hides transient visuals and the persistent cursor, and discards pending previews. The separately enabled desktop panel and window outlines keep their settings.
- `subtle` keeps activity cues and disables previews by default.
- `full` enables previews by default.

The panel also controls individual categories, opacity, quality and reduced motion.

Herdr Settings > Pi extensions > Computer Use edits the same scoped files as this panel (`computer-use-settings.json` in the agent folder and `.pi/computer-use-settings.json` in a trusted project). Its changes apply after Pi reloads.

Action cards show available key combinations and pointer details. Printable keys are shown only when a native observation identifies a non-password focused element; otherwise they are omitted unless part of a non-text shortcut. `keyboard` and `typed_text` must both be on for keyboard details and typed text. Typed text is sent only when the observed target or focused field is known and is not reported as a password field. Pointer and scroll details follow their respective visual settings. Control characters show as spaces, and only the last 200 characters are sent.

`opacity` is 0..1. `quality` is `performance`, `balanced` or `high`. Scoped visual preferences override older session-branch preferences. Where no scoped value exists, navigating to another branch restores that branch's preference. Visual settings do not change Safe/YOLO, capture sizing, input delivery or permission checks.

The panel controls screenshot size, scale, hints and guides for future captures. Resetting them clears overrides in the selected scope. An individual Read can still override its capture options. Existing images keep their bytes.

## What a cue means

### Marks on the desktop

With the pinned Windows driver, the desktop shows what the agent does. Each mark uses the agent's color and each label starts with the agent name.

| The agent does this | Cursor | Mark | Label, for example |
| --- | --- | --- | --- |
| Clicks an element | Moves to its center | Solid box, one ripple | `Click "Save"` |
| Clicks a point | Moves to the point | One ripple | `Click` |
| Types, selects, scrolls or presses a key | Moves to the control, if it is known | Solid box | `Type "report"`, `Press Ctrl+S` |
| Acts on a browser page it drives | As in an app | As in an app | As in an app |
| Reads a window or a display | Does not move | Frame | `Reads Notepad`, `Reads display 1` |
| Examines an element | Does not move | Frame and dashed box | `Looks at "Total"` |
| Waits for a condition | Does not move | Frame and dashed box | `Waits: "Saved" is visible`, then `Verified` or `Not met` |

A solid box means that the agent acts. A dashed box means that it looks. A refused action shows a red box and the reason, an unknown result a gray box. Neither moves the cursor.

A mark stays while its call runs and for at least 1.2 s. A new mark shows at once; up to three earlier actions stay as faded boxes until their time ends. The cursor disappears 3 s after the last action and does not come back for a read.

A mark follows its window. It disappears when the window closes, or moves so that the driver cannot confirm the element's position. For a minimized window only a label at the bottom of the screen shows. If another window covers the target, the marks show faded on top and the label names that window. For a browser page the position comes from the page; if it is not certain, for example with an emulated viewport or an element that the action first scrolls into view, only the frame and the label show. A browser action waits at most 250 ms for that position.

The text of a password is never sent: the label says `Types a password`, and a key in a password field shows `Press a key`. **Settings > typed text** off replaces typed text with `Types text`. Element names and steps stay in driver memory and are not written to its snapshot files.

**Labelled agent cursors** controls the cursor, and **Agent window outlines** (on by default) controls the frames. With both off, no marks show. The preset `off` also stops them. Input never waits for a mark.

The activity list shows the last five steps of each agent with their results. Click the agent's row to open or close them. The list has no keyboard shortcut, because the HUD never takes focus.

Sessions that still run an older driver keep their old cues until they restart.

### Persistent desktop cursor

On the interactive Windows desktop, a driver advertising `agent_desktop_activity.status_update` gives one desktop renderer ownership of the agent's cursor. **Labelled agent cursors** is on by default for this driver. Turning it off hides the cursor without revealing another one. Drivers without this capability keep their existing transient cursor and opt-in HUD point.

The first eligible native desktop operation starts activity without `computer_session begin`. An explicit begin can supply or update the intent. The cursor carries the Pi session's name, or the project folder's name while the session has none. It stays above ordinary and topmost application windows without taking focus, and does not appear on the UAC or lock-screen desktop. Refused or unknown input does not move it.

A driver without marks places the cursor differently. Before the first confirmed pointer action it follows the centre of the last window the agent opened or read live, and keeps its last verified point if that window goes away. A delivered click, drag or coordinate scroll moves it to the confirmed native point. Browser-page actions, guest-desktop actions and cached observations do not keep it alive.

Thirty seconds after the last eligible activity, the cursor, card, preview and list row disappear at once; there is no fade or inactive stage. A native action still running keeps the agent visible however long it takes, and its result starts a new 30 seconds. `computer_session end` or closing Pi removes the cursor and card without waiting for expiry. The driver's routine idle cleanup does not reset their position, state or thumbnail.

If the driver process exits while Pi stays open, the next eligible native operation starts a fresh cursor with the same agent name and color. It uses the newly observed window or confirmed pointer position. The new card starts collapsed and has no saved thumbnail.

Other agents' cursors return when the next renderer takes over. An older driver can still draw its own HUD until restarted; it does not prevent the new renderer from being elected.

### Persistent status cards and desktop activity list

On a driver that supports persistent cards, clicking an agent’s cursor or label expands its card; clicking again collapses it. The card shows the session name and Pi PID, known native window title and app, the final action receipt and time since activity. `Delivered` describes input delivery, not an application effect. Only a satisfied explicit wait can report `Verified`. Missing window metadata is left blank rather than fetched by another capture.

Turn on **Desktop activity list** to see agents working or recently ended. Drag the translucent list by its header and use the chevron to collapse it. The list’s monitor-relative position and collapsed state survive a restart. Positions are restored within the current monitor work area. No card content is saved with the list.

The bundled Windows runtime enables interaction by default. The HUD becomes click-through when it detects an older driver publishing on that desktop. A late-starting or nonpublishing older driver can still miss the intended window if it sends input through an interactive HUD region. Upgrade and reload older Pi sessions before relying on coordinated input. See [runtime cutover](persistent-desktop-activity.md#runtime-cutover).

If interaction is unavailable, the Windows renderer shows the status without interactive controls. Permitted action details appear on the expanded card or alongside the collapsed label and expire like transient cues. With the persistent cursor on, a cue or preview cannot open a second card or expand a collapsed one.

With **Previews** enabled and a driver that supports card previews, the expanded card shows a thumbnail of the last eligible image the adapter returned. An image needs a complete, unfiltered accessibility walk from the same native window capture with no password controls or unclassified edit controls. Image-only reads and images from browser pages, guest desktops or displays do not provide that evidence. A later text-only result leaves the thumbnail in place. A later ineligible image, disabling previews, revoking access, ending activity or letting the row expire clears it. Thumbnails stay in memory and require no extra capture or inference. A thumbnail does not establish that Pi forwarded the underlying image to a model.

The card and list animate open and closed. They snap to their final state when Windows disables animations. Dragging the list follows the pointer without inertia.

### Transient cards

A card stays on screen until the next card replaces it, so consecutive actions do not blink. A card that nothing replaces stays about two seconds and fades out over 500 ms. A clear, a settings change or the end of the session hides it at once.

An overview identifies a captured window or display. A detail cue marks a requested physical region only when the adapter has a proven transform. Inspection and browser cues associate the operation with its native window; a Playwright CSS box does not establish a desktop rectangle. Element inspection uses native element bounds when available.

Action cues can report `delivered`, `refused` or `unknown`. `delivered` means input was sent, not that the application changed. Only a completed condition check can report `verified`. Quiet verification samples and background watch frames do not each create another cue.

Optional previews use a final PNG/JPEG returned by the operation, after cropping, resizing and annotation. A `changes` Read previews a returned change crop. A selected-frame batch admits at most its last returned image; a contact sheet or composite admits its final image. Capturing a sequence without returning images produces no preview. No extra capture or inference runs for presentation.

A preview does not establish that arbitrary Codemode forwarded that image or that a remote model received it. [Normal Pi image context](image-context.md) owns image retention and provider boundaries. Preview images are not archived or written to disk by presentation.

## Safety contract

Native presentation must be non-activating and protected from capture. Decoration and transparent regions pass human clicks through. When a participating driver owns the native desktop input turn, the shared list and agent cards are made click-through too. If the driver cannot establish that the HUD has yielded, it refuses the action without sending input. It must not move the operating system cursor merely to animate. Input execution and visual playback have separate clocks: rendering and visual travel must not delay dispatch, while intentional typing, drag and system input timing stays intact.

Window outlines and previews carry the existing HWND/PID lifetime identity and physical source bounds. The native renderer must revalidate them and hide stale drawings after movement, resize, minimize, closure or handle reuse. The persistent cursor is not a window outline or preview; it can keep a previously verified desktop point without using the old HWND. Selected displays use their exact native monitor bounds, including negative desktop origins. Ambiguous geometry never becomes a guessed rectangle or point.

The adapter admits one native request at a time and retains one replaceable pending activity. Pending activity expires after 250 ms; preview transport accepts only bounded PNG/JPEG payloads. Cancellation and mode changes revoke older generations. A cancellation of an old operation cannot clear a newer one. Capture companions disable their own presentation.

`highlight.status: queued` records adapter admission, not proof that a person saw pixels. An unavailable renderer does not repeat capture or input. Failed or cancelled startup releases the connection while keeping presentation preferences subscribed for a later attempt. Final session shutdown disposes those subscriptions. Backend refusal and capture exclusion still need qualification on the exact Windows runtime; the adapter alone cannot prove focus, transparency, screenshot exclusion or visual quality.

## Browser screenshots without a flash

A visible Chromium window shrinks for a moment while Chrome takes a screenshot with a clip or scale of its own, so the human would see a flash on every element crop and every page action's pixel comparison. The browser worker therefore takes one plain viewport screenshot, which does not move the window, and the host derives the image from it: an element crop is cut from it at the element's pixels, and the page image used by the change list is scaled to one pixel per CSS pixel (exactly `innerWidth` x `innerHeight`). The image the agent gets and its coordinates stay the same; an element crop is the same size as Chrome's own, and its pixels match except for slight resampling at fractional device pixels.

The worker falls back to Chrome's own screenshot, which can flash, when the derived image would not be exact: an element that is not wholly inside the viewport (for example taller than the window), a pinch-zoomed page, or a page that scrolls or resizes during the capture. In testing Firefox showed no flash with this path.

## Runtime qualification

Use the exact source and file hashes in [the runtime pins](bundled-runtime.md). Before shipping a native visual runtime, check a real Windows desktop for focus and hit testing, capture exclusion, source changes, multi-monitor geometry, concurrent sessions, reduced motion, cancellation and cleanup. Measure input latency independently of animation and bound idle/active resource use. Keep private desktop recordings in ignored local artifacts.

The [persistent desktop activity design](persistent-desktop-activity.md) maps the original renderer and records the protocol and ownership decisions.
