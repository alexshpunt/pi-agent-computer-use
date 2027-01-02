<p align="center">
  <img src="assets/banner.png" alt="Agent Computer Use" width="100%">
</p>

<h1 align="center">Agent Computer Use</h1>

<p align="center">Lets your coding agent use Windows programs and web pages: it reads the window, clicks, types and checks what happened.</p>

<div align="center">

[![npm version](https://img.shields.io/npm/v/pi-agent-computer-use)](https://www.npmjs.com/package/pi-agent-computer-use)
[![npm downloads](https://img.shields.io/npm/dm/pi-agent-computer-use)](https://www.npmjs.com/package/pi-agent-computer-use)
[![CI status](https://github.com/alexshpunt/agent-computer-use/actions/workflows/ci.yml/badge.svg?branch=develop)](https://github.com/alexshpunt/agent-computer-use/actions/workflows/ci.yml)
[![MIT license](https://img.shields.io/npm/l/pi-agent-computer-use)](./LICENSE)

</div>

Ask your agent to do something on your computer, for example "rename these layers in the open editor", "fill in this form" or "check what the settings window says".

## What it does

The agent gets two programs in its shell:

| Command | Controls | Project |
| --- | --- | --- |
| `desktop-axi` | The windows of Windows programs | [desktop-axi](packages/desktop-axi) in this repository, with a [fork of Cua Driver](https://github.com/alexshpunt/cua) |
| `agent-browser` | Web pages, in a browser of its own or in the one that you have open | [agent-browser](https://github.com/vercel-labs/agent-browser) from Vercel |

The agent runs them as ordinary commands. It reads a window or a page as text with short references, acts on a reference, and looks again:

```console
$ desktop-axi open notepad
opened w1 "Untitled - Notepad"
$ desktop-axi snapshot w1 --interactive
w1 "Untitled - Notepad" Notepad
- document "Text editor" [ref=e2]
...
$ desktop-axi fill @e2 "Hello"
filled document "Text editor" in w1 "Untitled - Notepad"
```

The package `pi-agent-computer-use` adds both programs to the [Pi coding agent](https://pi.dev/) and tells the agent about them. There are no tools to load and no settings. The commands work in the Bash tool of Pi, in PowerShell and in the shell of [Agent IDE](https://github.com/alexshpunt/agent-ide). `desktop-axi --help` and `agent-browser --help` show all that they can do.

Each Pi session has its own browser. It closes after 30 minutes without a command. Set `AGENT_BROWSER_IDLE_TIMEOUT_MS` before you start Pi for a different time.

## Other agents

The two programs do not need Pi. Each agent that can run a shell command can use them, such as Claude Code, Codex or OpenCode:

- [Circus](https://github.com/alexshpunt/circus-app), a desktop window for coding agents, brings both programs to all of them, as `circus desktop` and `circus browser`.
- Without Circus, install [desktop-axi](packages/desktop-axi#install) and [agent-browser](https://github.com/vercel-labs/agent-browser), and tell the agent to read `desktop-axi --help` and `agent-browser --help`.

The connections of `agent-browser` from WSL and to another computer in the next part are a part of the Pi package and of Circus.

## Your own browser

The agent can also work in the Chrome or Edge that you have open, with your logins. Turn this on one time:

1. Open `chrome://inspect/#remote-debugging` in Chrome, or `edge://inspect/#remote-debugging` in Edge.
2. Select "Allow remote debugging for this browser instance". The browser remembers it.

Then ask the agent to use your browser. It runs `agent-browser --auto-connect`, or `agent-browser --auto-connect edge`. The browser asks you "Allow remote debugging?" for each new connection, and the agent gets access only after you press **Allow**. When the agent disconnects, your browser stays open.

- This works on Windows and from WSL. On Linux and macOS it works with Chrome, but not with Edge.
- With your permission the agent can use all tabs and all sites where you are logged in.
- To save a file, the agent clicks the link, and the file goes to your download folder. The command `agent-browser download` works only in the browser of the agent.

### Programs made of web pages

Electron and WebView2 programs, such as Visual Studio Code, show web pages in their windows. `agent-browser` can work in these pages if the program starts with a debugging port:

```bash
desktop-axi open 'C:\Program Files\App\App.exe' -- --remote-debugging-port=9223
agent-browser --cdp 9223 snapshot
```

- A WebView2 program takes the port from the variable `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`, with the value `--remote-debugging-port=9223`. The agent sets it and starts the program from the shell. In WSL, it also adds the name of the variable to `WSLENV`.
- All programs on the computer can use an open debugging port, and they get what the program can do. Close the program when the work is done.

### Another computer

With `--machine HOST` the agent does the same on another computer with Windows. `HOST` is a name from your SSH configuration, and the SSH login can be in Windows or in its WSL:

```bash
agent-browser --machine office --auto-connect edge
agent-browser --machine office --cdp 9223 snapshot
```

The browser asks for the permission on the screen of that computer. Uploads work too: the file goes there first, and the copy is deleted at the end of the connection.

The agent can also open a separate Chrome there, without your logins:

```bash
desktop-axi --machine office open chrome -- --remote-debugging-port=9223 '--user-data-dir=C:\Users\me\agent-chrome'
agent-browser --machine office --cdp 9223 open example.com
```

## Install

You need [Pi](https://pi.dev/) and Node.js 22 or newer.

```bash
pi install npm:pi-agent-computer-use
```

- **Windows programs:** Windows 10 or 11 x64, with Pi on Windows itself or in WSL. The first command downloads the driver, about 160 MB, and checks its hash. On other systems, `desktop-axi --machine HOST` controls a Windows computer that you reach through SSH.
- **Web pages:** Windows, WSL, Linux or macOS. `agent-browser` uses the Chrome of your computer. If there is none, run `npx agent-browser install` one time.

## Your desktop and the agent

The agent has full access: it can use each window that you can use, and run each program. Install the package only if you want that.

- **Press Escape three times to stop the agent on the desktop.** It can send nothing more until you agree and it runs `desktop-axi resume`.
- The desktop shows the name of the session and a frame at the place where the agent acts.
- Actions work in the background if the program permits it, so your mouse and keyboard stay yours.
- A window belongs to the agent that acts in it first. Other agents get an error until it is free again.

## Update from 0.2

Version 1.0 replaces the tools of the package with the two commands. You do not have to change anything: a new session finds the commands. [The changelog](CHANGELOG.md) tells what is gone and what to use instead. If one of your skills or prompts names a `computer_*` tool, change it.

## Feedback

[Open an issue](https://github.com/alexshpunt/agent-computer-use/issues) or start a [discussion](https://github.com/alexshpunt/agent-computer-use/discussions). [Releases](docs/releases.md) describes how a version is published.

## License

[MIT](./LICENSE). The two programs and the driver have their own licenses.
