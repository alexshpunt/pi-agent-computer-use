import { AsyncLocalStorage } from "node:async_hooks";
import type { HumanStop } from "./human-stop.ts";
import type { DesktopMark, MarkResult } from "./desktop-marks.ts";
import { encodePreview, type ActivityPreview } from "./desktop-activity-preview.ts";
import type { VisualOptions, VisualSettings } from "./native-visuals.ts";

export type ActivityKind = "read" | "wait" | "click" | "drag" | "scroll" | "move_pointer" | "type" | "key" |
  "open" | "manage" | "browser" | "clipboard" | "files" | "record" | "other";
export type DesktopWindow = { window_id: number; pid: number; identity: string };
export type DesktopWindowCaption = { target: DesktopWindow; title?: string; app?: string };
type Receipt = "delivered" | "refused" | "unknown" | "verified" | "observed" | "listed";
type StatusSample = { window_caption?: DesktopWindowCaption; last_action?: { kind: ActivityKind; receipt: Receipt } };

export interface DesktopAction {
  kind: ActivityKind;
  location: "desktop" | "browser" | "separate_desktop";
  window?: DesktopWindow;
  delivery: "none" | "direct" | "unknown";
}
type End = "completed" | "interrupted";
type ActionEnd = End | "refused" | "unknown";
type Configuration = { operation: "configure"; label: string; panel: boolean; outline: boolean; point: boolean };
export type DesktopActivityMessage =
  | Configuration
  | { operation: "begin"; intent: string; generation?: number }
  | { operation: "end"; outcome: End }
  | ({ operation: "action_start"; id: number } & DesktopAction)
  | { operation: "action_end"; id: number; outcome: ActionEnd }
  | { operation: "mark_start"; generation: number; id: number; mark: DesktopMark }
  | { operation: "mark_end"; generation: number; id: number; result: MarkResult; final_label?: string }
  | ({ operation: "status_update"; generation: number; sequence: number; name: string; pi_pid: number;
      intent?: string; window?: DesktopWindow } & StatusSample)
  | { operation: "clear_status"; generation: number; sequence: number }
  | { operation: "preview_update"; generation: number; sequence: number; preview?: ActivityPreview };
export type DesktopActivityStatus = "begun" | "active" | "ended" | "inactive" | "unsupported" | "unavailable";
export interface ActivityConnection {
  readonly persistent?: boolean;
  readonly richStatus?: boolean;
  readonly sharedCards?: boolean;
  readonly cardPreviews?: boolean;
  readonly marks?: boolean;
  send(message: DesktopActivityMessage, timeout: number): Promise<boolean>;
}
interface State {
  connection: ActivityConnection;
  phase: "inactive" | "beginning" | "active" | "ending";
  configuration?: { request: Configuration; applied: Promise<boolean> };
  generation: number;
  sequence: number;
  lastResult: number;
  lastImage: number;
  beginning?: Promise<DesktopActivityStatus>;
  ending?: Promise<DesktopActivityStatus>;
}
type PreviewSample = { target: DesktopWindow; image: Parameters<typeof encodePreview>[0] };
type PreviewJob = { state: State; generation: number; sequence: number; sample: PreviewSample };
const context = new AsyncLocalStorage<{ state: State; generation: number; epoch: number; id: number; finished(): boolean }>();
/** The session generation whose action may draw marks. */
const markScope = new AsyncLocalStorage<{ state: State; generation: number }>();
const ACTION_MS = 100;
const SESSION_MS = 500;
const IMPLICIT_INTENT = "Working on the desktop";
const nativeWindow = ({ window_id, pid, identity }: NonNullable<DesktopAction["window"]>) => ({ window_id, pid, identity });

function receiptFor(kind: ActivityKind, details: { status: string; verification?: { verdict: string } }): Receipt | undefined {
  if (kind === "wait" && details.status === "observed" && details.verification)
    return details.verification.verdict === "satisfied" ? "verified" : "unknown";
  switch (details.status) {
    case "delivered": case "refused": case "unknown": case "observed": case "listed": return details.status;
    default: return undefined;
  }
}

