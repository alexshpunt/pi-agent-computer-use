import assert from "node:assert/strict";
import { test } from "node:test";
import { Desktop, type Memory } from "../src/desktop.ts";
import { CommandError } from "../src/errors.ts";
import { stepsOf, strokesOf } from "../src/timeline.ts";
import { FakeDriver, refused, type FakeWindow } from "./fake-driver.ts";

const memory = (): Memory => ({ windows: 0, references: 0, names: {}, stopped: false });
const desktopOf = (driver: FakeDriver, own = memory()) => new Desktop(driver, own, "Agent a");
const fails = (code: string) => (error: unknown) =>
  error instanceof CommandError && error.code === code;

const form = (): FakeWindow => ({
  pid: 10,
  window_id: 100,
  title: "Order",
  app_name: "shop.exe",
  elements: [
    { role: "Window", name: "Order" },
    { role: "Edit", name: "Name", value: "", parent_index: 0, automation_id: "name" },
    { role: "Button", name: "Save", parent_index: 0 },
    { role: "Button", name: "Row", parent_index: 0 },
    { role: "Button", name: "Row", parent_index: 0 },
    { role: "List", name: "Colors", parent_index: 0 },
    { role: "ListItem", name: "Red", parent_index: 5 },
    { role: "ListItem", name: "Blue", parent_index: 5 },
  ],
});

/** The reference that a snapshot gives to an element. */
async function referenceTo(desktop: Desktop, name: string, window = "shop"): Promise<string> {
  const { data } = await desktop.snapshot(window);
  const elements = data.elements as { ref: string; name: string }[];
  return elements.find((element) => element.name === name)!.ref;
}

test("a window is found by its short name, its program and a part of its title", async () => {
  const other = { pid: 11, window_id: 110, title: "Order history", app_name: "browser.exe" };
  const desktop = desktopOf(new FakeDriver(form(), other));
  await desktop.list();
  for (const query of ["w1", "shop", "shop.exe", "order", "ORDER"])
    assert.equal((await desktop.window(query)).window_id, 100, query);
  assert.equal((await desktop.window("history")).window_id, 110);
  await assert.rejects(desktop.window("ord"), fails("ambiguous_window"));
  await assert.rejects(desktop.window("editor"), fails("no_window"));
});

test("a short name stays with its window and never goes to a different one", async () => {
  const driver = new FakeDriver(form());
  const own = memory();
  await desktopOf(driver, own).list();
  driver.windows = [{ ...form(), pid: 12, window_id: 120 }, form()];
  const desktop = desktopOf(driver, own);
  assert.equal((await desktop.window("w1")).window_id, 100);
  assert.equal((await desktop.window("w2")).window_id, 120);
  driver.windows = [];
  await assert.rejects(desktop.window("w1"), fails("no_window"));
});

test("a click goes first to the element itself, without the pointer of the person", async () => {
  const driver = new FakeDriver(form());
  const desktop = desktopOf(driver);
  const { data } = await desktop.click({ reference: await referenceTo(desktop, "Save") });
  assert.deepEqual(driver.tools, ["click"]);
  assert.equal(driver.sent.at(-1)!.args.uia_only, true);
  assert.equal(data.real, false);
});

test("the next way follows only after an answer that nothing was sent", async () => {
  const driver = new FakeDriver(form());
  const desktop = desktopOf(driver);
  driver.on.click = ({ delivery_mode }) =>
    delivery_mode === "background" ? refused("background_unavailable") : undefined;
  const { data } = await desktop.click({ reference: await referenceTo(desktop, "Save") });
  assert.equal(driver.tools.length, 3);
  assert.equal(data.real, true);
});

test("a click with an unknown result is not repeated", async () => {
  const driver = new FakeDriver(form());
  const desktop = desktopOf(driver);
  driver.on.click = () => ({ error: true, text: "lost", data: { status: "unknown" } });
  const { data } = await desktop.click({ reference: await referenceTo(desktop, "Save") });
  assert.deepEqual(driver.tools, ["click"]);
  assert.equal(data.confirmed, false);
});

