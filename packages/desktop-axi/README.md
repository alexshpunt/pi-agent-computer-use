# desktop-axi

`desktop-axi` controls the windows of Windows programs from the command line. It is made for coding agents: an agent reads a window as text, and then clicks, types and looks again. For web pages, use [agent-browser](https://github.com/vercel-labs/agent-browser). [Agent Computer Use](../../README.md) puts both programs together for the Pi coding agent.

The project follows the [AXI](https://axi.md/) pattern, as [linear-axi](https://github.com/alexshpunt/linear-axi) and [websearch-axi](https://github.com/alexshpunt/websearch-axi).

```console
$ desktop-axi open notepad
opened w1 "Untitled - Notepad"
$ desktop-axi snapshot w1 --interactive
w1 "Untitled - Notepad" Notepad
- document "Text editor" [ref=e2]
- menuitem "File" [ref=e7]
...
$ desktop-axi fill @e2 "Hello"
filled document "Text editor" in w1 "Untitled - Notepad"
$ desktop-axi menu w1 "File > Save as"
chose File > Save as in w1 "Untitled - Notepad"
Opened w2 "Save as"
```

`desktop-axi --help` shows all commands on one page.

## Install

You need Node.js 22 or newer, and one of these:

- Windows 10 or 11, x64
- WSL on such a computer
- Any system that reaches such a computer with SSH

```sh
npm install -g @alexshpunt/desktop-axi
```

Run the same command to update. To install from a checkout, run `npm install` in the root of the repository and `npm link` in this folder.

The first command downloads the driver from its GitHub release and checks its hash. The driver is a [fork of Cua Driver](https://github.com/alexshpunt/cua).

## How it works

- **Windows** have short names, such as `w3`. A command also takes the name of the program or a part of the title. If two windows match, the command lists them and does nothing.
- **Elements** have references, such as `@e5`. A reference stays with its element. It never moves to a different one: if the element is gone, the command fails.
- **Points** are pixels of the last screenshot of the window. Use them for programs that do not name their elements, such as games.
- **Programs made of web pages**, such as Electron programs, can start with a debugging port: `desktop-axi open app.exe -- --remote-debugging-port=9223`. Then `agent-browser --cdp 9223` works in their pages. All programs on the computer can use this port until the program closes.
- **Icons at the clock** belong to programs that can run without a window, such as messengers. The list of windows names the visible ones. `tray NAME` presses an icon, and `tray NAME --right` opens its menu. If no visible icon matches, the command also looks at the hidden icons.
- **Actions** work in the background if the program permits it. Then they do not move the mouse and do not bring the window to the front. If the program refuses this way and nothing was sent, the real mouse and keyboard follow, and the answer tells so. An action with an unknown result is not repeated.
- **Drawing** works with `drag` for plain lines and with `pen` for lines with pressure, tilt and an eraser: `desktop-axi pen w3 150,300,0.1 600,300,1 1100,300,0.1`. The pressure shows only in programs and brushes that use it.
- **Timed input** is for games and other programs that need keys held or pressed at exact times: `desktop-axi play w3 hold:w wait:500 Space wait:500 release:w`. The driver sends all of it in one call and releases every key at the end, also after an error. At most 2 minutes and 5000 events fit into one command.
- `pen` and `play` always use the real pen, mouse and keyboard, so the window comes to the front.
- **Answers** also tell which windows opened or closed because of the action.

A small process in the background keeps the driver and the references of one agent. It ends after 30 minutes without a command.

## People and other agents

- The desktop shows what an agent does: its name, and a frame at the place where it acts.
- Three presses of Escape stop the agent. It can send nothing more until the person agrees and the agent runs `desktop-axi resume`.
- A window belongs to the agent that acts in it first. Another agent gets an error. The window is free again after 5 minutes without an action.

An agent is known by the session in its environment. `DESKTOP_AXI_SESSION` sets a different one.

People and other agents see the name of an agent, such as `Fix the login · t33n3`. The program that runs the agent sets it with `DESKTOP_AXI_TITLE` and `DESKTOP_AXI_NUMBER`. A long title is cut. Without a title, the name is `Agent` with the number or the session.

## Another computer

`--machine HOST` uses the desktop of another Windows computer. `HOST` is a name from your SSH configuration. The login can end in WSL or in Windows itself. The first command copies the driver there.

## Limits

- It controls only Windows desktops.
- Programs that run as administrator take no input from a driver without these rights.
- A film (`record`) and a part of a window (`--region`) need `ffmpeg` on the computer of the agent.
- `screenshot screen` and `record screen` show the main screen. An action still needs a window.

## Development

Run these commands in the root of the repository:

```sh
npm install
npm run check:desktop-axi
```

The tests use a desktop in memory. `test/live/window.ps1` opens a window with one control of each kind, for a check on a real desktop.

`DESKTOP_AXI_DRIVER` is the path of your own build of `cua-driver.exe`, for the desktop of this computer. The background process reads it when it starts. This command runs each command with the released driver and with your build, and prints a table. It needs WSL, and it uses the real mouse and keyboard:

```sh
node test/live/parity.ts released= new=/mnt/c/drivers/cua-driver.exe
```

A release has two packages: `desktop-axi.tgz`, and `circus-desktop.tgz` for Circus. The second one uses the names of the commands of Circus ([scripts/circus-names.ts](scripts/circus-names.ts)). [Releases](../../docs/releases.md#release-desktop-axi) describes how a version is published.

## License

MIT. The driver has its own licenses, which are in its release.
