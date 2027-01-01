"""Reproduce the template and run inventories from the root with Python 3."""
import gzip
import itertools
import re
import runpy
import subprocess
import sys
from pathlib import Path

evidence = Path('dev/log/issues/366/pulls/367')
diagnostics = re.compile(r'\b(?:warn(?:ing)?s?|deprecated|fail(?:ure|ed|ing)?|errors?|todo|unavailable|vulnerabilities|missing|skipped)\b', re.I)
with gzip.open(evidence / 'diagnostics.tsv.gz', 'wt') as output:
    for path in sorted((evidence / 'ci-logs').glob('*.log*')):
        reader = gzip.open if path.suffix == '.gz' else open
        with reader(path, 'rt', errors='replace') as log:
            lines = enumerate(log, start=1)
            while chunk := list(itertools.islice(lines, 1500)):
                for number, line in chunk:
                    job, _, body = line.partition('\t')
                    message = body.partition('Z ')[2].rstrip()
                    if diagnostics.search(message):
                        print(path.name.split('.')[0], number, job, message[:320], sep='\t', file=output)

# Reuse the repository's full-content scanner. Verify every Git blob and
# exported path against the recursive API tree at the pinned revision.
templates = evidence / 'templates'
compare = runpy.run_path('experiments/issue-359/compare-templates.py')
# Closest local owner of the check. A match does not imply byte or feature parity.
compare['EQUIVALENTS'].update({
    'audit-npm-locks': 'security',
    'audit-script-dependencies': 'security',
    'audit-dependencies': 'security',
    'bootstrap-dependencies': 'use-module',
    'bump-version': 'rust-version-and-commit',
    'changelog-files': 'rust-collect-changelog',
    'check-cargo-lock': 'rust',
    'check-ci-workflows': 'workflow-policy',
    'check-codeql-upload': 'check-stored-analysis',
    'check-deprecated-packages': 'check-npm-freshness',
    'check-javascript-syntax': 'js',
    'check-links': 'links',
    'check-mjs-syntax': 'js',
    'check-release-identity': 'github-release',
    'check-release-needed': 'recover-js-release',
    ('rust', 'check-release-needed'): 'rust-release-state',
    'check-staged-formatting': 'js',
    'check-tool-freshness': 'dependency-freshness',
    'check-workflow-tools': 'workflows',
    'check-zizmor-compatibility': 'workflows',
    'format-release-notes-helpers': 'format-release-notes',
    'get-version': 'rust-package-info',
    'github-api-evidence': 'github-api',
    'github-cli-retry': 'github-api',
    'github-release-state': 'github-release',
    'install-lychee': 'links',
    'lint': 'js',
    'lint-changed-files': 'js',
    'npm-audit-report': 'security',
    'push-failure-classifier': 'push-with-rebase-retry',
    'recheck-broken-links': 'check-web-archive',
    'registry': 'crates-registry',
    'release-content': 'rust-collect-changelog',
    'release-metadata': 'release-safety',
    'release-publication': 'publish-to-npm',
    'security-scope': 'security',
    'security-inputs': 'security',
    'source-guard': 'release-safety',
    'version-lock': 'version-and-commit',
    'wait-for-crate': 'publish-to-crates',
    'wait-for-npm': 'publish-retry',
    'workflow-receipts': 'required-jobs',
})
for lang in ('js', 'rust', 'python'):
    source = Path(sys.argv[1]) / lang
    rev = (templates / f'{lang}.sha').read_text().strip()
    tree = subprocess.check_output(['git', '-C', str(source), 'ls-tree', '-r', rev], text=True)
    api = (templates / f'{lang}.tsv').read_text().splitlines()
    entries = [line.split('\t', 3) for line in api]
    assert tree.splitlines() == [f'{mode} {kind} {sha}\t{path}' for mode, kind, sha, path in entries if kind != 'tree']
    names = [entry[-1] for entry in entries if entry[1] == 'blob']
    assert subprocess.check_output(['git', '-C', str(source), 'rev-parse', 'HEAD'],text=True).strip() == rev
    subprocess.run(['git','-C',str(source),'diff','--exit-code',rev],check=True)
    (templates / f'{lang}.tree').write_text('\n'.join([rev, 'false', *names]) + '\n')
    print(lang, len(names))
compare['main'](templates)
