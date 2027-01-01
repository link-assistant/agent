At aebec09f5ea1d372ef7b4802e9919c60d636d438 Changesets' normal zero-count status contains the substring used by `isAlreadyPublishedError`. A later authentication failure can enter the long verification loop even with `nonRetryable` set. We observed this status line in [agent run 53120952224](https://github.com/link-assistant/agent/actions/runs/53120952224) and simulated the error below.

From the template checkout run

```sh
node --input-type=module <<'JS'
import { publishWithRetry } from './scripts/publish-retry.mjs';
const error = Object.assign(new Error('HTTP 403'), {nonRetryable: true});
let probes = 0;
const result = await publishWithRetry({
  publish: async () => ({success: false, output: '0 packages are already published.\nnpm error 403', error}),
  verify: async () => { probes++; return false },
  sleepFn: async () => {}
});
console.log(probes, result.error.message);
JS
```

Expected zero probes and the original HTTP 403. Actual result follows the verification exhaustion path. A successful probe could even mask the authentication error.

As a workaround, strip that status line from classifier input while preserving the raw log. In scripts/publish-retry.mjs exclude zero-count summaries before matching generic “already published”, retain explicit EPUBLISHCONFLICT and staged-version cases, and test that non-retryable errors with that summary return immediately. See [agent PR 367](https://github.com/link-assistant/agent/pull/367).
