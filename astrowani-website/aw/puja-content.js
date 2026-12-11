/**
 * Puja booking ("Book a Pandit"): the ONE source of truth for the catalogue.
 *
 * Everything else is generated from this file by `node aw/puja-pages.js`:
 *   - the hub, puja, puja-in-city, city and country pages (root *.html)
 *   - aw/puja-catalog.js                (browser copy, read by the booking page)
 *   - astrowani-backend/src/pujaCatalog.json (server copy, validates bookings)
 * So a price, a city or a puja is changed HERE and nowhere else, then the
 * generator is re-run. `node aw/puja-pages.js --check` fails if any of the three
 * outputs has drifted from this file.
 *
 * PRICES ARE DRAFTS (2026-12-11) FOR THE OWNER TO CORRECT. They are shown as
 * "starting from": the pandit confirms the final amount on the call, and the
 * customer pays the pandit after the puja (owner's decision, modelled on
 * 99pandit.com's doorstep booking). Nothing here is charged online.
 *
 * `price` is WITHOUT samagri; `samagri` is what the materials add on top, so the
 * "With samagri" price is price + samagri.
 *
 * CITIES: `live: false` keeps every page for that city `noindex` and out of the
 * sitemap. Turn a city live only once pandits are really signed up there: a
 * page promising a pandit in Chennai that nobody can deliver is worse than no
 * page (same rule as aw/service-pages.js), and ~280 near-identical city pages
 * all indexed at once is exactly what Google's scaled-content systems demote.
 *
 * COPY RULES (CLAUDE.md, fc964c0 and the blog agent's banned claims): no
 * promises of health, wealth, marriage or childbirth outcomes. A puja is
 * described as what the tradition holds, never as a guaranteed result.
 */

// Package tiers shared by every puja. `pandits` / `hours` / `adds` can be
// overridden per puja below.
const TIERS = [
  { key: 'basic', name: 'Basic', note: 'The essential vidhi' },
  { key: 'standard', name: 'Standard', note: 'Most families choose this', popular: true },
  { key: 'premium', name: 'Premium', note: 'Full vidhi, more pandits' },
];

