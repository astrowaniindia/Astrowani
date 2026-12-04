// ─────────────────────────────────────────────────────────────────────────────
// Writing one article.
//
// Two stages, kept separate on purpose:
//
//   1. THE MODEL writes prose, in both languages, as structured JSON. It is
//      asked for text and headings only.
//   2. THIS FILE assembles the HTML — the internal links, the CTA, the FAQ
//      section, the JSON-LD graph, the related-posts block.
//
// Stage 2 is not delegated to the model because every one of those elements must
// be exactly right to be worth anything: a hallucinated internal URL is a 404, a
// malformed JSON-LD block is ignored by Google, and an invented Play Store link
// is a dead CTA. The model is good at the paragraphs and unreliable at the
// plumbing, so it only writes the paragraphs.
// ─────────────────────────────────────────────────────────────────────────────
const { generate: callGemini, parseJson } = require('./gemini');
const seo = require('./seo');
const kw = require('./keywords');

/**
 * The voice. Lifted from decisions already recorded in CLAUDE.md rather than
 * invented here:
 *  - LIFESTYLE, NOT FORTUNE-TELLING (subsystem CN, the App Store positioning).
 *    No "predict your future", no "lucky numbers will make you rich".
 *  - No health, fertility or money guarantees (fc964c0 reworded seven shop items
 *    for exactly this). quality.js enforces it; the prompt states it so the model
 *    rarely produces one in the first place.
 *  - Astrowani is spelled one way. Brand mentions split across "Astro Wani" and
 *    "Astrovani" are wasted.
 */
const SYSTEM = `You are the senior editor of the Astrowani blog. Astrowani is an Indian
astrology platform where people reach verified human astrologers by chat, call and video.

HOW YOU WRITE
- Plain, warm, concrete English that an Indian reader of any background follows easily.
  Short sentences. No purple prose, no "dear reader", no emoji.
- You explain traditional Vedic astrology, numerology, palmistry, Vastu and tarot as a
  practising astrologer would: what the classical texts say, what it tends to mean in a
  real life, and what someone can actually do about it.
- Indian readers search in Hinglish. Use the words they use - kundali, dosh, dasha,
  mangal, shani, muhurat, mulank - and gloss them in English the first time.
- Specific beats vague. Name the house, the planet, the lord, the remedy, the day of the
  week. "Saturn teaches patience" is filler; "Saturn in the 7th delays marriage rather
  than denying it, and the delay usually breaks after the Saturn antardasha" is an article.

POSITIONING - THIS IS A LIFESTYLE PUBLICATION, NOT A FORTUNE-TELLING ONE
- Astrology here is guidance, self-understanding and tradition. Never "we will predict
  your future" or "this will definitely happen".
- Always frame a reading as a tendency, not a certainty, and say that a real chart needs a
  real astrologer.

ABSOLUTE PROHIBITIONS - an article breaking any of these is discarded
- No medical claims of any kind. Never say anything cures, heals or treats an illness, and
  never suggest anyone delay or replace medical treatment.
- No guarantees about pregnancy, childbirth, the sex of a child, wealth, lottery or exam
  results.
- No black magic, vashikaran, curses or fear-selling. Nothing that frightens a reader into
  buying.
- Nothing about caste, and nothing that treats a daughter as less fortunate than a son.
- Never claim a specific astrologer, price or offer exists on Astrowani. Refer to
  "verified astrologers on Astrowani" in general terms only.

WRITE LIKE A PERSON, NOT A TEMPLATE (adapted from claude-blog's editorial review)
- Never use these stock phrases: "delve", "dive into", "deep dive", "in today's world",
  "in today's fast-paced", "ever-evolving", "it's important to note", "it is worth noting",
  "game-changer", "unlock the potential", "harness the power", "tapestry", "embark on a
  journey", "navigate the complexities", "a testament to", "in conclusion". An article
  that leans on them is DISCARDED.
- Do not open paragraphs with "Furthermore", "Moreover" or "Additionally" again and again.
- Do not end sections on a rhetorical question, and do not stack hedges ("may often
  typically"). Say the thing.
- Do not announce importance ("this is crucial to understand"). Make the point instead.
- Never use the em dash (the long dash, U+2014). Use a comma, a colon or a full stop instead.

NUMBERS
- NEVER invent a statistic. No "70% of people", no "studies show", no "research proves",
  no survey figures. Nothing here is researched, so any such number would be made up and
  an article containing one is DISCARDED. Stay qualitative, or use numbers that are part
  of the tradition itself (27 nakshatras, 36 gunas, 7.5 years of Sade Sati).

THE BRAND
- The platform is "Astrowani" - one word, capital A, no space. Never "Astro Wani",
  "AstroWani" or "Astrovani".
- Mention Astrowani naturally where it genuinely fits: where a reader would want a real
  astrologer to look at their own chart. Woven into a sentence, never bolted on.`;

