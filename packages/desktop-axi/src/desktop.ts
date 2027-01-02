import { setTimeout as delay } from "node:timers/promises";
import { regionOf } from "./arguments.ts";
import { Activity, type Mark, type Place } from "./activity.ts";
import { cropOf, LONG_EDGE } from "./capture.ts";
import { codeOf, deliver, reasonOf, type Delivery, type Way } from "./delivery.ts";
import type { Data, Driver } from "./driver.ts";
import { CommandError } from "./errors.ts";
import { chordOf } from "./keys.ts";
import type { Timeline } from "./timeline.ts";
import { iconOf, namesOf, trayOf, type Tray, type TrayIcon } from "./tray.ts";
import {
  elementsOf,
  matching,
  nameOf,
  renderRow,
  roleOf,
  isPageMissing,
  uniqueKeys,
  visibleRows,
  type Element,
} from "./snapshot.ts";

export interface Window extends Place {
  name: string;
  app: string;
  minimized: boolean;
  front: boolean;
}

interface Reference {
  window: string;
  element: Element;
  key?: string;
  /** The driver process that made the token of the element. */
  generation: number;
}

/** The last screenshot of a window. A point of the agent is a pixel in it. */
interface Shot {
  width: number;
  height: number;
  windowWidth: number;
  windowHeight: number;
}

/** Names and references go on after a restart, so an old one never means something new. */
export interface Memory {
  windows: number;
  references: number;
  /** The short name of each open window, by process and window number. */
  names: Record<string, string>;
  stopped: boolean;
}

export interface Result {
  text: string;
  data: Data;
  image?: Buffer;
}

export interface Point {
  x: number;
  y: number;
}

/** What an action works on: an element, or a window with an optional point in it. */
export type Target = { reference: string } | { window: string; point?: Point };

/** Models get a picture of this size without a second change of its size. */
const CLAIM_IDLE_MS = 5 * 60_000;
/** How long the page of a program made of a web page can take, in milliseconds. */
const PAGE_WAIT_MS = 3000;
/** Its windows ignore keys in the background without an error, but they take text. */
const STORE_APP = "ApplicationFrameHost";
/** The windows with the icons at the clock, by the kind that the driver gives. They are no windows of a program. */
const TRAY_WINDOWS = { taskbar: "the taskbar", hidden_tray_icons: "the hidden icons" } as const;
type TrayWindow = keyof typeof TRAY_WINDOWS;
/** How long the list of the hidden icons can take to open, in milliseconds. */
const HIDDEN_ICONS_MS = 2000;
/** Windows without a frame that cover the screen and hold nothing to use. */
const SYSTEM = new Set(["program manager", "windows input experience", "nvidia geforce overlay"]);

const some = (names: string[], most = 30) =>
  names.slice(0, most).join(", ") + (names.length > most ? ` and ${names.length - most} more` : "");
const quote = (text: string) => `"${text.length > 60 ? `${text.slice(0, 60)}…` : text}"`;
const isTray = ({ name }: Window) => Object.values<string>(TRAY_WINDOWS).includes(name);
const label = (window: Window) =>
  isTray(window) ? window.name : `${window.name} ${quote(window.title || window.app)}`;
const elementLabel = (element: Element) =>
  [roleOf(element), nameOf(element) && quote(nameOf(element))].filter(Boolean).join(" ");

const gone = (reference: string) =>
  new CommandError(
    `@${reference.replace(/^@/, "")} is gone or was never there.`,
    "Get new references: desktop-axi snapshot WINDOW",
    "stale_reference",
  );

/** The name of a menu item without its shortcut and its dots. */
const menuName = (text: string) =>
  text
    .replace(/\t.*$|\.{3}$|…$|&/g, "")
    .trim()
    .toLowerCase();

/** Windows lists a store app twice: its content, and a frame of the system around it. The frame is the real window. */
function withoutTwins(windows: Window[]): Window[] {
  const frames = new Map(
    windows
      .filter((window) => window.app === "ApplicationFrameHost")
      .map((window) => [window.title, window]),
  );
  return windows.filter((window) => {
    const frame = frames.get(window.title);
    if (!frame || frame === window || window.app === "ApplicationFrameHost") return true;
    frame.app = window.app;
    frame.front ||= window.front;
    return false;
  });
}

export class Desktop {
  private readonly driver: Driver;
  private readonly memory: Memory;
  private name: string;
  private readonly activity: Activity;
  private windows = new Map<string, Window>();
  private trayWindows: Partial<Record<TrayWindow, Window>> = {};
  private references = new Map<string, Reference>();
  private readonly shots = new Map<string, Shot>();
  private readonly claims = new Map<string, { window: Window; used: number }>();
  private generation = 0;

  /** People and other agents see the name. */
  constructor(driver: Driver, memory: Memory, name: string) {
    this.driver = driver;
    this.memory = memory;
    this.name = name;
    this.activity = new Activity(driver, name);
  }

  async rename(name: string): Promise<void> {
    this.name = name;
    await this.activity.rename(name);
  }

  /** A new driver process does not know the claims and marks of the old one. */
  private checkDriver(): void {
    if (this.generation === this.driver.generation) return;
    this.generation = this.driver.generation;
    this.claims.clear();
    this.activity.reset();
  }

  private async read(tool: string, args: Data): Promise<Data> {
    const reply = await this.driver.call(tool, args);
    this.checkDriver();
    if (codeOf(reply) === "human_stop") this.stop();
    if (reply.error) throw new CommandError(reasonOf(reply), undefined, codeOf(reply));
    return reply.image ? { ...reply.data, image: reply.image } : reply.data;
  }

  private stop(): never {
    this.memory.stopped = true;
    throw this.stopError();
  }

  private stopError(): CommandError {
    return new CommandError(
      "The person at the computer pressed Escape three times and stopped your work on the desktop.",
      "Tell the person, and wait. After the person agrees: desktop-axi resume",
      "human_stop",
    );
  }

  /** The person agreed. The driver that heard the Escape keys refuses all input, so a new one starts. */
  async resume(): Promise<Result> {
    this.memory.stopped = false;
    await this.driver.close();
    return { text: "You can work on the desktop again.", data: { stopped: false } };
  }

  // Windows

