#!/usr/bin/env bash
# Installs harness for the current user (macOS, Linux, WSL):
#   curl -fsSL https://raw.githubusercontent.com/ChittalaUday/agent-harness/main/install.sh | bash
# No git or Node.js needed: it downloads a bundle that includes its own Node.js (falls back to git + Node if there is none).
# Re-running it updates an existing install. harness also updates itself each time it starts.
set -euo pipefail

REPO="${HARNESS_REPO:-https://github.com/ChittalaUday/agent-harness.git}"
HOME_DIR="${HARNESS_HOME:-$HOME/.harness}"
APP="$HOME_DIR/app"
BIN="${HARNESS_BIN:-$HOME/.local/bin}"

say() { printf '\033[35m◆\033[0m %s\n' "$*"; }
die() { printf '\033[31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

# Preferred: a prebuilt bundle with its own Node.js, so no git, Node or npm is needed (HARNESS_FROM_SOURCE=1 skips it).
BASE="${HARNESS_RELEASE_BASE:-https://github.com/ChittalaUday/agent-harness/releases/latest/download}"
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) TARGET=darwin-arm64 ;; Darwin-x86_64) TARGET=darwin-x64 ;;
  Linux-x86_64) TARGET=linux-x64 ;; Linux-aarch64|Linux-arm64) TARGET=linux-arm64 ;;
  *) TARGET= ;;
esac
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

install_bundle() {
  [ -n "$TARGET" ] && [ "${HARNESS_FROM_SOURCE:-0}" != 1 ] && command -v curl >/dev/null && command -v tar >/dev/null || return 1
  local tmp name="harness-$TARGET.tar.gz"
  tmp="$(mktemp -d)"
  say "downloading harness ($TARGET, includes Node.js)"
  curl -fsSL "$BASE/$name" -o "$tmp/$name" && curl -fsSL "$BASE/SHA256SUMS" -o "$tmp/SHA256SUMS" || { rm -rf "$tmp"; return 1; }
  [ "$(grep "  $name\$" "$tmp/SHA256SUMS" | cut -d' ' -f1)" = "$(sha256 "$tmp/$name")" ] || { say "checksum mismatch, not installing the bundle"; rm -rf "$tmp"; return 1; }
  mkdir -p "$HOME_DIR" && tar -xzf "$tmp/$name" -C "$tmp" || { rm -rf "$tmp"; return 1; }
  rm -rf "$APP.old"; [ -e "$APP" ] && mv "$APP" "$APP.old"
  mv "$tmp/harness" "$APP" && rm -rf "$tmp" "$APP.old"
}

if install_bundle; then
  BUNDLED=1
  export PATH="$APP/node/bin:$PATH" # npx for the browser/mobile tool servers comes from the bundled Node
else
  BUNDLED=0
  say "no prebuilt bundle available: installing from source (needs git and Node.js)"
  command -v git >/dev/null || die "git is required: install it, then run this again."
  command -v node >/dev/null || die "Node.js 22.18 or newer is required: https://nodejs.org (or: nvm install 24)"
  node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=18)?0:1)' \
    || die "Node.js $(node -v) is too old; harness needs 22.18 or newer (nvm install 24)."

  if [ -d "$APP/.git" ]; then
    say "updating $APP"
    git -C "$APP" pull --ff-only --quiet
  else
    say "downloading harness into $APP"
    mkdir -p "$HOME_DIR"
    [ -e "$APP" ] && mv "$APP" "$APP.old-$$"
    git clone --quiet --depth 1 "$REPO" "$APP"
  fi

  say "installing packages"
  (cd "$APP" && npx --yes pnpm@9.15.9 install --frozen-lockfile --prod --silent)
fi