const PUJAS = [
  {
    slug: 'griha-pravesh-puja',
    name: 'Griha Pravesh Puja',
    hi: 'गृह प्रवेश पूजा',
    category: 'home',
    short: 'Housewarming puja before you move into a new home.',
    about: [
      'Griha Pravesh is the traditional ceremony performed before a family begins living in a new home. It honours Lord Ganesha and the Vastu Purush, the deity of the dwelling, and marks the formal first entry into the house.',
      'Tradition describes three kinds: Apurva, for a newly built house entered for the first time; Sapurva, for a house entered again after renovation or a long absence; and Dwandwah, for re-entry after a difficult period. The pandit adjusts the vidhi to the kind that applies to you.',
    ],
    vidhi: [
      'Muhurat: the date and time are chosen from the Panchang, or the pandit fixes one for you.',
      'Dwar puja: the family enters with a Kalash of water, mango leaves and a coconut.',
      'Ganesh puja and Kalash sthapana, followed by Vastu Shanti.',
      'Navagraha puja and a havan to sanctify the house.',
      'Milk is boiled in the new kitchen, then aarti and prasad.',
    ],
    includes: ['Ganesh Puja', 'Kalash Sthapana', 'Vastu Shanti', 'Navagraha Puja', 'Havan', 'Lakshmi Puja'],
    packages: { basic: { price: 3100, samagri: 1500, pandits: 1, hours: 2 }, standard: { price: 5100, samagri: 2100, pandits: 1, hours: 3, adds: 'Navagraha havan' }, premium: { price: 11000, samagri: 3100, pandits: 3, hours: 4, adds: 'Satyanarayan Katha and extended havan' } },
    faqs: [
      ['Should Griha Pravesh be done before moving in?', 'Traditionally yes: the puja is performed before the family starts living in the house. If you have already shifted, the pandit can still perform it, and will adjust the vidhi.'],
      ['Who decides the muhurat?', 'You can choose a date yourself, or pick "Let Pandit Ji decide" when booking and the pandit will suggest an auspicious date from the Panchang.'],
      ['Can it be done in a rented flat?', 'Yes. Many families perform a simpler Griha Pravesh when moving into a rented home. Mention it in the booking notes and the pandit will suggest the right package.'],
    ],
  },
  {
    slug: 'satyanarayan-puja',
    name: 'Satyanarayan Puja',
    hi: 'सत्यनारायण पूजा',
    category: 'festival',
    short: 'Katha and puja of Lord Vishnu, often on Purnima or a happy occasion.',
    about: [
      'Satyanarayan Puja is the worship of Lord Vishnu in his Satyanarayan form, followed by the reading of the Satyanarayan Katha. Families commonly hold it on Purnima, or to mark a new home, a wedding, a birthday or any occasion they want to begin well.',
      'It is one of the most widely performed household pujas in India and is simple enough to be held in any home, with the whole family taking part in the katha.',
    ],
    vidhi: [
      'Sankalp: the pandit takes your name, gotra and the occasion.',
      'Ganesh puja and Kalash sthapana.',
      'Puja of Lord Satyanarayan with panchamrit, tulsi and fruit.',
      'The five chapters of the Satyanarayan Katha are read.',
      'Aarti, and the traditional sheera prasad is shared.',
    ],
    includes: ['Ganesh Puja', 'Kalash Sthapana', 'Satyanarayan Puja', 'Satyanarayan Katha', 'Aarti'],
    packages: { basic: { price: 2100, samagri: 1100, pandits: 1, hours: 2 }, standard: { price: 3100, samagri: 1500, pandits: 1, hours: 2.5, adds: 'Navagraha puja' }, premium: { price: 5100, samagri: 2100, pandits: 2, hours: 3, adds: 'Havan after the katha' } },
    faqs: [
      ['When is Satyanarayan Puja usually done?', 'Most often on Purnima, the full moon, but families also hold it for a griha pravesh, a wedding, a birthday or any new beginning.'],
      ['How long does it take?', 'About two to three hours, including the katha and aarti.'],
      ['Do we need to fast?', 'Many families fast until the puja is complete. It is a family custom rather than a rule, and the pandit will tell you what is usual.'],
    ],
  },
  {
    slug: 'rudrabhishek-puja',
    name: 'Rudrabhishek Puja',
    hi: 'रुद्राभिषेक पूजा',
    category: 'shiva',
    short: 'Abhishek of the Shivling with Rudram chanting.',
    about: [
      'Rudrabhishek is the abhishek, or ritual bathing, of the Shivling while the pandit chants the Sri Rudram from the Yajurveda. Water, milk, curd, honey, ghee and sugarcane juice are offered in turn.',
      'It is especially popular in Sawan, on Mondays and on Mahashivratri, and is performed at home with a Shivling or a Parad Shivling.',
    ],
    vidhi: [
      'Sankalp and Ganesh puja.',
      'Shivling sthapana and invocation of Lord Shiva.',
      'Abhishek with water, milk, curd, honey, ghee and sugarcane juice, with Rudram chanting.',
      'Bilva leaves, flowers and bhasma are offered.',
      'Aarti and prasad.',
    ],
    includes: ['Ganesh Puja', 'Shiv Puja', 'Rudram Path', 'Panchamrit Abhishek', 'Aarti'],
    packages: { basic: { price: 2100, samagri: 1100, pandits: 1, hours: 1.5 }, standard: { price: 5100, samagri: 1500, pandits: 2, hours: 2.5, adds: 'Laghu Rudra chanting' }, premium: { price: 11000, samagri: 2500, pandits: 5, hours: 4, adds: 'Ekadash Rudra with havan' } },
    faqs: [
      ['When is the best time for Rudrabhishek?', 'Mondays, the month of Sawan and Mahashivratri are the most popular, but it can be done on any day the pandit finds suitable.'],
      ['Do we need our own Shivling?', 'It helps to have one at home. If you do not, mention it in the booking notes and the pandit can bring one as part of the samagri.'],
      ['What is the difference between the packages?', 'The number of pandits and how much of the Rudram is chanted. Premium is an Ekadash Rudra, eleven recitations by several pandits, with a havan.'],
    ],
  },
  {
    slug: 'sunderkand-path',
    name: 'Sunderkand Path',
    hi: 'सुंदरकांड पाठ',
    category: 'hanuman',
    short: 'Recitation of Sunderkand from the Ramcharitmanas, with bhajans.',
    about: [
      'Sunderkand is the fifth book of Tulsidas\'s Ramcharitmanas, telling of Hanuman\'s journey to Lanka. A Sunderkand Path is its complete recitation, usually sung with a harmonium and dholak, ending with Hanuman Chalisa and aarti.',
      'Families hold it on Tuesdays and Saturdays, before a new venture, or simply as a gathering of devotion at home.',
    ],
    vidhi: [
      'Ganesh vandana and invocation of Lord Ram and Hanuman.',
      'Recitation of the full Sunderkand, sung with music.',
      'Hanuman Chalisa.',
      'Aarti, and prasad of boondi or laddoo.',
    ],
    includes: ['Ganesh Vandana', 'Sunderkand Path', 'Hanuman Chalisa', 'Aarti'],
    packages: { basic: { price: 2100, samagri: 800, pandits: 1, hours: 2.5 }, standard: { price: 3100, samagri: 1100, pandits: 2, hours: 3, adds: 'Musical path with harmonium and dholak' }, premium: { price: 5100, samagri: 1500, pandits: 3, hours: 3.5, adds: 'Full bhajan mandali and havan' } },
    faqs: [
      ['How long does a Sunderkand Path take?', 'Around two and a half to three and a half hours, depending on the pace and whether bhajans are included.'],
      ['Which day is best?', 'Tuesday and Saturday are traditional, but it can be held on any day.'],
      ['Do you bring musicians?', 'The Standard and Premium packages include a musical path. Mention any preference in the booking notes.'],
    ],
  },
  {
    slug: 'mahamrityunjay-jaap',
    name: 'Mahamrityunjay Jaap',
    hi: 'महामृत्युंजय जाप',
    category: 'shiva',
    short: 'Chanting of the Mahamrityunjay mantra a fixed number of times.',
    about: [
      'The Mahamrityunjay mantra, from the Rigveda, is addressed to Lord Shiva. A Mahamrityunjay Jaap is its chanting a set number of times by one or more pandits, completed with a havan.',
      'Families commonly arrange it during a difficult period for someone in the family. It is a prayer in the tradition, and should accompany, never replace, proper medical care.',
    ],
    vidhi: [
      'Sankalp in the name of the person the jaap is for.',
      'Ganesh puja, Kalash sthapana and Shiv puja.',
      'The mantra is chanted the agreed number of times, over one or more days.',
      'A havan with one tenth of the jaap count.',
      'Aarti and prasad.',
    ],
    includes: ['Sankalp', 'Shiv Puja', 'Mahamrityunjay Mantra Jaap', 'Havan', 'Aarti'],
    packages: { basic: { price: 5100, samagri: 1500, pandits: 1, hours: 4, adds: '11,000 jaap' }, standard: { price: 21000, samagri: 2500, pandits: 5, hours: 8, adds: '51,000 jaap' }, premium: { price: 51000, samagri: 4100, pandits: 11, hours: 16, adds: '1,25,000 jaap over several days' } },
    faqs: [
      ['How many times is the mantra chanted?', 'That depends on the package: 11,000 for Basic, 51,000 for Standard and the full 1,25,000 for Premium.'],
      ['Can the person it is for be absent?', 'Yes. The sankalp is taken in their name, and a family member can sit for the puja on their behalf.'],
      ['Is this a substitute for treatment?', 'No. It is a traditional prayer. Please continue any treatment your doctor has advised.'],
    ],
  },
  {
    slug: 'navgrah-shanti-puja',
    name: 'Navgrah Shanti Puja',
    hi: 'नवग्रह शांति पूजा',
    category: 'dosha',
    short: 'Puja of the nine planets, traditionally done for planetary peace.',
    about: [
      'Navgrah Shanti is the worship of the nine grahas of Vedic astrology: Surya, Chandra, Mangal, Budh, Guru, Shukra, Shani, Rahu and Ketu. Each is invoked with its own mantra, grain and colour.',
      'It is often recommended by astrologers during a difficult dasha, and is also commonly performed as part of larger ceremonies such as a griha pravesh or a wedding.',
    ],
    vidhi: [
      'Sankalp and Ganesh puja.',
      'The Navagraha mandal is drawn with nine grains.',
      'Each graha is invoked and worshipped with its own mantra.',
      'Graha mantra jaap, followed by a havan.',
      'Aarti, and a daan suggested by the pandit.',
    ],
    includes: ['Ganesh Puja', 'Navagraha Mandal', 'Graha Mantra Jaap', 'Havan', 'Aarti'],
    packages: { basic: { price: 3100, samagri: 1500, pandits: 1, hours: 2 }, standard: { price: 5100, samagri: 2100, pandits: 2, hours: 3, adds: 'Graha jaap for each planet' }, premium: { price: 11000, samagri: 3100, pandits: 3, hours: 4, adds: 'Extended jaap and full havan' } },
    faqs: [
      ['Do I need my kundli for this?', 'It helps the pandit focus on the grahas that matter, but it is not required. You can also first consult an astrologer on Astrowani.'],
      ['Can it be done for the whole family?', 'Yes. The sankalp can include several family members.'],
      ['How long does it take?', 'Two to four hours depending on the package.'],
    ],
  },
  {
    slug: 'kaal-sarp-dosh-puja',
    name: 'Kaal Sarp Dosh Puja',
    hi: 'काल सर्प दोष पूजा',
    category: 'dosha',
    short: 'Shanti puja for Kaal Sarp yoga in a birth chart.',
    about: [
      'Kaal Sarp yoga is said to be present when every planet in a birth chart falls between Rahu and Ketu. The Kaal Sarp Dosh shanti puja is the traditional remedy, worshipping the Nag devtas, Rahu, Ketu and Lord Shiva.',
      'Whether the yoga is present, and whether its classical cancellation conditions apply, should be checked from your kundli first: an astrologer on Astrowani can do that before you book.',
    ],
    vidhi: [
      'Sankalp and Ganesh puja.',
      'Kalash sthapana and Navagraha puja.',
      'Nag puja with silver Nag-Nagin.',
      'Rahu and Ketu mantra jaap and Rudrabhishek.',
      'Havan, aarti, and visarjan of the Nag-Nagin in flowing water.',
    ],
    includes: ['Ganesh Puja', 'Navagraha Puja', 'Nag Puja', 'Rahu-Ketu Jaap', 'Rudrabhishek', 'Havan'],
    packages: { basic: { price: 3100, samagri: 2100, pandits: 1, hours: 2.5 }, standard: { price: 5100, samagri: 2500, pandits: 2, hours: 3, adds: 'Rudrabhishek' }, premium: { price: 11000, samagri: 3500, pandits: 3, hours: 4, adds: 'Extended Rahu-Ketu jaap and havan' } },
    faqs: [
      ['How do I know if I have Kaal Sarp Dosh?', 'It is read from your birth chart. Talk to an astrologer on Astrowani before booking, so the puja is done only if it actually applies.'],
      ['Where is this puja usually done?', 'Trimbakeshwar and Ujjain are famous for it, but it is also performed at home with the full vidhi.'],
      ['Is one puja enough?', 'Traditionally it is performed once. Your pandit will tell you if anything further is customary in your family\'s tradition.'],
    ],
  },
  {
    slug: 'mangal-dosh-puja',
    name: 'Mangal Dosh Puja',
    hi: 'मंगल दोष पूजा',
    category: 'dosha',
    short: 'Mangal shanti puja, often before marriage.',
    about: [
      'Mangal Dosh, or Manglik dosha, is read when Mars sits in certain houses of a birth chart. It is most often discussed before marriage, and the Mangal shanti puja is the traditional remedy.',
      'Many charts have the dosha cancelled by other placements. Check this with an astrologer first: it is the part most quick reports leave out.',
    ],
    vidhi: [
      'Sankalp and Ganesh puja.',
      'Kalash sthapana and Navagraha puja.',
      'Mangal puja with red flowers, red cloth and masoor dal.',
      'Mangal mantra jaap.',
      'Havan, aarti and daan.',
    ],
    includes: ['Ganesh Puja', 'Navagraha Puja', 'Mangal Puja', 'Mangal Mantra Jaap', 'Havan'],
    packages: { basic: { price: 2100, samagri: 1500, pandits: 1, hours: 2 }, standard: { price: 5100, samagri: 2100, pandits: 2, hours: 3, adds: '10,000 Mangal jaap' }, premium: { price: 11000, samagri: 3100, pandits: 3, hours: 4, adds: 'Bhat puja and extended havan' } },
    faqs: [
      ['Is Mangal Dosh always a problem?', 'No. It is often cancelled by other placements in the chart. Check your kundli with an astrologer before booking.'],
      ['When should it be done?', 'Usually before marriage, on a Tuesday or a date the pandit chooses.'],
      ['Can both partners sit for it?', 'Yes, if both charts have the dosha the sankalp can include both.'],
    ],
  },
  {
    slug: 'vivah-puja',
    name: 'Vivah (Marriage) Puja',
    hi: 'विवाह पूजा',
    category: 'sanskar',
    short: 'Hindu wedding rituals: from Ganesh puja to saat phere.',
    about: [
      'A Hindu vivah is a sequence of rituals: Ganesh puja and Kanyadaan, the sacred fire, the seven pheras around it and the saptapadi vows. The exact ceremonies differ from region to region.',
      'Tell us your community and tradition when booking, so we send a pandit who performs the vivah the way your family expects: North Indian, Marwari, Bengali, Marathi, South Indian and others.',
    ],
    vidhi: [
      'Ganesh puja and Gauri puja.',
      'Varmala and Kanyadaan.',
      'Agni sthapana and the vivah havan.',
      'Saat phere and the saptapadi vows.',
      'Sindoor daan, mangalsutra and ashirwad.',
    ],
    includes: ['Ganesh Puja', 'Kanyadaan', 'Vivah Havan', 'Saat Phere', 'Saptapadi'],
    packages: { basic: { price: 11000, samagri: 5100, pandits: 1, hours: 4 }, standard: { price: 21000, samagri: 7100, pandits: 2, hours: 5, adds: 'Haldi and tilak rituals' }, premium: { price: 51000, samagri: 11000, pandits: 3, hours: 8, adds: 'All pre-wedding rituals' } },
    faqs: [
      ['Can you match our regional tradition?', 'Yes. Mention your community and language when booking and we assign a pandit who follows that tradition.'],
      ['Do you help with the muhurat?', 'Yes. Choose "Let Pandit Ji decide" and the pandit will suggest wedding dates from the Panchang.'],
      ['Is kundli matching included?', 'Not in the puja. You can do kundli matching with an astrologer on Astrowani beforehand.'],
    ],
  },
  {
    slug: 'mundan-sanskar',
    name: 'Mundan Sanskar',
    hi: 'मुंडन संस्कार',
    category: 'sanskar',
    short: 'A child\'s first haircut, one of the sixteen sanskars.',
    about: [
      'Mundan, or Chudakarana, is the ceremony of a child\'s first haircut and one of the sixteen Hindu sanskars. It is usually performed in the first, third or fifth year.',
      'The pandit performs the puja and havan while a barber shaves the head; many families keep a small tuft, the shikha.',
    ],
    vidhi: [
      'Sankalp and Ganesh puja.',
      'Kalash sthapana and puja of the family deity.',
      'Havan.',
      'The first hair is cut with mantras, then the head is shaved.',
      'Ashirwad, and the hair is offered as the family tradition requires.',
    ],
    includes: ['Ganesh Puja', 'Kuldevta Puja', 'Havan', 'Mundan', 'Ashirwad'],
    packages: { basic: { price: 2100, samagri: 1100, pandits: 1, hours: 1.5 }, standard: { price: 3100, samagri: 1500, pandits: 1, hours: 2, adds: 'Havan' }, premium: { price: 5100, samagri: 2100, pandits: 2, hours: 2.5, adds: 'Navagraha puja and havan' } },
    faqs: [
      ['At what age is mundan done?', 'Traditionally in the first, third or fifth year. The pandit can suggest a muhurat.'],
      ['Do you arrange the barber?', 'Not yet: please arrange one yourself, or mention it in the notes and our team will try to help.'],
      ['Can it be done at home?', 'Yes, this booking is for the ceremony at your home.'],
    ],
  },
  {
    slug: 'namkaran-sanskar',
    name: 'Namkaran Sanskar',
    hi: 'नामकरण संस्कार',
    category: 'sanskar',
    short: 'Naming ceremony for a newborn.',
    about: [
      'Namkaran is the naming ceremony for a newborn, traditionally held on the eleventh or twelfth day after birth, though many families hold it later.',
      'The pandit can suggest the auspicious first letter from the baby\'s nakshatra, which needs the time and place of birth.',
    ],
    vidhi: [
      'Sankalp and Ganesh puja.',
      'Puja of the family deity.',
      'Havan.',
      'The name is whispered in the baby\'s ear and announced.',
      'Ashirwad from the elders.',
    ],
    includes: ['Ganesh Puja', 'Kuldevta Puja', 'Havan', 'Naam Sanskar', 'Ashirwad'],
    packages: { basic: { price: 2100, samagri: 1100, pandits: 1, hours: 1.5 }, standard: { price: 3100, samagri: 1500, pandits: 1, hours: 2, adds: 'Nakshatra-based first letter' }, premium: { price: 5100, samagri: 2100, pandits: 2, hours: 2.5, adds: 'Navagraha puja and havan' } },
    faqs: [
      ['When is namkaran done?', 'Traditionally on the eleventh or twelfth day after birth, but it can be held later.'],
      ['Can the pandit suggest a letter for the name?', 'Yes. Add the baby\'s birth date, time and place in the notes.'],
      ['How long does it take?', 'About one and a half to two and a half hours.'],
    ],
  },
  {
    slug: 'ganesh-puja',
    name: 'Ganesh Puja',
    hi: 'गणेश पूजा',
    category: 'festival',
    short: 'Worship of Lord Ganesha before any new beginning.',
    about: [
      'Lord Ganesha is worshipped first in every Hindu ceremony as the remover of obstacles. A Ganesh Puja on its own is held for a new beginning: a shop opening, a new vehicle, a new job, or on Ganesh Chaturthi.',
      'It is short and simple, and is one of the easiest pujas to arrange at home or at a workplace.',
    ],
    vidhi: [
      'Sankalp.',
      'Ganesh sthapana and invocation.',
      'Shodashopachar puja: the sixteen offerings.',
      'Durva, modak and red flowers are offered.',
      'Aarti and prasad.',
    ],
    includes: ['Sankalp', 'Ganesh Sthapana', 'Shodashopachar Puja', 'Aarti'],
    packages: { basic: { price: 1100, samagri: 800, pandits: 1, hours: 1 }, standard: { price: 2100, samagri: 1100, pandits: 1, hours: 1.5, adds: 'Ganesh Atharvashirsha path' }, premium: { price: 5100, samagri: 1500, pandits: 2, hours: 2.5, adds: 'Havan' } },
    faqs: [
      ['Can it be done at a shop or office?', 'Yes. Enter the shop or office address as the puja address.'],
      ['Is it done on Ganesh Chaturthi?', 'Yes, and on any day you choose. Bookings around Ganesh Chaturthi fill up early.'],
      ['How long does it take?', 'One to two and a half hours.'],
    ],
  },
  {
    slug: 'lakshmi-puja',
    name: 'Lakshmi Puja',
    hi: 'लक्ष्मी पूजा',
    category: 'festival',
    short: 'Worship of Goddess Lakshmi, especially on Diwali.',
    about: [
      'Lakshmi Puja is the worship of Goddess Lakshmi, most widely on the evening of Diwali, together with Lord Ganesha and Kuber. Businesses also perform it for a new account book, the chopda pujan.',
      'The puja is done in the pradosh kaal on Diwali evening, so bookings for that day are best made well ahead.',
    ],
    vidhi: [
      'Sankalp, Ganesh puja and Kalash sthapana.',
      'Lakshmi sthapana and invocation.',
      'Shodashopachar puja of Lakshmi, Ganesha and Kuber.',
      'Chopda or account-book pujan for businesses.',
      'Aarti and prasad.',
    ],
    includes: ['Ganesh Puja', 'Kalash Sthapana', 'Lakshmi Puja', 'Kuber Puja', 'Aarti'],
    packages: { basic: { price: 1100, samagri: 1100, pandits: 1, hours: 1 }, standard: { price: 2100, samagri: 1500, pandits: 1, hours: 1.5, adds: 'Chopda pujan' }, premium: { price: 5100, samagri: 2100, pandits: 2, hours: 2.5, adds: 'Shri Suktam path and havan' } },
    faqs: [
      ['When should I book for Diwali?', 'As early as possible: the evening muhurat on Diwali is short and pandits are booked weeks ahead.'],
      ['Can it be done at my shop?', 'Yes, including chopda pujan for the new account books.'],
      ['Is it only for Diwali?', 'No. Many families perform it on Fridays, on Dhanteras or for a new business.'],
    ],
  },
  {
    slug: 'vastu-shanti-puja',
    name: 'Vastu Shanti Puja',
    hi: 'वास्तु शांति पूजा',
    category: 'home',
    short: 'Puja of the Vastu Purush for a home or workplace.',
    about: [
      'Vastu Shanti is the worship of the Vastu Purush and the deities of the directions. It is performed for a new home or office, after a renovation, or when a family feels the layout of a house is not right.',
      'It is often combined with Griha Pravesh. If you also want advice on the layout itself, a Vastu consultant on Astrowani can review your floor plan first.',
    ],
    vidhi: [
      'Sankalp, Ganesh puja and Kalash sthapana.',
      'The Vastu mandal is prepared.',
      'Puja of the Vastu Purush and the directional deities.',
      'Navagraha puja and Vastu havan.',
      'Aarti, and the pandit suggests any traditional remedies.',
    ],
    includes: ['Ganesh Puja', 'Vastu Mandal', 'Vastu Purush Puja', 'Navagraha Puja', 'Havan'],
    packages: { basic: { price: 3100, samagri: 1500, pandits: 1, hours: 2 }, standard: { price: 5100, samagri: 2100, pandits: 2, hours: 3, adds: 'Navagraha havan' }, premium: { price: 11000, samagri: 3100, pandits: 3, hours: 4, adds: 'Extended Vastu havan' } },
    faqs: [
      ['Is Vastu Shanti the same as Griha Pravesh?', 'They are different pujas, but Vastu Shanti is usually part of a Griha Pravesh. Book Griha Pravesh if you are moving into a new home.'],
      ['Can it be done for an office or shop?', 'Yes. Enter the office or shop address as the puja address.'],
      ['Will the pandit check the layout?', 'The pandit performs the puja. For layout advice, consult a Vastu expert on Astrowani.'],
    ],
  },
];

