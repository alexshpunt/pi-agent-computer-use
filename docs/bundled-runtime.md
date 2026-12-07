# Bundled CUA runtime

This source selects one native runtime for Windows x64: Cua Driver 0.73.1 from source `d1a27bff` of the [alexshpunt/cua](https://github.com/alexshpunt/cua) fork and the unchanged cua-spacesd 0.16.1. A package built from this source carries that runtime, and every runtime it prepares, local, remote, in an isolated session or in a sandbox, holds both. cua-spacesd streams windows and runs other background work beside the driver. [FORK.md](https://github.com/alexshpunt/cua/blob/pi-computer-use/FORK.md) lists the fork's changes. The `windows-desktop` profile needs no separate driver configuration:

```sh
pi install git:github.com/alexshpunt/pi-agent-computer-use
```

An extension update selects its matching runtime. Computer use prepares that runtime automatically, including on configured remote machines; it does not select a moving upstream version.

An update does not replace a running driver. Each Pi starts the new runtime on its next reload or driver restart. On a shared Windows desktop, an older driver can keep drawing its own HUD, but it does not block the new labelled cursors or activity list. The new HUD becomes click-through and hides its controls when it detects a legacy publisher. Older drivers do not coordinate input with the new HUD and may not be detected, so reload older Pi sessions when safe to interrupt. See [runtime cutover](persistent-desktop-activity.md#runtime-cutover).

## Where the files come from

The files are published as the fork release [`pi-runtime-0.73.1-d1a27bff`](https://github.com/alexshpunt/cua/releases/tag/pi-runtime-0.73.1-d1a27bff):

- `cua-driver.exe`, `cua-driver-uia.exe`, `cua-cursor-theme.exe`, `LICENSE.md` and `THIRD_PARTY_NOTICES.md`: built from `d1a27bff` by the fork's [`Windows fork build`](https://github.com/alexshpunt/cua/actions/runs/47668404863). The same source passed [canonical Windows E2E](https://github.com/alexshpunt/cua/actions/runs/47668407160). This build supports [persistent desktop cursors and interactive status cards with thumbnails](native-observability.md#persistent-desktop-cursor) and [reading minimized windows](minimized-windows.md).
- `cua-spacesd.exe`, `cua-spacesd-LICENSE.txt` (FSL-1.1-MIT) and `cua-spacesd-THIRD_PARTY_NOTICES.md`: the bytes of [`pi-runtime-0.52.0-5ab8050b`](https://github.com/alexshpunt/cua/releases/tag/pi-runtime-0.52.0-5ab8050b), built by the fork's `Windows fork cua-spacesd build` workflow with NASM, so OpenH264 uses its assembly.

All were built on GitHub's Windows runner with Rust 1.97.1 and a static CRT.

`src/runtime-pins.json` pins the source, the version, the release URL and the SHA-256 of every file. Before packing, `npm pack` runs `scripts/fetch-runtime.mjs`, which downloads the files into `native-runtime/win32-x64/runtime/` and checks each hash. The directory is not committed to Git.

An installation from Git has no packaged files. On first use, computer use downloads the same pinned files once into that directory, with the same checks, and names their source in `native-runtime/win32-x64/runtime.source`. When a pull changes the pins, the earlier download is moved aside to `runtime-<source>` and the pinned one is downloaded. A failed download, a changed file or a folder with no recorded source refuses and says which folder to move away; nothing is replaced silently.

## Platforms

| Pi runs on | Runtime |
| --- | --- |
| Windows x64 | Runs the packaged files directly. |
| WSL x64 on Windows | Copies the packaged files to a Windows-host cache and controls the Windows desktop. |
| Any host, controlling another Windows machine over SSH | Copies the packaged files into a cache on that machine, through its WSL or, when it has none, through PowerShell over SSH ([Other machines](setup.md#other-machines)). |
| Linux outside WSL, macOS, ARM64 | No runtime is shipped; computer use refuses with `unsupported_native_target`. |

Linux and macOS window control is not verified, so no runtime is shipped for them.

## Startup checks

Every start checks all eight pinned files, cua-spacesd included. A missing file, a changed byte or a symlink refuses before any driver process starts. From WSL, Windows hashes the files of the Windows-host cache in one call of a few seconds, because reading them through the drive mount takes about 25 s per driver executable and can fail for lack of memory. The driver of an isolated session or sandbox runs the copy the session took when it started, so its host files are checked once while the host waits for that driver to answer.

From WSL, the verified files are copied into a source-specific cache under the Windows user's Local Application Data directory:

```text
PiComputerUse/native-runtimes/<source>/win32-x64/runtime/
```

A bounded system query finds that directory. Copying uses a private staging directory and atomic promotion, and every reuse checks the pinned bytes again. A changed existing cache refuses; it is not overwritten. Old runtime directories stay untouched. Running from a Windows path avoids depending on Linux executable bits for the `.exe` files.

A remote machine gets such a cache in its own Windows user's folder, under `PiComputerUse/native-runtimes/<source>/<hash of the file list>/win32-x64/runtime/`, prepared over SSH on first use and after a pin change. The machine first downloads the pinned release files itself with `curl`, which is much faster than sending about 160 MB over a slow home link; any file that does not arrive or does not match its pinned SHA-256 is streamed from the machine where Pi runs. Nothing is published before every file matches. The copy keeps running when the tool call that started it stops waiting: that call says the runtime is still being copied, and the next use of the machine waits for the same copy instead of starting over. A machine without WSL gets the same cache from PowerShell scripts in its SSH session: the machine downloads the files with .NET, hashes them with .NET, and receives any file that is missing or wrong over the SSH input; the staged folder is checked again, published without replacing an existing one, and an existing cache that does not match is refused.

Computer use owns one MCP child. It disables telemetry and update checks, requires the pinned server version and the EOF-aware receiver, and reads the native tool schemas. Unsupported tools never fall back to other input. Closing the session releases the child and any Windows identity peer, not application windows.

## System requirements

- The Windows binaries are unsigned. Shipping a UIAccess helper does not grant UIAccess rights or bypass Windows trust policy.
- UIAccess/trusted-path deployment and UWP or elevated-window targets are not qualified by this runtime profile.
- Physical multi-monitor, mixed-DPI and negative-origin layouts, and concurrent desktop ownership, need separate qualification.
- WSL needs a working Windows interop endpoint.
- [Native visuals](native-observability.md) require advertised driver capabilities. The adapter alone does not qualify a renderer or establish screenshot exclusion.

## Overrides

A trusted `.pi/computer-use.json` (`command`, `runtime`) or `CUA_DRIVER_PATH` overrides the packaged runtime. Named profiles normally keep their exact byte and version check. To test a different build, add `"driverOverride": true` beside `command`; this trusts the chosen executable instead of checking its packaged hash, while still checking its identity, protocol and advertised tools. Agent tool arguments can never select an executable or a profile.