test("a button that keeps its program busy with a dialog is not clicked again", async () => {
  const driver = new FakeDriver(form());
  const desktop = desktopOf(driver);
  driver.on.click = () => {
    driver.windows.push({ pid: 10, window_id: 101, title: "Sure?", app_name: "shop.exe" });
    return refused("no_answer");
  };
  const { data } = await desktop.click({ reference: await referenceTo(desktop, "Save") });
  assert.deepEqual(driver.tools, ["click"]);
  assert.equal((data.changes as string[]).length, 1);
});

test("a reference stays the same while its element is there, also after a new driver", async () => {
  const driver = new FakeDriver(form());
  const desktop = desktopOf(driver);
  const save = await referenceTo(desktop, "Save");
  driver.windows[0]!.elements!.splice(1, 0, { role: "Text", name: "New", parent_index: 0 });
  assert.equal(await referenceTo(desktop, "Save"), save);
  driver.restart();
  let clicked: string | undefined;
  driver.on.click = (args) => void (clicked = driver.element(args)?.name);
  await desktop.click({ reference: save });
  assert.equal(clicked, "Save");
});

test("a reference never moves to a different element", async () => {
  const driver = new FakeDriver(form());
  const desktop = desktopOf(driver);
  const save = await referenceTo(desktop, "Save");
  const row = await referenceTo(desktop, "Row");
  driver.windows[0]!.elements![2]!.name = "Delete";
  assert.notEqual(await referenceTo(desktop, "Delete"), save);
  await assert.rejects(desktop.click({ reference: save }), fails("stale_reference"));
  // Two elements look the same, so after a new read nobody can tell which of them it was.
  await assert.rejects(desktop.click({ reference: row }), fails("stale_reference"));
  assert.deepEqual(driver.tools, []);
});

test("fill ends when the field has the text, and tells when it does not take it", async () => {
  const driver = new FakeDriver(form());
  const desktop = desktopOf(driver);
  const name = await referenceTo(desktop, "Name");
  driver.on.set_value = ({ value }) =>
    void (driver.windows[0]!.elements![1]!.value = String(value));
  await desktop.fill(name, "Ada");
  assert.deepEqual(driver.tools, ["set_value"]);
  // The driver says yes, and the program keeps its text.
  driver.on.set_value = () => undefined;
  await assert.rejects(desktop.fill(name, "Bob"), fails("not_filled"));
});

test("fill types into a field of a Windows dialog, which ignores a value", async () => {
  const driver = new FakeDriver(form());
  const desktop = desktopOf(driver);
  const field = driver.windows[0]!.elements![1]!;
  Object.assign(field, { class_name: "Edit", value: "Untitled" });
  driver.on.set_value = ({ value }) => void (field.value = String(value));
  driver.on.type_text = ({ text }) => void (field.value += String(text));
  const { text } = await desktop.fill(await referenceTo(desktop, "Name"), "house.png");
  assert.equal(field.value, "house.png");
  assert.ok(driver.tools.includes("type_text"));
  assert.match(text, /^filled/);
});

test("select takes the option of a combo box, and the item of any other list", async () => {
  const driver = new FakeDriver(form());
  const desktop = desktopOf(driver);
  const list = await referenceTo(desktop, "Colors");
  let clicked: string | undefined;
  driver.on.click = (args) => void (clicked = driver.element(args)?.name);
  await desktop.select(list, "Blue");
  assert.equal(clicked, "Blue");
  await assert.rejects(desktop.select(list, "Green"), /Red, Blue/);
  driver.windows[0]!.elements![5]!.role = "ComboBox";
  await desktop.select(await referenceTo(desktop, "Colors"), "Blue");
  assert.equal(driver.tools.at(-1), "set_value");
});

test("check sends nothing if the box has the state already", async () => {
  // The newer driver says true for "on".
  for (const checked of ["on", true]) {
    const driver = new FakeDriver(form());
    driver.windows[0]!.elements!.push({ role: "CheckBox", name: "Gift", checked });
    const desktop = desktopOf(driver);
    const box = await referenceTo(desktop, "Gift");
    await desktop.check(box, true);
    assert.deepEqual(driver.tools, []);
    await desktop.check(box, false);
    assert.deepEqual(driver.tools, ["click"]);
  }
});