/** Best-effort presentation scoped to a single driver connection. It never grants input or capture authority. */
export class DesktopActivity {
  private state?: State;
  private publisherLost = false;
  private next = 0;
  private epoch = 0;
  private previewEpoch = 0;
  private previewEnabled: boolean;
  private pendingPreview?: PreviewJob;
  private encoding = false;
  private readonly unsubscribe: () => void;

  constructor(private readonly settings: VisualSettings, private readonly label: () => string | undefined,
    private readonly humanStop?: HumanStop) {
    const showPreview = (options: VisualOptions) =>
      options.activity_cursors && options.observations && options.previews && options.preset === "full";
    this.previewEnabled = showPreview(settings.current());
    const preferences = settings.subscribe(options => {
      const enabled = showPreview(options);
      const state = this.state;
      if (enabled !== this.previewEnabled) {
        this.previewEnabled = enabled;
        ++this.previewEpoch;
        this.pendingPreview = undefined;
        if (!enabled && state) this.clearPreview(state);
      }
      if (state?.configuration) void this.configure(state, options);
    });
    const revoke = settings.onClear(() => {
      ++this.epoch;
      ++this.previewEpoch;
      this.pendingPreview = undefined;
      const state = this.state;
      if (state?.connection.richStatus && state.phase === "active")
        void this.send(state, { operation: "clear_status", generation: state.generation, sequence: ++state.sequence }, ACTION_MS);
    });
    this.unsubscribe = () => { preferences(); revoke(); };
  }

  get active(): boolean { return this.state?.phase === "active"; }
  get persistent(): boolean { return this.state?.connection.persistent === true; }
  get needsReconnect(): boolean { return this.publisherLost; }

  get metadataEpoch(): number { return this.epoch; }

  /** A queue may keep this identity only until this connection and generation are replaced. */
  sharedPresentation(): { connection: ActivityConnection; generation: number; sequence: number; epoch: number; admitted: boolean } | undefined {
    const state = this.state;
    const visuals = this.settings.current();
    if (!state?.connection.sharedCards || state.phase !== "active" || !visuals.activity_cursors || visuals.preset === "off") return;
    const scope = context.getStore();
    const admitted = !!scope && scope.state === state && scope.generation === state.generation &&
      scope.epoch === this.epoch && !scope.finished();
    return { connection: state.connection, generation: state.generation, sequence: state.sequence, epoch: this.epoch, admitted };
  }

  attach(connection: ActivityConnection): void {
    this.publisherLost = false;
    this.pendingPreview = undefined;
    this.state = { connection, phase: "inactive", generation: 0, sequence: 0, lastResult: 0, lastImage: 0 };
  }
  detach(connection: ActivityConnection): void {
    if (this.state?.connection !== connection) return;
    this.publisherLost = connection.persistent === true;
    this.state = undefined;
    this.pendingPreview = undefined;
  }
  dispose(): void {
    this.publisherLost = false;
    this.state = undefined;
    this.pendingPreview = undefined;
    this.unsubscribe();
  }

  private clearPreview(state: State): void {
    if (state.connection.cardPreviews && state.phase === "active")
      void this.send(state, { operation: "preview_update", generation: state.generation, sequence: ++state.sequence }, SESSION_MS);
  }

  private samplePreview(state: State, generation: number, previewEpoch: number, id: number,
    sample: PreviewSample | null | undefined): void {
    if (sample === undefined || !state.connection.cardPreviews || this.state !== state || state.phase !== "active" ||
        state.generation !== generation || !this.previewEnabled || previewEpoch !== this.previewEpoch || id <= state.lastImage) return;
    state.lastImage = id;
    if (!sample) {
      this.pendingPreview = undefined;
      this.clearPreview(state);
      return;
    }
    this.pendingPreview = { state, generation, sequence: ++state.sequence, sample };
    this.drainPreviews();
  }

