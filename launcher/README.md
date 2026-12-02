# alphaTab desktop launcher

Starts the alphaTab Control player from an icon on Windows, macOS and Linux. The launcher keeps its
own copy of this repository's default branch (`develop`) and installs the latest commit on every
start, so merged pull requests and changes pushed from other computers reach it without a
reinstall. It does not use your development checkouts or worktrees.

## Install

You need Git and an internet connection. The installer downloads a private Node.js runtime, so the
Node.js version on your computer does not matter. alphaTab and its dependencies take about 1 GB.

In a clone of this repository, run the installer for your system:

| System | Installer | Start alphaTab with |
| --- | --- | --- |
| Windows | Double-click `launcher\install.cmd` | **alphaTab** on the desktop or in the Start menu |
| macOS | `launcher/install.sh` in Terminal | **alphaTab** in Applications, Spotlight or Launchpad |
| Linux | `launcher/install.sh` | **alphaTab** in the applications menu or on the desktop |

The first installation downloads and installs alphaTab, which takes a few minutes. Run the installer
again after pulling changes to the launcher itself; changes to alphaTab need no reinstall.

## Use

Starting alphaTab opens the player at `http://127.0.0.1:5187/demos/control/`. The address stays the
same, so the browser keeps your player settings and folder access.

- **Windows**: a tray icon shows while alphaTab runs. Right-click it to open the player, restart and
  update, open the log, or stop alphaTab.
- **macOS**: alphaTab shows in the Dock while it runs. Click it to open the player; quit it to stop
  the player.
- **Linux**: right-click alphaTab in the applications menu or dock for **Restart and update** and
  **Stop alphaTab**.

## Updates

Every start checks GitHub and installs the latest commit of the default branch. Dependencies are
reinstalled only when `package-lock.json` changes. Without an internet connection, the installed
version starts.

A running alphaTab checks for a new version every 10 minutes and shows a notification. Restart it to
install the new version: **Restart and update** on Windows and Linux, quit and open alphaTab again on
macOS.

The launcher discards changes inside its own copy of alphaTab. Work in your usual checkout and merge
to `develop`; the launcher picks the result up.

## Command line

`launcher.mjs` in the installation folder runs with the launcher's Node.js, `node\node.exe` on
Windows and `node/bin/node` on macOS and Linux:

```
node launcher.mjs start [--open]     start in the background; --open opens the player
node launcher.mjs stop
node launcher.mjs restart [--open]   restart, which installs updates
node launcher.mjs status             show the running version and any available update
node launcher.mjs prepare            download or update alphaTab and install it without starting
node launcher.mjs serve              run in the foreground
```

`ALPHATAB_SKIP_UPDATE=1` starts the installed version without updating it. `ALPHATAB_PORT` serves on
another port; the browser keeps settings and folder access separately for each port.

| System | Installation folder |
| --- | --- |
| Windows | `%LOCALAPPDATA%\alphaTabLauncher` |
| macOS | `~/Library/Application Support/alphaTabLauncher` |
| Linux | `~/.local/share/alphaTabLauncher` |

The folder holds the Node.js runtime, the launcher, alphaTab in `app` and the log, `launcher.log`.

## Uninstall

Stop alphaTab, delete the installation folder, and delete:

- **Windows**: `alphaTab.exe` on the desktop and `alphaTab.lnk` in
  `%APPDATA%\Microsoft\Windows\Start Menu\Programs`.
- **macOS**: `~/Applications/alphaTab.app`.
- **Linux**: `~/.local/share/applications/alphatab.desktop` and `alphatab.desktop` on the desktop.
