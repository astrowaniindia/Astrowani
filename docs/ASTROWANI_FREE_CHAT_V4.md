# Astrowani Free Chat V4

V4 is the default generation path when the existing admin AI switch is on. It uses the same endpoint and the same app session cursor as [V3](ASTROWANI_FREE_CHAT_V3.md). No migration is required. Set `FREE_CHAT_ENGINE=v3` on the backend to restore the single-pass director. This work does not change any deployed settings.

## What the two prompts do

[The listening and speaking prompts](../astrowani-backend/src/freeChatConsultation.js) are separate. The first model reads what the customer actually said, identifies the live question and distinguishes what happened from what the customer fears. It writes a short English paragraph for the astrologer. A correction replaces an earlier belief. The note can carry a second topic, a prior answer, a missed question or a preference like “pehle suno”. It has no fixed fields or mood score.

The speaking model sees the actual conversation, optional note, persona and available chart facts. Its job is to write just the next short WhatsApp reply in everyday Hinglish or the customer's Devanagari. It should let a skipped question go, avoid back-to-back questions, use the customer's facts, and give an optional practice only when asked. It should never promise a result or invent another person's feelings. These are model instructions. The output checks catch some violations and cannot establish that a reply is correct.

JavaScript still groups messages, picks historical context, handles safety and identity, gates chart access, and supplies an optional scenario hint. It also handles a narrow set of local answers and outage recovery. The V3 response plan and canned clarifiers no longer lead ordinary V4 exchanges. A greeting or idle turn skips the analyst. A brief repeat such as “pakka?” may reuse a note. “Haan” can change an answer and normally gets a new note. With fewer than 12 seconds left the speaker can answer directly.

## Memory and data flow

- The server keeps up to 512 customer-scoped snapshots per process, each expiring after 10 minutes. The app sends a cursor plus visible changes. A miss requests a full transcript. The notebook is copied on read and saved with the next successful response. Older clients that send only full history do not retain a note between calls.
- The analyst receives up to 18 recent bubbles with a prior note or 80 without one, plus relevant earlier messages. The speaker receives up to 24 recent bubbles plus earlier anchors. The app's session cache is independent of provider token caching. Both models still receive text each turn they run.
- Only the speaker gets the optional first name. Both passes can receive the same allow-listed personal placements when profile sharing is enabled. The existing [chart integration](ASTROWANI_FREE_CHAT_V3.md#personal-chart-configuration) supplies D1 placements. It does not supply dasha, transits, a partner chart or dates. Details typed into visible chat stay part of that transcript.
- The note is model-generated and can be wrong. Neither the app response nor analytics includes a note field. Provider error bodies are discarded on V4. A sharing change clears the previous note. Session expiry, server restart or resync can lose it.

## Inference and checks

The analyst uses the first configured model unless `FREE_CHAT_ANALYST_MODEL` names a Gemini model. The voice uses normal model order and the existing optional `FREE_CHAT_COMPLEX_MODEL`. The analyst has one attempt, capped at 3.8 seconds within the 15-second total. An unavailable analyst or invalid note leaves the speaker with dialogue. A provider safety block ends generation. A voice retry reuses the same note. Usage, provider latency and billing estimates are recorded by role. The app still receives a completed reply.

Run from the repository root. The last two commands use quota and require credentials from the local environment. The benchmark sends fictional dialogue and a fixed chart through a test transport. It bypasses authentication, the database, analytics and the actual chart service.

```powershell
node --test --test-reporter=tap astrowani-backend/scripts/testFreeChat*.js astrowani_customer-main/scripts/testFreeChat*.js
node --env-file=D:/secrets/gemini.env astrowani-backend/scripts/benchmarkFreeChat.js --live lite --paced
node --env-file=D:/secrets/gemini.env astrowani-backend/scripts/simulateFreeChat.js --live transfer
```

## What changed during live testing

The first rapid run hit provider limits. Early replies repeated a question about the exam name. The next prompt explicitly let skipped questions go. In a paced run, a model still requested birth details three times, treated an unanswered question as evidence and suggested a delayed payment without a chart. Changes after that run added a birth-data request filter, tightened ungrounded chart checks and reinforced the distinction between an earlier question and a reported fact.

| Eight fixed synthetic chats | Earlier paced V3 | Paced V4 during development |
|---|---:|---:|
| Customer turns | 28 | 28 |
| Successful model replies | 15 | 25 |
| Local replies | 13 | 2 |
| Mobile fallback | 0 | 1 |
| Analyst successes / attempts | — | 24/26 |
| Provider cache hits / measured calls | 0/15 | 0/49 |
| Median successful model turn | 1.61 s | 3.46 s |
| Estimated model cost per chat | $0.00051 | $0.00209 |

The [earlier V3 benchmark](FREE_CHAT_CACHE_REPORT.md) used more local replies. V4 recorded 19 app session hits across 20 follow-ups. The measured V4 cost excludes two analyst timeouts and one voice network error with unknown billing. Estimates use the repository's token prices. The timing covers both stages when used and excludes mobile animation and pacing between turns. These are short synthetic runs with Gemini 3.5 Flash-Lite on one project. Their results do not establish retention or general conversational quality.

## Targeted replays

After the birth-details filter and prompt edits, three cases ran again. All ten speaker calls returned replies and the dasha turn used the local unavailable-data answer. Eight of ten analyst calls succeeded. All eight follow-ups used the server session, with zero reported provider cache reads across 18 measured calls. Median time for the ten model turns was 3.39 seconds. No birth details were requested in this replay. The chart case used an injected Venus placement, so it tests wording only. The block case overlaps the voice examples and is a regression check.

The first topic-return replay only announced a switch. The final instruction explicitly calls for an answer. A further four-turn replay ended with “rishte ki baat aage badh sakti hai ji”. It returned to the correct proposal, though the reply is still vague. Earlier runs also occasionally assumed facts or asked unnecessary follow-ups. Review those behaviors before a rollout.

A new synthetic conversation tested a correction outside the examples. The customer switched topics before checking the astrologer's recall.

| Customer | Astrologer |
|---|---|
| ek baat suno pehle / mera transfer pune ka tha | pune transfer ki baat hai ji, bataiye usme kya janna hai? |
| sorry pune unka hai, meri posting surat ki hai | acha unka pune hai aur aapki surat, to fir distance wali situation hai ji |
| maine abhi join nhi kiya, wo bol rahe shaadi baad me | joining abhi karni hai ya shaadi ke baad ka plan hai ji? |
| meri posting kahan hai yaad hai? | surat posting hai aapki ji |

The city was correct. The opening could still give the customer more room to finish. Provider times ranged from 3.1 to 6.2 seconds. See the [synthetic runs](FREE_CHAT_V4_RUNS.json) for the fixed benchmark and replays. The interactive transfer case is shown above separately. No private notes or original customer transcripts are in the files.