test("a point needs a screenshot of the window in its present size", async () => {
  const driver = new FakeDriver(form());
  const desktop = desktopOf(driver);
  const click = (x: number) => desktop.click({ window: "shop", point: { x, y: 20 } });
  await assert.rejects(click(10), fails("no_screenshot"));
  const get = driver.on.get_window_state;
  driver.on.get_window_state = ({ include_accessibility_tree }) =>
    include_accessibility_tree === false
      ? {
          image: Buffer.from("png"),
          data: { capture_id: "fresh", screenshot_width: 800, screenshot_height: 600 },
        }
      : get?.({});
  await desktop.screenshot("shop");
  await click(10);
  // A look at a part does not change what a point means.
  const { data } = await desktop.screenshot("shop", { region: "700,500,400,50" });
  assert.deepEqual(data.crop, { x: 700, y: 500, width: 100, height: 50 });
  await click(799);
  await assert.rejects(click(900), fails("bad_point"));
  driver.windows[0]!.bounds = { x: 100, y: 100, width: 500, height: 600 };
  await assert.rejects(click(10), fails("old_screenshot"));
});

test("keys go to a store app in the front, because it ignores them in the background", async () => {
  const calculator = {
    pid: 13,
    window_id: 130,
    title: "Calc",
    app_name: "ApplicationFrameHost.exe",
  };
  const desktop = desktopOf(new FakeDriver(form(), calculator));
  assert.equal((await desktop.press({ window: "Calc" }, "Enter")).data.real, true);
  assert.equal((await desktop.press({ window: "shop" }, "Enter")).data.real, false);
});

test("menu does not click a menu that is open already", async () => {
  const driver = new FakeDriver(form());
  driver.windows[0]!.elements!.push(
    { role: "MenuItem", name: "File" },
    { role: "MenuItem", name: "Save as", parent_index: 8 },
  );
  const desktop = desktopOf(driver);
  driver.on.invoke_menu = () =>
    refused("invalid_arguments", { message: "segment 2 was not found" });
  const clicked: (string | undefined)[] = [];
  driver.on.click = (args) => void clicked.push(driver.element(args)?.name);
  await desktop.menu("shop", ["File", "Save as"]);
  assert.deepEqual(clicked, ["Save as"]);
});

test("a window of another agent gets no input", async () => {
  const driver = new FakeDriver(form());
  const desktop = desktopOf(driver);
  driver.on.claim_window = () => refused("window_claimed", { holder: "Agent b" });
  await assert.rejects(desktop.press({ window: "shop" }, "Enter"), fails("window_claimed"));
  assert.deepEqual(driver.tools, []);
});

test("people and other agents see the new title of a chat at once", async () => {
  const driver = new FakeDriver(form());
  const desktop = desktopOf(driver);
  const names: unknown[] = [];
  driver.on.agent_desktop_activity = ({ operation, label, name }) => {
    if (operation === "configure") names.push(label);
    if (operation === "status_update") names.push(name);
  };
  await desktop.rename("Fix the login · t1");
  await desktop.press({ window: "shop" }, "Enter");
  assert.equal(
    driver.sent.find(({ tool }) => tool === "claim_window")?.args.holder,
    "Fix the login · t1",
  );
  await desktop.rename("Fix the login · t1");
  assert.deepEqual(names.splice(0), ["Fix the login · t1", "Fix the login · t1"]);
  await desktop.rename("Test the login · t1");
  assert.deepEqual(names, ["Test the login · t1", "Test the login · t1"]);
});

test("a window is free again after a time without an action", async () => {
  const driver = new FakeDriver(form());
  const desktop = desktopOf(driver);
  await desktop.press({ window: "shop" }, "Enter");
  await desktop.releaseIdle();
  assert.deepEqual(driver.tools, ["press_key"]);
  await desktop.releaseIdle(Date.now() + 60 * 60_000);
  assert.equal(driver.tools.at(-1), "release_window");
});