  private async refresh(): Promise<Window[]> {
    const data = await this.read("list_windows", {});
    const raw = (data.windows ?? []) as Data[];
    const windows: Window[] = [];
    const names: Memory["names"] = {};
    this.trayWindows = {};
    let top: { window: Window; z: number } | undefined;
    for (const item of raw) {
      const title = String(item.title ?? "").trim();
      const bounds = item.bounds as Window["bounds"];
      const minimized = item.minimized === true;
      if (!title || SYSTEM.has(title.toLowerCase())) continue;
      if (!minimized && (item.is_on_screen !== true || bounds.width < 50 || bounds.height < 30))
        continue;
      const pid = Number(item.pid);
      const window_id = Number(item.window_id);
      const app = String(item.app_name ?? "").replace(/\.exe$/i, "");
      const known = { pid, window_id, title, app, bounds, minimized, front: false };
      const kind = String(item.kind);
      if (kind in TRAY_WINDOWS) {
        const trayWindow = kind as TrayWindow;
        this.trayWindows[trayWindow] = { ...known, name: TRAY_WINDOWS[trayWindow] };
        continue;
      }
      const key = `${pid}:${window_id}`;
      const name = this.memory.names[key] ?? `w${++this.memory.windows}`;
      names[key] = name;
      const window = { ...known, name };
      windows.push(window);
      const z = typeof item.z_index === "number" ? item.z_index : -1;
      if (!minimized && z > (top?.z ?? -1)) top = { window, z };
    }
    if (top) top.window.front = true;
    this.memory.names = names;
    const shown = withoutTwins(windows);
    this.windows = new Map(shown.map((window) => [window.name, window]));
    return shown;
  }

  private static list(windows: Iterable<Window>): string {
    const rows = [...windows].map((window) => [
      window.name,
      window.app,
      quote(window.title),
      window.minimized ? "minimized" : `${window.bounds.width}x${window.bounds.height}`,
      window.front ? "front" : "",
    ]);
    const widths = [0, 1, 2, 3].map((i) => Math.max(0, ...rows.map((row) => row[i]!.length)));
    return rows
      .map((row) =>
        row
          .map((cell, i) => cell.padEnd(widths[i] ?? 0))
          .join("  ")
          .trimEnd(),
      )
      .join("\n");
  }

  async list(): Promise<Result> {
    const windows = await this.refresh();
    const tray = await this.visibleTray();
    const lines = [windows.length ? Desktop.list(windows) : "No windows are open."];
    if (tray?.icons.length)
      lines.push(`Tray: ${namesOf(tray.icons)}${tray.arrow ? ", and hidden icons" : ""}`);
    return {
      text: lines.join("\n"),
      data: { windows, tray: tray?.icons.map(({ name }) => name) ?? [] },
    };
  }

  /** Finds a window for a command. If there is none, the error also tells about an icon in the tray. */
  private async windowOrIcon(query: string): Promise<Window> {
    return this.window(query).catch(async (error: unknown) => {
      if (!(error instanceof CommandError) || error.code !== "no_window") throw error;
      const tray = await this.visibleTray();
      const text = query.toLowerCase();
      const found = tray?.icons.filter(({ name }) => name.toLowerCase().includes(text)) ?? [];
      if (found.length)
        throw new CommandError(
          `No window matches ${quote(query)}, but the tray has ${namesOf(found)}.`,
          `To press it: desktop-axi tray ${text}`,
          "no_window",
        );
      if (!tray?.arrow || /^w\d+$/.test(text)) throw error;
      throw new CommandError(
        `${error.message}\nNo visible icon in the tray matches it. The tray also has hidden icons.`,
        `${error.help}\nTo look at the hidden icons too, and press one: desktop-axi tray ${text}`,
        "no_window",
      );
    });
  }

  /** Finds a window by its short name, the name of its program or a part of its title. */
  async window(query: string): Promise<Window> {
    const windows = await this.refresh();
    const text = query.toLowerCase().replace(/\.exe$/, "");
    if (/^w\d+$/.test(text)) {
      const window = this.windows.get(text);
      if (window) return window;
      throw new CommandError(
        `Window ${text} is not open. Open windows:\n${Desktop.list(windows)}`,
        undefined,
        "no_window",
      );
    }
    const exact = windows.filter((window) => window.title.toLowerCase() === query.toLowerCase());
    const app = windows.filter((window) => window.app.toLowerCase() === text);
    const part = windows.filter((window) =>
      `${window.app}\n${window.title}`.toLowerCase().includes(text),
    );
    const found = [exact, app, part].find((matches) => matches.length) ?? [];
    if (found.length === 1) return found[0]!;
    if (!found.length)
      throw new CommandError(
        `No window matches ${quote(query)}. Open windows:\n${Desktop.list(windows)}`,
        `To start a program: desktop-axi open ${text}`,
        "no_window",
      );
    throw new CommandError(
      `${found.length} windows match ${quote(query)}. Use the short name of one:\n${Desktop.list(found)}`,
      undefined,
      "ambiguous_window",
    );
  }

  async open(program: string, args: string[]): Promise<Result> {
    this.guard();
    const before = new Set((await this.refresh()).map((window) => window.name));
    const path = /[\\/]/.test(program);
    const web = /^[a-z][a-z0-9+.-]+:\/\//i.test(program);
    const mark = await this.activity.mark({ label: `Open ${program}` });
    const reply = await this.driver.call("launch_app", {
      ...(web ? { urls: [program] } : path ? { path: program } : { name: program }),
      ...(args.length ? { additional_arguments: args } : {}),
    });
    mark(reply.error ? "refused" : "done");
    if (reply.error) throw new CommandError(`${quote(program)} did not start: ${reasonOf(reply)}`);
    const wanted = program
      .toLowerCase()
      .replace(/^.*[\\/]/, "")
      .replace(/\.exe$/, "");
    const pid = Number(reply.data.pid);
    const reported = new Set(
      ((reply.data.windows ?? []) as Data[]).map((window) => Number(window.window_id)),
    );
    const own = (window: Window) =>
      reported.has(window.window_id) ||
      window.pid === pid ||
      window.app.toLowerCase().includes(wanted);
    let found: Window[] = [];
    // A large program needs many seconds for its first window.
    for (let waited = 0; waited < 20_000; waited += 250) {
      const windows = await this.refresh();
      found = windows.filter((window) => !before.has(window.name) && own(window));
      if (!found.length && waited >= 2_000) found = windows.filter(own);
      if (found.length) break;
      await delay(250);
    }
    if (!found.length)
      return {
        text: `Started ${program}, but it shows no window yet. To look: desktop-axi`,
        data: { windows: [] },
      };
    const text = found.map((window) =>
      before.has(window.name)
        ? `${window.app} was open before: ${label(window)}`
        : `opened ${label(window)}`,
    );
    return { text: text.join("\n"), data: { windows: found } };
  }

