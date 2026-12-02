#!/usr/bin/env bash
# Installs the alphaTab desktop launcher for the current user on macOS or Linux: a private Node.js
# runtime, the launcher, alphaTab itself and an app that starts it. Run it again after the launcher
# itself changes. See README.md.
#
#   launcher/install.sh [--no-prepare]
#
# --no-prepare skips downloading and installing alphaTab now; the first start does it instead.
set -euo pipefail

NODE_VERSION=26.14.0
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(dirname "$here")"

step() { printf '\n==> %s\n' "$*"; }
fail() { printf 'alphaTab installer: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

prepare=1
for argument in "$@"; do
    case "$argument" in
        --no-prepare) prepare=0 ;;
        *) fail "unknown option $argument" ;;
    esac
done

case "$(uname -s)" in
    Darwin) os=darwin; install_dir="$HOME/Library/Application Support/alphaTabLauncher" ;;
    Linux) os=linux; install_dir="${XDG_DATA_HOME:-$HOME/.local/share}/alphaTabLauncher" ;;
    *) fail "unsupported system $(uname -s); on Windows run install.cmd" ;;
esac
case "$(uname -m)" in
    x86_64 | amd64) arch=x64 ;;
    arm64 | aarch64) arch=arm64 ;;
    *) fail "unsupported processor $(uname -m)" ;;
esac
# A terminal running under Rosetta reports x86_64 on Apple silicon; install the native runtime.
if [ "$os" = darwin ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then
    arch=arm64
fi

git --version >/dev/null 2>&1 ||
    fail 'git is required. On macOS run "xcode-select --install", on Linux install the git package.'
if have curl; then
    download() { curl -fsSL --retry 3 -o "$2" "$1"; }
elif have wget; then
    download() { wget -q -O "$2" "$1"; }
else
    fail 'curl or wget is required.'
fi
if have sha256sum; then
    sha256() { sha256sum "$1" | cut -d ' ' -f 1; }
elif have shasum; then
    sha256() { shasum -a 256 "$1" | cut -d ' ' -f 1; }
else
    fail 'sha256sum or shasum is required.'
fi

# Exec lines of desktop entries need quoted paths; these characters would need escaping as well.
desktop_quote() {
    case "$1" in
        *[\"\`\$\\%]*) fail "the path $1 contains a character that desktop entries do not support" ;;
    esac
    printf '"%s"' "$1"
}

node_dir="$install_dir/node"
node="$node_dir/bin/node"
launcher="$install_dir/launcher.mjs"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$install_dir"

# Stop a running launcher so that its files can be replaced; it starts again at the end.
was_running=0
if [ -x "$node" ] && [ -f "$launcher" ] && "$node" "$launcher" status >/dev/null 2>&1; then
    was_running=1
    step 'Stopping alphaTab'
    "$node" "$launcher" stop
fi

if [ "$("$node" --version 2>/dev/null || true)" != "v$NODE_VERSION" ]; then
    step "Downloading Node.js $NODE_VERSION"
    name="node-v$NODE_VERSION-$os-$arch"
    base="https://nodejs.org/dist/v$NODE_VERSION"
    download "$base/$name.tar.gz" "$tmp/$name.tar.gz"
    download "$base/SHASUMS256.txt" "$tmp/SHASUMS256.txt"
    expected="$(awk -v file="$name.tar.gz" '$2 == file { print $1 }' "$tmp/SHASUMS256.txt")"
    [ -n "$expected" ] || fail "Node.js publishes no checksum for $name.tar.gz."
    [ "$(sha256 "$tmp/$name.tar.gz")" = "$expected" ] || fail 'the Node.js download is corrupt. Run the installer again.'
    tar -xzf "$tmp/$name.tar.gz" -C "$tmp"
    rm -rf "$node_dir"
    mv "$tmp/$name" "$node_dir"
fi

step 'Installing the launcher'
cp "$here/launcher.mjs" "$launcher"

if [ "$os" = darwin ]; then
    mkdir -p "$HOME/Applications"
    app="$HOME/Applications/alphaTab.app"
    rm -rf "$app"
    osacompile -s -o "$app" "$here/macos/alphaTab.applescript"
    # Apple silicon runs only signed apps; a local ad-hoc signature is enough.
    codesign --force --sign - "$app" >/dev/null 2>&1 || true
    where='alphaTab in your Applications folder, Spotlight or Launchpad. Drag it to the Dock to keep it there.'
else
    applications="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
    mkdir -p "$applications"
    cp "$repo/website/static/img/brand/alphatab-icon.svg" "$install_dir/alphatab.svg"
    command_line="$(desktop_quote "$node") $(desktop_quote "$launcher")"
    entry="$applications/alphatab.desktop"
    cat >"$entry" <<EOF
[Desktop Entry]
Type=Application
Name=alphaTab
Comment=Open and play Guitar Pro and other scores
Exec=$command_line start --open
Icon=$install_dir/alphatab.svg
Terminal=false
StartupNotify=false
Categories=AudioVideo;Audio;Player;
Actions=restart;stop;

[Desktop Action restart]
Name=Restart and update
Exec=$command_line restart --open

[Desktop Action stop]
Name=Stop alphaTab
Exec=$command_line stop
EOF
    chmod +x "$entry"
    if have update-desktop-database; then
        update-desktop-database "$applications" >/dev/null 2>&1 || true
    fi
    desktop="$(xdg-user-dir DESKTOP 2>/dev/null || true)"
    [ -n "$desktop" ] || desktop="$HOME/Desktop"
    where='alphaTab in your applications menu'
    if [ -d "$desktop" ] && [ "$desktop" != "$HOME" ]; then
        cp "$entry" "$desktop/alphatab.desktop"
        chmod +x "$desktop/alphatab.desktop"
        # GNOME starts desktop files only once they are trusted.
        if have gio; then
            gio set "$desktop/alphatab.desktop" metadata::trusted true >/dev/null 2>&1 || true
        fi
        where="$where or on your desktop"
    fi
    where="$where."
fi

if [ "$prepare" = 1 ]; then
    step 'Downloading and installing alphaTab (the first time takes a few minutes)'
    "$node" "$launcher" prepare
fi

if [ "$was_running" = 1 ]; then
    "$node" "$launcher" start
    printf '\nalphaTab is installed and running again.\n'
else
    printf '\nalphaTab is installed. Start it with %s\n' "$where"
fi
