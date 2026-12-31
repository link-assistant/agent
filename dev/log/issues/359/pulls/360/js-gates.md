During the [agent CI audit](https://github.com/link-assistant/agent/pull/360) I checked the workflow inventory at tree `f9bf9e000908f6acdc5d37ec6257ca21b37adcfd`. Two independently triggered workflows omit the terminal status check that the other workflows use to surface unexpected cancellations. In particular, the recovery job has a five-minute timeout. If it is cancelled before the rerun API call, there is no dependent check to flag the missed recovery. This is a coverage gap found by inspection, not a claim that a timeout has happened here.

### Reproduction

From the template root run

```sh
node scripts/check-status-gate-covers-all-jobs.mjs .github/workflows/rerun-unacquired.yml .github/workflows/javascript-first-example.yml
```

Both produce `no 'pipeline-status' job: this workflow has no terminal status gate`. The regular workflow coverage check omits them.

### Workaround

Inspect the job list on the recovery and example runs, including cancelled jobs. After verifying that no code failure or newer attempt exists, rerun only the affected jobs manually.

### Suggested implementation

Add a read-only status job to each caller with direct needs covering every other job. In recovery, use `always()` together with the same eligibility predicate as the rerun job so successful source runs remain a no-op. Use the trusted default-branch checkout and keep recovery out of its own workflow_run list. Include both workflows in the coverage check and exercise timeout, supersession, intentional skip and normal success with synthetic job results.
