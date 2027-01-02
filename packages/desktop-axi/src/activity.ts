import type { Data, Driver } from "./driver.ts";

export interface Place {
  pid: number;
  window_id: number;
  title: string;
  bounds: { x: number; y: number; width: number; height: number };
}

export interface Mark {
  label: string;
  place?: Place;
  /** In pixels of the screen. */
  rect?: { x: number; y: number; width: number; height: number };
  point?: { x: number; y: number };
}

const ID = "agent_desktop_activity";

/**
 * Shows people on the desktop which agent works there and where it acts. The driver draws it.
 * An error here never stops an action.
 */
export class Activity {
  private generation = 0;
  private sequence = 0;
  private next = 0;
  private active = false;

  private readonly driver: Driver;
  private label: string;

  constructor(driver: Driver, label: string) {
    this.driver = driver;
    this.label = label;
  }

  private send(message: Data): Promise<boolean> {
    return this.driver.call(ID, message).then(
      (reply) => !reply.error,
      () => false,
    );
  }

  async begin(): Promise<void> {
    if (this.active) return;
    this.active = true;
    const generation = ++this.generation;
    this.sequence = 0;
    await this.configure();
    await this.send({ operation: "begin", intent: "Working on the desktop", generation });
    await this.identify();
  }

  /** The chat of the agent can get a new title while the agent works. */
  async rename(label: string): Promise<void> {
    if (label === this.label) return;
    this.label = label;
    if (!this.active) return;
    await this.configure();
    await this.identify();
  }

  /** The name at the marks. */
  private configure(): Promise<boolean> {
    const { label } = this;
    return this.send({ operation: "configure", label, panel: true, outline: true, point: true });
  }

  /** The name at the cursor and in the list of agents. */
  private identify(): Promise<boolean> {
    return this.send({
      operation: "status_update",
      generation: this.generation,
      sequence: ++this.sequence,
      name: this.label,
      pi_pid: process.pid,
    });
  }

  /** The driver process is new, so nothing is on the desktop now. */
  reset(): void {
    this.active = false;
  }

  async end(): Promise<void> {
    if (!this.active) return;
    this.active = false;
    await this.send({ operation: "end", outcome: "completed" });
  }

  /** Shows one action. The input does not wait for the drawing. */
  async mark({ label, place, rect, point }: Mark): Promise<(result: string) => void> {
    await this.begin();
    const id = ++this.next;
    const { generation } = this;
    const drawn = this.draw(id, { label: label.slice(0, 200), place, rect, point });
    return (result) =>
      void drawn.then(() => this.send({ operation: "mark_end", generation, id, result }));
  }

  private async draw(id: number, { label, place, rect, point }: Mark): Promise<void> {
    const { generation } = this;
    const { pid, window_id, title, bounds } = place ?? {};
    const identity = place && (await this.driver.identity?.(place));
    // Without its window the mark would lie above other windows.
    if (place && !identity) return;
    const mark = {
      kind: "act",
      label,
      ...(place && {
        window: { pid, window_id, identity },
        window_name: title?.slice(0, 80) || "window",
        window_rect: bounds,
      }),
      ...(rect && { rect }),
      ...(point && { point, ripple: true }),
    };
    await this.send({ operation: "mark_start", generation, id, mark });
  }
}