const CATEGORIES = {
  home: 'Home & Vastu',
  festival: 'Festivals & Katha',
  shiva: 'Shiva Puja',
  hanuman: 'Hanuman Puja',
  dosha: 'Dosha Shanti',
  sanskar: 'Sanskar',
};

// `languages`: the languages pandits there most often perform in.
// `localities`: shown on the city page so it is about THIS city, not a template.
const CITIES = [
  { slug: 'jaipur', name: 'Jaipur', state: 'Rajasthan', live: false, languages: ['Hindi', 'Marwari', 'Sanskrit'], temples: ['Govind Dev Ji Temple', 'Moti Dungri Ganesh Temple', 'Birla Mandir'], localities: ['Malviya Nagar', 'Vaishali Nagar', 'Mansarovar', 'C-Scheme', 'Jagatpura', 'Raja Park', 'Vidhyadhar Nagar', 'Tonk Road'], note: 'Jaipur families often follow Marwari custom for a griha pravesh or a vivah, and the pandit will follow yours.' },
  { slug: 'new-delhi', name: 'New Delhi', state: 'Delhi', live: false, languages: ['Hindi', 'Punjabi', 'Sanskrit'], temples: ['Birla Mandir (Laxminarayan)', 'Jhandewalan Temple', 'Hanuman Mandir, Connaught Place'], localities: ['Connaught Place', 'Karol Bagh', 'Rajouri Garden', 'Dwarka', 'Lajpat Nagar', 'Greater Kailash', 'Saket', 'Janakpuri'], note: 'For a society flat, mention any rules about havan smoke in the notes, and the pandit will plan around them.' },
  { slug: 'old-delhi', name: 'Old Delhi', state: 'Delhi', live: false, languages: ['Hindi', 'Sanskrit'], temples: ['Gauri Shankar Temple, Chandni Chowk', 'Shri Digambar Jain Lal Mandir', 'Marghat Wale Hanuman Baba'], localities: ['Chandni Chowk', 'Chawri Bazar', 'Daryaganj', 'Sadar Bazar', 'Kashmere Gate', 'Civil Lines', 'Kamla Nagar', 'Shakti Nagar'], note: 'In the walled city\'s narrow lanes, tell us the nearest landmark and parking spot so the pandit reaches you on time.' },
  { slug: 'noida', name: 'Noida', state: 'Uttar Pradesh', live: false, languages: ['Hindi', 'Sanskrit'], temples: ['ISKCON Noida', 'Sai Baba Temple, Sector 61', 'Shri Sanatan Dharam Mandir, Sector 19'], localities: ['Sector 18', 'Sector 50', 'Sector 62', 'Sector 76', 'Sector 137', 'Sector 150', 'Noida Extension', 'Sector 44'], note: 'For high-rise societies, add the tower and flat number in the address so the pandit can get through the gate.' },
  { slug: 'greater-noida', name: 'Greater Noida', state: 'Uttar Pradesh', live: false, languages: ['Hindi', 'Sanskrit'], temples: ['ISKCON Greater Noida', 'Shri Gaur Radha Krishna Temple'], localities: ['Pari Chowk', 'Alpha 1', 'Beta 2', 'Gamma 1', 'Knowledge Park', 'Greater Noida West', 'Omicron', 'Techzone'], note: 'Many families here are moving into newly handed-over flats, so Griha Pravesh and Vastu Shanti are the most asked-for pujas.' },
  { slug: 'gurugram', name: 'Gurugram', state: 'Haryana', live: false, languages: ['Hindi', 'Punjabi', 'Sanskrit'], temples: ['Sheetla Mata Mandir', 'ISKCON Gurugram', 'Shiv Mandir, Sector 15'], localities: ['DLF Phase 1-5', 'Sohna Road', 'Golf Course Road', 'Sector 56', 'Palam Vihar', 'South City', 'New Gurgaon', 'MG Road'], note: 'Weekday evening and weekend slots fill first here; choose "Let Pandit Ji decide" if your date is flexible.' },
  { slug: 'ghaziabad', name: 'Ghaziabad', state: 'Uttar Pradesh', live: false, languages: ['Hindi', 'Sanskrit'], temples: ['Dudheshwar Nath Temple', 'ISKCON Ghaziabad'], localities: ['Indirapuram', 'Vaishali', 'Raj Nagar Extension', 'Kaushambi', 'Vasundhara', 'Crossings Republik', 'Raj Nagar', 'Kavi Nagar'], note: 'The ancient Dudheshwar Nath temple makes Rudrabhishek especially popular here in Sawan.' },
  { slug: 'faridabad', name: 'Faridabad', state: 'Haryana', live: false, languages: ['Hindi', 'Sanskrit'], temples: ['ISKCON Faridabad', 'Sai Dham'], localities: ['Sector 15', 'Sector 21', 'NIT', 'Greater Faridabad', 'Ballabgarh', 'Sector 37', 'Old Faridabad', 'Surajkund'], note: 'Greater Faridabad\'s new sectors see many Griha Pravesh bookings; tell us your sector and tower when you book.' },
  { slug: 'mumbai', name: 'Mumbai', state: 'Maharashtra', live: false, languages: ['Hindi', 'Marathi', 'Gujarati', 'Sanskrit'], temples: ['Siddhivinayak Temple', 'Mahalaxmi Temple', 'Babulnath Temple'], localities: ['Andheri', 'Borivali', 'Powai', 'Thane', 'Dadar', 'Bandra', 'Chembur', 'Navi Mumbai'], note: 'Tell us whether you want a Marathi, Gujarati or North Indian pandit; Mumbai families often have a strong preference.' },
  { slug: 'bangalore', name: 'Bangalore', state: 'Karnataka', live: false, languages: ['Hindi', 'Kannada', 'Telugu', 'Sanskrit'], temples: ['ISKCON Bangalore', 'Bull Temple, Basavanagudi', 'Kadu Malleshwara Temple'], localities: ['Whitefield', 'Koramangala', 'HSR Layout', 'Electronic City', 'Marathahalli', 'Jayanagar', 'Hebbal', 'Sarjapur Road'], note: 'Many Bangalore families are from the north and want a Hindi-speaking pandit: choose your language in the booking.' },
  { slug: 'kolkata', name: 'Kolkata', state: 'West Bengal', live: false, languages: ['Bengali', 'Hindi', 'Sanskrit'], temples: ['Kalighat Kali Temple', 'Dakshineswar Kali Temple', 'Birla Mandir'], localities: ['Salt Lake', 'New Town', 'Behala', 'Ballygunge', 'Howrah', 'Dum Dum', 'Tollygunge', 'Rajarhat'], note: 'Choose Bengali or Hindi: Bengali and Marwari households in Kolkata follow quite different vidhi.' },
  { slug: 'hyderabad', name: 'Hyderabad', state: 'Telangana', live: false, languages: ['Telugu', 'Hindi', 'Sanskrit'], temples: ['Birla Mandir', 'Chilkur Balaji Temple', 'Peddamma Temple'], localities: ['Gachibowli', 'Kondapur', 'Kukatpally', 'Madhapur', 'Banjara Hills', 'Secunderabad', 'Miyapur', 'LB Nagar'], note: 'Telugu and North Indian traditions differ for Griha Pravesh; the language you choose decides which pandit we send.' },
  { slug: 'pune', name: 'Pune', state: 'Maharashtra', live: false, languages: ['Marathi', 'Hindi', 'Sanskrit'], temples: ['Dagdusheth Halwai Ganapati', 'Parvati Temple', 'Chaturshringi Temple'], localities: ['Hinjewadi', 'Wakad', 'Baner', 'Kharadi', 'Kothrud', 'Hadapsar', 'Viman Nagar', 'Pimpri-Chinchwad'], note: 'Ganesh Puja bookings peak around Ganeshotsav, when Pune\'s pandits are busiest: book early.' },
  { slug: 'chennai', name: 'Chennai', state: 'Tamil Nadu', live: false, languages: ['Tamil', 'Hindi', 'Sanskrit'], temples: ['Kapaleeshwarar Temple', 'Parthasarathy Temple', 'Ashtalakshmi Temple'], localities: ['T. Nagar', 'Anna Nagar', 'Velachery', 'Adyar', 'OMR', 'Tambaram', 'Porur', 'Mylapore'], note: 'Choose Tamil for a vadhyar who follows South Indian vidhi, or Hindi for North Indian custom.' },
  { slug: 'ahmedabad', name: 'Ahmedabad', state: 'Gujarat', live: false, languages: ['Gujarati', 'Hindi', 'Sanskrit'], temples: ['Akshardham (Gandhinagar)', 'Bhadrakali Temple', 'ISKCON Ahmedabad'], localities: ['Satellite', 'Bopal', 'Prahlad Nagar', 'Maninagar', 'Navrangpura', 'Chandkheda', 'Gota', 'Vastrapur'], note: 'Gujarati households often add a Satyanarayan Katha to a Griha Pravesh; ask the pandit when he calls.' },
  { slug: 'varanasi', name: 'Varanasi', state: 'Uttar Pradesh', live: false, languages: ['Hindi', 'Bhojpuri', 'Sanskrit'], temples: ['Kashi Vishwanath Temple', 'Sankat Mochan Hanuman Temple', 'Kaal Bhairav Temple'], localities: ['Assi', 'Lanka', 'Sigra', 'Bhelupur', 'Godowlia', 'Sarnath', 'Mahmoorganj', 'Cantt'], note: 'Varanasi\'s pandits are known for Rudrabhishek and Vedic chanting; Sawan bookings fill quickly.' },
  { slug: 'ujjain', name: 'Ujjain', state: 'Madhya Pradesh', live: false, languages: ['Hindi', 'Sanskrit'], temples: ['Mahakaleshwar Jyotirlinga', 'Kal Bhairav Temple', 'Harsiddhi Temple'], localities: ['Mahakal area', 'Freeganj', 'Nanakheda', 'Dewas Road', 'Indore Road', 'Madhav Nagar', 'Rishi Nagar', 'Tower Chowk'], note: 'Ujjain is famous for Kaal Sarp Dosh and Mangal Dosh pujas; this booking is for the puja at your home or lodging.' },
  { slug: 'haridwar', name: 'Haridwar', state: 'Uttarakhand', live: false, languages: ['Hindi', 'Garhwali', 'Sanskrit'], temples: ['Har Ki Pauri', 'Mansa Devi Temple', 'Chandi Devi Temple'], localities: ['Jwalapur', 'BHEL Ranipur', 'Kankhal', 'Shivalik Nagar', 'Har Ki Pauri area', 'Bahadrabad', 'Roorkee Road', 'Haridwar Bypass'], note: 'Haridwar families often combine a home puja with a ganga snan; the pandit can suggest a muhurat for both.' },
  { slug: 'nashik', name: 'Nashik', state: 'Maharashtra', live: false, languages: ['Marathi', 'Hindi', 'Sanskrit'], temples: ['Trimbakeshwar Jyotirlinga', 'Kalaram Temple', 'Sita Gufa'], localities: ['Gangapur Road', 'College Road', 'Indira Nagar', 'Panchavati', 'Nashik Road', 'CIDCO', 'Satpur', 'Deolali'], note: 'Trimbakeshwar nearby is known for Kaal Sarp shanti; this booking brings a pandit to your home in Nashik.' },
  { slug: 'lucknow', name: 'Lucknow', state: 'Uttar Pradesh', live: false, languages: ['Hindi', 'Awadhi', 'Sanskrit'], temples: ['Hanuman Setu Temple', 'Chandrika Devi Temple', 'Mankameshwar Temple'], localities: ['Gomti Nagar', 'Indira Nagar', 'Aliganj', 'Hazratganj', 'Jankipuram', 'Alambagh', 'Ashiyana', 'Vrindavan Yojana'], note: 'Bada Mangal in Jyeshtha makes Sunderkand Path one of the most booked pujas in Lucknow.' },
];