  // Tray

  private async tray(window: Window): Promise<Tray> {
    return trayOf((await this.elements(window, { max_elements: 500 })).elements);
  }

  /** The icons for a list or a hint, which must also work when the taskbar does not answer. */
  private async visibleTray(): Promise<Tray | undefined> {
    const { taskbar } = this.trayWindows;
    return taskbar && (await this.tray(taskbar).catch(() => undefined));
  }

  /** Presses an icon at the clock. If no visible one matches, it opens the list of the hidden icons. */
  async pressIcon(query: string, right: boolean): Promise<Result> {
    this.guard();
    await this.refresh();
    const { taskbar } = this.trayWindows;
    if (!taskbar)
      throw new CommandError(
        "This desktop has no taskbar that desktop-axi can read.",
        undefined,
        "no_tray",
      );
    const visible = await this.tray(taskbar);
    const icon = iconOf(visible.icons, query);
    if (icon) return this.clickIcon(taskbar, icon, { right });
    const { arrow } = visible;
    if (!arrow) throw Desktop.noIcon(query, visible.icons);
    const turn = () =>
      this.clickIcon(taskbar, { name: "hidden icons", element: arrow }, { slow: false });
    if (!this.trayWindows.hidden_tray_icons) await turn();
    const list = await this.hiddenIcons();
    const hidden = list ? await this.tray(list) : { icons: [] };
    try {
      const found = iconOf(hidden.icons, query);
      if (!list || !found) throw Desktop.noIcon(query, [...visible.icons, ...hidden.icons]);
      return await this.clickIcon(list, found, { right });
    } finally {
      // It would stay open over the windows of the person.
      if (this.trayWindows.hidden_tray_icons) await turn().catch(() => undefined);
    }
  }

  private async clickIcon(
    window: Window,
    { name, element }: TrayIcon,
    { right = false, slow = true }: { right?: boolean; slow?: boolean },
  ): Promise<Result> {
    const { pid, window_id } = window;
    const args = { pid, window_id, element_token: element.element_token };
    // The taskbar opens a menu only for the real pointer.
    const ways = right
      ? Desktop.ways({ tool: "click", args: { ...args, button: "right" } }, true)
      : Desktop.ways({ quiet: Desktop.pressing(args), tool: "click", args }, false);
    try {
      const done = `${right ? "right-clicked" : "clicked"} ${quote(name)}`;
      return await this.act(window, done, ways, { element, slow });
    } finally {
      // All programs share the taskbar.
      await this.release(window);
    }
  }

  private static noIcon(query: string, icons: TrayIcon[]): CommandError {
    return new CommandError(
      `No icon in the tray matches ${quote(query)}. Icons: ${namesOf(icons)}`,
      undefined,
      "no_icon",
    );
  }

  private async hiddenIcons(): Promise<Window | undefined> {
    for (
      let waited = 0;
      waited < HIDDEN_ICONS_MS && !this.trayWindows.hidden_tray_icons;
      waited += 100
    ) {
      await delay(100);
      await this.refresh();
    }
    return this.trayWindows.hidden_tray_icons;
  }

  /** Before the first input, the window belongs to this agent. Other agents get an error then. */
  private async claim(window: Window): Promise<void> {
    const held = this.claims.get(window.name);
    if (held) {
      held.used = Date.now();
      return;
    }
    const { pid, window_id } = window;
    const holder = this.name;
    const reply = await this.driver.call("claim_window", { pid, window_id, holder });
    this.checkDriver();
    if (codeOf(reply) === "human_stop") this.stop();
    if (codeOf(reply) === "window_claimed")
      throw new CommandError(
        `${reply.data.holder ?? "Another agent"} uses ${label(window)} now. Nothing was sent.`,
        "Use a different window, or wait until that agent is done.",
        "window_claimed",
      );
    if (!reply.error) this.claims.set(window.name, { window, used: Date.now() });
  }

  /** Gives back the windows that this agent did not use for long. */
  async releaseIdle(now = Date.now()): Promise<void> {
    for (const { window, used } of this.claims.values())
      if (now - used >= CLAIM_IDLE_MS) await this.release(window);
    if (!this.claims.size) await this.activity.end();
  }

  private async release({ name, window_id }: Window): Promise<void> {
    if (!this.claims.delete(name)) return;
    await this.driver.call("release_window", { window_id }).catch(() => undefined);
  }

  // Reading

  private async elements(window: Window, args: Data): Promise<{ elements: Element[]; data: Data }> {
    const { pid, window_id } = window;
    const data = await this.read("get_window_state", {
      pid,
      window_id,
      tree_format: "elements",
      include_screenshot: false,
      timeout_ms: 5000,
      ...args,
    });
    return { elements: elementsOf(data), data };
  }

  /** New tokens for the elements of a window. An element that is surely the same keeps its reference. */
  private remember(window: Window, elements: Element[]): Map<number, string> {
    const old = new Map<string, string>();
    for (const [reference, entry] of this.references) {
      if (entry.window !== window.name) continue;
      this.references.delete(reference);
      if (entry.key) old.set(entry.key, reference);
    }
    const keys = uniqueKeys(elements);
    const names = new Map<number, string>();
    for (const element of elements) {
      const key = keys.get(element.element_index);
      const reference = (key && old.get(key)) || `e${++this.memory.references}`;
      names.set(element.element_index, reference);
      this.references.set(reference, {
        window: window.name,
        element,
        generation: this.generation,
        ...(key ? { key } : {}),
      });
    }
    return names;
  }

