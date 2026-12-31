# Why the Rust release stopped on December 31, 2026

[Issue 359](https://github.com/link-assistant/agent/issues/359) · [PR 360](https://github.com/link-assistant/agent/pull/360)

The macOS job never acquired a hosted runner. The strongest evidence is GitHub's failure annotation in `main/163964789346.annotations.json`, corroborated by runner ID zero, empty runner name and zero steps in `main/rust-attempt.json`. The accompanying notice identifies ARM capacity pressure. A slower compiler, failed assertion or test timeout cannot account for a job that never started. The missing log is expected. We cannot determine the internal scheduler's reason beyond GitHub's annotations.

## Sequence and reproduction

Times are UTC. Log line numbers refer to decompressed files. For example, run `gzip -dc main/163973445267.job.log.gz | sed -n '188,191p'` here.

| Time | Run on main | Observation and follow-up |
| --- | --- | --- |
| 08:07:27 | 52928647353, 2717f93 | Dependency Freshness succeeded with direct npm drift (969–1029) and a cargo-binstall provenance warning (406). Update both JS locks, check parser compatibility and verify the cargo-outdated archive digest. |
| 11:16:33 | 52954800489, 169b162 | Rust started alongside six other workflows. Preflight and lint passed. |
| 11:42:34–12:02:07 | 163964789346 | macOS spent 19m33s without a runner. The Actions job-log endpoint returned BlobNotFound. The ZIP preserves the available attempt logs, the individual job files preserve the API responses and the CLI run log is partial. |
| 11:45:31–11:46:54 | 163964789436 | The Ubuntu matrix leg passed on the same commit. |
| 11:47:59–11:51:17 | 52954800449 | JS released 0.32.0 as 947a284. The issue names this latest commit. The failing Rust run began on its parent. JS also logged an obsolete Secretlint preset (1177) and the expected peer mismatch from the parser reproduction (11725–11733). |
| 12:02:16 | 163973445267 | The aggregate received test=failure (188–191). Build and release were blocked correctly. Keep that protection and recover at the run level. |
| Same push | 52954800511 | Security passed despite Cargo warnings (213–224), nine npm findings (456), two Rust probes without a manifest (2010–2011) and open CodeQL alerts (codeql-before.json). See below. |
| Same push | 52954800336, 52954800338 | Links reported zero errors across 283 inputs. Workflow checks passed. Keep both required, with checks for skipped jobs. |
| Same push | 52954800357, 52954800503 | Free Model Drift reported no missing entries in either catalogue. Default model validation passed. Keep provider drift and static catalogue validation separate. |

To reproduce offline, run `cd js && bun test ./tests/runner-recovery.js` from the repository root. The fixture replays the run, job pages and GitHub annotations, including the failed terminal job. The original pipeline stopped there. The test now expects one failed-jobs POST, with negative cases for mixed failures, stale runs, cancellation, malformed data and the attempt limit. No credentials or runner shortage are necessary.

## Requirement and decision record

The complete request is in `issue.json`. The issue comment and sub-issue lists were empty. The PR conversation recorded a work session followed by an automated restart for a failed Pipeline Status. There were no inline comments or reviews. Related agent changes are preserved in `pr338.json` and `pr341.json`.

1. **Diagnose all eight runs and prevent recurrence.** Increasing job timeouts cannot allocate a runner. Retrying every failure could hide a test regression or repeat publishing. Adapt the templates' completed-run listener to the ten source workflows. Check the latest attempt, SHA, branch, event, pagination, runner identity and annotation. Permit only the expected dependent status failure. Request at most two [failed-job reruns](https://docs.github.com/en/rest/actions/workflow-runs#re-run-failed-jobs-from-a-workflow-run). Keep the default-branch checkout trusted and grant Actions write only to recovery. Full PR checks use macOS Intel after the second incident below. Main and manual dispatches start on ARM. The first automatic retry changes architecture and the second targets macOS 26 Intel. Assigned runners with no steps require inspection. Enable PIPELINE_STATUS_VERBOSE=1 for additional diagnostics. The listener can receive live events only once installed on main.
2. **Compare the complete JS, Rust and Python templates, in order.** See the inventory below. Apply shared practices to the full workflow set. Preserve existing release paths and manual live-provider tests. Check the event policy with workflow-policy.js, check-pipeline-status.js and ci-audit-359.js.
3. **Report shared defects.** All three templates already have infrastructure recovery. Their related issues are indexed in the three related JSON files. The JS template's own coverage script exposed two unguarded workflows (js-gates.log). [Upstream issue 428](https://github.com/link-foundation/js-ai-driven-development-pipeline-template/issues/428) includes the commands, workaround and implementation proposal. Agent checks every workflow including recovery. Existing upstream dependency reports are saved under opencode, opentui and from-mem. Avoid duplicate reports for previously tracked behavior.
4. **Apply the linked CI/CD guide and complete the changes together.** The table below maps all seventeen sections of the collected guide to this repository. The JS changeset and Rust changelog fragment prepare patch releases. No publication or paid provider call is part of the reproduction.

## Template inventory and applicability

Each .tree file starts with the Git tree ID and GitHub's truncation flag. The remaining lines enumerate all blobs. Extract those revisions under js, rust and python in a temporary directory and run `python3 experiments/issue-359/compare-templates.py DIRECTORY` at the agent root. The comparison rejects incomplete archives. Inspect `gzip -dc comparison.tsv.gz` for each file's path, digest, line count, local match, action/script and policy differences, plus agent-only workflow, hook and script paths. Candidate matches by name and purpose are an index for review. A dash means no direct counterpart. Feature differences alone do not establish a defect.

| Template | Files / matched paths | Workflow and script decisions |
| --- | --- | --- |
| [JS](https://github.com/link-foundation/js-ai-driven-development-pipeline-template) | 591 / 69 | Adapt release, npm-lock-audit, recovery, security, workflows and links into js.yml and shared checks. Reuse GitHub API, SARIF and package-size checks. The example app and two JavaScript-first example/gate workflows assume generated products or separate language ports. Agent independently releases both implementations. |
| [Rust](https://github.com/link-foundation/rust-ai-driven-development-pipeline-template) | 398 / 44 | Map release, dependency-audit, infrastructure recovery, security, workflows and links to rust.yml and shared jobs. Use the existing crates preflight, fragments and publication recovery with package measurement. There is no desktop release or generated JavaScript-first example/gate pair here. |
| [Python](https://github.com/link-foundation/python-ai-driven-development-pipeline-template) | 359 / 36 | Apply recovery, docs, links, workflows, security, dependency audit, freshness and release controls through the shared scripts. Python files are supporting material. No Python distribution, PyPI credentials or configured Dependabot queue exists here. |

The local model catalogue, drift, model tests and integration workflows add product-specific coverage. Every source remains monitored. Template fixture applications, example languages, deployment targets and registry-specific scripts are retained in the comparison for traceability.

| Guide sections | Implementation and verification |
| --- | --- |
| 1, 5, 7 | Detect affected packages on the merge checkout. For pushes compare against a successful ancestor so a failed push's changes remain covered. Run inexpensive checks before tests and builds. Exercise draft Linux and full ready/updated PR selections separately. |
| 2, 3, 4, 8 | Retain source line limits, Husky hooks, Prettier, ESLint, rustfmt and Clippy. Measure the packed npm tarball and Cargo package before publishing. Reject malformed measurements. |
| 6, 9, 16 | Verify release metadata and credentials before expensive builds, preserve automated and manual publishing, and offer checks-only dispatch. Retain registry checks, rebase retry and release recovery. |
| 10 | Only superseding synchronize checks share cancellation groups. Ready runs, dispatch and main keep separate identities. Verify direct needs and required results, including skipped, timed out and cancelled jobs. |
| 11, 14 | Use Secretlint's built-in rules, workflow lint, shell checks, zizmor and CodeQL with explicit report validation. Recovery reads API data without executing PR code. |
| 12, 13 | Validate docs and links. Use native hosted platforms for tests. No container image build or publish workflow exists to split by architecture. |
| 15, 17 | Audit locked dependencies separately from freshness, compare dependency changes where available, and distinguish advisory, registry, provider, runner and code failures. |

## Other failures found while validating

- Cargo allowed warnings for [unmaintained chrono](https://rustsec.org/advisories/RUSTSEC-2026-0543.html) and yanked pin-project-lite 0.2.17. Use time for the UTC year, update the lock to 0.2.19 and deny audit warnings. Add a manifest for both standalone Rust probes so CodeQL can extract them without running hanging experiments.
- Compare npm-before, npm-intermediate and npm-after. Refresh direct packages and remove unused UI dependencies. Narrow transitive overrides to avoid breaking command-stream's newer cross-spawn. The final audit has zero findings. Verify the current parser and 0.25.10 with `bun experiments/issue-322/verify-bash-parser.mjs` (packed-parser.log).
- Uploaded CodeQL results could leave a green check with findings. Repair the two predictable-ID sites, unsafe process invocation and release badge matching. Check SARIF for each language. See security-before.log, ci-security-359.js and PR log 53001763967 lines 2471, 4197 and 6013.
- PR log 52967861116 line 684 and graph.json show HTTP 403. GitHub did not distinguish token access from repository configuration. On PRs explain missing access and retain mandatory npm and Cargo audits. On main fail with instructions to enable Dependency graph and check contents read access. Rate limits and malformed data remain errors. DEPENDENCY_GRAPH_DEBUG=1 adds the request ID without exposing the response body. See 53001763967 line 597.
- Four red PR checks at e01976b came from two causes. PR log 52969987549 lines 931–933 and 1140 showed zip.js 2.33.0 overtook 2.32.0. Update both locks. Log 52969987691 lines 1781–1782 and 2030 showed two missing braces in runner-recovery.js. Fix the fixture. Both terminal jobs propagated their respective failures.
- All eight draft workflows passed at 6a93c45 (pr/validation.json). PR log 53001763946 lines 4246–4249 still listed four model-resolution TODOs. Exercise those with a local provider fixture (model-validation.log, 21 passing). The remaining authenticated-host check is conditional on a real caller session. Keep the offline contract fixtures. See focused.log for 142 passing checks across nine files.

The main and PR folders preserve run metadata and compressed logs. Artifacts contain the available link and drift reports. Later live validation is attached to [the PR checks](https://github.com/link-assistant/agent/pull/360/checks) so recording a successful head does not itself change the commit under test.

## Follow-up after the log upload

All ten runs at 127e857 passed. At 17:08:15 UTC a separate automation commit 5397d50 added session logs. A pull request's path filter sees the whole branch diff, so the synchronize event ran both full pipelines again. Seven of eight runs passed (pr/log-push.json). The [JS run](https://github.com/link-assistant/agent/actions/runs/53005554152) reproduced the original Rust incident on another platform matrix.

- At 17:09:33 GitHub queued job 164122759704. Windows and Linux passed with zero failures (pr/53005554152.log.gz lines 7551–7553 and 9987–9989).
- At 17:24:34 GitHub cancelled macOS with no runner and no steps. The annotation confirms failure to acquire a hosted runner and warns of ARM capacity constraints. The CLI reported a missing log and stopped there. The ZIP includes the remaining jobs. In pr/164130185786.job.log.gz lines 208–211 the aggregate correctly fails the test matrix at 17:24:41.
- The trusted workflow_run listener [requires installation on the default branch](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run). Its absence on main explains why it could not rescue the PR introducing it. Replaying pr/js-run.json with the attempt and both check annotations requests exactly one failed-jobs rerun.

A manual rerun could re-enter the same queue. Exempting log pushes could miss real changes elsewhere in a PR. Keep every test required and start full JS and Rust PRs in the [macOS 15 Intel pool](https://docs.github.com/en/actions/reference/runners/github-hosted-runners). Main and explicit dispatches retain ARM first. Keep manual reruns on their original architecture. On confirmed acquisition failure the bot changes to the other macOS 15 pool, then macOS 26 Intel as in [JS template issue 408](https://github.com/link-foundation/js-ai-driven-development-pipeline-template/issues/408). A retry changes the test architecture or image, so its results apply to that runner. Check the actual label in the job details. No hosted capacity is guaranteed and exhaustion stays red.

Run `bun test ./tests/runner-recovery.js ./tests/workflow-policy.js ./tests/check-pipeline-status.js` under js. GitHub's [Actions expressions library](https://github.com/actions/languageservices/tree/main/expressions) evaluates the real YAML against event, actor and attempt combinations. All three routing tests failed before the change (pr/before.log). All 51 focused checks then passed (pr/after.log). The replay tests cover both recorded incidents independently of runner availability.

Changing architectures exposed another risk. The Cargo caches include rust/target, so an OS-only key would let an Intel job restore ARM build output. Follow the Rust template test job and include runner.arch in exact keys and every restore prefix. Separate debug and release caches to keep the debug prefix from matching release builds. The additional workflow-policy.js test failed on the old keys (pr/cache-before.log). All 52 focused tests passed with the new keys (pr/cache-after.log).
