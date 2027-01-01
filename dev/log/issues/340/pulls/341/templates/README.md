# Archived template manifests

The filenames of captured manifests and locks under `files/` carry an extra
`.snapshot` suffix to keep dependency tools from treating these copies as
live projects. Remove that suffix in a temporary copy when reproducing the
original comparison. The contents and recorded Git blob IDs are unchanged.
See [issue 366](https://github.com/link-assistant/agent/issues/366).
