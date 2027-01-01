Recursive clones of Qwen3-Coder fail on both 0ae30f55e9d6c47ff763c334f99c135ad68915dd and the tree at 33bc6aabd7791ad7b32f7e92104f11f2359ba890. This also stops Dependabot before dependency discovery in repositories using this reference. See [agent run 53021956588](https://github.com/link-assistant/agent/actions/runs/53021956588).

Reproduce in a checkout of either revision with these commands.

```sh
git ls-tree -r HEAD | grep '^160000'
git show HEAD:.gitmodules
git submodule update --init --recursive
```

Git reports a missing URL for qwencoder-eval/instruct/eval_plus/evalplus. Both evalplus (899b2b31) and tree-sitter-python (71778c2a) are gitlinks with no .gitmodules file.

Workaround for consumers is to initialize the Qwen checkout without recursing into its nested submodules. For a parent repo, set the Qwen entry's update mode to none and opt in with git submodule update --init --checkout -- PATH.

Please add .gitmodules path and URL pairs for both links after verifying the source repositories serve those commits, or replace accidental gitlinks with documented install steps. A fresh recursive shallow clone in CI would guard both paths.
