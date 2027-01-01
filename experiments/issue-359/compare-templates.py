"""Run from the agent root with a directory of extracted js, rust and python trees."""

import gzip
import hashlib
import itertools
import re
import subprocess
import sys
from pathlib import Path

EVIDENCE = Path("dev/log/issues/359/pulls/360")
# Map cross-language names to the local implementation of the same check.
EQUIVALENTS = {
    "unacquired-jobs": "rerun-unacquired",
    "rerun-infrastructure-failures": "rerun-unacquired",
    "detect-code-changes": "detect-ci-changes",
    "check-file-line-limits": "check-file-size",
    "check-required-docs": "validate-docs",
    "check-version-modification": "check-version",
    "preflight-credentials": "release-preflight",
    "crates-publish-preflight": "release-preflight",
    "push-main-with-rebase-retry": "push-with-rebase-retry",
    "collect-changelog": "rust-collect-changelog",
    "get-bump-type": "rust-get-bump-type",
    "publish-crate": "publish-to-crates",
    "read-job-cancel-in-progress": "job-cancel-policy",
    "check-changesets": "changeset-files",
    "check-status-gate-covers-all-jobs": "workflow-policy",
    "npm-lock-audit": "security",
    "dependency-audit": "security",
    "check-crate-size": "rust",
    "check-changelog-fragment": "rust",
    "check-secrets": "js",
    "smoke-test-package": "js",
    "docs": "workflows",
    "check-dependabot-health": "dependency-freshness",
    "dependabot-health": "dependency-freshness",
}


def inspect(path):
    """Read all lines, including large fixtures and locks, in bounded batches."""
    digest = hashlib.sha256()
    features = set()
    count = 0
    with path.open("rb") as stream:
        while batch := list(itertools.islice(stream, 1500)):
            count += len(batch)
            for line in batch:
                digest.update(line)
                if len(line) < 2048:
                    features.update(re.findall(
                        rb"(?:uses:\s*|scripts/)([a-zA-Z0-9._/-]+)|"
                        rb"\b(timeout-minutes|concurrency|permissions|workflow_run|"
                        rb"ready_for_review|pipeline-status|cancel-in-progress|"
                        rb"cargo audit|npm audit|--locked|--frozen-lockfile)\b", line))
    return digest.hexdigest(), count, {b"".join(pair).decode() for pair in features}


def key(name):
    return Path(name).stem.replace("_", "-")


def compare(language, root, local, evidence=EVIDENCE):
    tree, truncated, *files = (evidence / f"{language}.tree").read_text().splitlines()
    actual = sorted(str(p.relative_to(root)) for p in root.rglob("*") if p.is_file() and ".git" not in p.relative_to(root).parts)
    if truncated != "false" or sorted(files) != actual:
        raise ValueError(f"Incomplete archive for {tree}")
    index = {key(p): p for p in local if p.startswith(("scripts/", "js/tests/"))}
    index.update({key(p): p for p in local if p.startswith(".github/workflows/")})
    mapped = set()
    for path in files:
        digest, count, features = inspect(root / path)
        name = key(path)
        match = next((p for p in (path, f"{language}/{path}") if p in local), None)
        if not match and path.startswith(("scripts/", ".github/workflows/")):
            alias = EQUIVALENTS.get((language, name), EQUIVALENTS.get(name, name))
            if name == "release":
                alias = "rust" if language == "rust" else "js"
            match = index.get(alias)
        other, lines, checks = local.get(match, ("", 0, set()))
        if match:
            mapped.add(match)
        yield (language, path, digest, count, match or "-", other, lines,
               ",".join(sorted(features - checks)), ",".join(sorted(checks - features)))
    for path in sorted(local.keys() - mapped):
        if path.startswith((".github/", "scripts/", ".husky/")):
            digest, count, features = local[path]
            yield (language, "-", "", 0, path, digest, count, "", ",".join(sorted(features)))


def main(evidence=EVIDENCE):
    files = subprocess.check_output(["git", "ls-files", "-z"]).decode().split("\0")
    local = {path: inspect(Path(path)) for path in files
             if not path.startswith("dev/log/") and Path(path).is_file()}
    output = ["template\tpath\tsha256\tlines\tagent\tagent_sha256\tagent_lines\tonly_template\tonly_agent"]
    for language in ("js", "rust", "python"):
        for row in compare(language, Path(sys.argv[1]) / language, local, evidence):
            output.append("\t".join(map(str, row)))
    raw = ("\n".join(output) + "\n").encode()
    (evidence / "comparison.tsv.gz").write_bytes(gzip.compress(raw, mtime=0))


if __name__ == "__main__":
    main()
