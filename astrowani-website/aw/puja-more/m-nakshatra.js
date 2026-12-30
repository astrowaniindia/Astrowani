// The 26 nakshatra shanti homas (Gand Mool and the general Nakshatra Shanti Puja are in
// g.js and c.js). They share one shape, so they are written from one table rather than
// 26 near-copies by hand. Each still carries what is specific to its nakshatra: the
// deity and the ruling planet, in the summary, the paragraph, the steps and the FAQ.
//
// [name, Hindi, deity, deity Hindi, planet, planet Hindi, ta, te, kn, ml]
const N = [
  ['Ashwini', 'अश्विनी', 'the Ashwini Kumars', 'अश्विनी कुमार', 'Ketu', 'केतु', 'அசுவினி', 'అశ్విని', 'ಅಶ್ವಿನಿ', 'അശ്വതി'],
  ['Bharani', 'भरणी', 'Yama', 'यम', 'Shukra', 'शुक्र', 'பரணி', 'భరణి', 'ಭರಣಿ', 'ഭരണി'],
  ['Krittika', 'कृत्तिका', 'Agni', 'अग्नि', 'Surya', 'सूर्य', 'கார்த்திகை', 'కృత్తిక', 'ಕೃತ್ತಿಕಾ', 'കാർത്തിക'],
  ['Rohini', 'रोहिणी', 'Brahma', 'ब्रह्मा', 'Chandra', 'चंद्र', 'ரோகிணி', 'రోహిణి', 'ರೋಹಿಣಿ', 'രോഹിണി'],
  ['Mrigashira', 'मृगशिरा', 'Soma', 'सोम', 'Mangal', 'मंगल', 'மிருகசீரிடம்', 'మృగశిర', 'ಮೃಗಶಿರಾ', 'മകയിരം'],
  ['Ardra', 'आर्द्रा', 'Rudra', 'रुद्र', 'Rahu', 'राहु', 'திருவாதிரை', 'ఆర్ద్ర', 'ಆರ್ದ್ರಾ', 'തിരുവാതിര'],
  ['Punarvasu', 'पुनर्वसु', 'Aditi', 'अदिति', 'Guru', 'गुरु', 'புனர்பூசம்', 'పునర్వసు', 'ಪುನರ್ವಸು', 'പുണർതം'],
  ['Pushya', 'पुष्य', 'Brihaspati', 'बृहस्पति', 'Shani', 'शनि', 'பூசம்', 'పుష్యమి', 'ಪುಷ್ಯ', 'പൂയം'],
  ['Ashlesha', 'आश्लेषा', 'the Nagas', 'नाग देवता', 'Budh', 'बुध', 'ஆயில்யம்', 'ఆశ్లేష', 'ಆಶ್ಲೇಷಾ', 'ആയില്യം'],
  ['Magha', 'मघा', 'the Pitrs', 'पितृ', 'Ketu', 'केतु', 'மகம்', 'మఖ', 'ಮಘಾ', 'മകം'],
  ['Purva Phalguni', 'पूर्वा फाल्गुनी', 'Bhaga', 'भग', 'Shukra', 'शुक्र', 'பூரம்', 'పుబ్బ', 'ಪೂರ್ವ ಫಲ್ಗುಣಿ', 'പൂരം'],
  ['Uttara Phalguni', 'उत्तरा फाल्गुनी', 'Aryaman', 'अर्यमा', 'Surya', 'सूर्य', 'உத்திரம்', 'ఉత్తర', 'ಉತ್ತರ ಫಲ್ಗುಣಿ', 'ഉത്രം'],
  ['Hasta', 'हस्त', 'Savitur', 'सविता', 'Chandra', 'चंद्र', 'அஸ்தம்', 'హస్త', 'ಹಸ್ತ', 'അത്തം'],
  ['Chitra', 'चित्रा', 'Tvashtr', 'त्वष्टा', 'Mangal', 'मंगल', 'சித்திரை', 'చిత్త', 'ಚಿತ್ರಾ', 'ചിത്തിര'],
  ['Swati', 'स्वाति', 'Vayu', 'वायु', 'Rahu', 'राहु', 'சுவாதி', 'స్వాతి', 'ಸ್ವಾತಿ', 'ചോതി'],
  ['Vishakha', 'विशाखा', 'Indra and Agni', 'इंद्र और अग्नि', 'Guru', 'गुरु', 'விசாகம்', 'విశాఖ', 'ವಿಶಾಖಾ', 'വിശാഖം'],
  ['Anuradha', 'अनुराधा', 'Mitra', 'मित्र', 'Shani', 'शनि', 'அனுஷம்', 'అనూరాధ', 'ಅನುರಾಧಾ', 'അനിഴം'],
  ['Jyestha', 'ज्येष्ठा', 'Indra', 'इंद्र', 'Budh', 'बुध', 'கேட்டை', 'జ్యేష్ఠ', 'ಜ್ಯೇಷ್ಠಾ', 'തൃക്കേട്ട'],
  ['Moola', 'मूल', 'Nirriti', 'निऋति', 'Ketu', 'केतु', 'மூலம்', 'మూల', 'ಮೂಲಾ', 'മൂലം'],
  ['Purva Ashadha', 'पूर्वाषाढ़ा', 'Apas, the waters', 'आपः (जल देवता)', 'Shukra', 'शुक्र', 'பூராடம்', 'పూర్వాషాఢ', 'ಪೂರ್ವಾಷಾಢಾ', 'പൂരാടം'],
  ['Uttara Ashadha', 'उत्तराषाढ़ा', 'the Vishvadevas', 'विश्वेदेव', 'Surya', 'सूर्य', 'உத்திராடம்', 'ఉత్తరాషాఢ', 'ಉತ್ತರಾಷಾಢಾ', 'ഉത്രാടം'],
  ['Shravana', 'श्रवण', 'Vishnu', 'विष्णु', 'Chandra', 'चंद्र', 'திருவோணம்', 'శ్రవణం', 'ಶ್ರವಣ', 'തിരുവോണം'],
  ['Dhanishtha', 'धनिष्ठा', 'the Ashta Vasus', 'अष्ट वसु', 'Mangal', 'मंगल', 'அவிட்டம்', 'ధనిష్ఠ', 'ಧನಿಷ್ಠಾ', 'അവിട്ടം'],
  ['Shatabhisha', 'शतभिषा', 'Varuna', 'वरुण', 'Rahu', 'राहु', 'சதயம்', 'శతభిషం', 'ಶತಭಿಷಾ', 'ചതയം'],
  ['Purva Bhadrapada', 'पूर्वा भाद्रपद', 'Aja Ekapada', 'अज एकपाद', 'Guru', 'गुरु', 'பூரட்டாதி', 'పూర్వాభాద్ర', 'ಪೂರ್ವಾಭಾದ್ರಾ', 'പൂരുരുട്ടാതി'],
  ['Uttara Bhadrapada', 'उत्तरा भाद्रपद', 'Ahir Budhnya', 'अहिर्बुध्न्य', 'Shani', 'शनि', 'உத்திரட்டாதி', 'ఉత్తరాభాద్ర', 'ಉತ್ತರಾಭಾದ್ರಾ', 'ഉത്രട്ടാതി'],
  ['Revati', 'रेवती', 'Pushan', 'पूषा', 'Budh', 'बुध', 'ரேவதி', 'రేవతి', 'ರೇವತಿ', 'രേവതി'],
];

