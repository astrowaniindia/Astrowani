// The Katha & Gyan video library: data, wording and small helpers.

import { SOCKET_URL } from '../../config/api';
import { localeFor } from '../../context/LanguageContext';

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
  // Server categories carry en + hi only, so Tamil/Telugu/Kannada/Malayalam fall back to
  // English (never Hindi); the local SECTIONS and the Saved tab carry every language.
  category ? (category[localeFor(language)] || category.en) : '';

/** The two halves of the library; each category belongs to one by its `set`. */
export const SECTIONS = [
  { id: 'story', en: 'Kathas', hi: 'कथाएँ', ta: 'கதைகள்', te: 'కథలు', kn: 'ಕಥೆಗಳು', ml: 'കഥകൾ' },
  { id: 'astro', en: 'Astrology Lessons', hi: 'ज्योतिष पाठ', ta: 'ஜோதிடப் பாடங்கள்', te: 'జ్యోతిష పాఠాలు', kn: 'ಜ್ಯೋತಿಷ್ಯ ಪಾಠಗಳು', ml: 'ജ്യോതിഷ പാഠങ്ങൾ' },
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
  Tamil: {
    section: 'கதை & ஞானம்',
    all: 'அனைத்தும்',
    share: 'வீடியோவைப் பகிர்',
    preparing: 'வீடியோ தயாராகிறது…',
    more: 'இது போன்றவை மேலும்',
    failed: 'வீடியோக்களை ஏற்ற முடியவில்லை. மீண்டும் முயல தட்டவும்.',
    shareFailed: 'இந்த வீடியோவைப் பகிர முடியவில்லை. மீண்டும் முயலவும்.',
    shareText: 'Astrowani app-இல் மேலும் பாருங்கள்',
    whatsapp: 'WhatsApp',
    save: 'சேமி',
    savedTab: 'சேமித்தவை',
    noneSaved: 'வீடியோவை இங்கே வைத்திருக்க, அதன் கீழே உள்ள இதயக் குறியைத் தட்டவும்.',
    today: 'இன்றைய கதை',
    player: {
      next: 'அடுத்த வீடியோ',
      playNow: 'இப்போது இயக்கு',
      cancel: 'ரத்துசெய்',
      replay: 'மீண்டும் பார்',
      ask: 'ஜோதிடரிடம் கேளுங்கள்',
      swipe: 'மேலும் வீடியோக்களுக்கு மேலே ஸ்வைப் செய்யுங்கள்',
      more: 'மேலும் வீடியோக்கள்',
    },
  },
  Telugu: {
    section: 'కథ & జ్ఞానం',
    all: 'అన్నీ',
    share: 'వీడియో షేర్ చేయండి',
    preparing: 'వీడియో సిద్ధమవుతోంది…',
    more: 'ఇలాంటివి మరిన్ని',
    failed: 'వీడియోలను లోడ్ చేయలేకపోయాము. మళ్లీ ప్రయత్నించడానికి ట్యాప్ చేయండి.',
    shareFailed: 'ఈ వీడియోను షేర్ చేయలేకపోయాము. దయచేసి మళ్లీ ప్రయత్నించండి.',
    shareText: 'Astrowani యాప్‌లో మరిన్ని చూడండి',
    whatsapp: 'WhatsApp',
    save: 'సేవ్',
    savedTab: 'సేవ్ చేసినవి',
    noneSaved: 'వీడియోను ఇక్కడ ఉంచుకోవడానికి దాని కింద ఉన్న హార్ట్‌ను ట్యాప్ చేయండి.',
    today: 'ఈరోజు కథ',
    player: {
      next: 'తదుపరి వీడియో',
      playNow: 'ఇప్పుడే ప్లే చేయండి',
      cancel: 'రద్దు చేయండి',
      replay: 'మళ్లీ చూడండి',
      ask: 'జ్యోతిష్కులను అడగండి',
      swipe: 'మరిన్ని వీడియోల కోసం పైకి స్వైప్ చేయండి',
      more: 'మరిన్ని వీడియోలు',
    },
  },
  Kannada: {
    section: 'ಕಥೆ ಮತ್ತು ಜ್ಞಾನ',
    all: 'ಎಲ್ಲಾ',
    share: 'ವಿಡಿಯೋ ಹಂಚಿಕೊಳ್ಳಿ',
    preparing: 'ವಿಡಿಯೋ ಸಿದ್ಧವಾಗುತ್ತಿದೆ…',
    more: 'ಇದೇ ರೀತಿಯ ಇನ್ನಷ್ಟು',
    failed: 'ವಿಡಿಯೋಗಳನ್ನು ಲೋಡ್ ಮಾಡಲಾಗಲಿಲ್ಲ. ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಲು ಟ್ಯಾಪ್ ಮಾಡಿ.',
    shareFailed: 'ಈ ವಿಡಿಯೋವನ್ನು ಹಂಚಿಕೊಳ್ಳಲಾಗಲಿಲ್ಲ. ದಯವಿಟ್ಟು ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ.',
    shareText: 'Astrowani ಆ್ಯಪ್‌ನಲ್ಲಿ ಇನ್ನಷ್ಟು ನೋಡಿ',
    whatsapp: 'WhatsApp',
    save: 'ಉಳಿಸಿ',
    savedTab: 'ಉಳಿಸಿದವು',
    noneSaved: 'ವಿಡಿಯೋವನ್ನು ಇಲ್ಲಿ ಇರಿಸಲು ಅದರ ಕೆಳಗಿನ ಹೃದಯ ಚಿಹ್ನೆಯನ್ನು ಟ್ಯಾಪ್ ಮಾಡಿ.',
    today: 'ಇಂದಿನ ಕಥೆ',
    player: {
      next: 'ಮುಂದಿನ ವಿಡಿಯೋ ಪ್ರಾರಂಭಕ್ಕೆ',
      playNow: 'ಈಗ ಪ್ಲೇ ಮಾಡಿ',
      cancel: 'ರದ್ದುಮಾಡಿ',
      replay: 'ಮತ್ತೆ ನೋಡಿ',
      ask: 'ಜ್ಯೋತಿಷಿಯನ್ನು ಕೇಳಿ',
      swipe: 'ಇನ್ನಷ್ಟು ವಿಡಿಯೋಗಳಿಗೆ ಮೇಲಕ್ಕೆ ಸ್ವೈಪ್ ಮಾಡಿ',
      more: 'ಇನ್ನಷ್ಟು ವಿಡಿಯೋಗಳು',
    },
  },
  Malayalam: {
    section: 'കഥയും ജ്ഞാനവും',
    all: 'എല്ലാം',
    share: 'വീഡിയോ ഷെയർ ചെയ്യുക',
    preparing: 'വീഡിയോ തയ്യാറാക്കുന്നു…',
    more: 'ഇതുപോലെ കൂടുതൽ',
    failed: 'വീഡിയോകൾ ലോഡ് ചെയ്യാനായില്ല. വീണ്ടും ശ്രമിക്കാൻ ടാപ്പ് ചെയ്യുക.',
    shareFailed: 'ഈ വീഡിയോ ഷെയർ ചെയ്യാനായില്ല. വീണ്ടും ശ്രമിക്കുക.',
    shareText: 'Astrowani ആപ്പിൽ കൂടുതൽ കാണൂ',
    whatsapp: 'WhatsApp',
    save: 'സേവ്',
    savedTab: 'സേവ് ചെയ്തവ',
    noneSaved: 'വീഡിയോ ഇവിടെ സൂക്ഷിക്കാൻ അതിന് താഴെയുള്ള ഹൃദയ ചിഹ്നത്തിൽ ടാപ്പ് ചെയ്യുക.',
    today: 'ഇന്നത്തെ കഥ',
    player: {
      next: 'അടുത്ത വീഡിയോ ആരംഭിക്കാൻ',
      playNow: 'ഇപ്പോൾ പ്ലേ ചെയ്യുക',
      cancel: 'റദ്ദാക്കുക',
      replay: 'വീണ്ടും കാണുക',
      ask: 'ജ്യോതിഷിയോട് ചോദിക്കൂ',
      swipe: 'കൂടുതൽ വീഡിയോകൾക്കായി മുകളിലേക്ക് സ്വൈപ്പ് ചെയ്യുക',
      more: 'കൂടുതൽ വീഡിയോകൾ',
    },
  },
};

export const videoWords = language => WORDS[language] || WORDS.English;