if ! command -v lightpanda >/dev/null; then
  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64) LP=lightpanda-x86_64-linux ;;
    Linux-aarch64) LP=lightpanda-aarch64-linux ;;
    Darwin-arm64) LP=lightpanda-aarch64-macos ;;
    Darwin-x86_64) LP=lightpanda-x86_64-macos ;;
    *) LP= ;;
  esac
  if [ -n "$LP" ]; then
    say "installing the Lightpanda headless browser"
    mkdir -p "$BIN"
    curl -fsSL -o "$BIN/lightpanda" "https://github.com/lightpanda-io/browser/releases/download/nightly/$LP" \
      && chmod +x "$BIN/lightpanda" || say "could not download Lightpanda; the browser tools will be skipped"
  fi
fi

# Visible browser (the headful group) drives Google Chrome. Without Chrome, use Playwright's own Chromium instead.
if [ ! -d "/Applications/Google Chrome.app" ] && ! command -v google-chrome >/dev/null && ! command -v google-chrome-stable >/dev/null; then
  say "Google Chrome not found: installing Chromium for the visible browser (about 150 MB)"
  if (cd "$HOME_DIR" && npx --yes -p @playwright/mcp@latest playwright install chromium >/dev/null 2>&1); then
    grep -qs '^HARNESS_HEADFUL_BROWSER=' "$HOME_DIR/.env" 2>/dev/null || printf "HARNESS_HEADFUL_BROWSER='chromium'\n" >> "$HOME_DIR/.env"
  else
    say "could not install Chromium; the visible browser needs Google Chrome (https://google.com/chrome)"
  fi
fi

# Desktop control (the computer group; macOS and Linux) needs cua-driver (https://cua.ai). It is installed only if you
# agree (HARNESS_DESKTOP=1 agrees, 0 skips). Its installer is told NOT to connect Claude Code, Codex or Cursor.
# macOS still needs: cua-driver permissions grant (Accessibility + Screen Recording). Linux needs a desktop session.
OS="$(uname -s)"
if { [ "$OS" = Darwin ] || [ "$OS" = Linux ]; } && ! command -v cua-driver >/dev/null; then
  yes=${HARNESS_DESKTOP:-}
  if [ "$OS" = Linux ] && [ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && [ -z "$yes" ]; then
    say "no desktop session here: skipped desktop control (later: harness doctor)"
    yes=0
  fi
  if [ -z "$yes" ] && ( : >/dev/tty ) 2>/dev/null; then
    printf '\033[35m◆\033[0m Install cua-driver so harness can control desktop apps? (https://cua.ai) [y/N] ' >/dev/tty
    read -r yes </dev/tty || yes=
  fi
  case "$yes" in
    1|[yY]*) if CUA_DRIVER_NO_CONNECT=1 CUA_DRIVER_NO_TEST=1 /bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)"; then
                 [ "$OS" = Darwin ] && say "now run: cua-driver permissions grant   (allow Accessibility and Screen Recording)"
                 say "check it with: harness doctor"
               else say "cua-driver install failed; desktop control is skipped (harness doctor shows the steps)"; fi ;;
    *) say "skipped desktop control; to add it later run: harness doctor" ;;
  esac
fi

mkdir -p "$BIN"
if [ "$BUNDLED" = 1 ]; then
  cat > "$BIN/harness" <<EOF
#!/usr/bin/env bash
export PATH="$APP/node/bin:\$PATH"
exec "$APP/node/bin/node" --disable-warning=ExperimentalWarning "$APP/src/main.mjs" "\$@"
EOF
else
  cat > "$BIN/harness" <<EOF
#!/usr/bin/env bash
exec node --disable-warning=ExperimentalWarning "$APP/src/main.ts" "\$@"
EOF
fi
chmod +x "$BIN/harness"

case ":$PATH:" in
  *":$BIN:"*) ;;
  *)
    for rc in "$HOME/.zshrc" "$HOME/.bashrc"; do
      [ -f "$rc" ] || [ "$rc" = "$HOME/.bashrc" ] || continue
      grep -qs "$BIN" "$rc" || printf '\nexport PATH="%s:$PATH"\n' "$BIN" >> "$rc"
    done
    say "added $BIN to your PATH (open a new terminal, or run: export PATH=\"$BIN:\$PATH\")"
    ;;
esac

say "done. Open a project folder and run:  harness     (a tool not working? harness doctor)"