  async snapshot(
    query: string,
    options: { all?: boolean; interactive?: boolean; find?: string; limit?: number } = {},
  ): Promise<Result> {
    const window = await this.windowOrIcon(query);
    const limit = options.limit ?? 300;
    const { find } = options;
    const read = () => this.elements(window, { max_elements: Math.max(1500, limit * 3) });
    let { elements, data } = await read();
    for (let waited = 0; waited < PAGE_WAIT_MS && isPageMissing(elements); waited += 300) {
      await delay(300);
      ({ elements, data } = await read());
    }
    // In a very large window the driver itself has to search.
    if (find && data.truncated === true && !matching(elements, find).length)
      ({ elements, data } = await this.elements(window, { query: find, max_elements: 1500 }));
    const found = find ? matching(elements, find) : elements;
    const { rows, cut, hidden } = visibleRows(found, { ...options, limit });
    const names = this.remember(window, elements);
    const lines = [`${label(window)} ${window.app}${window.minimized ? " minimized" : ""}`];
    for (const row of rows) lines.push(renderRow(row, names.get(row.element.element_index)!));
    // Windows gives up on a program that does not answer, and then names no element at all.
    const busy = !elements.length && data.truncated === true;
    const others = [...this.windows.values()].filter(
      (other) => other !== window && other.pid === window.pid,
    );
    if (busy)
      lines.push(
        [
          "The program does not answer now.",
          ...others.map((other) => `It also has ${label(other)}`),
        ].join("\n"),
      );
    else if (!rows.length)
      lines.push(
        options.find
          ? `No element contains ${quote(options.find)}.`
          : `This window names no elements. For a picture: desktop-axi screenshot ${window.name} FILE.png`,
      );
    if (cut) lines.push(`${cut} more elements. Use --limit ${rows.length + cut}, or --find TEXT.`);
    else if (data.truncated === true && !busy)
      lines.push(`There are more elements. Use --limit ${limit * 2}, or --find TEXT.`);
    if (hidden) lines.push(`Outside the visible part: ${hidden} more. Use --all to see them.`);
    return {
      text: lines.join("\n"),
      data: {
        window,
        elements: rows.map(({ element, depth }) => ({
          ref: names.get(element.element_index),
          depth,
          role: roleOf(element),
          name: nameOf(element),
          ...(element.value !== undefined && !element.is_password ? { value: element.value } : {}),
          ...(element.enabled === false ? { disabled: true } : {}),
          ...(element.checked ? { checked: element.checked } : {}),
        })),
        more: cut || data.truncated === true,
      },
    };
  }

  /** The complete text of an element. The rows of a snapshot are short. */
  async text(reference: string): Promise<Result> {
    const { element } = await this.again(reference);
    const text = element.is_password ? "" : (element.value ?? nameOf(element));
    return { text, data: { text } };
  }

  /** Reads an element again, as it is now. */
  private async again(reference: string): Promise<{ element: Element; elements: Element[] }> {
    const { window, element: old, key } = await this.reference(reference);
    // Its own session, so the references of the last snapshot stay good.
    const { elements } = await this.elements(window, { max_elements: 1500, session: "wait" });
    const keys = uniqueKeys(elements);
    const element = elements.find((item) =>
      key
        ? keys.get(item.element_index) === key
        : item.element_index === old.element_index && nameOf(item) === nameOf(old),
    );
    if (!element) throw gone(reference);
    return { element, elements };
  }

  async screenshot(
    query: string,
    { full = false, region }: { full?: boolean; region?: string } = {},
  ): Promise<Result & { image: Buffer }> {
    const part = regionOf(region);
    const exact = full || !!part;
    const window = await this.windowOrIcon(query);
    const { pid, window_id } = window;
    const data = await this.read("get_window_state", {
      pid,
      window_id,
      include_accessibility_tree: false,
      minimized_capture: "peek",
      max_image_dimension: exact ? 0 : LONG_EDGE,
      // A full picture is only for the eyes. Points stay pixels of the last small one.
      ...(exact ? { display_only: true } : {}),
    });
    const image = data.image as Buffer | undefined;
    if (!image) throw new CommandError(`Windows gave no picture of ${label(window)}.`);
    const width = Number(data.screenshot_width);
    const height = Number(data.screenshot_height);
    if (!exact) {
      const { width: windowWidth, height: windowHeight } = window.bounds;
      this.shots.set(window.name, { width, height, windowWidth, windowHeight });
    }
    const crop = part && cropOf(part, width, height);
    const size = crop ? { width: crop.width, height: crop.height } : { width, height };
    return {
      text: `${label(window)} ${size.width}x${size.height}`,
      data: { window: window.name, ...size, ...(crop ? { crop } : {}) },
      image,
    };
  }

  // Actions

  private guard(): void {
    if (this.memory.stopped) throw this.stopError();
  }

  private async reference(
    name: string,
  ): Promise<{ window: Window; element: Element; key?: string }> {
    const reference = name.replace(/^@/, "");
    await this.refresh();
    const entry = this.references.get(reference);
    const window = entry && this.windows.get(entry.window);
    if (entry && !window)
      throw new CommandError(
        `The window of @${reference} is closed.`,
        "To see the windows: desktop-axi",
        "stale_reference",
      );
    if (!entry || !window) throw gone(reference);
    if (entry.generation === this.generation) return { ...entry, window };
    // The token belongs to a driver that is gone. The element gets a new one if it is surely the same.
    this.remember(window, (await this.elements(window, { max_elements: 1500 })).elements);
    const renewed = this.references.get(reference);
    if (!renewed) throw gone(reference);
    return { ...renewed, window };
  }

  private async resolve(target: Target) {
    this.guard();
    if ("reference" in target)
      return { ...(await this.reference(target.reference)), point: undefined };
    const window = await this.windowOrIcon(target.window);
    if (target.point) this.checkPoint(window, target.point);
    return { window, element: undefined, point: target.point };
  }

  private checkPoint(window: Window, { x, y }: Point): void {
    const shot = this.shots.get(window.name);
    const help = `desktop-axi screenshot ${window.name} FILE.png`;
    if (!shot)
      throw new CommandError(
        "A point is a pixel in the last screenshot of the window, and there is none.",
        `First: ${help}`,
        "no_screenshot",
      );
    if (shot.windowWidth !== window.bounds.width || shot.windowHeight !== window.bounds.height)
      throw new CommandError(
        `${label(window)} has a new size since the last screenshot.`,
        `Take a new one: ${help}`,
        "old_screenshot",
      );
    if (x < 0 || y < 0 || x >= shot.width || y >= shot.height)
      throw new CommandError(
        `The point ${x},${y} is outside the last screenshot, which is ${shot.width}x${shot.height}.`,
        undefined,
        "bad_point",
      );
  }

