---
bump: patch
---

### Fixed

- Rust releases now try crates.io trusted publishing first and fall back to a token only for missing or rejected credentials. The checks workflow can verify authentication without publishing.
