"""Refresh the small, reviewable source index for the headless adapters.
Usage: python3 experiments/extract-344.py /tmp/agent-cores
Use --latest to repin to the current default branches.
"""
import hashlib
import json
import pathlib
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

target = pathlib.Path('dev/log/issues/344/pulls/358/cores.json')
cache = pathlib.Path(sys.argv[1])
cache.mkdir(parents=True, exist_ok=True)
sources = {
    'openai/codex': ('cfbdbdcc4a6308425c91e70d30fca332f1bdd530', [
        'codex-rs/exec/src/exec_events.rs',
        'codex-rs/exec/src/event_processor_with_jsonl_output.rs',
        'codex-rs/protocol/src/user_input.rs',
        'codex-rs/core/src/tools/handlers/shell_spec.rs',
        'codex-rs/core/src/tools/handlers/plan_spec.rs',
        'codex-rs/core/src/tools/registry.rs',
    ]),
    'anomalyco/opencode': ('7daf7e7199f6a716636d9d0b8df023229cc12de8', [
        'packages/cli/src/run/noninteractive.ts',
        'packages/cli/src/run/run.ts',
        'packages/core/src/session/prompt.ts',
        'packages/core/src/session/run-coordinator.ts',
        'packages/core/src/tool/plugin/opencode.ts',
        'packages/core/src/tool/plugin/patch.ts',
        'packages/core/src/tool/http-body.ts',
    ]),
    'earendil-works/pi': ('58ac65df2476a35430267a9d0c77fb9f9cb9a5a4', [
        'packages/agent/src/agent-loop.ts',
        'packages/agent/src/types.ts',
        'packages/coding-agent/src/modes/rpc/rpc-types.ts',
        'packages/coding-agent/src/core/tools/index.ts',
        'packages/coding-agent/src/core/tools/edit.ts',
        'packages/coding-agent/src/core/tools/bash.ts',
        'packages/coding-agent/src/core/system-prompt.ts',
    ]),
}

def extract(path):
    data = subprocess.check_output(['curl', '-fsSL', '--retry', '2',
        f'https://raw.githubusercontent.com/{repo}/{sha}/{path}'])
    dest = cache / repo / sha / path
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(data)
    return {'path': path, 'lines': len(data.splitlines()),
            'sha256': hashlib.sha256(data).hexdigest()}

index = {}
for repo, (sha, paths) in sources.items():
    if '--latest' in sys.argv:
        sha = subprocess.check_output(['gh', 'api', f'repos/{repo}/commits/HEAD',
                                       '--jq', '.sha'], text=True).strip()
    with ThreadPoolExecutor(3) as pool:
        index[repo] = {'commit': sha, 'files': list(pool.map(extract, paths))}
target.write_text(json.dumps(index, indent=2) + '\n')