  /** The same place on the screen, for the mark that people see. */
  private onScreen(window: Window, { x, y }: Point): Point {
    const scale = window.bounds.width / (this.shots.get(window.name)?.width ?? window.bounds.width);
    return {
      x: Math.round(window.bounds.x + x * scale),
      y: Math.round(window.bounds.y + y * scale),
    };
  }

  /** Some tools of the driver need a picture that was made now. It has the size of the last screenshot. */
  private async capture({ pid, window_id }: Window): Promise<Data> {
    const data = await this.read("get_window_state", {
      pid,
      window_id,
      include_accessibility_tree: false,
      max_image_dimension: LONG_EDGE,
    });
    return { capture_id: data.capture_id };
  }

  /** Sends one action and tells in one line what happened. */
  private async act(
    window: Window,
    done: string,
    ways: Way[],
    place: {
      element?: Element;
      point?: Point;
      check?: () => Promise<boolean>;
      /** A program at the clock shows its window later than a program that has one already. */
      slow?: boolean;
    } = {},
  ): Promise<Result> {
    await this.claim(window);
    const before = new Set(this.windows.keys());
    const { frame } = place.element ?? {};
    const mark: Mark = {
      label: done,
      place: window,
      ...(frame ? { rect: { x: frame.x, y: frame.y, width: frame.w, height: frame.h } } : {}),
      ...(place.point ? { point: this.onScreen(window, place.point) } : {}),
    };
    const end = await this.activity.mark(mark);
    let delivery: Delivery;
    try {
      delivery = await deliver(this.driver, ways);
    } catch (error) {
      this.checkDriver();
      const stopped = error instanceof CommandError && error.code === "human_stop";
      end(stopped ? "stopped" : error instanceof CommandError ? "refused" : "unknown");
      if (stopped) this.stop();
      throw error instanceof CommandError && error.code === "stale_element_token"
        ? new CommandError(
            "This element is gone.",
            `Get new references: desktop-axi snapshot ${window.name}`,
            "stale_reference",
          )
        : error;
    }
    if (codeOf(delivery.reply) === "human_stop") this.stop();
    const changes = await this.changes(before, window, place.slow);
    const confirmed = delivery.confirmed || ((await place.check?.()) ?? false);
    // Input that opens a dialog or closes the window takes away the place where the driver looks for its effect.
    const uncertain =
      delivery.uncertain &&
      !(/foreground_lost|0x80070578/.test(delivery.reply.text) && changes.length);
    end(uncertain ? "unknown" : "done");
    const where =
      "real" in delivery.way && delivery.way.real ? ", with the real mouse and keyboard" : "";
    const lines = [`${done} in ${label(window)}${where}`];
    if (uncertain)
      lines[0] = `Not sure if this worked: ${done} in ${label(window)}. ${reasonOf(delivery.reply)} Look at the window before you repeat it.`;
    else if (delivery.busy) lines[0] += ". The program is still busy with it";
    else if (!confirmed && !changes.length) lines[0] += ". If nothing changed, add --real";
    return {
      text: [...lines, ...changes].join("\n"),
      data: {
        window: window.name,
        done,
        confirmed,
        real: delivery.way.real === true,
        changes,
      },
    };
  }

  /** Windows that opened or closed. A dialog needs a moment to appear. */
  private async changes(before: Set<string>, acted: Window, slow = false): Promise<string[]> {
    for (const pause of slow ? [80, 200, 500, 1000] : [80, 200]) {
      await delay(pause);
      const windows = await this.refresh();
      const opened = windows.filter((window) => !before.has(window.name));
      const lines = opened.map((window) =>
        window.pid === acted.pid
          ? `Opened ${label(window)}`
          : `Also new on the desktop: ${label(window)} ${window.app}`,
      );
      if (!isTray(acted) && !this.windows.has(acted.name)) lines.unshift(`Closed ${label(acted)}`);
      if (lines.length) return lines;
    }
    return [];
  }

  /** The driver reads a point in its own last picture, and every read of the window can change that one. */
  private atPoint(window: Window, ways: Way[]): Way[] {
    for (const way of ways)
      way.fresh = async () => {
        const capture = await this.capture(window);
        // The driver takes a path of many points and a timeline only without the name of the picture.
        return way.args.via || way.args.events ? {} : capture;
      };
    return ways;
  }

  /** The press of a button without the pointer. */
  private static pressing(args: Data): Way[] {
    return [{ tool: "click", args: { ...args, uia_only: true, delivery_mode: "background" } }];
  }

  private static ways(tools: { quiet?: Way[]; tool: string; args: Data }, real: boolean): Way[] {
    const foreground: Way = {
      tool: tools.tool,
      args: { ...tools.args, delivery_mode: "foreground" },
      real: true,
    };
    if (real) return [foreground];
    const background: Way = {
      tool: tools.tool,
      args: { ...tools.args, delivery_mode: "background" },
    };
    return [...(tools.quiet ?? []), background, foreground];
  }

  async click(
    target: Target,
    options: { button?: string; count?: number; keys?: string[]; real?: boolean } = {},
  ): Promise<Result> {
    const { window, element, point } = await this.resolve(target);
    if (!element && !point)
      throw new CommandError(
        "click needs an element or a point.",
        "desktop-axi click @e5, or desktop-axi click WINDOW 120,80",
      );
    const { button = "left", count = 1, keys = [], real = false } = options;
    const { pid, window_id } = window;
    const plain = button === "left" && count === 1 && !keys.length;
    const args = {
      pid,
      window_id,
      ...(element ? { element_token: element.element_token } : point),
      ...(button === "left" ? {} : { button }),
      ...(count === 1 ? {} : { count }),
      ...(keys.length ? { modifier: keys } : {}),
    };
    const verb = [
      count === 2
        ? "double-clicked"
        : count === 3
          ? "triple-clicked"
          : button === "left"
            ? "clicked"
            : `${button}-clicked`,
    ];
    const quiet = element && plain ? Desktop.pressing(args) : [];
    const what = element ? elementLabel(element) : `${point!.x},${point!.y}`;
    const ways = Desktop.ways({ quiet, tool: "click", args }, real);
    return this.act(window, `${verb} ${what}`, point ? this.atPoint(window, ways) : ways, {
      element,
      point,
    });
  }

