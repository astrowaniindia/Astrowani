// The Katha & Gyan video library: data, wording and small helpers.

import { SOCKET_URL } from '../../config/api';

// The list comes from the backend (src/videoRoutes.js); the files it points at
// live in object storage, as full https addresses.
const BASE = SOCKET_URL;

export const videoUrl = path => (path && path.startsWith('/') ? `${BASE}${path}` : path);

let cached = null;

export async function fetchVideoLibrary(force = false) {
  if (cached && !force) return cached;
  const response = await fetch(`${BASE}/api/videos`);
  if (!response.ok) throw new Error(`videos ${response.status}`);
  const body = await response.json();
  cached = { categories: body.categories || [], videos: body.data || [] };
  return cached;
}

/** A different mix for the home row each day, spread across categories. */
export function pickForHome(library, count = 10) {
  const { categories, videos } = library;
  const day = Math.floor(Date.now() / 86400000);
  const groups = categories.map(c => videos.filter(v => v.category === c.id)).filter(g => g.length);
  if (!groups.length) return [];
  const picks = [];
  for (let i = 0; picks.length < Math.min(count, videos.length); i++) {
    const group = groups[(i + day) % groups.length];
    const video = group[(day + Math.floor(i / groups.length)) % group.length];
    if (!picks.includes(video)) picks.push(video);
    if (i > videos.length) break;
  }
  return picks;
}

/** The same katha for everyone on a given day (India time), a new one each midnight. */
export function todaysKatha(library) {
  const kathas = library.videos
    .filter(v => v.id.startsWith('story-'))
    .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  const day = Math.floor((Date.now() + 5.5 * 3600000) / 86400000);
  return kathas.length ? kathas[day % kathas.length] : null;
}

export const categoryName = (category, language) =>
  category ? (language === 'Hindi' ? category.hi : category.en) : '';

/** The two halves of the library; each category belongs to one by its `set`. */
export const SECTIONS = [
  { id: 'story', en: 'Kathas', hi: 'कथाएँ' },
  { id: 'astro', en: 'Astrology Lessons', hi: 'ज्योतिष पाठ' },
];

const WORDS = {
  English: {
    section: 'Katha & Gyan',
    all: 'All',
    share: 'Share video',
    preparing: 'Preparing video…',
    more: 'More like this',
    failed: 'Could not load videos. Tap to try again.',
    shareFailed: 'Could not share this video. Please try again.',
    shareText: 'Watch more on the Astrowani app',
    whatsapp: 'WhatsApp',
    save: 'Save',
    savedTab: 'Saved',
    noneSaved: 'Tap the heart under a video to keep it here.',
    today: "Today's Katha",
    player: {
      next: 'Next video in',
      playNow: 'Play now',
      cancel: 'Cancel',
      replay: 'Watch again',
      ask: 'Ask an Astrologer',
      swipe: 'Swipe up for more videos',
      more: 'More videos',
    },
  },
  Hindi: {
    section: 'कथा और ज्ञान',
    all: 'सभी',
    share: 'वीडियो शेयर करें',
    preparing: 'वीडियो तैयार हो रहा है…',
    more: 'ऐसे और वीडियो',
    failed: 'वीडियो लोड नहीं हुए। दोबारा कोशिश के लिए दबाएँ।',
    shareFailed: 'वीडियो शेयर नहीं हो सका। दोबारा कोशिश करें।',
    shareText: 'और देखें एस्ट्रोवाणी ऐप पर',
    whatsapp: 'WhatsApp',
    save: 'सेव करें',
    savedTab: 'सेव किए',
    noneSaved: 'वीडियो के नीचे दिल दबाएँ, वह यहाँ मिलेगा।',
    today: 'आज की कथा',
    player: {
      next: 'अगला वीडियो',
      playNow: 'अभी देखें',
      cancel: 'रहने दें',
      replay: 'फिर से देखें',
      ask: 'ज्योतिषी से पूछें',
      swipe: 'और वीडियो के लिए ऊपर स्वाइप करें',
      more: 'और वीडियो',
    },
  },
};

export const videoWords = language => WORDS[language] || WORDS.English;
