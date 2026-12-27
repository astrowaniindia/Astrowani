# Free chat V3 · caching and inference

**Keep Gemini 3.5 Flash-Lite as the primary model.** It was the only model that returned all 15 requested model replies in both runs. The free OpenRouter endpoint was quick when available but could not finish most chats on its own. Flash did not produce a usable reply on either project.

## Same customers, two runs

Eight synthetic chats, 28 fixed customer turns each run. Thirteen replies used reviewed local logic and 15 needed a provider. The customer text was frozen from the earlier Lite simulation. Subsequent model messages and fallback history vary. Every run starts with the same local greeting, outside the measured turns. The pressure case was entirely local.

| Run and provider | Successful / requested | Cache hits / usage records | Cached / input tokens | Median first text | Median completion | Within 4.5 s | Model cost for eight chats |
|---|---:|---:|---:|---:|---:|---:|---:|
| Initial · Flash-Lite | 15/15 | 0/15 | 0/11,427 | 1.336 s | 1.546 s | 15/15 | $0.004131 |
| Initial · Flash | 0/15 | — | — | — | — | 0/15 | unknown |
| Initial · INTELLECT-4 | 2/15 | 0/2 | 0/1,603 | 1.037 s | 1.329 s | 2/15 | $0 on returned usage |
| Paced · Flash-Lite | 15/15 | 0/15 | 0/11,381 | 1.269 s | 1.605 s | 13/15 | $0.004042 |
| Paced · Flash | 0/15 | — | — | — | — | 0/15 | unknown |
| Paced · INTELLECT-4 | 5/15 | 3/5 | 1,536/4,089 | 0.726 s | 0.860 s | 5/15 | $0 on returned usage |

Latency medians include only successful calls. First text means the first nonblank, non-thinking text fragment received by the backend. The app still displays a completed, checked answer. The single-model benchmark allows 15 seconds, compared with 4.5 seconds per attempt in the normal multi-model chain. The initial run sent consecutive requests. The paced run allowed at least 8.5 seconds between provider call starts, excluding that wait from latency. Flash used the consult project first and the startup project second. Flash-Lite used consult both times. This is a small availability sample and does not isolate the effects of pacing or caching.

- Flash returned eight HTTP 503 and seven HTTP 429 responses initially. The second run had three HTTP 503s, eight HTTP 429s and four timeouts. No usage was returned. Failed attempts and timeouts have unknown billing.
- INTELLECT-4 returned HTTP 429 on all 23 failed calls. The free endpoint reported $0 for every success. Only the boundary conversation completed all its provider requests on the paced run. The other complete chat was entirely local.
- The Lite replies were short, sometimes repetitive. On the job case, the model acknowledged tier 2 twice before answering selection. On the chart case, INTELLECT-4 returned five lines for one question despite the two-line preference. The chart was a fixture, not a live Jyotisham lookup.

## Paced run by conversation

The final two model columns show responses divided by requested calls. The Lite cost is the estimated USD cost for that chat. Flash has no observed price per completed chat. INTELLECT-4 is free but its fallback replies are not a model-quality sample.

| Case | Local | Lite calls | Lite input / output | Lite median ms | Lite cost | Flash | INTELLECT-4 | INTELLECT cached tokens |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| blocked | 3 | 1 | 795 / 27 | 1334 | $0.0003060 | 0 / 1 | 0 / 1 | 0 |
| job | 1 | 3 | 2372 / 30 | 1274 | $0.0007866 | 0 / 3 | 1 / 3 | 512 |
| switch | 3 | 1 | 739 / 10 | 1934 | $0.0002467 | 0 / 1 | 1 / 1 | 0 |
| trust | 0 | 3 | 2348 / 53 | 1420 | $0.0008369 | 0 / 3 | 1 / 3 | 512 |
| chart-fixture | 1 | 2 | 1376 / 58 | 4272.5 | $0.0005578 | 0 / 2 | 1 / 2 | 0 |
| money | 0 | 3 | 2267 / 36 | 4190 | $0.0007701 | 0 / 3 | 0 / 3 | 0 |
| pressure | 4 | 0 | 0 / 0 | — | $0.0000000 | 0 / 0 | 0 / 0 | 0 |
| boundary | 1 | 2 | 1484 / 37 | 1283.5 | $0.0005377 | 0 / 2 | 1 / 2 | 512 |

## Cost method

For Gemini, apply [standard global pricing](https://cloud.google.com/model-garden/pricing) to the [returned usage](https://ai.google.dev/api/generate-content). Per million tokens, Lite uses $0.30 uncached input, $0.03 cached input and $2.50 output including thinking. Flash uses $1.50, $0.15 and $9.00 respectively. These estimates exclude free allowances, discounts, retries outside the benchmark, chart calls and infrastructure. OpenRouter cost and cached tokens use its [usage accounting](https://openrouter.ai/docs/guides/guides/usage-accounting).

Lite averaged $0.000505 per conversation in the paced sample, including the fully local conversation. That is about $0.51 per 1,000 conversations at this short mix. Pricing the same 11,381 input and 251 output tokens at Flash rates gives a **projection** of $0.002416 per chat. Flash output length and reasoning usage could differ materially. This is not a measured Flash cost.

## What the caches did

The server stores at most 512 customer-bound transcript snapshots per process for ten minutes. It acknowledges only messages actually shown. The next request sends the unseen tail. On expiry, key mismatch or restart the app retries once with full history. The separate chat persistence endpoint also receives only unacknowledged writes. On Lite, 20 of 20 follow-ups reused snapshots. The paced history payload total fell from 9,246 to 5,963 UTF-8 bytes (35.5%), counting cursor metadata, excluding HTTP headers and fields unchanged across both designs. This is a serialized payload comparison, not a mobile network measurement.

The model request still contains the selected history. Stable rules precede the conversation. Changing turn cues come last. The last successful model and project are preferred within the session when allowed. No provider cache resources containing customer history are created. [Gemini implicit caching](https://ai.google.dev/gemini-api/docs/caching) is opportunistic. The paced Gemini inputs measured just 675–845 tokens. No positive cached-token count was returned. A missing Gemini cached-token field counts as zero reported reads when prompt usage is present. A failed call with no usage is never a cache miss. On INTELLECT-4 the three 512-token reads accounted for 37.6% of measured input. These results do not demonstrate a causal latency improvement.

## Reproduction

For this historical V3 comparison, set `$env:FREE_CHAT_ENGINE='v3'` in PowerShell before running these commands. Remove that variable for [V4](ASTROWANI_FREE_CHAT_V4.md). Use Node 22+ in the backend directory with the appropriate environment file supplied outside version control. No private chats, production database or analytics are used by the harness. Only the requested free OpenRouter model is selected. OpenRouter is a test adapter and is not a production route.

```powershell
node --env-file=D:/secrets/gemini.env scripts/benchmarkFreeChat.js --live lite --paced
node --env-file=D:/secrets/gemini.env scripts/benchmarkFreeChat.js --live flash --paced --startup
node --env-file=D:/secrets/openrouter.env scripts/benchmarkFreeChat.js --live intellect --paced
```

Omit both optional flags for the initial configuration. The simulator uses a fetch transport and production generation logic. The initial run parsed Gemini streams in the adapter. The paced run used the shared backend stream parser. Live provider replies, synthetic inputs, per-turn usage, fallback text and timings are in [the run data](FREE_CHAT_CACHE_RUNS.json). Replaying live consumes quota. No deployment was performed.