  private drainPreviews(): void {
    if (this.encoding || !this.pendingPreview) return;
    this.encoding = true;
    // Do not decode on the action path. Only retain the newest waiting image.
    setImmediate(() => void (async () => {
      const job = this.pendingPreview;
      this.pendingPreview = undefined;
      if (!job) return;
      const { state, generation, sequence, sample } = job;
      const epoch = this.previewEpoch;
      const id = state.lastImage;
      const data = await encodePreview(sample.image).catch(() => undefined);
      if (this.state !== state || state.phase !== "active" || state.generation !== generation ||
          epoch !== this.previewEpoch || id !== state.lastImage || !this.previewEnabled) return;
      await this.send(state, { operation: "preview_update", generation, sequence,
        ...(data ? { preview: { target: sample.target, data } } : {}) }, SESSION_MS);
    })().finally(() => { this.encoding = false; this.drainPreviews(); }));
  }

  private async send(state: State, message: DesktopActivityMessage, timeout: number): Promise<boolean> {
    // A step that was stopped still reports its end, so its mark does not stay running.
    if (state !== this.state || (this.humanStop?.stopped && message.operation !== "end" && message.operation !== "mark_end")) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        state.connection.send(message, timeout),
        new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), timeout); }),
      ]);
    } catch { return false; }
    finally { clearTimeout(timer); }
  }

  private displayName(): string {
    return this.label()?.normalize("NFKC").replace(/[^\p{L}\p{N} ._-]/gu, "").trim() || "Agent";
  }

  private configure(state: State, options: VisualOptions): Promise<boolean> {
    const { activity_panel: panel, activity_outlines: outline, activity_cursors, preset } = options;
    // Keep the legacy point badge opt-in when an older driver owns its own cursor.
    const point = state.connection.persistent ? preset !== "off" && activity_cursors : this.settings.desktopCursorPreference() ?? false;
    // The legacy HUD clips from the right, so the PID precedes a long name.
    const prefix = `Pi ${process.pid} · `;
    const label = prefix + [...this.displayName()].slice(0, 48 - prefix.length).join("");
    const previous = state.configuration;
    if (previous?.request.label === label && previous.request.panel === panel && previous.request.outline === outline && previous.request.point === point)
      return previous.applied;
    const request: Configuration = { operation: "configure", label, panel, outline, point };
    const applied = this.send(state, request, SESSION_MS).then(accepted => {
      if (!accepted && state.configuration?.request === request) state.configuration = undefined;
      return accepted;
    });
    state.configuration = { request, applied };
    return applied;
  }

  private updateStatus(state: State, generation: number, intent?: string, window?: DesktopWindow, sample?: StatusSample): void {
    if (!state.connection.persistent || state.phase !== "active" || state.generation !== generation) return;
    void this.send(state, { operation: "status_update", generation, sequence: ++state.sequence,
      name: [...this.displayName()].slice(0, 48).join(""), pi_pid: process.pid,
      ...(intent !== undefined ? { intent } : {}),
      // Marks replace the older cue around the acted window.
      ...(window && !state.connection.marks ? { window: nativeWindow(window) } : {}),
      ...(state.connection.richStatus ? sample : undefined),
    }, ACTION_MS);
  }

  async begin(intent: string, signal?: AbortSignal): Promise<DesktopActivityStatus> {
    const state = this.state;
    if (!state || signal?.aborted || this.humanStop?.stopped || state.phase === "ending") return "unavailable";
    if (state.phase === "beginning" && !state.connection.persistent) return "active";
    if (state.beginning) await state.beginning;
    if (this.state !== state || signal?.aborted) return "unavailable";
    if (state.phase === "active") {
      this.updateStatus(state, state.generation, intent);
      return "active";
    }
    return this.start(state, intent, signal);
  }

  private start(state: State, intent: string, signal?: AbortSignal): Promise<DesktopActivityStatus> {
    if (state.phase !== "inactive" || signal?.aborted) return Promise.resolve("unavailable");
    state.phase = "beginning";
    const generation = ++state.generation;
    state.sequence = 0;
    state.lastResult = 0;
    state.lastImage = 0;
    const current = () => this.state === state && state.phase === "beginning" && state.generation === generation;
    const interrupt = () => { if (current()) void this.end("interrupted"); };
    signal?.addEventListener("abort", interrupt, { once: true });
    return state.beginning = (async () => {
      try {
        if (!await this.configure(state, this.settings.current()) || !current() || signal?.aborted) return "unavailable";
        const accepted = await this.send(state, { operation: "begin", intent, ...(state.connection.persistent ? { generation } : {}) }, SESSION_MS);
        if (!current() || signal?.aborted) return "unavailable";
        if (!accepted) { await this.end("interrupted"); return "unavailable"; }
        state.phase = "active";
        this.updateStatus(state, generation);
        return "begun";
      } finally {
        signal?.removeEventListener("abort", interrupt);
        if (state.generation === generation) {
          state.beginning = undefined;
          if (state.phase === "beginning") state.phase = "inactive";
        }
      }
    })();
  }

  async end(outcome: End): Promise<DesktopActivityStatus> {
    const state = this.state;
    if (!state) return "inactive";
    if (state.ending) return state.ending;
    if (state.phase === "inactive") return "inactive";
    state.phase = "ending";
    this.pendingPreview = undefined;
    return state.ending = this.send(state, { operation: "end", outcome }, SESSION_MS).then(accepted => {
      state.phase = "inactive";
      state.ending = undefined;
      return accepted ? "ended" : "unavailable";
    });
  }

  /** The driver draws marks for this connection, which replace the older action cues. */
  get marks(): boolean { return this.state?.connection.marks === true; }

  /** Whether labels may show typed text. */
  get showsTypedText(): boolean { return this.settings.current().typed_text; }

  /**
   * Show one step of the admitted action on the desktop. Never awaited: input does not wait for the drawing.
   * `end` sets the result; without it the driver keeps the mark running until the session ends.
   */
  mark(mark: DesktopMark): { end(result: MarkResult, finalLabel?: string): void } | undefined {
    const scope = markScope.getStore(), state = this.state, visuals = this.settings.current();
    if (!state || scope?.state !== state || state.phase !== "active" || scope.generation !== state.generation ||
        this.humanStop?.stopped || visuals.preset === "off" || !(visuals.activity_cursors || visuals.activity_outlines || visuals.activity_panel)) return;
    const id = ++this.next, { generation } = scope;
    void this.send(state, { operation: "mark_start", generation, id,
      mark: mark.window ? { ...mark, window: nativeWindow(mark.window) } : mark }, ACTION_MS);
    let ended = false;
    return { end: (result, final_label) => {
      if (ended) return;
      ended = true;
      if (this.state === state && state.generation === generation)
        void this.send(state, { operation: "mark_end", generation, id, result, ...(final_label ? { final_label } : {}) }, ACTION_MS);
    } };
  }

  /** Get a native action correlation ID only inside this connection's admitted desktop action. */
  id(connection: ActivityConnection | undefined): number | undefined {
    const scope = context.getStore();
    return scope && scope.state === this.state && scope.state.connection === connection && scope.state.phase === "active" &&
      scope.state.generation === scope.generation && !scope.finished() ? scope.id : undefined;
  }

  async run<T extends { details: { status: string; verification?: { verdict: string } } } | undefined>(action: DesktopAction, signal: AbortSignal | undefined,
    run: () => Promise<T>, isRefusal?: (error: unknown) => boolean, options: {
      eligible?: boolean; observedWindow?: (result: NonNullable<T>) => DesktopWindow | undefined;
      caption?: (result: NonNullable<T>) => DesktopWindowCaption | undefined;
      preview?: (result: NonNullable<T>) => PreviewSample | null | undefined;
    } = {}): Promise<T> {
    const state = this.state;
    const bare = () => context.exit(() => markScope.exit(run));
    if (!state || signal?.aborted || this.humanStop?.stopped) return bare();
    if (state.connection.persistent) {
      // Marks cover browser pages, which report no native action of their own.
      const page = state.connection.marks === true && action.location === "browser" && options.eligible !== false;
      const unreported = async (call: () => Promise<T>) => {
        const generation = state.generation, epoch = this.previewEpoch, id = ++this.next;
        const active = state.phase === "active";
        const result = await call();
        if (active && result && !signal?.aborted) {
          try { if (options.preview?.(result as NonNullable<T>) !== undefined) this.samplePreview(state, generation, epoch, id, null); }
          catch { /* Presentation is best effort. */ }
        }
        return result;
      };
      if (!page && (action.location !== "desktop" || options.eligible === false)) return unreported(bare);
      if (state.beginning) await state.beginning;
      else if (state.phase === "inactive") await this.start(state, IMPLICIT_INTENT, signal);
      if (page) {
        if (state !== this.state || state.phase !== "active" || signal?.aborted) return bare();
        const scope = { state, generation: state.generation };
        return unreported(() => context.exit(() => markScope.run(scope, run)));
      }
    }
    if (state !== this.state || state.phase !== "active" || signal?.aborted) return bare();
    const id = ++this.next;
    const generation = state.generation;
    const scoped = state.connection.marks ? () => markScope.run({ state, generation }, run) : run;
    const epoch = this.epoch;
    const previewEpoch = this.previewEpoch;
    let finished = false;
    const finish = (outcome: ActionEnd) => {
      if (finished) return;
      finished = true;
      if (state.phase === "active" && state.generation === generation)
        void this.send(state, { operation: "action_end", id, outcome }, ACTION_MS);
    };
    const interrupt = () => {
      finish("interrupted");
      if (!state.connection.persistent && this.state === state && state.generation === generation) void this.end("interrupted");
    };
    signal?.addEventListener("abort", interrupt, { once: true });
    try {
      const { kind, location, delivery } = action;
      const window = location === "desktop" && action.window ? nativeWindow(action.window) : undefined;
      const accepted = await this.send(state, { operation: "action_start", id, kind, location, delivery, ...(window ? { window } : {}) }, ACTION_MS);
      const result = accepted && action.location === "desktop" && !signal?.aborted && state.phase === "active" && state.generation === generation
        ? await context.run({ state, generation, epoch, id, finished: () => finished }, scoped) : await context.exit(scoped);
      const status = result?.details.status;
      // A pointer candidate may commit only for a normalized delivery receipt.
      const pointer = kind === "click" || kind === "drag" || kind === "scroll";
      finish(signal?.aborted ? "interrupted" : status === "refused" ? "refused" :
        status === "unknown" || (state.connection.persistent && pointer && status !== "delivered") ? "unknown" : "completed");
      if (accepted && result && !signal?.aborted && this.state === state && state.generation === generation &&
          state.phase === "active" && epoch === this.epoch && id > state.lastResult) {
        const receipt = receiptFor(kind, result.details);
        const canAnchor = status === "observed" || status === "delivered";
        if (canAnchor || (state.connection.richStatus && receipt)) {
          state.lastResult = id;
          // Presentation cannot change the action's already-decided result.
          try {
            const observed = canAnchor ? options.observedWindow?.(result as NonNullable<T>) : undefined;
            const caption = state.connection.richStatus && receipt !== "refused" && receipt !== "unknown"
              ? options.caption?.(result as NonNullable<T>) : undefined;
            this.updateStatus(state, generation, undefined, observed, {
              ...(caption ? { window_caption: caption } : {}), ...(receipt ? { last_action: { kind, receipt } } : {}),
            });
          } catch { /* Missing presentation metadata is not an input failure. */ }
        }
      }
      if (result && !signal?.aborted) {
        try {
          const preview = options.preview?.(result as NonNullable<T>);
          this.samplePreview(state, generation, previewEpoch, id, accepted ? preview : preview === undefined ? undefined : null);
        } catch { /* Presentation is best effort. */ }
      }
      return result;
    } catch (error) {
      finish(signal?.aborted ? "interrupted" : isRefusal?.(error) ? "refused" : "unknown");
      throw error;
    } finally {
      signal?.removeEventListener("abort", interrupt);
    }
  }
}