test("after Escape nothing is sent until the person agrees", async () => {
  const driver = new FakeDriver(form());
  const own = memory();
  const desktop = desktopOf(driver, own);
  driver.on.press_key = () => refused("human_stop");
  const press = (on = desktop) => on.press({ window: "shop" }, "Enter");
  await assert.rejects(press(), fails("human_stop"));
  delete driver.on.press_key;
  driver.sent.length = 0;
  await assert.rejects(press(), fails("human_stop"));
  // A new background process remembers it too.
  await assert.rejects(press(desktopOf(driver, own)), fails("human_stop"));
  assert.deepEqual(driver.tools, []);
  await desktop.resume();
  assert.equal(driver.closed, 1);
  await press();
  assert.deepEqual(driver.tools, ["press_key"]);
});

test("close tells about a dialog and does not ask twice", async () => {
  const driver = new FakeDriver(form());
  const window = driver.windows[0]!;
  window.elements!.push(
    { role: "TitleBar", parent_index: 0 },
    { role: "Button", name: "Minimieren", parent_index: 8 },
    { role: "Button", name: "Maximieren", parent_index: 8 },
    { role: "Button", name: "Schließen", parent_index: 8 },
  );
  const desktop = desktopOf(driver);
  const names: (string | undefined)[] = [];
  driver.on.click = (args) => {
    names.push(driver.element(args)?.name);
    driver.windows.push({ pid: 10, window_id: 101, title: "Save?", app_name: "shop.exe" });
  };
  assert.equal((await desktop.manage("Order", "close")).data.closed, false);
  assert.deepEqual(names, ["Schließen"]);
  driver.windows.pop();
  driver.on.click = () => void (driver.windows = []);
  assert.equal((await desktop.manage("Order", "close")).data.closed, true);
});

test("a program made of a web page is read again until its page is there", async () => {
  const driver = new FakeDriver(form());
  const page = [{ role: "Pane", class_name: "Chrome_WidgetWin_1" }];
  let reads = 0;
  driver.windows[0]!.elements = page;
  driver.on.get_window_state = () => {
    if (++reads === 2)
      driver.windows[0]!.elements = [
        ...page,
        { role: "Document", name: "Editor", parent_index: 0 },
      ];
  };
  assert.ok(await referenceTo(desktopOf(driver), "Editor"));
});

const busy = { data: { elements: [], truncated: true } };

test("a text is not gone while the program does not answer", async () => {
  const driver = new FakeDriver(form());
  driver.on.get_window_state = () => busy;
  await assert.rejects(desktopOf(driver).wait("shop", { gone: "Saving" }, 600), fails("timeout"));
});

test("wait goes on when the program answers again", async () => {
  const driver = new FakeDriver(form());
  const window = driver.windows[0]!;
  window.elements!.push({ role: "Text", name: "Saving", parent_index: 0 });
  let reads = 0;
  driver.on.get_window_state = () => {
    reads++;
    if (reads < 3) return busy;
    if (reads === 4) window.elements!.pop();
    return undefined;
  };
  const { data } = await desktopOf(driver).wait("shop", { gone: "Saving" }, 5000);
  assert.equal(data.met, true);
  assert.ok(reads >= 4);
});

test("a text of a web page is not gone before the page is there", async () => {
  const driver = new FakeDriver(form());
  const page = [{ role: "Pane", class_name: "Chrome_WidgetWin_1" }];
  driver.windows[0]!.elements = page;
  const desktop = desktopOf(driver);
  await assert.rejects(desktop.wait("shop", { gone: "Saving" }, 600), fails("timeout"));
  driver.windows[0]!.elements = [...page, { role: "Document", name: "Editor", parent_index: 0 }];
  assert.equal((await desktop.wait("shop", { gone: "Saving" }, 600)).data.met, true);
});

