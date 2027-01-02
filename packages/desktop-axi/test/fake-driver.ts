import type { Data, Driver, Reply } from "../src/driver.ts";
import type { DriverElement } from "../src/snapshot.ts";

export interface FakeWindow {
  pid: number;
  window_id: number;
  title: string;
  app_name: string;
  minimized?: boolean;
  kind?: string;
  bounds?: { x: number; y: number; width: number; height: number };
  elements?: Partial<DriverElement>[];
}

export interface Sent {
  tool: string;
  args: Data;
}

type Handler = (args: Data) => Partial<Reply> | void;

export const refused = (code: string, data: Data = {}): Partial<Reply> => ({
  error: true,
  text: code,
  data: { code, ...data },
});

const READS = new Set(["list_windows", "get_window_state", "agent_desktop_activity"]);

/** A desktop in memory with the answers of the real driver. Like there, a read makes the tokens of the last one stale. */
export class FakeDriver implements Driver {
  generation = 1;
  closed = 0;
  windows: FakeWindow[] = [];
  /** Everything that is no read. */
  readonly sent: Sent[] = [];
  readonly on: Record<string, Handler> = {};
  private reads = 0;
  private readonly tokens = new Map<string, Map<string, Partial<DriverElement>>>();

  constructor(...windows: FakeWindow[]) {
    this.windows = windows;
  }

  /** The element that a call names, or nothing for a stale token. */
  element(args: Data): Partial<DriverElement> | undefined {
    for (const tokens of this.tokens.values()) {
      const element = tokens.get(String(args.element_token));
      if (element) return element;
    }
    return undefined;
  }

  async call(tool: string, args: Data): Promise<Reply> {
    if (!READS.has(tool)) this.sent.push({ tool, args });
    if ("element_token" in args && !this.element(args))
      return reply(refused("stale_element_token"));
    const own = this.on[tool]?.(args);
    if (own) return reply(own);
    if (tool === "list_windows") return reply({ data: { windows: this.windows.map(listed) } });
    if (tool === "get_window_state") return reply({ data: this.state(args) });
    return reply({ data: { effect: "confirmed" } });
  }

  async close(): Promise<void> {
    this.closed++;
    this.restart();
  }

  restart(): void {
    this.generation++;
    this.tokens.clear();
  }

  /** The tools that got input, in order. */
  get tools(): string[] {
    return this.sent.map(({ tool }) => tool).filter((tool) => tool !== "claim_window");
  }

  private state({ window_id, session }: Data): Data {
    const window = this.windows.find((item) => item.window_id === window_id);
    const read = ++this.reads;
    const tokens = new Map<string, Partial<DriverElement>>();
    const elements = (window?.elements ?? []).map((element, index) => {
      const element_token = `${read}:${index}`;
      tokens.set(element_token, element);
      return { element_index: index, element_token, enabled: true, ...element };
    });
    this.tokens.set(`${String(session)}:${String(window_id)}`, tokens);
    return {
      elements,
      capture_id: `capture-${read}`,
      screenshot_width: 800,
      screenshot_height: 600,
    };
  }
}

const listed = (window: FakeWindow, index: number): Data => ({
  is_on_screen: !window.minimized,
  z_index: 100 - index,
  ...window,
  bounds: window.bounds ?? { x: 100, y: 100, width: 800, height: 600 },
});

const reply = ({ text = "", data = {}, error = false, image }: Partial<Reply>): Reply => ({
  text,
  data,
  error,
  ...(image ? { image } : {}),
});