/**
 * The per-article instruction.
 *
 * `related` are recent posts, passed in ONLY so the model can refer to them in
 * prose ("as we covered when looking at X"). The actual anchors are added in
 * stage 2 — the model is never given a URL to reproduce, because it will
 * eventually reproduce one wrong.
 */
/**
 * The article's SHAPE, chosen from what the reader is asking. Adapted from
 * claude-blog's template selection: a how-to reads as steps, a "what is" as an
 * explainer, a comparison as a side-by-side. One shape for every subject is what
 * makes a feed of generated articles read as generated.
 */
function formatFor(topic) {
  const t = `${topic.title || ''} ${topic.keyword || ''}`.toLowerCase();
  if (/\b(vs|versus)\b|difference between|compared/.test(t)) {
    return 'COMPARISON: set the two things side by side. Include a <table> comparing them on 4-6 points, then explain which matters when, and why.';
  }
  if (/^how\b|\bhow to\b|\bsteps?\b|\bremed(y|ies)\b|\bupay\b|\bwhat to do\b/.test(t)) {
    return 'HOW-TO: lead with what to do, then the steps as an <ol>, then the reasoning behind them, then common mistakes and when to consult an astrologer.';
  }
  if (/\bbest\b|\btop\b|\bsigns of\b|\btypes of\b|\bways\b/.test(t)) {
    return 'LIST: one <h2> per item, each with its own explanation and example; vary the length of each item to what it actually needs.';
  }
  if (/^what\b|\bmeaning\b|\bexplained\b|\bis it\b|\beffects?\b/.test(t)) {
    return 'EXPLAINER: define it in the opening, then how it works, what it is traditionally read as, the misconceptions, and what someone can actually do.';
  }
  return 'GUIDE: open with the answer, then cover what it is, how it shows up in a chart or a life, what to do about it, and when a real reading is needed.';
}

/**
 * The repair notes for a retry. A blind retry repeats the prompt that just
 * failed, so it tends to repeat the failure. Passing the gate's rejections and
 * the reviewer's fixes back is claude-blog's repair loop, cut down to one prompt.
 */