const icon = (name: string, more: object = {}) => ({
  role: "Button",
  name,
  automation_id: "NotifyItemIcon",
  class_name: "SystemTray.NormalButton",
  ...more,
});
const arrow = icon("Show hidden icons", { automation_id: "SystemTrayIcon" });
const taskbar = (...elements: object[]): FakeWindow => ({
  pid: 1,
  window_id: 10,
  title: "Taskbar",
  app_name: "explorer.exe",
  kind: "taskbar",
  elements: [
    { role: "Button", name: "Start", automation_id: "StartButton" },
    ...elements,
    icon("Input\nEnglish", { automation_id: "SystemTrayIcon" }),
    icon("Show Desktop", {
      automation_id: "SystemTrayIcon",
      class_name: "SystemTray.ShowDesktopButton",
    }),
  ],
});
const hiddenIcons = (...elements: object[]): FakeWindow => ({
  ...taskbar(),
  window_id: 11,
  title: "Hidden tray icons",
  kind: "hidden_tray_icons",
  elements,
});
/** Each press goes to the name of the icon. The arrow opens and closes the list of the hidden icons. */
function pressesOf(driver: FakeDriver, hidden?: FakeWindow): string[] {
  const presses: string[] = [];
  driver.on.click = (args) => {
    const name = driver.element(args)!.name!;
    presses.push(args.button === "right" ? `right ${name}` : name);
    if (name !== arrow.name || !hidden) return;
    const open = driver.windows.includes(hidden);
    driver.windows = open
      ? driver.windows.filter((window) => window !== hidden)
      : [...driver.windows, hidden];
  };
  return presses;
}

test("the list of windows names the icons at the clock, and the taskbar is no window", async () => {
  const desktop = desktopOf(new FakeDriver(form(), taskbar(icon("Chat\n3 new messages"))));
  const { data } = await desktop.list();
  assert.deepEqual(data.tray, ["Chat", "Input"]);
  assert.equal((data.windows as unknown[]).length, 1);
});

test("a search without a window names the icon and does not press it", async () => {
  const driver = new FakeDriver(form(), taskbar(icon("Chat Desktop")));
  await assert.rejects(
    desktopOf(driver).snapshot("chat"),
    (error: CommandError) =>
      error.code === "no_window" &&
      error.message.includes("Chat Desktop") &&
      error.help!.includes("tray chat"),
  );
  assert.deepEqual(driver.sent, []);
});

test("a press of an icon tells which window opened and gives the taskbar back", async () => {
  const driver = new FakeDriver(taskbar(icon("Chat")));
  driver.on.click = () => {
    driver.windows.push({ pid: 5, window_id: 50, title: "Chat", app_name: "chat.exe" });
  };
  const { data } = await desktopOf(driver).pressIcon("chat", false);
  assert.equal((data.changes as string[]).length, 1);
  // The driver refuses a release with any other argument.
  assert.deepEqual(driver.sent.at(-1), { tool: "release_window", args: { window_id: 10 } });
});

test("a hidden icon is pressed in the list of the hidden icons, which closes after it", async () => {
  const driver = new FakeDriver(taskbar(arrow, icon("Mail")));
  const presses = pressesOf(driver, hiddenIcons(icon("Chat")));
  await desktopOf(driver).pressIcon("chat", true);
  assert.deepEqual(presses, [arrow.name, "right Chat", arrow.name]);
});

test("the list of the hidden icons closes again when no icon or several icons match", async () => {
  const driver = new FakeDriver(taskbar(arrow, icon("Mail")));
  const presses = pressesOf(driver, hiddenIcons(icon("Chat one"), icon("Chat two")));
  const desktop = desktopOf(driver);
  await assert.rejects(desktop.pressIcon("game", false), fails("no_icon"));
  await assert.rejects(desktop.pressIcon("chat", false), fails("ambiguous_icon"));
  assert.deepEqual(presses, [arrow.name, arrow.name, arrow.name, arrow.name]);
});

test("nothing is pressed when no icon matches and none is hidden", async () => {
  const driver = new FakeDriver(taskbar(icon("Mail")));
  await assert.rejects(desktopOf(driver).pressIcon("chat", false), fails("no_icon"));
  await assert.rejects(desktopOf(driver).pressIcon("show desktop", false), fails("no_icon"));
  assert.deepEqual(driver.sent, []);
});

