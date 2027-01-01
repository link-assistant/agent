A timed command can print a complete response to the terminal but return empty stdout. This caused [a release gate](https://github.com/link-assistant/agent/actions/runs/53128671309/job/164530078887) to report missing output when a provider returned repeated HTTP 503 responses.

## Reproduction

On Linux, Bun 1.5.0, command-stream 4.1.0, run from a project with the package installed.

```sh
bun -e "import { sh } from 'command-stream'; const r = await sh('printf logged-response; sleep 2',{timeout:300}); console.log(JSON.stringify({code:r.code,stdout:String(r.stdout),stderr:String(r.stderr)}))"
```

I see the following output.

```text
logged-response{"code":143,"stdout":"","stderr":"Process killed with SIGTERM"}
```

I expected the failed result to retain the prefix in stdout alongside the signal and nonzero exit code. Keeping a partial diagnostic matters even when a process cannot complete.

## Workaround and proposed change

Read the child's streams while it runs and retain the chunks independently. For a test that needs a single HTTP exchange we can stop as soon as the matching request, response and body arrive.

In [the runner kill path](https://github.com/link-foundation/command-stream/blob/main/js/src/$.process-runner-stream-kill.mjs#L392-L399), the result explicitly sets stdout to an empty string. Consider retaining the existing bounded capture buffers through termination and using them when constructing the signal result. Preserve captured stderr separately from the termination reason. Add a timeout test with a known early write, a late write and a signal assertion. If clearing output is intentional, please document this exception and the supported way to retain a partial result.
