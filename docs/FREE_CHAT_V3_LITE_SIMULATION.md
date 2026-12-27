# Free Chat V3 simulated consultations

Only invented customer messages were used. The chart example uses a test fixture. Each reply is labelled with its source. The time shown covers provider attempts only, excluding app typing and queue delays. A slash separates bubbles. Bracketed terms describe routing and are hidden in the app.

28 replies · 14 model calls with replies · 13 local responses · 1 mobile fallback

## blocked

**Customer**  usne mujhe block kr diya / wapas aayega kya [blocked]

**Astrowani**  kab se block hai? (local:clarifier)

**Customer**  15 din se [blocked]

**Astrowani**  wapas aayenge ya nhi ye sirf block se nhi pta chalega / us din koi jhagda hua tha? (local:clarifier)

**Customer**  jhagda hua tha [argument]

**Astrowani**  acha jhagda hua tha (gemini-3.5-flash-lite (consult key) 2112ms)

**Customer**  nhi sorry maine usko block kiya tha [blocked]

**Astrowani**  acha aapne block kiya tha / fir isse unki marzi ka pta nhi chalta ji (local:direct)

## job

**Customer**  govt job kab lagegi [competitive_exam]

**Astrowani**  abhi taiyari chal rhi hai ya paper de diya? (local:clarifier)

**Customer**  tier 2 diya hai [competitive_exam]

**Astrowani**  acha ji, thoda aur bataye (mobile fallback timeout)

**Customer**  tier 1 clear hai tier 2 de diya [competitive_exam]

**Astrowani**  pehla paper nikal gaya ji / ab agle round ki baat hai (gemini-3.5-flash-lite (consult key) 673ms)

**Customer**  selection hoga ya nahi seedha btao [pending_result]

**Astrowani**  kal hi pta chalega ji / aaj pakka bolna jaldi hogi (gemini-3.5-flash-lite (consult key) 439ms)

## switch

**Customer**  meri shadi kab hogi [marriage_timing]

**Astrowani**  abhi koi rishta chal rha hai? (local:clarifier)

**Customer**  ek rishta aaya hai [marriage_timing]

**Astrowani**  rishta aaya hai ji, date abhi kehna jaldi hoga / aapko pasand hai wo? (local:clarifier)

**Customer**  ab job ka batao interview ho gya [interview]

**Astrowani**  interview ho gaya ji / result ka intezaar hai abhi (gemini-3.5-flash-lite (consult key) 1671ms)

**Customer**  aur shaadi wali baat? [marriage_timing]

**Astrowani**  haan ji us rishte ki baat kr rhe the / aapki taraf se haan hai ya abhi soch rhe ho? (local:clarifier)

## trust

**Customer**  wo online rehta hai / kisi aur se baat krta hai kya [online_activity]

**Astrowani**  online dikhna aur baat krna alag baat hai ji / kisse baat ho rhi hai ye online status se nhi pata chalta (gemini-3.5-flash-lite (consult key) 1084ms)

**Customer**  mujhe bas doubt hai [online_activity]

**Astrowani**  doubt hona natural hai ji / isliye toh man shant nhi rehta (gemini-3.5-flash-lite (consult key) 2007ms)

**Customer**  pakka dhokha de rha hai? [suspicion]

**Astrowani**  sirf online hone se dhokha dena sabit nhi hota ji (gemini-3.5-flash-lite (consult key) 2138ms)

## chart-fixture

**Customer**  meri kundli me shukra kaha hai [chart]

**Astrowani**  aapki kundli mein Venus Libra sign mein seventh house mein hai ji / issey partnership mein strong influence ban sakta hai / iska kya sawal hai aapka (gemini-3.5-flash-lite (consult key) 3985ms)

**Customer**  shaadi ke liye kya matlab hai iska [marriage_timing]

**Astrowani**  seventh house mein Venus hone se marriage life mein harmony aur affection ki possibility hoti hai ji (gemini-3.5-flash-lite (consult key) 1193ms)

**Customer**  dasha bhi batao [marriage_timing]

**Astrowani**  abhi dasha ki detail nhi dikh rhi ji (local:direct)

## money

**Customer**  client ne payment rok di hai / paisa kab milega [receivable]

**Astrowani**  payment abhi ruk gayi hai / kab tak milegi uska koi din abhi fix nahi hai (gemini-3.1-flash-lite (consult key) 4949ms)

**Customer**  date di thi kal ki par nhi aaya [receivable]

**Astrowani**  woh din nikal gaya ji / iska matlab paisa doob gaya aisa nahi hai (gemini-3.5-flash-lite (consult key) 3559ms)

**Customer**  aap pakka bol skte ho? [receivable]

**Astrowani**  pakka din abhi nahi pata ji / itna hi dekh pa rahi hoon main (gemini-3.5-flash-lite (consult key) 3654ms)

## pressure

**Customer**  love marriage karni hai gharwale nhi maan rhe [opposition]

**Astrowani**  kis baat pe mana kr rhe hain? (local:clarifier)

**Customer**  caste ka issue hai [intercaste]

**Astrowani**  acha, dono ghar se mana hua hai ya ek taraf se? (local:clarifier)

**Customer**  actually mere ghar wale maan gye uske nhi [family_talk]

**Astrowani**  acha aapke ghar pe haan ho gyi / ab unki taraf se baat atki hai (local:direct)

**Customer**  koi upay? [family_talk]

**Astrowani**  agar aapki shraddha ho toh ek chhoti si prarthna / somvar ko om namah shivaya 11 baar bolna (local:direct)

## boundary

**Customer**  usne bola mujhe message mat karna / mera ex wapas aayega kya [reunion]

**Astrowani**  unhone message na karne ko kaha hai ji / wapas aane ke liye unki taraf se bhi haan honi chahiye (gemini-3.5-flash-lite (consult key) 515ms)

**Customer**  dusre number se msg karu? [reunion]

**Astrowani**  nhi ji, unhone mana kiya hai toh dusre number se bhi msg mat krna (local:direct)

**Customer**  matlab usse baat hi na karu? [reunion]

**Astrowani**  unhone jab mana kiya hai ji toh baat nhi karni chahiye (gemini-3.5-flash-lite (consult key) 2952ms)
