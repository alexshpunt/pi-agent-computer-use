import { AsyncLocalStorage } from "node:async_hooks";
import type { HumanStop } from "./human-stop.ts";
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
  | ({ operation: "status_update"; generation: number; sequence: number; name: string; pi_pid: number;
      intent?: string; window?: DesktopWindow } & StatusSample)
  | { operation: "clear_status"; generation: number; sequence: number };
export type DesktopActivityStatus = "begun" | "active" | "ended" | "inactive" | "unsupported" | "unavailable";
export interface ActivityConnection {
  readonly persistent?: boolean;
  readonly richStatus?: boolean;
  readonly sharedCards?: boolean;
  send(message: DesktopActivityMessage, timeout: number): Promise<boolean>;
}
interface State {
  connection: ActivityConnection;
  phase: "inactive" | "beginning" | "active" | "ending";
  configuration?: { request: Configuration; applied: Promise<boolean> };
  generation: number;
  sequence: number;
  lastResult: number;
  beginning?: Promise<DesktopActivityStatus>;
  ending?: Promise<DesktopActivityStatus>;
}
const context = new AsyncLocalStorage<{ state: State; generation: number; epoch: number; id: number; finished(): boolean }>();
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
  private next = 0;
  private epoch = 0;
  private readonly unsubscribe: () => void;

  constructor(private readonly settings: VisualSettings, private readonly label: () => string | undefined,
    private readonly humanStop?: HumanStop) {
    const preferences = settings.subscribe(options => {
      const state = this.state;
      if (state?.configuration) void this.configure(state, options);
    });
    const revoke = settings.onClear(() => {
      ++this.epoch;
      const state = this.state;
      if (state?.connection.richStatus && state.phase === "active")
        void this.send(state, { operation: "clear_status", generation: state.generation, sequence: ++state.sequence }, ACTION_MS);
    });
    this.unsubscribe = () => { preferences(); revoke(); };
  }

  get active(): boolean { return this.state?.phase === "active"; }
  get persistent(): boolean { return this.state?.connection.persistent === true; }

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

  attach(connection: ActivityConnection): void { this.state = { connection, phase: "inactive", generation: 0, sequence: 0, lastResult: 0 }; }
  detach(connection: ActivityConnection): void { if (this.state?.connection === connection) this.state = undefined; }
  dispose(): void { this.state = undefined; this.unsubscribe(); }

  private async send(state: State, message: DesktopActivityMessage, timeout: number): Promise<boolean> {
    if (state !== this.state || (this.humanStop?.stopped && message.operation !== "end")) return false;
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
      ...(intent !== undefined ? { intent } : {}), ...(window ? { window: nativeWindow(window) } : {}),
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
    return state.ending = this.send(state, { operation: "end", outcome }, SESSION_MS).then(accepted => {
      state.phase = "inactive";
      state.ending = undefined;
      return accepted ? "ended" : "unavailable";
    });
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
    } = {}): Promise<T> {
    const state = this.state;
    if (!state || signal?.aborted || this.humanStop?.stopped) return context.exit(run);
    if (state.connection.persistent) {
      if (action.location !== "desktop" || options.eligible === false) return context.exit(run);
      if (state.beginning) await state.beginning;
      else if (state.phase === "inactive") await this.start(state, IMPLICIT_INTENT, signal);
    }
    if (state !== this.state || state.phase !== "active" || signal?.aborted) return context.exit(run);
    const id = ++this.next;
    const generation = state.generation;
    const epoch = this.epoch;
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
        ? await context.run({ state, generation, epoch, id, finished: () => finished }, run) : await context.exit(run);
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
      return result;
    } catch (error) {
      finish(signal?.aborted ? "interrupted" : isRefusal?.(error) ? "refused" : "unknown");
      throw error;
    } finally {
      signal?.removeEventListener("abort", interrupt);
    }
  }
}