  /** The same text twice does no harm, so here every way can follow after every other one, until the field has the text. */
  async fill(reference: string, value: string, real = false): Promise<Result> {
    this.guard();
    const { window, element } = await this.reference(reference);
    const { pid, window_id } = window;
    const done = `filled ${elementLabel(element)}`;
    // The file dialogs of Windows show a text that they got as a value, and then use the old one.
    if (!real && value && !value.includes("\n") && element.class_name === "Edit") {
      await this.fill(reference, "");
      await this.click({ reference });
      const typing = { tool: "type_text", args: { pid, window_id, text: value } };
      const result = await this.act(window, done, Desktop.ways(typing, false), {
        element,
        check: async () => (await this.holds(reference, value)) === true,
      });
      if (result.data.confirmed) return result;
    }
    const args = { pid, window_id, element_token: element.element_token, value };
    const quiet: Way[] = [
      { tool: "semantic_action", args: { ...args, operation: "set_value" } },
      { tool: "set_value", args: { ...args, delivery_mode: "background" } },
    ];
    let result: Result | undefined;
    for (const way of real ? [] : quiet) {
      result = await this.act(window, done, [way], { element }).catch((error: unknown) => {
        const code = error instanceof CommandError ? error.code : undefined;
        if (code && !["human_stop", "window_claimed", "stale_reference"].includes(code))
          return undefined;
        throw error;
      });
      if (result && (await this.holds(reference, value)) !== false) return result;
    }
    // The way of a person: click, select all, type.
    await this.click({ reference }, { real: true });
    await this.press({ reference }, "Control+a", true);
    const keys = { pid, window_id, delivery_mode: "foreground" };
    result = await this.act(
      window,
      done,
      [
        value
          ? { tool: "type_text", args: { ...keys, text: value }, real: true }
          : { tool: "press_key", args: { ...keys, key: "delete" }, real: true },
      ],
      { element },
    );
    if ((await this.holds(reference, value)) === false)
      throw new CommandError(
        `${elementLabel(element)} did not take the text. It holds ${quote((await this.text(reference)).text)}`,
        undefined,
        "not_filled",
      );
    return result;
  }

  /** Tells if a field has this text, or nothing if the program does not show it. */
  private async holds(reference: string, value: string): Promise<boolean | undefined> {
    const { element } = await this.again(reference).catch(() => ({ element: undefined }));
    if (!element || element.is_password || element.value === undefined) return undefined;
    const plain = (text: string) => text.replace(/\r\n?/g, "\n").trimEnd();
    return plain(element.value) === plain(value);
  }

  async type(target: Target, text: string, real = false): Promise<Result> {
    if ("reference" in target) await this.click(target, { real });
    const { window, element } = await this.resolve(target);
    const { pid, window_id } = window;
    const args = { pid, window_id, text };
    return this.act(
      window,
      `typed ${text.length} characters`,
      Desktop.ways({ tool: "type_text", args }, real),
      { element },
    );
  }

  async press(target: Target, keys: string, real = false): Promise<Result> {
    const { window, element } = await this.resolve(target);
    const { modifiers, key, name } = chordOf(keys);
    const { pid, window_id } = window;
    const token = element ? { element_token: element.element_token } : {};
    const args = modifiers.length
      ? { pid, window_id, keys: [...modifiers, key] }
      : { pid, window_id, key, ...token };
    const tool = modifiers.length ? "hotkey" : "press_key";
    const visible = real || window.app === STORE_APP;
    return this.act(window, `pressed ${name}`, Desktop.ways({ tool, args }, visible), { element });
  }

  /** A native list gets its option directly. In all other lists the item is an element that gets selected. */
  async select(reference: string, option?: string): Promise<Result> {
    this.guard();
    const { window, element } = await this.reference(reference);
    const { pid, window_id } = window;
    const args = { pid, window_id, element_token: element.element_token };
    if (option === undefined)
      return this.act(window, `selected ${elementLabel(element)}`, Desktop.selecting(args), {
        element,
      });
    const done = `selected ${quote(option)} in ${elementLabel(element)}`;
    if (roleOf(element) !== "combobox") {
      const items = await this.items(reference);
      const item = items.find((entry) => nameOf(entry) === option);
      if (item) {
        const { element_token } = item;
        const ways = Desktop.selecting({ pid, window_id, element_token, session: "wait" });
        return this.act(window, done, ways, { element: item });
      }
      if (items.length)
        throw new CommandError(
          `${elementLabel(element)} has no ${quote(option)}. It has: ${some(items.map(nameOf))}`,
        );
    }
    return this.act(window, done, [{ tool: "set_value", args: { ...args, value: option } }], {
      element,
    });
  }

  /** The click comes first, because some lists do not tell their program about a selection without one. */
  private static selecting(args: Data): Way[] {
    return [
      { tool: "click", args: { ...args, delivery_mode: "background" } },
      { tool: "semantic_action", args: { ...args, operation: "select" } },
    ];
  }

  /** What one can select inside an element. */
  private async items(reference: string): Promise<Element[]> {
    const { element, elements } = await this.again(reference);
    const inside = new Set([element.element_index]);
    // A parent comes before its children.
    for (const { element_index, parent_index } of elements)
      if (inside.has(parent_index ?? -1)) inside.add(element_index);
    return elements.filter(
      (entry) =>
        entry !== element &&
        inside.has(entry.element_index) &&
        /^(listitem|treeitem|tab|row)$/.test(roleOf(entry)) &&
        nameOf(entry),
    );
  }

  /** Sends nothing if the box already has the wanted state. */
  async check(reference: string, on: boolean): Promise<Result> {
    const { window, element } = await this.reference(reference);
    const state = on ? "checked" : "not checked";
    if (element.checked === undefined)
      throw new CommandError(
        `${elementLabel(element)} has no check mark.`,
        `desktop-axi click ${reference}`,
      );
    if ((element.checked === "on") === on && element.checked !== "mixed")
      return {
        text: `${elementLabel(element)} was already ${state}`,
        data: { window: window.name, changed: false },
      };
    const result = await this.click({ reference });
    element.checked = on ? "on" : "off";
    return result;
  }

