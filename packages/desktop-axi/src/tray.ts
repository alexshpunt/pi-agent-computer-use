import { CommandError } from "./errors.ts";
import type { Element } from "./snapshot.ts";

/** An icon in the notification area at the clock. A program can live only there, without a window. */
export interface TrayIcon {
  /** Without the state that many programs write below it. */
  name: string;
  element: Element;
}

export interface Tray {
  icons: TrayIcon[];
  /** Opens and closes the list of the hidden icons. It is there only while some are hidden. */
  arrow?: Element;
}

const PROGRAM_ICON = "NotifyItemIcon";
const SYSTEM_ICON = "SystemTrayIcon";
/** It would minimize all windows of the person. */
const SHOW_DESKTOP = "SystemTray.ShowDesktopButton";
const PLAIN_BUTTON = "SystemTray.NormalButton";

const linesOf = ({ name, label }: Element) => (name || label || "").trim().split(/\s*[\r\n]\s*/);

/** The icons of the taskbar, or of the open list of the hidden icons. */
export function trayOf(elements: Element[]): Tray {
  const all = elements.filter(({ automation_id }) =>
    [PROGRAM_ICON, SYSTEM_ICON].includes(automation_id ?? ""),
  );
  const first = all[0];
  // The names are in the language of Windows. The arrow comes first, and only the input language, which also has a plain
  // button, writes more than one line.
  const arrow =
    first?.automation_id === SYSTEM_ICON &&
    first.class_name === PLAIN_BUTTON &&
    linesOf(first).length === 1
      ? first
      : undefined;
  const icons = all
    .filter((element) => element !== arrow && element.class_name !== SHOW_DESKTOP)
    .map((element) => ({ name: linesOf(element)[0]!, element }))
    .filter(({ name }) => name);
  return { icons, ...(arrow ? { arrow } : {}) };
}

export const namesOf = (icons: TrayIcon[]): string =>
  icons.map(({ name }) => (name.length > 40 ? `${name.slice(0, 40)}…` : name)).join(", ");

/** The icon that a person means with a part of its name, or nothing. */
export function iconOf(icons: TrayIcon[], query: string): TrayIcon | undefined {
  const text = query.trim().toLowerCase();
  const exact = icons.filter(({ name }) => name.toLowerCase() === text);
  const found = exact.length
    ? exact
    : icons.filter(({ name }) => name.toLowerCase().includes(text));
  if (found.length > 1)
    throw new CommandError(
      `${found.length} icons match: ${namesOf(found)}.`,
      "Write more of the name.",
      "ambiguous_icon",
    );
  return found[0];
}
