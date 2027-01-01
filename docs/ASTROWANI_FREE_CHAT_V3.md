# Free Chat V3

The backend now uses [V4](ASTROWANI_FREE_CHAT_V4.md) by default when AI is enabled. Set `FREE_CHAT_ENGINE=v3` to reproduce this earlier path.

V3 uses the existing five-minute free-chat endpoint. No database migration or extra model call is required. The admin AI enable switch, model order, persona and `sendProfile` switch still apply. Check saved style instructions before rollout because older profiles may still describe the original assistant.

## How it works

- The app groups rapid messages and stops an interrupted request, including any remaining bubbles. It sends the visible session history without temporary holding lines. It allows one idle follow-up only after explicit server approval, outside the final minute.
- The backend reconstructs the consultation on every request from at most 160 messages of 600 characters each. Gemini receives the latest 24 messages and up to 12 earlier relevant messages, in original roles. The memory is session-only. It does not create a cross-session customer dossier.
- The director uses a library of 63 scenarios across relationships, trust, marriage, career, money and family. It tracks earlier questions, answers, corrections and changes of subject. A missing detail can justify one question. Short reviewed Hinglish exchanges can run locally. Other replies use the configured Gemini chain. The app has a separate offline fallback.
- Instructions and limited output checks reduce unsupported claims. They cannot guarantee that generated replies are accurate. Scenario routing and question recognition use language patterns and can miss unusual spelling, ambiguous short replies or mixed topics.

## Personal chart configuration

The server uses the existing `JYOTISHAM_API_KEY` and optional HTTPS `JYOTISHAM_API_BASE_URL`. Set `FREE_CHAT_KUNDLI=false` to disable this path. With the key present and profile sharing enabled, an eligible request can consume a Jyotisham API credit independently of the customer's wallet. It does not purchase a report. No live deployment or admin setting changes were made.

Open-Meteo receives the city name. Region and country are matched locally. An unambiguous result supplies coordinates and the historical UTC offset. Jyotisham receives the saved birth date, time, coordinates, timezone offset and language. The model receives only allow-listed D1 planets, houses and signs relevant to the topic plus an optional first name and chat history. Birth details typed directly in messages remain part of that history. Dasha, transits, divisional charts and partner matching are not calculated.

Lookup and chart requests share a two-second deadline. In-flight requests and successful chart facts are reused per hashed birth profile for 15 minutes in each server process. Failures are cached for one minute. Missing birth time, ambiguous location or DST, provider errors and missing credentials skip the reading.

## Verification

Run in the repository root with a modern Node version.

```powershell
node --test astrowani-backend/scripts/testFreeChat*.js astrowani_customer-main/scripts/testFreeChat*.js
```

For an opt-in live run, provide `GEMINI_API_KEY_CONSULT` through the environment and run the following. This consumes model quota. It sends only invented customers. Optional case names after `--live` select a subset.

```powershell
node astrowani-backend/scripts/simulateFreeChat.js --live
node astrowani-backend/scripts/simulateFreeChat.js --live blocked switch chart-fixture
```

The simulator exercises production generation with a fetch transport, bypassing the database, authentication and analytics. It tries two Flash-Lite models on the consult key, or one model if `FREE_CHAT_SIM_MODEL` is set. It applies the mobile fallback immediately if both fail. The customer takes scripted branches in response to recognisable questions. The clock is simulated. The chart example injects fixed placements. This does not measure mobile typing, device rendering, backend throughput or retention.

A separate private **local-only** routing replay covered 149 paid chats. After excluding intake cards and non-text messages and grouping adjacent customer texts, 1,072 customer turns ran without a routing exception. A scenario was active on 645 turns across 36 distinct scenarios, including short continuations. This measures coverage, not correctness. No paid transcripts were submitted to Gemini.

Before rollout, verify an actual synthetic chart against the existing paid report using an environment with a configured Jyotisham account. Confirm the saved persona and profile-sharing switch, and exercise interruptions on a device. The live Jaipur geocoder was checked, but the local environment lacked the chart provider key and the mobile dependencies.

## Comparing model sizes

The admin model list stays authoritative. To test a single model use `FREE_CHAT_SIM_MODEL=gemini-3.5-flash` and optionally `FREE_CHAT_SIM_TIER=startup` or `product`. The default tier is `consult`. The simulator uses one selected key at a time.

For an optional hybrid deployment, set `FREE_CHAT_COMPLEX_MODEL=gemini-3.5-flash` on the backend and keep the normal lighter models in the existing list. The larger model gets the first attempt only for a chart, correction, returning topic, verification, decision or short follow-up with more than 30 seconds left. The normal multi-model timeout is 4.5 seconds per attempt within the existing 15-second request budget. An explicit admin model override or a preferred model already listed keeps its configured order. Remove the variable to disable the experiment. This can change model spend and time to first reply. The optional branch was tested with a provider failure and a successful lightweight fallback.

The simulations below use the same starting customer scripts. Subsequent inputs can differ because customers react to questions. Local replies include reviewed clarifiers and requested practices. A model-labelled reply can include a server-side wording correction. A model failure triggers the scripted mobile fallback. The single-model test gets up to 15 seconds, whereas the two-model run allows 4.5 seconds per attempt. These are small diagnostic runs, not production latency estimates or a blind preference study.

- [Flash-Lite chain on the consult project](FREE_CHAT_V3_LITE_SIMULATION.md) returned 14 model replies and one mobile fallback. One answer copied a date from an example. That example was replaced and a regression check added.
- [Flash on the consult project](FREE_CHAT_V3_FLASH_SIMULATION.md) returned three model replies. Four timeouts, three service errors and six quota responses triggered fallback. The fallback lost the topic in several cases. The subsequent patch covers those offline relationship, exam, payment and no-contact cases.
- [Flash on the startup project](FREE_CHAT_V3_FLASH_STARTUP.md) returned six model replies. Nine timeouts and one service error triggered mobile fallback. The first answer about Venus was well grounded in the fixture, but its follow-up timed out. The startup run used the revised fallback and result-date guard, so it cannot isolate account effects.

None of the nine successful single-model Flash attempts across the two projects finished within the normal 4.5-second attempt window. Keep the optional override off pending a faster run. The strongest exchanges were targeted questions and returning to a prior topic. Repeated job replies and missed chart follow-ups remain weaknesses during provider outages.
