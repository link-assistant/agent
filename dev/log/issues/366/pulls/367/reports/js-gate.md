The gate coverage checker at aebec09f5ea1d372ef7b4802e9919c60d636d438 flags every job in a multiline flow-style needs list. I encountered this comparing all three templates for [agent PR 367](https://github.com/link-assistant/agent/pull/367). The Python template's [release workflow](https://github.com/link-foundation/python-ai-driven-development-pipeline-template/blob/1faab3bb253f4d5188ad05e21edd1a0a7d399dd2/.github/workflows/release.yml#L1081-L1084) is a real example. A YAML parse confirmed all 15 dependencies are present.

From the JS template checkout run

```sh
file=$(mktemp)
cat > "$file" <<'YAML'
name: Test
on: push
jobs:
  lint:
    runs-on: ubuntu-latest
    steps: [{run: echo lint}]
  test:
    runs-on: ubuntu-latest
    steps: [{run: echo test}]
  pipeline-status:
    needs: [lint,
            test]
    runs-on: ubuntu-latest
    steps: [{run: echo done}]
YAML
node scripts/check-status-gate-covers-all-jobs.mjs "$file"
rm "$file"
```

Expected exit 0. Both covered jobs are reported missing. As a workaround use a block list in needs. For a fix, parse the workflow using a YAML 1.2 parser or collect flow lines through the closing bracket before splitting. Test both complete multiline lists and one that really omits a dependency.
