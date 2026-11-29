// Which category each reel belongs to, by its folder number (1-100) in each set.
// The local preview server reads this; the same lists can seed the database later.

const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

const CATEGORIES = [
  // Story reels
  { id: 'krishna', set: 'story', en: 'Krishna Leela', hi: 'कृष्ण लीला',
    numbers: [3, 6, 7, 9, ...range(21, 45), 47, 58] },
  { id: 'shiv', set: 'story', en: 'Shiv, Devi & Ganesh', hi: 'शिव, देवी और गणेश',
    numbers: [1, ...range(10, 16), 18, 19, 20, 50, 66] },
  { id: 'ramayan', set: 'story', en: 'Ramayan & Hanuman', hi: 'रामायण और हनुमान',
    numbers: [4, 68, 69, ...range(86, 100)] },
  { id: 'mahabharat', set: 'story', en: 'Mahabharat', hi: 'महाभारत',
    numbers: [46, 48, 65, ...range(70, 85)] },
  { id: 'vishnu', set: 'story', en: 'Vishnu Avatars', hi: 'विष्णु अवतार',
    numbers: [2, 5, 8, ...range(51, 57)] },
  { id: 'bhakt', set: 'story', en: 'Devotees & Legends', hi: 'भक्त कथाएँ',
    numbers: [17, 49, ...range(59, 64), 67] },

  // Astrology reels
  { id: 'kundli', set: 'astro', en: 'Kundli Basics', hi: 'कुंडली की बातें',
    numbers: [1, 2, 5, 6, 8, 9, 10, 11, 18, 20, 34, 46, 49, 68, 71, 82, 91] },
  { id: 'grah', set: 'astro', en: 'Planets', hi: 'ग्रह',
    numbers: [3, 7, 25, 26, 27, 28, 30, 31, 36, 38, 41, 44, 56, 60, 61, 72, 76, 78, 79, 96, 98] },
  { id: 'rashi', set: 'astro', en: 'Rashi & Nakshatra', hi: 'राशि और नक्षत्र',
    numbers: [4, 23, 37, 40, 43, 48, 58, 66, 73, 83, 90, 95, 99] },
  { id: 'panchang', set: 'astro', en: 'Panchang & Muhurat', hi: 'पंचांग और मुहूर्त',
    numbers: [14, 15, 17, 22, 24, 33, 42, 53, 54, 59, 63, 65, 70, 80, 81, 84, 86, 87, 92, 93] },
  { id: 'tyohar', set: 'astro', en: 'Festivals & Rituals', hi: 'व्रत और त्योहार',
    numbers: [19, 21, 29, 35, 39, 45, 47, 50, 52, 55, 57, 62, 64, 67, 75, 85, 88, 89, 94, 97] },
  { id: 'yog', set: 'astro', en: 'Yog & Dosh', hi: 'योग और दोष',
    numbers: [12, 13, 16, 32, 51, 69, 74, 77, 100] },
];

module.exports = { CATEGORIES };