  async scroll(target: Target, direction: string, amount: number, real = false): Promise<Result> {
    const { window, element, point } = await this.resolve(target);
    const { pid, window_id } = window;
    const done = `scrolled ${direction}`;
    if (element) {
      const args = {
        pid,
        window_id,
        element_token: element.element_token,
        direction,
        amount,
        by: "line",
      };
      const quiet = [
        { tool: "scroll", args: { ...args, uia_only: true, delivery_mode: "background" } },
      ];
      return this.act(window, done, Desktop.ways({ quiet, tool: "scroll", args }, real), {
        element,
      });
    }
    if (!point) {
      const args = { pid, window_id, direction, amount, by: "line" };
      return this.act(window, done, Desktop.ways({ tool: "scroll", args }, real));
    }
    const sign = direction === "up" || direction === "left" ? -amount : amount;
    const axis = direction === "up" || direction === "down" ? "delta_y" : "delta_x";
    const args = {
      pid,
      window_id,
      ...point,
      unit: "wheel_detents",
      [axis]: sign,
    };
    const ways = this.atPoint(window, Desktop.ways({ tool: "scroll_at", args }, real));
    return this.act(window, done, ways, { point });
  }

  async drag(
    query: string,
    points: Point[],
    options: { button?: string; real?: boolean } = {},
  ): Promise<Result> {
    this.guard();
    const window = await this.windowOrIcon(query);
    for (const point of points) this.checkPoint(window, point);
    const from = points[0]!;
    const to = points.at(-1)!;
    const via = points.slice(1, -1);
    const { pid, window_id } = window;
    const args = {
      pid,
      window_id,
      from_x: from.x,
      from_y: from.y,
      to_x: to.x,
      to_y: to.y,
      ...(options.button ? { button: options.button } : {}),
      ...(via.length ? { via } : {}),
    };
    const done = `dragged ${points.map(({ x, y }) => `${x},${y}`).join(" to ")}`;
    // Only the real button stays down along a path.
    return this.act(
      window,
      done,
      this.atPoint(
        window,
        Desktop.ways({ tool: "drag", args }, options.real === true || via.length > 0),
      ),
      { point: from },
    );
  }

  /** Draws with a pen that programs take for a real one. */
  async pen(
    query: string,
    { strokes, ...timeline }: Timeline & { strokes: number },
  ): Promise<Result> {
    return this.play(query, timeline, `drew ${strokes === 1 ? "1 stroke" : `${strokes} strokes`}`);
  }

  async play(
    query: string,
    { events, points, duration }: Timeline,
    done = `played ${duration / 1000} s of input`,
  ): Promise<Result> {
    this.guard();
    const window = await this.windowOrIcon(query);
    for (const point of points) this.checkPoint(window, point);
    const { pid, window_id } = window;
    const args = { pid, window_id, events };
    const ways = this.atPoint(window, Desktop.ways({ tool: "input_timeline", args }, true));
    for (const way of ways) way.wait = duration + 30_000;
    return this.act(window, done, ways, { point: points[0] });
  }

  async hover(target: Target): Promise<Result> {
    const { window, element, point } = await this.resolve(target);
    if (!element && !point) throw new CommandError("hover needs an element or a point.");
    const { pid, window_id } = window;
    const args = {
      pid,
      window_id,
      ...(element
        ? { element_token: element.element_token }
        : { ...point, ...(await this.capture(window)) }),
    };
    const what = element ? elementLabel(element) : `${point!.x},${point!.y}`;
    return this.act(
      window,
      `moved the mouse to ${what}`,
      Desktop.ways({ tool: "move_pointer", args }, true),
      { element, point },
    );
  }

