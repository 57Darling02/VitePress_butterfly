#!/usr/bin/env bash
#
# Reset a test vault to a pristine state, keeping only what makes the plugin
# loadable. Use this to replay the full first-run experience.
#
# Preserved:
#   .obsidian/plugins/                installed plugins (including this one)
#   .obsidian/community-plugins.json  which plugins are enabled
#   .obsidian/core-plugins.json       core plugin toggles
#   .obsidian/appearance.json         theme/appearance
#
# Removed on purpose:
#   .obsidian/app.json                so the plugin must configure links itself
#   .git/ .github/ .gitignore         so the vault has no Git history
#   site_config.yml public/ 附件/ ...  so content starts empty
#
# Usage:
#   scripts/reset-test-vault.sh              # asks for confirmation
#   scripts/reset-test-vault.sh --yes
#   VPB_TEST_VAULT=/path/to/vault scripts/reset-test-vault.sh --yes

set -euo pipefail

TEST_VAULT="${VPB_TEST_VAULT:-/mnt/d/WorkSpace/test}"
KEEP=(
  ".obsidian/plugins"
  ".obsidian/community-plugins.json"
  ".obsidian/core-plugins.json"
  ".obsidian/appearance.json"
)

if [[ ! -d "$TEST_VAULT/.obsidian" ]]; then
  echo "error: test vault not found: $TEST_VAULT" >&2
  exit 1
fi

if [[ "${1:-}" != "--yes" ]]; then
  echo "This deletes everything in $TEST_VAULT except:"
  printf '  %s\n' "${KEEP[@]}"
  read -r -p "Continue? [y/N] " reply
  [[ "$reply" =~ ^[Yy]$ ]] || { echo "aborted"; exit 1; }
fi

cd "$TEST_VAULT"

# Collect every top-level entry, then drop the preserved paths and the
# directories that contain them.
mapfile -t ENTRIES < <(find . -mindepth 1 -maxdepth 1 -printf '%P\n')

for entry in "${ENTRIES[@]}"; do
  keep=0
  for preserved in "${KEEP[@]}"; do
    if [[ "$entry" == "$preserved" || "$preserved" == "$entry/"* ]]; then
      keep=1
      break
    fi
  done
  [[ "$keep" == 1 ]] && continue
  rm -rf -- "$entry"
  echo "removed $entry"
done

# Inside .obsidian, keep only the preserved files.
if [[ -d .obsidian ]]; then
  while IFS= read -r path; do
    rel="${path#./}"
    rm -rf -- "$rel"
    echo "removed $rel"
  done < <(find .obsidian -mindepth 1 -maxdepth 1 -printf '%p\n' \
    | grep -v -E '^\.obsidian/(plugins|community-plugins\.json|core-plugins\.json|appearance\.json)$' || true)
fi

echo
echo "done. The vault now looks like a fresh Obsidian vault with the plugin installed."
echo "Open it in Obsidian and run the console to replay the full setup."
