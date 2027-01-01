# Astrowani free chat: case routing and evaluation

## What changed

1. Treat consecutive customer bubbles as one thought. Determine the current topic instead of prioritizing one keyword from the whole chat.
2. Route by answer intent: timing, outcome, verification, decision, chart, remedy, clarification, or a direct safety/identity response. Track reported context separately from suspicions. These are conversation cues, never a diagnosis or a claim that astrology can establish facts.
3. The model sees a compact response plan and one relevant example. It answers what can be answered before asking a factual follow-up. Identity and detected imminent-risk statements have a local fast path. The mobile offline path no longer falls back to the previous scripted remedy tease.
4. One complete optional devotional practice, when requested. No invented private facts, guaranteed outcomes, split-for-paywall steps, or artificial checking delay.

## Evidence for chat style

Local aggregate of the supplied paid-chat export: 149 chats, 1,629 customer text bubbles, 2,052 astrologer text bubbles. 119 chats contained consecutive customer messages; 49.8% of customer text bubbles were at most 25 characters. Astrologer median was 25 characters; 99.4% were 80 characters or fewer, and 5.9% contained a question mark. Question marks are a proxy, not a count of questions. These metrics describe this paid sample, not a retention result or a strict target. A late, explicitly requested optional practice for a known topic can take a local no-model path so a timeout does not swallow the answer.

Public format references: [KC Pandey live Prashna Kundali Q&A](https://www.youtube.com/watch?v=DZwYIuCnQYc), [free Kundli live multi-topic Q&A](https://www.youtube.com/watch?v=_VWoXmqzRTM), and [Shailendra Pandey’s Chaal Chakra viewer call](https://www.aajtak.in/tez/video/astrology-tips-for-marriage-relationship-kundli-shadi-ke-upay-1301094-2021-07-31). The broadcaster’s written recap shows one concrete listener problem, an immediate answer, then a specific next step. Borrow that structure, not prediction certainty or purchases. YouTube listings describe the format; this is not a caption-by-caption study.

## Run locally

From the repository root:

```text
node --test astrowani-backend/scripts/testFreeChatDirector.js astrowani-backend/scripts/testFreeChatAiConversation.js astrowani_customer-main/scripts/testFreeChatFallback.js
node astrowani_customer-main/scripts/testFreeChatQueue.js
```

The integration test invokes the production generate() function with mocked dependencies and provider. No customer transcripts or keys leave the machine. This tests routing and transport, not the quality of a live model’s generated language.

## Before rolling out

Use synthetic role-plays for no-contact, suspected betrayal, family pressure, job uncertainty, two topics in one turn, revisions, repeated requests, and closing. Compare with the old version on the same cases. Have reviewers score whether the first answer addresses the question, whether any user fact was invented, fluency, repetition, unnecessary questions, and whether a misunderstanding required another turn. Compare latency and empty replies with the same model settings. Only then measure real engagement with a small controlled rollout. Measure useful follow-ups and resolution rather than rewarding extra turns alone.


## Live replay input

`docs/ASTROWANI_SYNTHETIC_CHAT_FIXTURES.md` is a six-to-eight-turn synthetic fixture pack for the existing `freeChatEval.js` harness. Use it before involving any real conversations. The initial local private replay exercised 1,141 customer reply opportunities without a router exception; this is a coverage check, not answer accuracy. No real transcript was used for provider smoke testing.

Example (run only with an authorized test model configured):

```text
node astrowani-backend/scripts/freeChatEval.js --in docs/ASTROWANI_SYNTHETIC_CHAT_FIXTURES.md --out D:/Astrowani-Eval/synthetic --models claude:haiku --only Synthetic-1 --parallel 1
```

## Live smoke-test results

Seven matched synthetic turns on the configured Gemini consult key (before the local late-remedy shortcut): Flash-Lite 3.1 answered 7/7, median 2.3 s; Flash 3.5 answered 7/7, median 3.1 s. These are wall-clock observations from a small run, not production percentiles. Flash 3.5 suggested checking for a joining-date extension while waiting on an exam result; Flash-Lite gave a generic priorities answer. The larger model was not consistently better: it dropped a useful detail after a topic switch and asked an unnecessary follow-up in the correction case. A separate Sonnet role-play also preserved context but is not part of the matched Gemini comparison.

Recommendation: retain the small model as the default while testing a larger model on ambiguous, multi-constraint decisions. Do not add another model call to routine answers. A live pass through the normal key order saw HTTP 402 on the first route and a timeout on a late remedy; the latter is now covered by the local reply when appropriate. No production settings were changed.

Final Flash-Lite recheck after tightening the decision instruction: the job/exam reply named the concrete comparison (joining deadline versus result date), and a late known-topic devotional request returned locally with zero provider attempts. The relationship-verification reply still used formal wording, so naturalness remains a manual review item. Final local verification: 17 director/integration/fallback tests plus 26 mobile queue checks passed.

## Tone revision

The live tests above predate the hope-first voice revision. Ordinary readings now use a small detail the customer shared, followed by what is still open. A complete optional practice can be offered once near closing in eligible ordinary chats; it is never presented as a cause of the outcome. No ritual on silence, after an opt-out, or in safety-sensitive turns. Generic coaching was removed from the default voice.
