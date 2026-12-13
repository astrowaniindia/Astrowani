// A copy of astrowani-backend/src/pujaCatalog.json, bundled so the puja screens work
// before the first network reply and offline. The live list comes from
// GET /api/puja/catalog (src/api/PujaApi.js), so opening a new city needs no app update.
// Refresh this copy when the catalogue changes: it is only the fallback.
export default {
 "pujas": [
  {
   "slug": "griha-pravesh-puja",
   "name": "Griha Pravesh Puja",
   "hi": "गृह प्रवेश पूजा",
   "category": "home",
   "hours": [
    2,
    4
   ]
  },
  {
   "slug": "satyanarayan-puja",
   "name": "Satyanarayan Puja",
   "hi": "सत्यनारायण पूजा",
   "category": "festival",
   "hours": [
    2,
    3
   ]
  },
  {
   "slug": "rudrabhishek-puja",
   "name": "Rudrabhishek Puja",
   "hi": "रुद्राभिषेक पूजा",
   "category": "shiva",
   "hours": [
    1.5,
    4
   ]
  },
  {
   "slug": "sunderkand-path",
   "name": "Sunderkand Path",
   "hi": "सुंदरकांड पाठ",
   "category": "hanuman",
   "hours": [
    2.5,
    3.5
   ]
  },
  {
   "slug": "mahamrityunjay-jaap",
   "name": "Mahamrityunjay Jaap",
   "hi": "महामृत्युंजय जाप",
   "category": "shiva",
   "hours": [
    4,
    16
   ]
  },
  {
   "slug": "navgrah-shanti-puja",
   "name": "Navgrah Shanti Puja",
   "hi": "नवग्रह शांति पूजा",
   "category": "dosha",
   "hours": [
    2,
    4
   ]
  },
  {
   "slug": "kaal-sarp-dosh-puja",
   "name": "Kaal Sarp Dosh Puja",
   "hi": "काल सर्प दोष पूजा",
   "category": "dosha",
   "hours": [
    2.5,
    4
   ]
  },
  {
   "slug": "mangal-dosh-puja",
   "name": "Mangal Dosh Puja",
   "hi": "मंगल दोष पूजा",
   "category": "dosha",
   "hours": [
    2,
    4
   ]
  },
  {
   "slug": "vivah-puja",
   "name": "Vivah (Marriage) Puja",
   "hi": "विवाह पूजा",
   "category": "sanskar",
   "hours": [
    4,
    8
   ]
  },
  {
   "slug": "mundan-sanskar",
   "name": "Mundan Sanskar",
   "hi": "मुंडन संस्कार",
   "category": "sanskar",
   "hours": [
    1.5,
    2.5
   ]
  },
  {
   "slug": "namkaran-sanskar",
   "name": "Namkaran Sanskar",
   "hi": "नामकरण संस्कार",
   "category": "sanskar",
   "hours": [
    1.5,
    2.5
   ]
  },
  {
   "slug": "ganesh-puja",
   "name": "Ganesh Puja",
   "hi": "गणेश पूजा",
   "category": "festival",
   "hours": [
    1,
    2.5
   ]
  },
  {
   "slug": "lakshmi-puja",
   "name": "Lakshmi Puja",
   "hi": "लक्ष्मी पूजा",
   "category": "festival",
   "hours": [
    1,
    2.5
   ]
  },
  {
   "slug": "vastu-shanti-puja",
   "name": "Vastu Shanti Puja",
   "hi": "वास्तु शांति पूजा",
   "category": "home",
   "hours": [
    2,
    4
   ]
  }
 ],
 "cities": [
  {
   "slug": "jaipur",
   "name": "Jaipur",
   "state": "Rajasthan",
   "live": true
  },
  {
   "slug": "new-delhi",
   "name": "New Delhi",
   "state": "Delhi",
   "live": false
  },
  {
   "slug": "old-delhi",
   "name": "Old Delhi",
   "state": "Delhi",
   "live": false
  },
  {
   "slug": "noida",
   "name": "Noida",
   "state": "Uttar Pradesh",
   "live": false
  },
  {
   "slug": "greater-noida",
   "name": "Greater Noida",
   "state": "Uttar Pradesh",
   "live": false
  },
  {
   "slug": "gurugram",
   "name": "Gurugram",
   "state": "Haryana",
   "live": false
  },
  {
   "slug": "ghaziabad",
   "name": "Ghaziabad",
   "state": "Uttar Pradesh",
   "live": false
  },
  {
   "slug": "faridabad",
   "name": "Faridabad",
   "state": "Haryana",
   "live": false
  },
  {
   "slug": "mumbai",
   "name": "Mumbai",
   "state": "Maharashtra",
   "live": false
  },
  {
   "slug": "bangalore",
   "name": "Bangalore",
   "state": "Karnataka",
   "live": false
  },
  {
   "slug": "kolkata",
   "name": "Kolkata",
   "state": "West Bengal",
   "live": false
  },
  {
   "slug": "hyderabad",
   "name": "Hyderabad",
   "state": "Telangana",
   "live": false
  },
  {
   "slug": "pune",
   "name": "Pune",
   "state": "Maharashtra",
   "live": false
  },
  {
   "slug": "chennai",
   "name": "Chennai",
   "state": "Tamil Nadu",
   "live": false
  },
  {
   "slug": "ahmedabad",
   "name": "Ahmedabad",
   "state": "Gujarat",
   "live": false
  },
  {
   "slug": "varanasi",
   "name": "Varanasi",
   "state": "Uttar Pradesh",
   "live": false
  },
  {
   "slug": "ujjain",
   "name": "Ujjain",
   "state": "Madhya Pradesh",
   "live": false
  },
  {
   "slug": "haridwar",
   "name": "Haridwar",
   "state": "Uttarakhand",
   "live": false
  },
  {
   "slug": "nashik",
   "name": "Nashik",
   "state": "Maharashtra",
   "live": false
  },
  {
   "slug": "lucknow",
   "name": "Lucknow",
   "state": "Uttar Pradesh",
   "live": false
  }
 ],
 "countries": [
  {
   "slug": "usa",
   "name": "USA",
   "tz": "US time zones (ET, CT, MT, PT)",
   "live": false
  },
  {
   "slug": "uk",
   "name": "UK",
   "tz": "UK time (GMT/BST)",
   "live": false
  },
  {
   "slug": "canada",
   "name": "Canada",
   "tz": "Canadian time zones (ET, PT and others)",
   "live": false
  },
  {
   "slug": "australia",
   "name": "Australia",
   "tz": "Australian time zones (AEST, AWST and others)",
   "live": false
  },
  {
   "slug": "uae",
   "name": "UAE",
   "tz": "Gulf time (GST)",
   "live": false
  }
 ],
 "languages": [
  "Hindi",
  "Sanskrit",
  "Marathi",
  "Gujarati",
  "Bengali",
  "Punjabi",
  "Marwari",
  "Telugu",
  "Tamil",
  "Kannada",
  "English"
 ],
 "slots": [
  {
   "key": "morning",
   "label": "Morning (6 am – 12 pm)"
  },
  {
   "key": "afternoon",
   "label": "Afternoon (12 – 4 pm)"
  },
  {
   "key": "evening",
   "label": "Evening (4 – 9 pm)"
  },
  {
   "key": "any",
   "label": "Any time / as per muhurat"
  }
 ]
};