const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

module.exports = N.map(([en, hi, d, dhi, p, phi, ta, te, kn, ml]) => ({
  s: slugify(`${en} nakshatra shanti homa`),
  n: `${en} Nakshatra Shanti Homa`,
  hi: `${hi} नक्षत्र शांति होम`,
  c: 'nakshatra',
  h: [2, 3],
  l: {
    ta: `${ta} நட்சத்திர சாந்தி ஹோமம்`,
    te: `${te} నక్షత్ర శాంతి హోమం`,
    kn: `${kn} ನಕ್ಷತ್ರ ಶಾಂತಿ ಹೋಮ`,
    ml: `${ml} നക്ഷത്ര ശാന്തി ഹോമം`,
  },
  sh: [
    `Shanti homa for those born in ${en} nakshatra, ruled by ${p}.`,
    `${hi} नक्षत्र में जन्मे लोगों के लिए शांति होम, स्वामी ग्रह ${phi}।`,
  ],
  ab: [
    `${en} is one of the 27 nakshatras. Its deity is ${d} and its ruling planet is ${p}. In this homa both are worshipped and the ${en} nakshatra mantra is offered into the fire. It is traditionally done on the day of one's birth nakshatra, or when an astrologer suggests a shanti for ${en}.`,
    `${hi} 27 नक्षत्रों में से एक है। इसके देवता ${dhi} और स्वामी ग्रह ${phi} हैं। इस होम में दोनों की पूजा होती है और ${hi} नक्षत्र का मंत्र अग्नि में अर्पित होता है। यह परंपरा से जन्म नक्षत्र के दिन, या ज्योतिषी के ${hi} की शांति सुझाने पर किया जाता है।`,
  ],
  v: [
    ['Sankalp with the name and birth nakshatra.', 'नाम और जन्म नक्षत्र से संकल्प।'],
    ['Ganesh puja and Navagraha puja.', 'गणेश पूजा और नवग्रह पूजा।'],
    [`Puja of ${d} and ${p}.`, `${dhi} और ${phi} की पूजा।`],
    [`${en} nakshatra mantra with ahutis, then purnahuti.`, `आहुतियों के साथ ${hi} नक्षत्र मंत्र, फिर पूर्णाहुति।`],
  ],
  i: [
    ['Ganesh Puja', 'गणेश पूजा'],
    ['Navagraha Puja', 'नवग्रह पूजा'],
    ['Nakshatra Devata Puja', 'नक्षत्र देवता पूजा'],
    ['Havan', 'हवन'],
  ],
  f: [
    [
      `When should the ${en} homa be done?`,
      `${hi} नक्षत्र होम कब करना चाहिए?`,
      `On a day the Moon is in ${en}, especially your nakshatra birthday. Pandit Ji will give the date.`,
      `जिस दिन चंद्रमा ${hi} नक्षत्र में हो, ख़ासकर नक्षत्र के अनुसार आपके जन्मदिन पर। पंडित जी तिथि बता देंगे।`,
    ],
    [
      `How do I know if I was born in ${en}?`,
      `कैसे पता करें कि मेरा जन्म ${hi} नक्षत्र में हुआ?`,
      'From your date, time and place of birth. Share them when booking and Pandit Ji will check.',
      'जन्म की तारीख़, समय और स्थान से। बुकिंग में दे दें, पंडित जी देख लेंगे।',
    ],
  ],
  w: [
    ['star-shooting', `For those born in ${en}`, `${hi} में जन्मे लोगों के लिए`],
    ['orbit', `Ruled by ${p}`, `स्वामी ग्रह ${phi}`],
    ['fire', `${d[0].toUpperCase()}${d.slice(1)} honoured in the fire`, `अग्नि में ${dhi} का सम्मान`],
  ],
}));
