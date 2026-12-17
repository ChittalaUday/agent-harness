#!/usr/bin/env bash
# Installs harness for the current user (macOS, Linux, WSL):
#   curl -fsSL https://raw.githubusercontent.com/ChittalaUday/agent-harness/main/install.sh | bash
# Re-running it updates an existing install. harness also updates itself each time it starts.
set -euo pipefail

REPO="${HARNESS_REPO:-https://github.com/ChittalaUday/agent-harness.git}"
HOME_DIR="${HARNESS_HOME:-$HOME/.harness}"
APP="$HOME_DIR/app"
BIN="${HARNESS_BIN:-$HOME/.local/bin}"

say() { printf '\033[35m◆\033[0m %s\n' "$*"; }
die() { printf '\033[31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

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
  git clone --quiet --depth 1 "$REPO" "$APP"
fi

say "installing packages"
(cd "$APP" && npx --yes pnpm@9.15.9 install --frozen-lockfile --prod --silent)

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

mkdir -p "$BIN"
cat > "$BIN/harness" <<EOF
#!/usr/bin/env bash
exec node --disable-warning=ExperimentalWarning "$APP/src/main.ts" "\$@"
EOF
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

say "done. Open a project folder and run:  harness"