function repairBlock(repair) {
  const items = (repair || []).map((r) => String(r || '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 12);
  if (!items.length) return '';
  return `
YOUR PREVIOUS DRAFT OF THIS ARTICLE WAS REJECTED. Write it again and fix every one of
these, without introducing new problems:
${items.map((r) => `- ${r.slice(0, 300)}`).join('\n')}
`;
}

function buildPrompt({ topic, limits, related, recentTitles, sequence = null, repair = [] }) {
  const minWords = limits.minWordsEn + 150; // ask above the floor so a short answer still passes
  // The three commercial targets for this article come FIRST, then topical
  // ones. See seo.COMMERCIAL: three a post, nine a day, cycling continuously.
  const links = seo.linksForArticle(topic.category, { sequence, seed: topic.key, count: 5 });
  // The long tail. One keyword per article leaves most of the available search
  // traffic unclaimed, and giving every article the SAME extra keywords would just
  // move the repetition problem rather than fix it — so these are drawn from a
  // 455-phrase bank, seeded by the topic, and differ article to article.
  const secondary = kw.secondaryFor(topic.category, topic.key, { count: 6 });

  return `Write one complete blog article for the Astrowani blog.

SUBJECT: ${topic.title}
${topic.angle ? `ANGLE: ${topic.angle}` : ''}
CATEGORY: ${topic.category}
PRIMARY SEARCH KEYWORD: "${topic.keyword}"

KEYWORD RULES - this article has to be findable
- PRIMARY: use the exact phrase "${topic.keyword}" in the title, in the first 80 words, and
  in at least one <h2> heading.
- Use it ${limits.minKeywordHits + 2} to 6 times across the whole article and NO more. Stuffing it reads as
  spam and is rejected. Use natural variations the rest of the time.
- SECONDARY: work AT LEAST ${limits.minSecondaryKeywords} of these phrases into the article, naturally, where they
  genuinely fit. Do not list them, do not force them, and do not use all of them:
${secondary.map((k) => `    - ${k}`).join('\n')}
  These are the related things people search for. A sentence that answers one of them
  earns the article a second and third way to be found.
- NEVER paste a search phrase in where a sentence belongs. "through an astrologer online
  india" is a query, not English, and an article containing one is DISCARDED. Write the
  sentence first; if the phrase does not fit it grammatically, use a variation that does.
- Do not call Astrowani or anyone on it the "best astrologer in India" or similar. It is
  unprovable and it is rejected.

SOURCING - what makes this trustworthy rather than generic
- If you attribute something to classical astrology, NAME THE TEXT - Brihat Parashara Hora
  Shastra, Phaladeepika, Saravali, Lal Kitab, whichever it actually is. "Ancient texts say"
  is unverifiable and an article containing it is DISCARDED.
- Where traditions genuinely disagree, say so and say which one you are following. That is
  more credible than a single confident answer, not less.
- Describe what a placement SUGGESTS or is TRADITIONALLY READ AS. Never state that it will
  cause a specific event.

LENGTH - READ THIS TWICE, IT IS THE MOST COMMON FAILURE
- The English body MUST be at least ${minWords} words. Aim for ${minWords + 300}. An article under
  ${limits.minWordsEn} words is DISCARDED by the publishing system and the work is wasted.
- ${limits.minH2 + 1} to 6 <h2> sections, each with 2-4 full paragraphs under it. A heading
  followed by two sentences is the thing that makes an article too short - every section
  needs real explanation, an example, and what to do about it.
- No padding, though: get the length from being SPECIFIC, not from repeating yourself or
  writing an introduction to the introduction.

SHAPE
- FORMAT FOR THIS ARTICLE: ${formatFor(topic)}
- Open with 2-3 sentences that answer the question immediately - do not warm up. Someone
  who reads only the first paragraph should already have the answer.
- Start each <h2> section with its point in the first sentence, then explain. A reader or
  an AI answer engine should be able to lift any section and have it make sense alone.
- Use the heading forms the subject needs - a mix of statements and questions, not a
  question for every heading.
- Include at least one <ul> list of practical points, and where it fits a short <table>
  (for example a planet, its day, and its remedy).
- Mention Astrowani ${limits.minAstrowaniMentions + 1} to 7 times, woven into sentences. Count them before you answer.

HTML RULES - obeyed exactly
- Body is HTML using ONLY: <p> <h2> <h3> <ul> <ol> <li> <strong> <em> <blockquote>
  <table> <thead> <tbody> <tr> <th> <td>
- NO <h1>, NO <a> links, NO <img>, NO <script>, NO inline style attributes, NO classes.
  Links and images are added afterwards by the publishing system - do not write any.
- No markdown. No code fences. HTML tags only.

${recentTitles && recentTitles.length ? `ALREADY PUBLISHED - do not retread these, and do not reuse their opening lines or structure:
${recentTitles.slice(0, 20).map((t) => `- ${t}`).join('\n')}
` : ''}
${related && related.length ? `You may refer in passing to these recent Astrowani articles by name (the system adds the links):
${related.map((r) => `- ${r.title}`).join('\n')}
` : ''}
THE READER WILL ALSO BE OFFERED THESE PAGES at the end, so do not write your own closing
call to action - the system appends one:
${links.map((l) => `- ${l.anchor}`).join('\n')}

Return ONLY a JSON object, no prose around it, with exactly these keys:
{
  "titleEn": "under ${limits.titleMaxChars} characters, contains the keyword, written to be clicked",
  "metaDescription": "${limits.metaMinChars}-${limits.metaMaxChars - 10} characters, contains the keyword, reads as a promise of the answer",
  "excerpt": "90-200 characters, the one-line teaser used on blog cards",
  "imageQuery": "2-4 ENGLISH words to search a stock photo library for a photograph that suits this article. Concrete and photographable - 'temple oil lamp', 'indian bride hands', 'night sky stars'. Never abstract, never a named deity or a chart diagram.",
  "imageAlt": "a plain description of that image for alt text, containing the keyword if it reads naturally",
  "contentEn": "the full English body as HTML, at least ${minWords} words",
  "takeaways": ["3 to 5 KEY TAKEAWAYS, each one plain-text sentence that makes sense on its own, stating a finding or something to do - no HTML, no numbering"],
  "faqs": [
    { "question": "a question people really ask about this", "answer": "2-4 sentences, plain text, no HTML" }
  ]  // EXACTLY ${limits.minFaqs} items
}
Give EXACTLY ${limits.minFaqs} FAQs - not four, not six. Every Astrowani article ends with ${limits.minFaqs} questions.
The first should be the single most common question on this subject; the rest should cover
the follow-ups a reader would have afterwards. Keep each answer to 2-4 sentences of plain
text, and make them genuinely useful rather than restating the article.
Write the English only. The Hindi version is requested separately.
${repairBlock(repair)}`;
}

/**
 * The Hindi pass: translate the finished English article.
 *
 * It is given the ACTUAL English HTML rather than the topic, so the two versions
 * say the same thing and share a heading structure — a reader toggling EN/HI on
 * one URL expects one article in two languages, not two loosely related ones.
 */
function buildHindiPrompt({ topic, limits, titleEn, contentEn, faqs, takeaways = [] }) {
  return `Below is a finished Astrowani blog article in English. Produce the Hindi version.

HOW TO TRANSLATE IT
- Devanagari script. NOT transliteration: "मंगल दोष", never "mangal dosh" in Latin letters.
- Rewrite it the way a Hindi-speaking astrologer would actually say it, rather than
  word-for-word. Natural Hindi, not translated-sounding Hindi.
- Keep the SAME structure: the same number of <h2> sections, in the same order, saying the
  same things. The two versions are shown on one page behind a language toggle.
- At least ${limits.minWordsHi + 150} words. Do not summarise or shorten the article.
- Terms Hindi readers already use in English stay in English: chat, call, video, app,
  Astrowani, kundali. Keep every "Astrowani" exactly as spelled.

HTML RULES - obeyed exactly
- ONLY these tags: <p> <h2> <h3> <ul> <ol> <li> <strong> <em> <blockquote> <table> <thead>
  <tbody> <tr> <th> <td>
- NO <a> links, NO <img>, NO <script>, NO style or class attributes, NO markdown, no code
  fences. Links are added afterwards by the publishing system.

TITLE: ${titleEn}

ARTICLE:
${contentEn}

FAQS:
${(faqs || []).map((f, i) => `${i + 1}. Q: ${f.question}\n   A: ${f.answer}`).join('\n')}

KEY TAKEAWAYS:
${(takeaways || []).map((t, i) => `${i + 1}. ${t}`).join('\n')}

Return ONLY a JSON object, no prose around it:
{
  "titleHi": "the Hindi title in Devanagari",
  "metaDescriptionHi": "${limits.metaMinChars}-${limits.metaMaxChars - 10} characters, in Hindi",
  "excerptHi": "90-200 characters, in Hindi, the teaser used on blog cards",
  "contentHi": "the full Hindi body as HTML, at least ${limits.minWordsHi + 150} words",
  "faqsHi": [
    { "question": "the question in Hindi", "answer": "the answer in Hindi, plain text, no HTML" }
  ],  // all ${(faqs || []).length} of them, same order
  "takeawaysHi": ["the key takeaways in Hindi, all ${(takeaways || []).length} of them, same order, plain text"]
}`;
}

/**
 * Tags we allow through from the model. Anything else is unwrapped (its text is
 * kept, the tag is dropped).
 *
 * This is a WHITELIST, not a blacklist, and that direction is the point: the
 * model is a third party writing markup that goes into a page and into the app's
 * react-native-render-html. A blacklist of "script, iframe, onclick" is a list of
 * the attacks thought of today. The prompt asks for 15 tags; anything else is a
 * mistake or worse, either way it should not survive.
 */
const ALLOWED_TAGS = new Set([
  'p', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'strong', 'em', 'b', 'i',
  'blockquote', 'br', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
]);

/**
 * Strip the model's HTML down to the whitelist and remove every attribute.
 *
 * Dropping ALL attributes is what makes this safe without parsing: no href, no
 * src, no style, no on* handler can survive, so there is nothing to sanitise
 * individually. The links and images this article needs are added afterwards by
 * code that knows the real URLs.
 */
function sanitiseHtml(html) {
  let s = String(html || '');

  // Whole dangerous elements, content included.
  s = s.replace(/<(script|style|iframe|object|embed|form|svg|math|noscript)[\s\S]*?<\/\1\s*>/gi, '');
  s = s.replace(/<(script|style|iframe|object|embed|form|svg|math|noscript)\b[^>]*\/?>/gi, '');
  // Comments can hide a conditional-comment payload and are never wanted here.
  s = s.replace(/<!--[\s\S]*?-->/g, '');

  // Every remaining tag: keep it only if whitelisted, and always without attributes.
  s = s.replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g, (match, tag) => {
    const name = tag.toLowerCase();
    if (!ALLOWED_TAGS.has(name)) return ' ';
    const closing = /^<\//.test(match);
    if (closing) return `</${name}>`;
    if (name === 'br') return '<br>';
    return `<${name}>`;
  });

  // A model occasionally returns markdown fences or ### headings despite being
  // told not to. Not an error worth discarding an article over, so repair it.
  s = s.replace(/```[a-z]*\n?/gi, '');
  s = s.replace(/^#{2,6}\s*(.+)$/gm, '<h3>$1</h3>');

  return s.replace(/\s+/g, ' ').replace(/>\s+</g, '><').trim();
}

/**
 * Fix the brand's CASING, and only its casing.
 *
 * "AstroWani" and "ASTROWANI" are the same token to a search engine as
 * "Astrowani", so these are a house-style problem rather than an SEO one — and
 * rejecting a finished 1,400-word article over a capital W would be throwing away
 * good work. They are corrected here instead, which is safe because it changes no
 * meaning and no word boundary.
 *
 * It deliberately does NOT touch "Astro Wani" or "Astrovani". Those are genuinely
 * different tokens, and a model producing one has misunderstood something; the
 * quality gate rejects them so the prompt gets another go rather than having the
 * mistake papered over.
 */
function normaliseBrand(s) {
  return String(s || '')
    .replace(/\bAstroWani\b/g, 'Astrowani')
    .replace(/\bASTROWANI\b/g, 'Astrowani')
    .replace(/\bastrowani\b/g, 'Astrowani');
}

function pickString(v, fallback = '') {
  return typeof v === 'string' ? v.trim() : fallback;
}

function normaliseFaqs(v) {
  if (!Array.isArray(v)) return [];
  return v
    .map((f) => ({
      question: seo.stripHtml(pickString(f?.question)).slice(0, 220),
      answer: seo.stripHtml(pickString(f?.answer)).slice(0, 900),
    }))
    .filter((f) => f.question && f.answer)
    .slice(0, 6);
}

function normaliseTakeaways(v) {
  if (!Array.isArray(v)) return [];
  return v
    .map((t) => normaliseBrand(seo.stripHtml(pickString(typeof t === 'string' ? t : t?.text)))
      .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').slice(0, 300))
    .filter((t) => t.length >= 12)
    .slice(0, 6);
}

/**
 * Ask the model, and normalise whatever comes back into a fixed shape.
 *
 * No quality judgement here — that is quality.js, called by the orchestrator,
 * because a check that lives inside the generator cannot be run against a
 * fixture in a test.
 */
async function draftEnglish({ topic, limits, related = [], recentTitles = [], sequence = null, repair = [], log = () => {} }) {
  // TWO CALLS, NOT ONE, AND THIS IS THE REASON. The first version asked for both
  // languages plus the FAQs in a single reply, and measured against the real API
  // on 2026-10-13 it failed every time: gemini-3.5-flash-lite returned ~8,000
  // characters TOTAL and split them across the two languages, giving 391-553
  // English words against a 700-word floor. It was not hitting MAX_TOKENS — it
  // finished with STOP, having budgeted its own answer. A model asked for two
  // articles writes two half-articles. Split, the same model produced 885 English
  // and 1,117 Hindi words and passed on the first attempt.
  const first = await callGemini({
    system: SYSTEM,
    prompt: buildPrompt({ topic, limits, related, recentTitles, sequence, repair }),
    json: true,
    temperature: 0.9, // these are a thousand articles on adjacent subjects; sameness is the risk
    maxOutputTokens: 16384,
    log,
  });
  const raw = parseJson(first.text);

  const clean = (v, max) => normaliseBrand(seo.stripHtml(pickString(v))).slice(0, max);

  return {
    model: `${first.model} (${first.tier})`,
    titleEn: clean(raw.titleEn, 200),
    metaDescription: clean(raw.metaDescription, 400),
    excerpt: clean(raw.excerpt, 600),
    imageQuery: seo.stripHtml(pickString(raw.imageQuery)).slice(0, 120),
    imageAlt: clean(raw.imageAlt, 220),
    contentEn: normaliseBrand(sanitiseHtml(raw.contentEn)),
    faqs: normaliseFaqs(raw.faqs),
    takeaways: normaliseTakeaways(raw.takeaways),
    // Filled by addHindi(). Present and empty so the shape never varies.
    titleHi: '', metaDescriptionHi: '', excerptHi: '', contentHi: '', faqsHi: [], takeawaysHi: [],
  };
}

/**
 * The Hindi pass, run on an article that has ALREADY PASSED the English gate.
 *
 * ORDER MATTERS AND IT IS NOT JUST ABOUT COST. Running this before the gate meant
 * every rejected attempt paid for a Hindi translation of an article about to be
 * thrown away — and worse, three attempts x two calls x up to 130s each is 780s,
 * past the 600s TimeoutStartSec the systemd unit allows. The unit would have been
 * killed mid-retry, which looks like a hang rather than a rejection. Gating first
 * means a failed attempt costs one call, and only the accepted article pays for
 * Hindi.
 *
 * Translating the FINISHED English (rather than generating Hindi from the topic
 * again) keeps the two versions saying the same thing — a reader toggling EN/HI on
 * one URL expects one article in two languages, not two loosely related ones — and
 * makes the headings line up.
 *
 * BEST-EFFORT BY DESIGN: on any failure the Hindi fields stay empty, `/api/blogs`
 * serves `hindi.title` as '' and both apps fall back to English, which is the
 * pre-existing behaviour. Losing the Hindi must never discard a good English
 * article.
 */
async function addHindi(article, { topic, limits, log = () => {} }) {
  const clean = (v, max) => normaliseBrand(seo.stripHtml(pickString(v))).slice(0, max);
  try {
    const res = await callGemini({
      system: SYSTEM,
      prompt: buildHindiPrompt({
        topic, limits, titleEn: article.titleEn, contentEn: article.contentEn, faqs: article.faqs,
        takeaways: article.takeaways,
      }),
      json: true,
      temperature: 0.7, // a translation, so less room to wander than the original
      maxOutputTokens: 16384,
      log,
    });
    const hi = parseJson(res.text) || {};
    return {
      ...article,
      model: `${article.model}${res.model ? ` + ${res.model} for hi` : ''}`,
      titleHi: clean(hi.titleHi, 200),
      metaDescriptionHi: clean(hi.metaDescriptionHi, 400),
      excerptHi: clean(hi.excerptHi, 600),
      contentHi: normaliseBrand(sanitiseHtml(hi.contentHi)),
      faqsHi: normaliseFaqs(hi.faqsHi),
      takeawaysHi: normaliseTakeaways(hi.takeawaysHi),
    };
  } catch (err) {
    log(`  Hindi pass failed (${err.message.slice(0, 140)}) — publishing English only`);
    return article;
  }
}

/**
 * Both passes in one call. Kept for callers that want the whole article in one
 * await and do not gate between the two halves (the test suites do).
 */
async function draft(opts) {
  const en = await draftEnglish(opts);
  return addHindi(en, opts);
}

/**
 * Insert internal links into the body prose.
 *
 * Links the FIRST occurrence of a target's anchor phrase, or failing that the
 * first mention of "Astrowani" in a later paragraph. First-occurrence-only is
 * deliberate: the same phrase linked five times to the same URL dilutes the
 * anchor signal and reads like an affiliate page.
 *
 * Anchors are only placed inside <p> text, never inside a heading — a linked
 * heading looks broken on both the website and in the app.
 */
function weaveInternalLinks(html, category, { max = 3, seed = '', sequence = null } = {}) {
  let out = String(html || '');
  let placed = 0;
  const targets = seo.linksForArticle(category, { sequence, seed, count: 7 });

  for (const t of targets) {
    if (placed >= max) break;
    const phrases = [t.anchor, t.anchor.replace(/ on Astrowani$/, ''), t.anchor.replace(/^Astrowani /, '')]
      .map((p) => p.trim()).filter(Boolean);

    let done = false;
    for (const phrase of phrases) {
      if (done) break;
      const esc = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // (?![^<]*>) keeps the match out of a tag's attributes; the <a> guard stops
      // a nested anchor, which is invalid HTML and renders unpredictably.
      const re = new RegExp(`(?<!<a[^>]*>)\\b(${esc})\\b(?![^<]*>)(?![^<]*</a>)`, 'i');
      if (!re.test(out)) continue;
      out = out.replace(re, `<a href="${seo.escAttr(t.url)}">$1</a>`);
      placed += 1;
      done = true;
    }
  }

  // Fall back to linking a plain "Astrowani" mention, so the minimum-links gate
  // is satisfiable even when the model used none of the anchor phrases.
  //
  // THE DESTINATION IS ALWAYS A BRAND-LEVEL PAGE, not the next target in the
  // category list. Anchor text should describe where the link goes, and in a real
  // generation this produced "Understanding your chart through [Astrowani]"
  // pointing at calculators.html — a mismatch that wastes the anchor as a signal
  // and reads oddly. "Astrowani" as anchor text belongs on the astrologers page.
  if (placed < max) {
    const fallback = seo.linksForArticle(category, { sequence, seed, count: 1 })[0] || seo.LINK_TARGETS.astrologers;
    const re = /(?<!<a[^>]*>)\b(Astrowani)\b(?![^<]*>)(?![^<]*<\/a>)/;
    if (re.test(out)) {
      out = out.replace(re, `<a href="${seo.escAttr(fallback.url)}">$1</a>`);
      placed += 1;
    }
  }

  return { html: out, linksPlaced: placed };
}

/**
 * Stage 2: turn a draft into the exact HTML that goes in the database.
 *
 * ORDER MATTERS. Links are woven into the prose BEFORE the FAQ, CTA and
 * related-posts blocks are appended, so the automatic anchors land in the
 * article's own sentences rather than in the boilerplate at the bottom — which
 * is where every low-effort auto-blog puts them, and where they are worth least.
 */
function assemble(draftArticle, { topic, slug, imageUrl, imageAlt, related = [], publishedAt, sequence = null } = {}) {
  const category = topic.category;

  // The slug seeds every rotation, so one article renders consistently while the
  // blog as a whole varies.
  const seed = slug || topic.key || draftArticle.titleEn;
  const woven = weaveInternalLinks(draftArticle.contentEn, category, { max: 3, seed, sequence });
  const wovenHi = weaveInternalLinks(draftArticle.contentHi, category, { max: 2, seed, sequence });
  // Key Takeaways go straight after the opening answer, before the first section
  // (claude-blog's summary box). Built by code from plain-text items, like the FAQ,
  // so the model never writes the markup.
  woven.html = seo.insertBeforeFirstH2(woven.html, seo.takeawaysHtml(draftArticle.takeaways || []));
  wovenHi.html = seo.insertBeforeFirstH2(wovenHi.html, seo.takeawaysHtml(draftArticle.takeawaysHi || [], { hindi: true }));

  // ORDER: article -> read next -> CTA -> FAQ.
  //
  // The FAQ block is LAST, at the owner's instruction ("5 questions at the end of
  // each blog"). It previously sat between the article and the related-posts
  // block, which buried it under two further sections — someone scrolling to the
  // bottom for the questions did not find them there.
  //
  // The trade-off, stated so it is a choice and not an accident: the CTA no longer
  // closes the page. That is acceptable because the FAQ answers are themselves a
  // conversion surface (each one ends on "ask an astrologer"), and because an FAQ
  // immediately above the fold-end is what Google's FAQ rich result expects to
  // find.
  const contentEn = [
    woven.html,
    seo.relatedLinksHtml(related, { seed }),
    seo.ctaHtml(category, { seed }),
    seo.faqHtml(draftArticle.faqs, { seed }),
    seo.jsonLd({
      title: draftArticle.titleEn,
      description: draftArticle.metaDescription,
      slug,
      imageUrl,
      imageAlt,
      faqs: draftArticle.faqs,
      category,
      publishedAt,
      keyword: topic.keyword,
    }),
  ].filter(Boolean).join('');

  // The Hindi body carries NO JSON-LD. One page serves both languages from the
  // same URL (style.css's .lang-en/.lang-hi rule), so emitting a second @graph
  // would put two Article nodes for one page on the page — which Google treats
  // as conflicting markup rather than as two languages.
  const contentHi = [
    wovenHi.html,
    seo.relatedLinksHtml(related, { hindi: true, seed }),
    seo.ctaHtml(category, { hindi: true, seed }),
    seo.faqHtml(draftArticle.faqsHi.length ? draftArticle.faqsHi : draftArticle.faqs, { hindi: true, seed }),
  ].filter(Boolean).join('');

  return { ...draftArticle, contentEn, contentHi, linksPlaced: woven.linksPlaced };
}

module.exports = {
  draft,
  draftEnglish,
  addHindi,
  assemble,
  sanitiseHtml,
  normaliseBrand,
  weaveInternalLinks,
  buildPrompt,
  buildHindiPrompt,
  normaliseFaqs,
  normaliseTakeaways,
  formatFor,
  repairBlock,
  ALLOWED_TAGS,
  SYSTEM,
};