test("Escape of the person stops a press of an icon", async () => {
  const driver = new FakeDriver(taskbar(icon("Chat")));
  driver.on.click = () => refused("human_stop");
  const desktop = desktopOf(driver);
  await assert.rejects(desktop.pressIcon("chat", false), fails("human_stop"));
  await assert.rejects(desktop.pressIcon("chat", false), fails("human_stop"));
});

test("timed input goes to the driver in one call, and its points need a screenshot", async () => {
  const driver = new FakeDriver(form());
  const desktop = desktopOf(driver);
  const stroke = strokesOf(["10,10,0.1", "90,90,1"]);
  await assert.rejects(desktop.pen("shop", stroke), fails("no_screenshot"));
  assert.deepEqual(driver.tools, []);
  const { data } = await desktop.play("shop", stepsOf(["hold:w", "wait:500"]));
  assert.deepEqual(driver.tools, ["input_timeline"]);
  const { args } = driver.sent.at(-1)!;
  assert.equal(args.delivery_mode, "foreground");
  // The driver refuses a timeline with a name of a picture.
  assert.equal("capture_id" in args, false);
  assert.equal(data.real, true);
});

test("a covered point is told as such by the released and by the newer driver", async () => {
  for (const code of ["pointer_target_occluded", "target_occluded"]) {
    const driver = new FakeDriver(form());
    const desktop = desktopOf(driver);
    const reference = await referenceTo(desktop, "Save");
    driver.on.click = () => refused(code, { detail: "Paint covers it." });
    await assert.rejects(desktop.click({ reference }, { real: true }), /Another window covers/);
  }
});

test("a click that another window covers in the background is made in front", async () => {
  const driver = new FakeDriver(form());
  const desktop = desktopOf(driver);
  const reference = await referenceTo(desktop, "Save");
  driver.on.click = ({ delivery_mode }) =>
    delivery_mode === "foreground" ? { data: {} } : refused("target_occluded");
  const { data } = await desktop.click({ reference });
  assert.equal(data.real, true);
});

test("a chord names its held keys, and a scroll at a point its direction", async () => {
  const driver = new FakeDriver(form());
  const desktop = desktopOf(driver);
  await desktop.press({ window: "Order" }, "Control+Shift+s");
  driver.on.get_window_state = () => ({
    image: Buffer.from("png"),
    data: { capture_id: "fresh", screenshot_width: 800, screenshot_height: 600 },
  });
  await desktop.screenshot("Order");
  await desktop.scroll({ window: "Order", point: { x: 5, y: 6 } }, "left", 2);
  const [press, scroll] = driver.sent.filter(({ tool }) => tool !== "claim_window");
  assert.deepEqual([press!.tool, press!.args.key], ["press_key", "s"]);
  assert.deepEqual(press!.args.modifiers, ["ctrl", "shift"]);
  const { x, y, direction, amount } = scroll!.args;
  assert.deepEqual({ x, y, direction, amount }, { x: 5, y: 6, direction: "left", amount: 2 });
});

test("a maximized window is restored before it gets a place", async () => {
  const driver = new FakeDriver(form());
  const desktop = desktopOf(driver);
  const window = driver.windows[0]!;
  let maximized = true;
  driver.on.set_window_frame = (args) => {
    if (maximized) return refused("operation_failed", { detail: "the window is maximized" });
    const { x, y, width, height } = args as Record<"x" | "y" | "width" | "height", number>;
    window.bounds = { x, y, width, height };
    return { data: { effect: "confirmed" } };
  };
  driver.on.set_window_state = () => {
    const before = maximized ? "maximized" : "normal";
    maximized = false;
    window.bounds = { x: 10, y: 10, width: 500, height: 400 };
    return { data: { before, after: "normal" } };
  };
  await desktop.manage("Order", "move", { x: 70, y: 80 });
  assert.deepEqual(window.bounds, { x: 70, y: 80, width: 500, height: 400 });
  assert.match((await desktop.manage("Order", "restore")).text, /^nothing to restore/);
});
