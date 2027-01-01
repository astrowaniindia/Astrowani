# Free Chat V3 simulated consultations

Only invented customer messages were used. The chart example uses a test fixture. Each reply is labelled with its source. The time shown covers provider attempts only, excluding app typing and queue delays. A slash separates bubbles. Bracketed terms describe routing and are hidden in the app.

29 replies · 6 model calls with replies · 13 local responses · 10 mobile fallbacks

## blocked

**Customer**  usne mujhe block kr diya / wapas aayega kya [blocked]

**Astrowani**  kab se block hai? (local:clarifier)

**Customer**  15 din se [blocked]

**Astrowani**  wapas aayenge ya nhi ye sirf block se nhi pta chalega / us din koi jhagda hua tha? (local:clarifier)

**Customer**  jhagda hua tha [argument]

**Astrowani**  jhagda hua tha ji, usse breakup pakka nhi maan skte (mobile fallback timeout)

**Customer**  nhi sorry maine usko block kiya tha [blocked]

**Astrowani**  acha aapne block kiya tha / fir isse unki marzi ka pta nhi chalta ji (local:direct)

## job

**Customer**  govt job kab lagegi [competitive_exam]

**Astrowani**  abhi taiyari chal rhi hai ya paper de diya? (local:clarifier)

**Customer**  tier 2 diya hai [competitive_exam]

**Astrowani**  exam ka result pehle se pakka nhi bata sakte ji (mobile fallback timeout)

**Customer**  tier 1 clear hai tier 2 de diya [competitive_exam]

**Astrowani**  exam ka result pehle se pakka nhi bata sakte ji (mobile fallback timeout)

**Customer**  selection hoga ya nahi seedha btao [pending_result]

**Astrowani**  tier 2 ke baad selection hoga ya nhi ye sirf official result se hi saaf hoga ji (gemini-3.5-flash (startup key) 14450ms)

## switch

**Customer**  meri shadi kab hogi [marriage_timing]

**Astrowani**  abhi koi rishta chal rha hai? (local:clarifier)

**Customer**  ek rishta aaya hai [marriage_timing]

**Astrowani**  rishta aaya hai ji, date abhi kehna jaldi hoga / aapko pasand hai wo? (local:clarifier)

**Customer**  ab job ka batao interview ho gya [interview]

**Astrowani**  interview ke baad koi update mila? (mobile fallback timeout)

**Customer**  aur shaadi wali baat? [marriage_timing]

**Astrowani**  haan ji us rishte ki baat kr rhe the / aapki taraf se haan hai ya abhi soch rhe ho? (local:clarifier)

## trust

**Customer**  wo online rehta hai / kisi aur se baat krta hai kya [online_activity]

**Astrowani**  ye baat pakki nhi keh sakte ji / kuch dekha hai aapne ya doubt hai? (mobile fallback timeout)

**Customer**  sirf online dekha hai [online_activity]

**Astrowani**  online dikhne se ye pta nhi chalta ki wo kisse baat kar rhe hain ji (gemini-3.5-flash (startup key) 14791ms)

**Customer**  mujhe bas doubt hai [online_activity]

**Astrowani**  sirf shak se dhokha maan lena sahi nhi hoga ji (mobile fallback timeout)

**Customer**  pakka dhokha de rha hai? [suspicion]

**Astrowani**  isse kisi aur ka hona confirm nhi hota ji (mobile fallback timeout)

## money

**Customer**  client ne payment rok di hai / paisa kab milega [receivable]

**Astrowani**  paisa milne ka din abhi tay nhi hai ji /  client se baat hona baaki hai ya date aage badhi hai (gemini-3.5-flash (startup key) 14002ms)

**Customer**  date di thi kal ki par nhi aaya [receivable]

**Astrowani**  date nikal gyi ji, iska matlab paisa doob gya aisa nhi / baaki ka din abhi pakka nhi hai (gemini-3.5-flash (startup key) 14382ms)

**Customer**  aap pakka bol skte ho? [receivable]

**Astrowani**  client ki payment ka din pakka nhi bata skte ji (mobile fallback http_503)

## chart-fixture

**Customer**  meri kundli me shukra kaha hai [chart]

**Astrowani**  Aapki kundli me Shukra saptam bhav me Tula rashi me hai. / Isse jeevansathi ke sath sambandh acche hone ki sambhavna rehti hai. (gemini-3.5-flash (startup key) 14325ms)

**Customer**  shaadi ke liye kya matlab hai iska [marriage_timing]

**Astrowani**  abhi koi rishta chal rha hai? (mobile fallback timeout)

**Customer**  dasha bhi batao [marriage_timing]

**Astrowani**  abhi dasha ki detail nhi dikh rhi ji (local:direct)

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

**Astrowani**  unhone mana kiya hai ji, abhi contact mat krna (mobile fallback timeout)

**Customer**  dusre number se msg karu? [reunion]

**Astrowani**  nhi ji, unhone mana kiya hai toh dusre number se bhi msg mat krna (local:direct)

**Customer**  matlab usse baat hi na karu? [reunion]

**Astrowani**  haan ji, abhi bilkul message mat kijiye (gemini-3.5-flash (startup key) 13851ms)
