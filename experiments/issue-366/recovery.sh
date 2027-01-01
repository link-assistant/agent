#!/usr/bin/env bash
# Replay the 0.33.0 recovery with the actual changelog and version history.
# Use a scratch GitHub API and an in-memory npm response. No network writes.
set -euo pipefail
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
# Run today's scripts against the historical manifest even if main has
# published another release since the failure.
target=e434f9f8a088068a0d2b6d41dca25463a6434a2a
git_dir=$(git rev-parse --absolute-git-dir)
mkdir -p "$scratch/replay/js" "$scratch/replay/scripts"
git show "$target:js/package.json" > "$scratch/replay/js/package.json"
git show "$target:js/CHANGELOG.md" > "$scratch/replay/js/CHANGELOG.md"
cp scripts/*.mjs "$scratch/replay/scripts/"
ln -s "$PWD/js/node_modules" "$scratch/replay/js/node_modules"
cat > "$scratch/gh" <<'JS'
#!/usr/bin/env node
const fs = require('node:fs');
const path = process.env.RECEIPT;
const route = process.argv[3];
if (route.endsWith('/pulls')) {
  console.log('[{"number":364,"title":"Conversation history"}]');
  process.exit();
}
let release = fs.existsSync(path) ? JSON.parse(fs.readFileSync(path)) : null;
if (process.argv.includes('POST')) {
  if (release) throw new Error('duplicate release');
  release = {id: 42, draft: false, prerelease: false, ...JSON.parse(fs.readFileSync(0))};
} else if (process.argv.includes('PATCH')) {
  if (process.env.DROP_PATCH !== '1') Object.assign(release, JSON.parse(fs.readFileSync(0)));
} else if (!release) {
  console.error('gh: Not Found (HTTP 404)');
  process.exit(1);
}
fs.writeFileSync(path, JSON.stringify(release));
console.log(JSON.stringify(release));
JS
chmod +x "$scratch/gh"
cat > "$scratch/npm.mjs" <<'JS'
globalThis.fetch = async () => Response.json({name: '@link-assistant/agent', version: '0.33.0'});
JS
replay_recovery() {
  env -i HOME="$scratch" PATH="$scratch:$PATH" GITHUB_REPOSITORY=fixture/agent \
    GIT_DIR="$git_dir" GIT_WORK_TREE="$scratch/replay" GITHUB_SHA="$(git rev-parse HEAD)" \
    RECEIPT="$scratch/release.json" DROP_PATCH="$1" \
    node --import "$scratch/npm.mjs" "$scratch/replay/scripts/recover-js-release.mjs"
}
if replay_recovery 1; then
  echo 'Recovery succeeded despite a missing footer.' >&2
  exit 1
fi
replay_recovery 0
node -e "const page = require(process.argv[1]); if (page.target_commitish !== 'e434f9f8a088068a0d2b6d41dca25463a6434a2a' || !page.body.includes('/v/0.33.0)')) process.exit(1)" "$scratch/release.json"
replay_recovery 0 | grep 'js-v0.33.0: complete'