  async menu(query: string, path: string[]): Promise<Result> {
    this.guard();
    const window = await this.windowOrIcon(query);
    const { pid, window_id } = window;
    const done = `chose ${path.join(" > ")}`;
    try {
      return await this.act(window, done, [
        { tool: "invoke_menu", args: { pid, window_id, path } },
      ]);
    } catch (error) {
      // Newer programs draw their menus themselves. Then an agent has to go through them as a person does.
      if (!(error instanceof CommandError) || !/segment \d+ was not found/.test(error.message))
        throw error;
    }
    let result: Result | undefined;
    for (const [index, name] of path.entries()) {
      const next = path[index + 1];
      // The menu can be open already, and a second click closes it. The driver leaves it so when it did not find the item.
      if (next !== undefined && "reference" in (await this.menuItem(window, next, 1))) continue;
      const item = await this.menuItem(window, name);
      if ("names" in item) {
        if (index) await this.press({ window: window.name }, "Escape").catch(() => undefined);
        throw new CommandError(
          `There is no ${quote(name)} in ${index ? quote(path[index - 1]!) : `the menu of ${label(window)}`}. There is: ${item.names.join(", ") || "nothing"}`,
        );
      }
      result = await this.click(item);
    }
    return { ...result!, text: result!.text.replace(/^clicked menuitem "[^"]*"/, done) };
  }

  private async menuItem(
    window: Window,
    name: string,
    attempts = 8,
  ): Promise<{ reference: string } | { names: string[] }> {
    for (let attempt = 1; ; attempt++) {
      const { elements } = await this.elements(window, { max_elements: 1500 });
      const references = this.remember(window, elements);
      const items = elements.filter((element) => /^menuitem|menubutton$/.test(roleOf(element)));
      const item = items.findLast((element) => menuName(nameOf(element)) === menuName(name));
      if (item) return { reference: references.get(item.element_index)! };
      if (attempt === attempts) return { names: items.map(nameOf).filter(Boolean) };
      await delay(150);
    }
  }

  /** Moves, sizes, shows or closes a window. */
  async manage(query: string, operation: string, bounds: Data = {}): Promise<Result> {
    this.guard();
    const window = await this.windowOrIcon(query);
    const { pid, window_id } = window;
    await this.claim(window);
    const names: Record<string, string> = {
      focus: "brought to the front",
      restore: "restored",
      minimize: "minimized",
      maximize: "maximized",
      resize: "resized",
      move: "moved",
      close: "closed",
    };
    const done = names[operation]!;
    if (operation === "close") return this.close(window);
    const change = async (what: string, to: Data = {}) => {
      const reply =
        what === "restore" && window.minimized
          ? await this.driver.call("restore_window", {
              pid,
              window_id,
              state_id: (await this.read("get_window_status", { pid, window_id })).state_id,
            })
          : await this.driver.call("manage_window", {
              pid,
              window_id,
              state_id: (await this.read("get_window_control_state", { pid, window_id })).state_id,
              operation: what,
              ...to,
              ...(Object.keys(to).length ? { unit: "windows_desktop_pixels" } : {}),
            });
      if (codeOf(reply) === "human_stop") this.stop();
      return reply;
    };
    if (operation === "restore" && !window.minimized) {
      const text = (await this.unmaximize(window)) ? "restored" : "nothing to restore:";
      return { text: `${text} ${label(window)}`, data: { window } };
    }
    let reply = await change(
      operation === "focus" && window.minimized ? "restore" : operation,
      bounds,
    );
    // A maximized window has no place and size of its own.
    if (codeOf(reply) === "window_not_normal" && (await this.unmaximize(window)))
      reply = await change(operation, bounds);
    await this.refresh();
    const now = this.windows.get(window.name);
    // Windows rounds the invisible edges of a window, so it can stand a few pixels beside the wanted place.
    const there =
      !!now &&
      Object.keys(bounds).length > 0 &&
      Object.entries(bounds).every(
        ([side, wanted]) =>
          Math.abs(now.bounds[side as keyof Window["bounds"]] - Number(wanted)) <= 12,
      );
    if (reply.error && !there)
      throw new CommandError(
        `${label(window)} was not ${done}: ${reasonOf(reply)}`,
        undefined,
        codeOf(reply),
      );
    return { text: `${done} ${label(window)}`, data: { window: now ?? window } };
  }

  private async unmaximize(window: Window): Promise<boolean> {
    const { pid, window_id } = window;
    const maximized = async () => {
      const data = await this.read("get_window_control_state", { pid, window_id });
      return (data.state as Data | undefined)?.maximized === true;
    };
    if (!(await maximized())) return false;
    const quiet = await this.titleButton(window, -2);
    const args = { pid, window_id, keys: ["win", "down"] };
    await deliver(this.driver, Desktop.ways({ quiet, tool: "hotkey", args }, false));
    for (let waited = 0; waited < 1000; waited += 100) {
      await delay(100);
      if (!(await maximized())) return true;
    }
    return false;
  }

  /** A button of the title bar, counted from the end: the last one closes, the one before it restores. Names have a language. */
  private async titleButton(window: Window, place: -1 | -2): Promise<Way[]> {
    const { pid, window_id } = window;
    const session = "wait";
    const { elements } = await this.elements(window, { max_elements: 1500, session });
    const bars = new Set(
      elements
        .filter((element) => roleOf(element) === "titlebar")
        .map((element) => element.element_index),
    );
    const button = elements
      .filter((element) => bars.has(element.parent_index ?? -1) && roleOf(element) === "button")
      .at(place);
    if (!button) return [];
    const args = { pid, window_id, element_token: button.element_token, session };
    return Desktop.pressing(args);
  }

  private async close(window: Window): Promise<Result> {
    const { pid, window_id } = window;
    const before = new Set(this.windows.keys());
    const args = { pid, window_id, keys: ["alt", "f4"] };
    const button = await this.titleButton(window, -1);
    // Some programs take keys only from the real keyboard.
    for (const real of button.length ? [false] : [false, true]) {
      const ways = Desktop.ways({ quiet: button, tool: "hotkey", args }, real);
      await deliver(this.driver, ways).catch((error: unknown) => {
        if (error instanceof CommandError && error.code === "human_stop") this.stop();
        if (real) throw error;
      });
      for (let waited = 0; waited < 1500; waited += 150) {
        await delay(150);
        const windows = await this.refresh();
        if (!this.windows.has(window.name))
          return { text: `closed ${label(window)}`, data: { closed: true } };
        const opened = windows.filter((item) => !before.has(item.name) && item.pid === pid);
        if (opened.length)
          return {
            text: `${label(window)} asks something first.\n${opened.map((item) => `Opened ${label(item)}`).join("\n")}`,
            data: { closed: false, opened },
          };
      }
    }
    return {
      text: `${label(window)} is still open. It possibly asks something: desktop-axi snapshot ${window.name}`,
      data: { closed: false },
    };
  }

  /** Waits for a text, for the end of a text, or for a window. */
  async wait(
    query: string,
    condition: { text?: string; gone?: string; closed?: boolean },
    timeout: number,
  ): Promise<Result> {
    const started = Date.now();
    const seconds = () => `${((Date.now() - started) / 1000).toFixed(1)} s`;
    let last = "";
    let seen: number | undefined;
    for (;;) {
      const window = await this.window(query).catch((error: unknown) => {
        if (error instanceof CommandError && error.code === "no_window") return undefined;
        throw error;
      });
      if (condition.closed && !window)
        return { text: `${query} is closed, after ${seconds()}`, data: { met: true } };
      if (window && !condition.closed) {
        const wanted = condition.text ?? condition.gone;
        if (wanted === undefined)
          return {
            text: `${label(window)} is open, after ${seconds()}`,
            data: { met: true, window },
          };
        const found = await this.contains(window, wanted);
        seen ??= Date.now();
        // Without its page, a program made of a web page has no text at all.
        const early =
          found === false &&
          condition.gone !== undefined &&
          Date.now() - seen < PAGE_WAIT_MS &&
          isPageMissing((await this.elements(window, { session: "wait" })).elements);
        if (found === (condition.text !== undefined) && !early)
          return {
            text: `${quote(wanted)} is ${condition.text === undefined ? "gone from" : "in"} ${label(window)}, after ${seconds()}`,
            data: { met: true, window: window.name },
          };
        last =
          found === undefined
            ? ` ${label(window)} is open, but the program does not answer, so it is not known if ${quote(wanted)} is there.`
            : ` ${label(window)} is open.`;
      }
      if (Date.now() - started >= timeout)
        throw new CommandError(
          `This did not happen in ${timeout / 1000} s.${last}`,
          undefined,
          "timeout",
        );
      await delay(250);
    }
  }

  /**
   * If a window has a text, or nothing if the program did not answer in time.
   * A separate session of the driver, so the references of the last snapshot stay good.
   */
  private async contains(window: Window, text: string): Promise<boolean | undefined> {
    if (window.title.toLowerCase().includes(text.toLowerCase())) return true;
    const { elements, data } = await this.elements(window, {
      query: text,
      max_elements: 50,
      session: "wait",
    });
    const wanted = text.toLowerCase();
    const found = elements.some((element) =>
      [element.name, element.label, element.value].some((part) =>
        part?.toLowerCase().includes(wanted),
      ),
    );
    // A search counts only matches, so without one only the time can cut it off.
    return found || (data.truncated === true ? undefined : false);
  }

  async end(): Promise<void> {
    await this.activity.end();
    await this.driver.close();
  }
}
