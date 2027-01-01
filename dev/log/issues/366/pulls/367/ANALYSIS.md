# CI audit for [issue 366](https://github.com/link-assistant/agent/issues/366) and [PR 367](https://github.com/link-assistant/agent/pull/367)

## Requirements and evidence

The issue names ten main runs, including eight green runs, and asks for the following work in one PR. The initial issue comments, sub-issues, PR conversation, inline comments and reviews were empty. See the corresponding arrays in `meta/`, the initial issue and PR, and the preceding [CI work](https://github.com/link-assistant/agent/pull/360) and [release](https://github.com/link-assistant/agent/pull/364).

| Requirement | Implementation and verification |
| --- | --- |
| Investigate every failure, warning, false positive and false negative across CI | Preserve the ten full logs, run/job/step data, annotations, both artifacts and registry evidence. Cross-check message hits against real outcomes below. Repair checkout, visibility, release receipts, misleading diagnostics and dependency drift. |
| Apply the fixes across the codebase | Cover all archived manifests, both npm entry points, both Cargo entry points, shared recovery and every CodeQL language. Check all 11 local workflows and all three major runner platforms in the JS matrix. |
| Compare all files of the three templates, starting with JS/TS, and reuse applicable practices | Pin recursive trees, verify blob inventories, hash content, map local equivalents, compare checks and parse workflow jobs. See `templates/`, the adoption table and the commands below. |
| Report common issues to their owners | Reproductions, workarounds, proposed changes and resulting URLs are in `reports/`. Check for existing reports before filing duplicates. |
| Apply the [Hive Mind guide](https://github.com/link-assistant/hive-mind/blob/main/docs/CI-CD-BEST-PRACTICES.md) | All 17 principles are mapped below. A copy of the guide is in `meta/`. |
| Plan, implement and verify in one PR | Reproduce first, isolate the archive, update locks, fix registry verification, verify GitHub and CodeQL responses, exercise error paths with mocks, then run PR checks. The changeset and Rust fragment let the release workflows version the changes. |

## Timeline and diagnosis

Times are UTC. Line references use the uncompressed `ci-logs/<run>.log.gz` files from `gh run view --log`. The ten logs contain 33,613 lines. `diagnostics.tsv.gz` is a search index with run, original line, job and truncated matching message. A hit can describe a negative test, tool configuration or a budget threshold. `meta/annotations.tsv` indexes the nonempty job annotations. The two artifact ZIPs retain the original reports.

| Start | Workflow and run | Observation and disposition |
| --- | --- | --- |
| Dec 31 19:03:18 | [Dependency graph 53021956588](https://github.com/link-assistant/agent/actions/runs/53021956588) · 4571ad6 | Automatic pip discovery targeted two archived directories. Git exited 128 fetching sources before resolution. See lines 200–224 and 247. |
| Jan 1 09:08:27 | [Dependency freshness 53117267031](https://github.com/link-assistant/agent/actions/runs/53117267031) · 9b8ea08 | Lines 488–491 report glob 15.0.20 → 15.0.21, ignore 7.0.18 → 7.0.19 and minimatch 11.0.31 → 11.0.33. Scheduled discovery is advisory. Updated direct ranges, applicable overrides and both locks, including the transitive glob matcher. Clean install and `npm outdated --json --prefer-online` returned an empty finding set. Keep the freshness check enabled. |
| 09:08:27 | [Model catalogue 53117267059](https://github.com/link-assistant/agent/actions/runs/53117267059) · 9b8ea08 | Shipped defaults passed. “Deprecated” and “missing” at lines 168–170 are successful test descriptions. |
| 09:08:27 | [Free model drift 53117266996](https://github.com/link-assistant/agent/actions/runs/53117266996) · 9b8ea08 | Both provider reports in artifact 18391923168 have empty missing lists. 144 and 482 live models respectively. |
| 09:43:25 | [Workflows 53120952255](https://github.com/link-assistant/agent/actions/runs/53120952255) · 4a1c9f9 | actionlint, zizmor, policy and terminal jobs passed. Repository Policy now also runs the recursive clone and manifest regression. |
| 09:43:25 | [Broken links 53120952250](https://github.com/link-assistant/agent/actions/runs/53120952250) · 4a1c9f9 | Artifact 18393333467 contains 284 links, 275 successful, nine excluded, 25 redirects, zero errors/timeouts. The job notice links its summary. |
| 09:43:25 | [Rust 53120952232](https://github.com/link-assistant/agent/actions/runs/53120952232) · 4a1c9f9 | Tests and packaging passed. At 09:48:43 the release job confirmed all three existing artifacts. The exact 0.11.5 receipt is in `meta/crate.json`. See below for untested failure paths caught by review. |
| 09:43:25 | [JS 53120952224](https://github.com/link-assistant/agent/actions/runs/53120952224) · 4a1c9f9 | Quality gates passed. Only publish step 11 and the resulting terminal gate failed. Lines 13757–13760 identify release as the sole failure. |
| 09:43:26 | [Security 53120952427](https://github.com/link-assistant/agent/actions/runs/53120952427) · 4a1c9f9 | Both audits and dependency comparison passed. The three stored analyses match this commit with zero results and empty errors, see `meta/codeql-main.jsonl`. |
| 09:57:51 | [Rerun unacquired jobs 53122438243](https://github.com/link-assistant/agent/actions/runs/53122438243) · e434f9f | The runner executed the failing command. Recovery correctly declined to rerun the original publish job. |

### Dependency graph

Two independent conditions matter. Files kept for [PR 341](https://github.com/link-assistant/agent/pull/341) included a real-looking Python project and docs requirements. The GitHub-generated graph job selected those directories even without a workflow for Python here. Renaming only the two pip files would leave other ecosystems exposed. All 20 captured manifests and locks now have a final `.snapshot` suffix. Their contents and the original tree records remain intact. The guard checks the tracked evidence tree, leaving actual packages and experiments alone.

[Dependabot fetches submodules recursively](https://github.com/dependabot/dependabot-core/blob/main/common/lib/dependabot/file_fetchers/base.rb#L927). The other three references checked out, then Qwen at 0ae30f55e9d6c47ff763c334f99c135ad68915dd contained two mode-160000 entries under `qwencoder-eval/instruct/eval_plus` with no [URL mappings](https://git-scm.com/docs/gitmodules). Git stopped at evalplus. The tree shows tree-sitter-python has the same problem. Upstream main still had both, and the earlier clean tree predates 185 commits. See `meta/qwen-*` and [Qwen issue 611](https://github.com/QwenLM/Qwen3-Coder/issues/611).

Keep the exact pin with Git's `update = none` for fresh recursive clones. The README gives the explicit nonrecursive checkout for reference users. This avoids downgrading, deleting references, editing existing local configurations or disabling dependency scanning. The local fixture reproduces the fatal recursive clone, then verifies the checkout lands on the exact pin. See `meta/clone-{before,after}.log`. The managed job itself targets historical source and cannot be changed by a PR. The updater's line 68 certificate-bundle warning occurs before successful TLS fetches. It is tracked by [Dependabot 16738](https://github.com/dependabot/dependabot-core/issues/16738). The repository has no control over that image. Removing the spurious graph targets removes the trigger.

### npm release and downstream recovery

1. The JS job pushed the 0.33.0 version commit e434f9f at 09:52:30. At 09:52:33 Changesets printed “0 packages are already published.” At 09:52:37.661 it reported successful publication of the scoped package (lines 13463–13468).
2. The old reader checked a package-wide version list. All 13 checks missed through 09:57:38.866 (13487–13499). The reader exhausted its five minutes before the 600-second step deadline (13500–13502). The summary already claimed publication at line 13526. The GitHub release steps never ran.
3. [Registry metadata](https://registry.npmjs.org/@link-assistant%2Fagent) records version 0.33.0 at 10:12:52.813, 1,215.152 seconds after the command success to millisecond precision. This was nearly 15 minutes after polling ended. The package-wide response allows 300 seconds of caching. All three spellings of the [exact version](https://registry.npmjs.org/@link-assistant%2Fagent/0.33.0) returned HTTP 200 later. See `meta/registry.txt`. These observations establish an undersized window even with perfectly fresh reads. They cannot distinguish server processing, staging or individual cache behavior inside npm. There is no evidence of an authentication failure on this upload.
4. The issue opened at 10:28:41 and the draft PR at 10:33:09. GitHub still responded 404 for js-v0.33.0 at investigation time (`meta/js-release.log`). The next eligible main release runs recovery before processing queued changesets. The fixture replays that path against the real changelog and history, checking the target SHA and idempotent second invocation without writing to a public service.

Adopt the [JS template retry schedule](https://github.com/link-foundation/js-ai-driven-development-pipeline-template/blob/aebec09f5ea1d372ef7b4802e9919c60d636d438/scripts/publish-retry.mjs). Sleep for 2, 4, 8, 16 and 50 × 30 seconds, totaling 1,530 seconds. With 54 ten-second request limits that allows 2,070 seconds of verification within a 2,400-second step and 50-minute publishing job. Normal successful releases return on the first match. An unlimited wait could hold the shared writer indefinitely. A larger job timeout alone would leave the old 13-probe loop unchanged.

Use the [version endpoint](https://github.com/npm/registry/blob/main/docs/REGISTRY-API.md) with cache revalidation and a fresh query key. Require exact name and version. A 404 means absent at this probe. Other failures and malformed documents cannot confirm absence. Set the repository variable `NPM_REGISTRY_DEBUG=1` for HTTP status and age without logging private registry URLs, credentials or response bodies. The default is off. Successful, conflicting, previously staged or recognized lost responses go only to verification. Check visibility before retrying other retryable failures. Keep authentication errors actionable and distinguish verified, unverified and incomplete states.

[Changesets](https://github.com/changesets/changesets) already owns publication. [npm-registry-fetch](https://github.com/npm/npm-registry-fetch) and [pacote](https://github.com/npm/pacote) are available clients. The existing Node fetch wrapper supports the single public metadata request without adding dependency installation to recovery. The [JS template conflict bug](https://github.com/link-foundation/js-ai-driven-development-pipeline-template/issues/434) reproduced 54 inappropriate reads after a simulated 403. Exclude the zero-count summary from conflict detection. Preserve real conflicts. The npm preflight explains the scope of token exchange and points to the workflow's trusted publisher settings.

### Other false results and warnings

- Three OS jobs emitted 30 misleading notices during successful tests. The annotation files contain six simulated graph 403s, 21 simulated missing OIDC credentials and three simulated 401 responses. The CLI now explicitly selects the workflow logger. Callers using mocked requests are quiet. The two hosted macOS capacity notices describe scheduling, with both jobs completing. No runner or test has been removed.
- Cargo's CLI converted exhausted verification to success, and four post-step conditions accepted a successful process even without a published output. Require the exact crates.io name and version plus affirmative output. Keep the independent Cargo schedule. The lag test asserts one upload and failed verification. See `meta/crate-before.log.gz`, `meta/crates-workflow.log` and the focused suite.
- Require a positive GitHub release ID, matching tag and public stable state for stable versions on creation, lookup and recovery. Only a confirmed 404 means missing. Preserve native Rust changelog Markdown. For JS, require a parseable Changesets entry or an existing correct footer. Confirm the PATCH returned the expected page and badge. The replay initially reported success on an unchanged response, then rejected it and recovered safely after the correction. See `meta/recovery-{before,after}.log`. Cancelled or skipped formatting cannot imply completion.
- A valid local SARIF file alone cannot confirm storage. Adopt the JS template's stored analysis check using the existing retrying GitHub client. Each matrix job validates every page for the upload ID and tested commit, including PR merge SHAs, and rejects empty, mismatched or errored responses. Retain all local result and diagnostic checks.

## Full template comparison

`templates/*.tsv` contain recursive Git tree records. `*.sha` pin the repositories. `*.tree` contain the complete file lists. The scanner verifies each API inventory against the exact revision, checks the working tree, reads every file in bounded batches and compares SHA-256, lines, action references, scripts and policy markers. `comparison.tsv.gz` includes local-only workflows, scripts and hooks. A mapped path is the closest counterpart for inspection. Matching names do not establish semantic equality. A dash records a missing counterpart.

| Source | Files examined | Workflows and scripts | Mapped files | Practices applied |
| --- | ---: | ---: | ---: | --- |
| [JS/TS aebec09](https://github.com/link-foundation/js-ai-driven-development-pipeline-template/tree/aebec09f5ea1d372ef7b4802e9919c60d636d438) | 597 | 97 | 93 | Exact npm document, staged conflict and lost response handling, measured retry budget, stable release receipt and uploaded CodeQL analysis. See upstream [158](https://github.com/link-foundation/js-ai-driven-development-pipeline-template/issues/158), [390](https://github.com/link-foundation/js-ai-driven-development-pipeline-template/issues/390), [414](https://github.com/link-foundation/js-ai-driven-development-pipeline-template/issues/414) and [350](https://github.com/link-foundation/js-ai-driven-development-pipeline-template/issues/350). |
| [Rust add326b](https://github.com/link-foundation/rust-ai-driven-development-pipeline-template/tree/add326b4bc023f38baacb43df80f76b57165c02d) | 398 | 79 | 59 | Gate the release on each artifact, enforce [stable state](https://github.com/link-foundation/rust-ai-driven-development-pipeline-template/issues/309) and keep locked builds, crate size, changelog, credential and source guards. |
| [Python 1faab3b](https://github.com/link-foundation/python-ai-driven-development-pipeline-template/tree/1faab3bb253f4d5188ad05e21edd1a0a7d399dd2) | 359 | 46 | 45 | Reuse [receipt identity](https://github.com/link-foundation/python-ai-driven-development-pipeline-template/issues/218), [prerelease protection](https://github.com/link-foundation/python-ai-driven-development-pipeline-template/issues/196), terminal dependency coverage and explicit handling of failed comparisons. No live Python package is distributed here. |

The scan includes docs, examples, lockfiles, tests and non-CI assets. The workflow review covers all 26 upstream YAML files plus 11 local files. `meta/gates*.log` are the raw JS template checker results. `templates/workflows.tsv` independently parses the jobs, events, dependencies and timeouts with Bun YAML. All local gates cover every other job. Five upstream files without a named pipeline-status job are workflow_call helpers. Two independently triggered JS workflows are covered by [existing issue 428](https://github.com/link-foundation/js-ai-driven-development-pipeline-template/issues/428). The Python release workflow lists all 15 dependencies across multiple lines. The JS text parser incorrectly flagged them all. [Report 435](https://github.com/link-foundation/js-ai-driven-development-pipeline-template/issues/435) includes a minimal reproduction. Neither the Rust nor Python template uses the JS zero-package conflict classifier. No upstream project had the agent's Qwen pin and archived project combination.

### Guide coverage and decisions

| Principles | Local control |
| --- | --- |
| 1, 5, 7 · scope, job order, tested merge | Relevant paths, last green base and fresh merge simulation, draft and ready matrices, lint before heavy tests. Only repository policy needs the clone fixture. Security scans the event commit. |
| 2, 3, 4, 8 · size, formatting, lint and hooks | 1,500-line guard, Prettier, ESLint with zero warnings, rustfmt, Cargo checks and staged hook including shared scripts. Use existing JS and Rust tooling for release checks. |
| 6, 9, 10 · versioning, publishing and concurrency | Changesets and Rust fragments, version guard, separate manual and automatic publishers, artifact recovery, bounded retries, shared non-cancellable main writer and rebase checks. Preserve PR checks without release credentials. |
| 11, 12 · secrets and documentation | Secretlint, documentation validation, link report and archive checks. Record tree metadata instead of adding more active template projects. |
| 13 · native images | This project distributes npm and Cargo packages. No live image publication, desktop app, Python wheel or Pages deployment exists. Keep native OS jobs and package checks. Template container, installer and preview jobs would create new distribution targets. |
| 14, 15 · workflow and dependency auditing | Docker actionlint, zizmor, CodeQL for Actions, JS/TS and Rust, dependency review, npm lock audit and Cargo audit denying warnings. Keep real lockfiles discoverable and archival copies inert. |
| 16, 17 · credential checks and external changes | Probe credentials on main, keep PRs independent of publisher settings, distinguish genuine outages from absence, separate freshness and live model catalogues from deterministic tests, and rerun only proven runner acquisition failures. |

## Reproduction and verification

Run from the repository root with JS dependencies installed. The release replay is pinned to this 0.33.0 source tree and requires the version commit in local history. It injects an npm response and a scratch gh executable. No package, tag or release is published.

```sh
bash experiments/issue-366/recursive-clone.sh
bash experiments/issue-366/recovery.sh
(cd js && bun test ./tests/{ci-audit-366,github-release,ci-scripts,crates-auth,crates-workflow,workflow-policy,ci-audit-340,ci-audit-359,ci-security-359,dependency-freshness,check-pipeline-status,release-safety}.js)
node scripts/check-file-size.mjs
node scripts/validate-docs.mjs
```

The original five-minute window failed the virtual-clock replay with a single successful upload and delayed visibility. Six cases failed before the npm fix (`meta/publish-before.log`). The final focused logs contain 169 passing tests plus two Cargo workflow tests. The clone replay uses only file URLs and checks both the automatic path and explicit checkout. Reproduce the original failure by copying the fixture and the original .gitmodules from e434f9f into a separate scratch checkout and running the fixture there. Full builds and operating system matrices run on [the PR](https://github.com/link-assistant/agent/pull/367).

To reproduce the comparison, place clean checkouts of the three linked repositories under a common directory as js, rust and python, at the respective SHA files. Set ROOT to that directory. The comparison includes tracked source outside dev/log.

```sh
python3 experiments/issue-366/audit.py "$ROOT"
bun experiments/issue-366/workflows.mjs "$ROOT"
node "$ROOT/js/scripts/check-status-gate-covers-all-jobs.mjs" .github/workflows/*.yml
```

### PR verification follow-up

In [macOS job 164530079007](https://github.com/link-assistant/agent/actions/runs/53128671309/job/164530079007) at f13aa56, one of 1,391 tests failed. See `pr-logs/macos-164530079007.log.gz` lines 1593–1620. The direct completion test reached model resolution at 11:30:55.390 and then lost the child with exit 137 at its 15-second SIGKILL deadline (15,231.88 ms elapsed). The next request took 8,821 ms. There was no provider error. The runner did not record a stack at termination, so the reason for the precise length of that stall remains uncertain.

The next cold operation in that path initializes the o200k vocabulary for “Hello”. With the new opt-in `LINK_ASSISTANT_AGENT_TRACE_STREAM=1` lifecycle events, the direct test on the original fixture fails the isolation assertion (`pr-logs/bpe-before.log.gz`). The trace shows tokenizer.load and tokenizer.ready before system.environment. Three mock gateway suites now use a child-only Bun preload for token counting. It uses the application's existing estimate and preserves the request, context and response checks. The dedicated tokenizer test now requires the exact real BPE result. Production counting and deadlines are unchanged.

The related compaction test also exceeded Bun's local default five seconds with the ordinary catalogue refresh path (`pr-logs/network-before.log.gz`). It passed in 186 ms using an explicit empty catalogue. The four suites now use that offline input and gateway caches are separate from session data. Run the following in js. The result was 69 passes and 291 assertions (`pr-logs/bpe-after.log.gz`).

```sh
bun test ./tests/completion-options.ts ./tests/provider-session-id.ts ./tests/structured-output.ts ./tests/token.ts ./tests/compaction-model.ts
```

### Live verbose HTTP gate

[Job 164530078887](https://github.com/link-assistant/agent/actions/runs/53128671309/job/164530078887) on the same revision found another false negative. See `pr-logs/verbose-164530078887.log.gz` (selected HTTP details redacted, original line numbers). At 11:46:50 UTC lines 1469, 1506–1517, 1676–1681 and 1712–1717 record verbose mode, a chat POST, HTTP 503 and its body. Disabling 429 retries leaves server-error and SDK retries active. Lines 10241–10245 scheduled another retry. The test reached its 110-second child deadline, then reported zero bytes at 10248 and failed at 10268. The agent had logged the exchange within two seconds.

The reproduction in [command-stream 279](https://github.com/link-foundation/command-stream/issues/279) isolates the lost capture. The kill path constructs a result with empty stdout. Waiting longer still couples this logging test to provider availability. Keep the live request and check the first complete chat exchange by caller, call number and URL. Drain stderr concurrently, scan the captured output for exposed keys, and stop and reap the direct child when all three records arrive. Missing logs still fail, an unrelated successful catalogue request cannot satisfy the check, and release jobs still depend on it. No production retry setting changed.

Run `cd js && bun test ./tests/verbose-http-log.js`. Eleven tests passed including a real CLI against a local persistent 503, with one request and full log checks (`pr-logs/verbose-after.log.gz`). The Rust counterpart checks help and dry-run behavior and has no live retry loop.

The completed JS run is archived as `pr-logs/js-53128671309.log.gz` with the same HTTP redactions. Lines 12115–12135 and 16906–16928 show the two failures. The terminal gate names both at 20734. On 2cb447c, [the live provider again returned 503](https://github.com/link-assistant/agent/actions/runs/53135251196/job/164553894180). All eleven logging checks passed in 1.63 seconds (lines 592–611 of the corresponding job log). The [macOS completion case](https://github.com/link-assistant/agent/actions/runs/53135251196/job/164553894236) passed in 1.63 seconds as well. All three OS suites finished with zero failures. After integrating [PR 368](https://github.com/link-assistant/agent/pull/368), the combined six suites passed 90 tests including the new checkpoint cases (`pr-logs/merged-tests.log.gz`). The recovery replay reads the original manifest and changelog from Git, so subsequent version bumps can still exercise this specific gap.

### Dependency changes during verification

npm recorded Hono 5.0.8 at 12:47:49 UTC on January 1 (`pr-logs/hono-published.json`). [The next freshness check](https://github.com/link-assistant/agent/actions/runs/53141477878/job/164559994670) at 12:57:46 flagged the inherited 5.0.7 pin on line 512 of `pr-logs/npm-164559994670.log.gz`. Updating the range and both lockfiles left `npm outdated --json --prefer-online` empty (`pr-logs/hono-after.json`). The expanded lockfile check, freshness and completion suites passed all 28 tests with 145 assertions (`pr-logs/hono-tests.log.gz`).

### Main release during PR review

[The main release job](https://github.com/link-assistant/agent/actions/runs/53140087769/job/164566313591) on ca6af2c restored [js-v0.33.0](https://github.com/link-assistant/agent/releases/tag/js-v0.33.0) at 13:19:16 UTC. The GitHub API confirmed the original target e434f9f, stable public state and npm badge (`pr-logs/js-v0.33.0.json`). Three seconds later the workflow committed 0.34.0 at a5cbbdd. After integrating that commit, the historical replay still rejected the lost update, recovered the release, and recognized the completed state. The release, freshness and audit suites passed 33 tests with 177 assertions. See `pr-logs/034{replay,tests}.log.gz`.

The [npm lifecycle API](https://github.com/npm/api-documentation/blob/5355f8e981b2fa42aad8999db8d6ee739f954750/api/registry.npmjs.com/package-version-status.yaml) distinguishes automatic validation from waiting for manual approval. The endpoint requires publishing rights and can mask authorization failures as 404. A [similar npm report](https://github.com/npm/cli/issues/9889#issuecomment-7637814576) and [Changesets 2404](https://github.com/changesets/changesets/issues/2404) explain why a retry can conflict during validation. The original logs lack a lifecycle response. A delay of this kind is consistent with validation, and consumer visibility can be checked without retaining a publisher token. A maintainer investigating an exhausted window can check the version status on npm before attempting another write.

On the same run Changesets logged success for 0.34.0 at 13:19:26.822 UTC and npm recorded it at 13:23:34.377, a 247.555-second gap. Main verified it at 13:23:57 on attempt 12 of 13. See lines 554, 650, 670–681 and 740 in `pr-logs/release-164566313591.log.gz`, `pr-logs/npm-time.json` and `pr-logs/js-v0.34.0.json`. The PR verifier ran independently from 13:20:34, receiving eight 404s before confirming the exact name and version on HTTP 200 at 13:23:43 (`pr-logs/verify-live.log`). Run `NPM_REGISTRY_DEBUG=1 node experiments/issue-366/verify-live.mjs 0.34.0` for the read-only check. A replay after publication should succeed at the first probe. Neither the verifier nor the recovery fixture uploads anything.
