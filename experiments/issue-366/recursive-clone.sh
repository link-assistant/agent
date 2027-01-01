#!/usr/bin/env bash
# Replay Dependabot's shallow clone locally with two unresolved nested gitlinks.
set -euo pipefail
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
export GIT_AUTHOR_NAME=fixture GIT_AUTHOR_EMAIL=fixture@example.invalid
export GIT_COMMITTER_NAME=$GIT_AUTHOR_NAME GIT_COMMITTER_EMAIL=$GIT_AUTHOR_EMAIL
export GIT_ALLOW_PROTOCOL=file

reference=reference-qwen3-coder
git init -q -b main "$scratch/qwen"
git init -q -b main "$scratch/parent"
for link in evalplus tree-sitter-python; do
  git -C "$scratch/qwen" update-index --add --cacheinfo \
    "160000,899b2b31bbe8d6e12337b865a8aa03fcd57c1121,qwencoder-eval/instruct/eval_plus/$link"
done
git -C "$scratch/qwen" commit -qm 'Unconfigured nested modules'
pin=$(git -C "$scratch/qwen" rev-parse HEAD)
git -C "$scratch/parent" update-index --add --cacheinfo "160000,$pin,$reference"
cp .gitmodules "$scratch/parent/"
git -C "$scratch/parent" config -f .gitmodules "submodule.$reference.url" "file://$scratch/qwen"
git -C "$scratch/parent" add .gitmodules
git -C "$scratch/parent" commit -qm 'Reference checkout policy'
git clone --no-tags --depth 1 --recurse-submodules --shallow-submodules \
  "file://$scratch/parent" "$scratch/consumer"
git -C "$scratch/consumer" submodule update --init --checkout -- "$reference"
test "$(git -C "$scratch/consumer/$reference" rev-parse HEAD)" = "$pin"
echo 'Recursive clone and explicit pinned checkout succeeded.'

# A captured manifest triggers a live graph update even without dependabot.yml.
git ls-files -- dev/log > "$scratch/evidence"
if grep -Ei '/(pyproject\.toml|requirements[^/]*\.txt|setup\.py|Pipfile(\.lock)?|uv\.lock|poetry\.lock|package(-lock)?\.json|Cargo\.(toml|lock)|deno\.(json|lock)|bun\.lockb?|yarn\.lock|pnpm-lock\.yaml)$' "$scratch/evidence"; then
  echo 'Archive manifests under dev/log with a .snapshot suffix.' >&2
  exit 1
fi