// Country pages: online puja over video for Indians abroad. Not doorstep.
const COUNTRIES = [
  { slug: 'usa', name: 'USA', the: 'the USA', tz: 'US time zones (ET, CT, MT, PT)', live: false, note: 'Pujas are usually scheduled in the US evening, which is early morning in India: the time pandits traditionally prefer.' },
  { slug: 'uk', name: 'UK', the: 'the UK', tz: 'UK time (GMT/BST)', live: false, note: 'UK mornings line up with Indian afternoons, so weekend morning slots are the easiest to arrange.' },
  { slug: 'canada', name: 'Canada', the: 'Canada', tz: 'Canadian time zones (ET, PT and others)', live: false, note: 'As with the USA, Canadian evenings fall in the Indian early morning, which suits most pujas.' },
  { slug: 'australia', name: 'Australia', the: 'Australia', tz: 'Australian time zones (AEST, AWST and others)', live: false, note: 'Australia is ahead of India, so a morning puja in Sydney is late morning for the pandit: an easy fit.' },
  { slug: 'uae', name: 'UAE', the: 'the UAE', tz: 'Gulf time (GST)', live: false, note: 'With only a 90-minute difference from India, almost any slot works for families in Dubai, Abu Dhabi and Sharjah.' },
];

// Languages offered in the booking form.
const LANGUAGES = ['Hindi', 'Sanskrit', 'Marathi', 'Gujarati', 'Bengali', 'Punjabi', 'Marwari', 'Telugu', 'Tamil', 'Kannada', 'English'];

// Time-of-day choices. "Pandit decides" is separate (date can be left to him too).
const SLOTS = [
  { key: 'morning', label: 'Morning (6 am – 12 pm)' },
  { key: 'afternoon', label: 'Afternoon (12 – 4 pm)' },
  { key: 'evening', label: 'Evening (4 – 9 pm)' },
  { key: 'any', label: 'Any time / as per muhurat' },
];

// The support WhatsApp number, digits only with country code (e.g. '919876543210').
// EMPTY ON PURPOSE: no number is configured anywhere yet (app_settings
// whatsapp_shop_number is blank), and a WhatsApp button that opens nothing is
// worse than none. While empty, no WhatsApp button is rendered.
const WHATSAPP = '';

module.exports = { TIERS, PUJAS, CATEGORIES, CITIES, COUNTRIES, LANGUAGES, SLOTS, WHATSAPP };
