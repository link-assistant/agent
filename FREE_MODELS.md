# Free Models

The agent's default is **Nemotron 3.5 Super VL on Kilo Gateway**. For reliable gateway access, run `agent auth login` and select Kilo Gateway, or set `KILO_API_KEY`. Anonymous access is subject to gateway restrictions.

> **Last checked:** December 31, 2026 against the [Kilo model catalog](https://api.kilo.ai/api/gateway/models) and [OpenCode Zen model catalog](https://opencode.ai/zen/v1/models).

## Quick Start

```bash
agent auth login # Select Kilo Gateway
# Or: export KILO_API_KEY=your_api_key_here
echo "hello" | agent
echo "hello" | agent --model kilo/nemotron-3.5-super-vl-free
```

## Kilo Gateway Free Models

These are the maintained built-in aliases. The gateway may offer additional models.

| Model                          | Agent model ID                     | Gateway ID                               | Context   | Agent output limit |
| ------------------------------ | ---------------------------------- | ---------------------------------------- | --------- | ------------------ |
| **Nemotron 3.5 Super VL (default)** | `kilo/nemotron-3.5-super-vl-free`       | `nvidia/nemotron-3.5-super-vl:free` | 1,000,000 | 131,072             |
| Nemotron 3.5 Lightning         | `kilo/nemotron-3.5-lightning-free` | `nvidia/nemotron-3.5-lightning:free`     | 1,000,000 | 65,536             |

Both support reasoning and tool calls with zero input/output cost.

```bash
echo "hello" | agent --model kilo/nemotron-3.5-super-vl-free
echo "hello" | agent --model kilo/nemotron-3.5-lightning-free
```

Kilo withdrew the free Nemotron 3 Ultra and Nemotron 3 Super (`nvidia/nemotron-3-super-120b-a12b:free`), the former default. `kilo/nemotron-3-super-free` and the bare `nemotron-3-super-free` are kept as a deprecated alias: they run on `kilo/nemotron-3.5-super-vl-free` and log a warning naming the replacement. Switch to `kilo/nemotron-3.5-super-vl-free` to silence it. See [issue #335](https://github.com/link-assistant/agent/issues/335).

The withdrawn `kilo/nemotron-3-ultra-free` and `nemotron-3-ultra-free` aliases also route to `kilo/nemotron-3.5-super-vl-free` with a warning. Kilo marks the free route as eligible for training on prompts. Choose an appropriate provider before sending sensitive data.

The default compaction cascade is:

```text
(kilo/nemotron-3.5-super-vl-free kilo/nemotron-3.5-lightning-free same)
```

Session titles and summaries use the resolved compaction model, falling back to the session model if it cannot be loaded. The default single compaction model is also `kilo/nemotron-3.5-super-vl-free`. Explicit `--model` runs on other providers inherit that provider for secondary calls; explicitly configured compaction models remain authoritative. See [issue #307](https://github.com/link-assistant/agent/issues/307).

## OpenCode Zen Free Tier

Zen's catalog still lists free endpoints, including these maintained entries:

| Model                  | Model ID                               | Context   |
| ---------------------- | -------------------------------------- | --------- |
| Big Pickle             | `opencode/big-pickle`                  | 200,000   |
| Nemotron 3.5 Lightning | `opencode/nemotron-3.5-lightning-free` | 1,000,000 |

**Zen restricts free inference to OpenCode clients.** Agent calls can receive HTTP 403 `FreeTierError` even when an ID is present in the catalog. Agent reports this restriction and does not retry it. These endpoints are excluded from Agent's defaults; use authenticated Kilo or a paid provider instead. See [issue #327](https://github.com/link-assistant/agent/issues/327#issuecomment-6040047705).

## Keyless Providers: gpt4free, Pollinations and Local Servers

These need no account. They are only used when named with `--model`, so they never replace the default. See [gpt4free, Pollinations and local servers](docs/gpt4free.md).

```bash
# gpt4free Interference API on your machine (docker run -p 1337:8080 hlohaus789/g4f:latest-slim)
echo "hello" | agent --model gpt4free/auto

# Hosted gpt4free gateway and Pollinations (public, rate limited)
echo "hello" | agent --model g4f-space/auto
echo "hello" | agent --model pollinations/openai

# Local models
echo "hello" | agent --model ollama/qwen3
```

`agent models gpt4free --discover` lists what the server offers right now; any other model ID is passed through unchanged.

## Finding Free Models

The lists above are maintained by hand. For everything else, ask the catalogue and the providers themselves:

```bash
agent models --free             # free models of the providers you have configured
agent models --free --discover  # include models the provider APIs list right now
agent models openrouter --free --discover
```

models.dev marks 593 models across 80 providers as free (October 22, 2026). Many of them are part of a paid subscription (coding plans, token plans, GitLab Duo) or still need an API key, and listed prices do not guarantee free inference. A model from a live listing counts as free only if the provider reports a zero price or a `:free` / `-free` ID, models.dev lists it at zero cost, or the provider is keyless. See [Model discovery](docs/model-discovery.md).

## Withdrawn Entries

The following former built-ins have been removed rather than silently remapped to a different model:

- Zen: `nemotron-3-super-free`, `nemotron-3-ultra-free`, `minimax-m2.5-free`, `hy3-preview-free`, `ling-2.6-flash-free`.
- Kilo: `nemotron-3-ultra-free`, `nemotron-3-super-free` (kept as a deprecated alias of `nemotron-3.5-super-vl-free`, see above), `glm-5-free`, `glm-4.5-air-free`, `minimax-m2.5-free`, `giga-potato-free`, `trinity-large-preview`, `deepseek-r1-free`.

Earlier withdrawals include Zen's `qwen3.6-plus-free`, `kimi-k2.5-free`, `grok-code`, `minimax-m2.1-free`, and `glm-4.7-free`. `opencode/gpt-5-nano` appears in today's catalog but is no longer advertised as a free compaction default. Availability alone does not establish free pricing.

## Model Routing and Drift Checks

The short names `nemotron-3.5-super-vl-free` and `nemotron-3.5-lightning-free` resolve to Kilo; the deprecated `nemotron-3-super-free` resolves to `kilo/nemotron-3.5-super-vl-free` with a warning. An explicit provider prefix selects that provider.

```bash
cd js
npm run check:model-drift
```

The **Free Model Drift** workflow runs daily, on relevant pull requests, and manually. It checks exact gateway IDs for Kilo aliases (deprecated aliases are skipped; only their targets must be built-ins) and maintained Zen IDs against both live catalogs, fails on withdrawals or unavailable/malformed catalogs, and saves diagnostics as an artifact. It checks availability; authentication, client restrictions, pricing, and successful inference are separate concerns.

The **Model Catalogue** workflow additionally validates the shipped default,
single compaction model, and expanded cascade (including `same`) against the
matching provider's live IDs or non-deprecated models.dev metadata. Run
`bun scripts/check-default-models.mjs` from the repository root to check them
locally. Its offline tests verify JavaScript/Rust parity.

## More Information

- [Full Models Documentation](MODELS.md)
- [All providers](docs/providers.md)
- [gpt4free, Pollinations and local servers](docs/gpt4free.md)
- [Model discovery](docs/model-discovery.md)
- [Kilo Gateway Documentation](docs/kilo.md)
- [Kilo Privacy Policy](https://kilo.ai/privacy)
- [OpenCode Zen Documentation](https://opencode.ai/docs/zen/)
