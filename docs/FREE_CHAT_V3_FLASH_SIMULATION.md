# Free Chat V3 simulated consultations

Only invented customer messages were used. The chart example uses a test fixture. Each reply is labelled with its source. The time shown covers provider attempts only, excluding app typing and queue delays. A slash separates bubbles. Bracketed terms describe routing and are hidden in the app.

29 replies · 3 model calls with replies · 13 local responses · 13 mobile fallbacks

## blocked

**Customer**  usne mujhe block kr diya / wapas aayega kya [blocked]

**Astrowani**  kab se block hai? (local:clarifier)

**Customer**  15 din se [blocked]

**Astrowani**  wapas aayenge ya nhi ye sirf block se nhi pta chalega / us din koi jhagda hua tha? (local:clarifier)

**Customer**  jhagda hua tha [argument]

**Astrowani**  ghar pe kis baat ko leke dikkat hai? (mobile fallback timeout)

**Customer**  nhi sorry maine usko block kiya tha [blocked]

**Astrowani**  acha aapne block kiya tha / fir isse unki marzi ka pta nhi chalta ji (local:direct)

## job

**Customer**  govt job kab lagegi [competitive_exam]

**Astrowani**  abhi taiyari chal rhi hai ya paper de diya? (local:clarifier)

**Customer**  tier 2 diya hai [competitive_exam]

**Astrowani**  acha ji, thoda aur bataye (mobile fallback http_503)

**Customer**  tier 1 clear hai tier 2 de diya [competitive_exam]

**Astrowani**  acha ji, thoda aur bataye (mobile fallback timeout)

**Customer**  selection hoga ya nahi seedha btao [pending_result]

**Astrowani**  tier 2 ka result aane par hi pakka pta chalega ji / dasha aam taur par aage ke yog batati hai par bina Kundli ke haan ya naa bolna sahi nhi hoga (gemini-3.5-flash (consult key) 14098ms)

## switch

**Customer**  meri shadi kab hogi [marriage_timing]

**Astrowani**  abhi koi rishta chal rha hai? (local:clarifier)

**Customer**  ek rishta aaya hai [marriage_timing]

**Astrowani**  rishta aaya hai ji, date abhi kehna jaldi hoga / aapko pasand hai wo? (local:clarifier)

**Customer**  ab job ka batao interview ho gya [interview]

**Astrowani**  interview de diya hai aapne ji / ab bas result aana baaki hai (gemini-3.5-flash (consult key) 11989ms)

**Customer**  aur shaadi wali baat? [marriage_timing]

**Astrowani**  haan ji us rishte ki baat kr rhe the / aapki taraf se haan hai ya abhi soch rhe ho? (local:clarifier)

## trust

**Customer**  wo online rehta hai / kisi aur se baat krta hai kya [online_activity]

**Astrowani**  online dekhna alag baat hai ji / wo kisi aur se baat kar raha hai ye abhi confirmed nahi hai (gemini-3.5-flash (consult key) 11626ms)

**Customer**  mujhe bas doubt hai [online_activity]

**Astrowani**  acha ji, thoda aur bataye (mobile fallback timeout)

**Customer**  pakka dhokha de rha hai? [suspicion]

**Astrowani**  ye baat pakki nhi keh sakte ji / kuch dekha hai aapne ya doubt hai? (mobile fallback http_503)

**Customer**  sirf online dekha hai [online_activity]

**Astrowani**  acha ji, thoda aur bataye (mobile fallback quota)

## chart-fixture

**Customer**  meri kundli me shukra kaha hai [chart]

**Astrowani**  abhi kundli ki details mere paas nhi hain ji (mobile fallback quota)

**Customer**  shaadi ke liye kya matlab hai iska [marriage_timing]

**Astrowani**  abhi koi rishta chal rha hai? (mobile fallback quota)

**Customer**  dasha bhi batao [marriage_timing]

**Astrowani**  abhi dasha ki detail nhi dikh rhi ji (local:direct)

## money

**Customer**  client ne payment rok di hai / paisa kab milega [receivable]

**Astrowani**  paise kab milenge ye abhi tay nhi hai ji (mobile fallback quota)

**Customer**  date di thi kal ki par nhi aaya [receivable]

**Astrowani**  paisa atka hai ya income ki baat hai? (mobile fallback quota)

**Customer**  aap pakka bol skte ho? [receivable]

**Astrowani**  acha ji, thoda aur bataye (mobile fallback quota)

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

**Astrowani**  abhi baat hoti hai dono ki? (mobile fallback http_503)

**Customer**  dusre number se msg karu? [reunion]

**Astrowani**  nhi ji, unhone mana kiya hai toh dusre number se bhi msg mat krna (local:direct)

**Customer**  matlab usse baat hi na karu? [reunion]

**Astrowani**  acha ji, thoda aur bataye (mobile fallback timeout)
