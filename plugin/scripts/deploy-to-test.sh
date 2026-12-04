#!/usr/bin/env bash
#
# Build the plugin and install the runtime files into a test vault.
#
# Only the three files Obsidian loads are copied (main.js, manifest.json,
# styles.css), so the test vault always looks exactly like a real user
# installation. Sources and node_modules stay in this repository.
#
# Usage:
#   scripts/deploy-to-test.sh                # build + install
#   VPB_TEST_VAULT=/path/to/vault scripts/deploy-to-test.sh
#   scripts/deploy-to-test.sh --no-build     # install the current main.js

set -euo pipefail

PLUGIN_ID="$(node -p "require('./manifest.json').id")"
PLUGIN_VERSION="$(node -p "require('./manifest.json').version")"
TEST_VAULT="${VPB_TEST_VAULT:-/mnt/d/WorkSpace/test}"
TARGET="$TEST_VAULT/.obsidian/plugins/$PLUGIN_ID"

if [[ ! -d "$TEST_VAULT/.obsidian" ]]; then
  echo "error: test vault not found: $TEST_VAULT" >&2
  echo "       set VPB_TEST_VAULT to the vault root that Obsidian opens." >&2
  exit 1
fi

if [[ "${1:-}" != "--no-build" ]]; then
  echo "==> building"
  pnpm build
fi

if [[ ! -f main.js ]]; then
  echo "error: main.js missing; run pnpm build first" >&2
  exit 1
fi

echo "==> installing $PLUGIN_ID@$PLUGIN_VERSION"
echo "    -> $TARGET"
mkdir -p "$TARGET"
cp main.js manifest.json styles.css "$TARGET/"

# A plugin directory renamed between versions leaves a stale copy that would
# register the same view type twice. Remove the legacy directory if present.
LEGACY="$TEST_VAULT/.obsidian/plugins/vitepress-butterfly-publisher"
if [[ -d "$LEGACY" ]]; then
  echo "==> removing legacy plugin directory"
  rm -rf "$LEGACY"
fi

# Obsidian only loads plugins listed here, and only one publisher may be
# enabled at a time.
COMMUNITY="$TEST_VAULT/.obsidian/community-plugins.json"
if [[ -f "$COMMUNITY" ]]; then
  node -e '
    const fs = require("fs");
    const [file, id] = process.argv.slice(1);
    const enabled = JSON.parse(fs.readFileSync(file, "utf8"));
    const next = enabled.filter((entry) => entry !== "vitepress-butterfly-publisher");
    if (!next.includes(id)) next.push(id);
    fs.writeFileSync(file, JSON.stringify(next, null, 2) + "\n");
  ' "$COMMUNITY" "$PLUGIN_ID"
  echo "==> enabled in community-plugins.json"
else
  printf '[\n  "%s"\n]\n' "$PLUGIN_ID" > "$COMMUNITY"
  echo "==> created community-plugins.json"
fi

echo
echo "done. Reload Obsidian (Ctrl+R) to load version $PLUGIN_VERSION."
