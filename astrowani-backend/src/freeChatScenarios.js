'use strict';

// Slot matches are clues to an answer already supplied, never a source of new
// facts. Conversation memory decides whose answer it was and handles revisions.
const SLOT_RULES = {
  last_contact: /\b(?:last (?:baat|bat|call|msg|message|contact)|(?:kal|parso|aaj|yesterday|sunday|monday) .{0,16}(?:baat|call|msg|message)|(?:baat|call|msg|message|no[- ]?contact) .{0,18}(?:din|mahine|months?|weeks?|days?) (?:pehle|ago|se)|(?:din|mahine|months?|weeks?|days?) (?:pehle|ago|se).{0,15}(?:baat|call|msg|message|no[- ]?contact))\b|आखिरी बार|कल बात|(?:महीने|दिन) से बात/iu,
  block_time: /\b(?:\d+|ek|do|teen|char|chaar|paanch|das|one|two|three|a|an) (?:din|saal|mahine?|hafte|months?|days?|years?|weeks?)\b.{0,28}\bblock(?:ed)?\b|\bblock(?:ed)?\b.{0,28}\b(?:din|saal|mahine?|hafte|months?|days?|years?|weeks?|kal|aaj|parso|yesterday)\b|\b(?:kal|aaj|parso|yesterday)\b.{0,24}\bblock(?:ed)?\b|(?:दिन|महीने|कल).{0,15}ब्लॉक|ब्लॉक.{0,15}(?:दिन|महीने|कल)/iu,
  trigger: /\b(?:after (?:a |our )?(?:fight|argument)|jhagda hua|ladai hui|bina (?:kisi )?(?:baat|vajah|wajah)|achanak|argument hua|because of|ki (?:vajah|wajah) se|suddenly)\b|अचानक|झगड़ा हुआ/iu,
  prior_pattern: /\b(?:pehle bhi|pehli ba+r|first time|again|har ba+r|baar baar|ba+r (?:aisa|ho chuka)|never before)\b|पहली बार|पहले भी/iu,
  contact_status: /\b(?:no[- ]?contact|block(?:ed)?|still talk|in touch|no longer talk|(?:baat|bat|contact|reply|call|msg|message) (?:ho |aa )?(?:band|kam|nhi|nahi|hai|hoti|hui|huyi|aaya|aayi|ki|kiya|rhi|rahi)|roz (?:baat|bat|milte|milti))\b|बात (?:बंद|नहीं|होती|हुई)|ब्लॉक/iu,
  relationship_duration: /\b(?:saal|years?|months?|mahine) (?:ka|ki|se|in a|together|ho gaye).{0,24}(?:relationship|relation|saath|sath|dating|pya+r)|\b(?:relationship|relation|dating|saath|sath|pya+r)\b.{0,26}\b(?:saal|years?|months?|mahine)\b|\b(?:saal|years?|months?|mahine) together\b|साल से साथ/iu,
  expressed_interest: /\b(?:propos(?:e kiya|ed)|confess(?:ed)?|(?:usko|use|usse|maine) (?:bata diya|bola|bataya|nahi bataya|nhi bola)|i (?:told|asked) (?:him|her)|pata (?:hai|nhi|nahi))\b|बता दिया|पता (?:है|नहीं)/iu,
  commitment: /\b(?:commitment (?:di|ki|nhi|nahi)|(?:sha+di|marriage|future) (?:se mana|ki baat|ke liye (?:haan|mana|ha)|discuss)|said (?:yes|no)|ready (?:hai|nhi|nahi))\b|शादी की बात|शादी से मना/iu,
  evidence: /\b(?:(?:khud|maine|chat|chats|photo|msg|kuch) (?:nhi |nahi )?dekh[ai]|(?:sirf|bas) (?:shak|doubt)|proof (?:hai|nhi|nahi)|told me|i saw|khud (?:bola|bataya)|screenshot|admitted)\b|खुद देखा|सिर्फ शक/iu,
  family_aware: /\b(?:(?:ghar|family|parents|mummy|papa|gharwale|ghar wale).{0,32}(?:pata|pta|bataya|baat hui|maan|mana|against|agree|ready|raazi|razi|know)|told (?:our|his|her|my) (?:family|parents)|baat (?:nhi |nahi )?hui (?:hai )?ghar)\b|घर.{0,20}(?:पता|बताया|माना|बात)/iu,
  objection: /\b(?:caste|jaati|jati|religion|dharam|dharm|interfaith|age gap|second marriage|dahej|dowry|biradari|kundli (?:match )?(?:nhi|nahi))\b|जाति|धर्म|दहेज/iu,
  proposal_stage: /\b(?:roka|sagai|engaged|engagement|rishta (?:aaya|pakka|fix|dekh|tay)|rishte (?:aa|dekh)|baat (?:pakki|chal|tay)|date (?:fix|tay)|koi (?:nhi|nahi) hai)\b|रिश्ता (?:आया|पक्का)|सगाई/iu,
  exam_name: /\b(?:ssc|cgl|chsl|neet|jee|upsc|mpsc|ias|pcs|cat exam|gate exam|railway|rrb|ibps|sbi|bank po|cuet|ctet|boards?|ca final|net exam|clat|nda)\b|यूपीएससी|एसएससी|नीट/iu,
  exam_stage: /\b(?:tier ?[123]|prelims?|mains?|dv|document verification|interview|exam (?:diya|ho gaya|baaki|dena|clear)|result|preparation|taiyari|tayari|cut ?off|paper ho gaya)\b|रिजल्ट|परीक्षा दी|तैयारी/iu,
  result_status: /\b(?:result (?:aa gaya|aaya|nahi|nhi|baaki|pending|ka wait|aana)|awaiting (?:the )?result|waitlist(?:ed)?|fail(?:ed)?|reject(?:ed)?|select ho gaya|selection ho gaya|pass ho|clear (?:hua|nhi|nahi|hai))\b|रिजल्ट (?:आया|बाकी)|फेल/iu,
  job_status: /\b(?:fresher|working|unemployed|laid off|jobless|resign(?:ed)?|notice period|job (?:chhod|hai|kr|kar|nhi|nahi|chali|dhund|search)|naukri (?:kar|kr|hai|gayi)|interview|offer letter|pehli job|first job|switch)\b|नौकरी (?:कर|गई|है)|बेरोजगार/iu,
  job_field: /\b(?:software|banking|engineer\w*|marketing|sales|teaching|teacher|hospitality|army|police|finance|accountant|developer|medical|design|hotel|private|govt|government|sarkari)\b|सरकारी|प्राइवेट/iu,
  options: /\b(?:\w+ (?:vs\.?|versus|or|ya) \w+|between \w+ and \w+)\b| या /iu,
  business_type: /\b(?:shop|duka+n|store|online (?:business|kaam)|wholesale|retail|trading|factory|restaurant|construction|agency|startup|freelance|textile|boutique|coaching)\b|दुकान|फैक्ट्री/iu,
  money_source: /\b(?:payment|client|salary|udhaa?r|lent|refund|emi|loan|karza?|debt|commission|rent|invoice|customer|fees?)\b|उधार|कर्ज|सैलरी/iu,
  family_member: /\b(?:mummy|papa|maa|bhai|behe?n|sister|brother|mother|father|saas|sasur|nanad|pati|patni|wife|husband|beta|beti|parents|daughter|son)\b|माँ|पापा|भाई|बहन|सास|पति|पत्नी/iu,
};

// Each row describes one move, a single optional clarifier and a synthetic
// exchange. Examples illustrate tone only. They never become customer facts.
// More specific situations precede broad ones within each subject.
const scenarios = {
  love: [
    ['unblocked', /\bunblock(?:ed)?\b|अनब्लॉक/u,
      'Separate reopening a channel from restarting a relationship.', 'contact_status', 'uske baad baat bhi hui?',
      'unblock kiya par msg nhi aaya', 'abhi sirf unblock kiya hai ji\nbaat uski taraf se shuru nhi hui'],
    ['blocked', /\bblock(?:ed)?\b|ब्लॉक/u,
      'Keep who blocked whom straight. Respect a request for distance.', 'block_time', 'kab se block hai?',
      'usne kal hi block kiya, sab khatam?', 'kal hi block kiya hai\nitne se breakup pakka kaise maan lein'],
    ['brief_contact', /\b(?:birthday|bday|wish kiya|festival pe|happy diwali|wished me)\b|जन्मदिन/u,
      'Distinguish a greeting from renewed contact.', 'contact_status', 'wish ke baad bhi baat chali?',
      'bas birthday wish kiya', 'haan unhone khud wish kiya\nwapsi ki baat abhi alag hai'],
    ['ex_returned', /\b(?:ex|wo|woh|vo|[hs]he)\b.{0,24}\b(?:wa+pas (?:aaya|aayi|aai|aa gaya|aa gyi|aa gya)|came back|laut aaya|laut aayi|msg kiya|called me)\b|वापस आ (?:गया|गई)/u,
      'They are deciding what the return means. Avoid deciding for them.', 'commitment', 'dobara saath rehne ki baat ki unhone?',
      'ex ne sorry bola, accept karu?', 'sorry to bola hai\nsaath wapas aane pe kya badlega ye alag baat hai'],
    ['on_off', /\b(?:baar baar|bar bar|har ba+r|phir se|fir se|again|on[- ]off|on and off)\b.{0,22}\b(?:break ?up|break|alag|chhod|chod|rishta)\b|\bbreak ?up (?:again|baar baar)\b|बार बार ब्रेकअप/u,
      'Focus on what repeats across separations.', 'trigger', 'har baar ek hi baat pe jhagda hota hai?',
      '3 baar breakup hua har baar wahi baat', 'teen baar fir saath aaye\npar wo baat abhi bhi wahin hai'],
    ['no_contact', /\b(?:no[- ]?contact|ba+t (?:band|nhi|nahi)|contact (?:band|nhi|nahi)|not talking|stopped talking|silent treatment|ghosted|haven.t (?:spoken|talked))\b|बात (?:बंद|नहीं)/u,
      'Use the last actual exchange. Silence alone does not explain why.', 'last_contact', 'last baar baat kab hui thi?',
      '2 mahine se no contact, bhool gya hoga', '2 mahine ho gye haan\npar bhool gaya ye kaise pta chalega'],
    ['less_contact', /\b(?:reply|ba+t|calls?|msgs?|message) (?:kam|late|slow|nhi|nahi|band)|\b(?:ignoring|ignore|distant|changed suddenly|busy rehta|badal gaya)\b|रिप्लाई|बात कम/u,
      'Separate fewer replies from no contact. Do not read motives.', 'trigger', 'kisi baat ke baad se ya achanak?',
      'roz call thi ab week me ek baar', 'call ab bhi aati hai\nroz wali baat nhi rhi'],
    ['one_sided', /\b(?:one[- ]?sided|ek tarfa|ektarfa|crush|friendzone|friend zone)\b|एकतरफा/u,
      'Distinguish an unspoken feeling from a clear no. Respect their answer.', 'expressed_interest', 'unko pta hai aap pasand krte ho?',
      'usne bola bas dost hain', 'unhone dosti ki hi baat ki hai ji\nise haan nhi maanenge'],
    ['long_distance', /\b(?:long[- ]distance|ldr|alag (?:shahar|sheher|cities)|different cities)\b|अलग शहर/u,
      'Check whether contact changed after moving.', 'contact_status', 'door jaane ke baad baat kam hui?',
      'alag city me hain par roz baat hoti hai', 'sheher alag hai par baat to roz hoti hai ji'],
    ['commitment', /\b(?:commit(?:ment|ted)?|serious hai|future together|future ki baat|settle hone|casual)\b|कमिटमेंट/u,
      'Separate affection from a commitment actually made.', 'commitment', 'future ko leke unhone kya bola hai?',
      'bolta hai pasand ho par ready nhi', 'pasand ki baat ki hai unhone\nabhi commitment nhi di'],
    ['feelings', /\b(?:feelings?|soft corner|miss (?:me|karta)|yaad (?:karta|aati)|does (?:he|she) love|pya+r (?:kr|kar))|प्यार करता/u,
      'Speak about what was said. Avoid claiming private thoughts.', 'expressed_interest', 'kabhi khud kuch kaha unhone?',
      'wo abhi bhi mujhe yaad krta hai?', 'yaad krta hai ya nhi ye unhi se pta chalega ji'],
    ['argument', /\b(?:fight|argument|jhagda|ladai|naraz|gussa|jhgra)\b|झगड़ा|लड़ाई/u,
      'Did they actually say the relationship ended? A fight alone does not tell you.', 'contact_status', 'uske baad baat hui thi?',
      'kal ladai hui aaj sorry bola', 'acha aaj sorry bhi bola\nmatlab baat fir shuru hui'],
    ['reunion', /\b(?:ex|reunite|reunion|break ?up|back together|wa+pas|va+pas|lautega|lautegi|come back|patch ?up)\b|वापस|ब्रेकअप/u,
      'Address reconciliation without promising a return date.', 'last_contact', 'aakhri baar kab baat hui thi?',
      'last sunday baat hui, patchup hoga?', 'sunday ko baat to hui ji\npatchup pe abhi dono ki haan chahiye'],
    ['relationship', /\b(?:relationship|boyfriend|girlfriend|partner|love|pya+r|bf|gf)\b|प्यार|रिलेशन/u,
      'Identify the question about this relationship. Avoid assuming a breakup.', 'relationship_duration', 'kab se saath ho aap dono?',
      'saath hain bas future ko leke doubt hai', 'acha aage saath rehne ki baat hai ji'],
  ],
  betrayal: [
    ['trust_after_breach', /\b(?:trust again|fir se bharosa|phir se bharosa|maaf kar|maaf kr|forgive|second chance)\b|माफ कर/u,
      'Separate an apology, forgiveness and rebuilding trust. Leave the choice open.', 'prior_pattern', 'pehle bhi aisa hua hai?',
      'maaf kr diya par trust nhi hai', 'maaf krna alag baat hai ji\nbharosa lautne me waqt lg skta hai'],
    ['admitted', /\b(?:admitted|confessed|khud (?:maana|mana hai|bataya)|accept kiya|maan liya)\b|खुद माना/u,
      'Take the reported admission seriously. Do not add details.', 'commitment', 'aage ko leke kya kaha unhone?',
      'usne khud bola affair tha', 'acha unhone khud bataya\nfir ye sirf aapka doubt nhi hai'],
    ['online_activity', /\b(?:online|instagram|insta|last seen|following|follows?|likes?|story|snapchat|whatsapp)\b|ऑनलाइन/u,
      'An online indicator cannot establish who they were talking to.', '', '',
      'online tha par reply nhi kiya, kisi aur se?', 'online tha haan\nkisse baat ho rhi thi ye usse nhi pta chalta'],
    ['reported_message', /\b(?:chats?|messages?|screenshot|photo|texts?|msgs?)\b|चैट|मैसेज/u,
      'Distinguish what the message actually said from inference. Never ask for private screenshots.', 'evidence', 'us baat ka pata kaise chala?',
      'maine chats dekhi par normal thi', 'normal baat thi to usse affair kaise maan lein ji'],
    ['suspicion', /\b(?:dhok[ha]+a?|cheat\w*|affair|loyal|third\s*party|kisi aur|shak|bewafai|betray\w*)\b|धोखा|शक|बेवफाई/u,
      'Keep suspicion distinct from a reported event. Never confirm an affair from a chart.', 'evidence', 'aapko doubt kis baat se hua?',
      'sirf reply kam hue hain, loyal hai?', 'reply kam aaye hain\nusse dhokha dena sabit nhi hota ji'],
  ],
  marriage: [
    ['matching', /\b(?:gun[ae]? (?:milan|match|mile)|kunda?li match|matching|compatibility|manglik|dosha?|ashtakoot)\b|गुण मिलान|मांगलिक/u,
      'Explain matching as a tradition. Never generate a pair score from a single chart.', '', '',
      '18 gun mile, rishta tootega?', '18 gun se rishta tootna tay nhi hota ji'],
    ['intercaste', /\b(?:caste|inter[- ]?caste|jaat[i]?|biradari|religion|interfaith|dharm|dharam)\b|जाति|धर्म/u,
      'Distinguish a feared objection from a refusal already voiced.', 'family_aware', 'ghar pe aap dono ki baat hui hai?',
      'caste alag hai, abhi bataya nhi', 'acha abhi ghar pe pta hi nhi hai\nfir mana karenge ye pehle se tay nhi hai'],
    ['opposition', /\b(?:(?:nhi|nahi|ni) maan\w*|against|objecting|mana kar|mana kr|ready nhi|rukawat|oppos\w*|refus\w*)\b|नहीं मान|मना कर/u,
      'Keep the two families distinct and use only their stated concern.', 'objection', 'kis baat pe mana kr rhe hain?',
      'mere maan gye unke abhi nhi', 'aapki taraf se haan hai\nbaat unke ghar pe atki hai'],
    ['remarriage', /\b(?:second marriage|remarr\w*|doosri sha+di|dusri sha+di|dobara sha+di|2nd marriage)\b|दूसरी शादी/u,
      'Treat a new match separately from an earlier marriage.', 'proposal_stage', 'abhi kisi se baat chal rhi hai?',
      'dusri shaadi ka rishta aaya hai', 'acha is baar ek rishta aaya hua hai ji'],
    ['separation', /\b(?:divorced?|tala+q|talak|separat\w*|alag reh|alag rah)\b|तलाक|अलग रह/u,
      'Do not predict legal outcomes or push reunion. Respect any safety concerns.', 'contact_status', 'abhi aapas me baat hoti hai?',
      'alag reh rhe hain divorce hoga?', 'alag rehna aur talaq hona alag baatein hain ji'],
    ['engagement', /\b(?:roka|sagai|engaged|engagement|fianc[eé]e?|ring ceremony|date fix)\b|सगाई|रोका/u,
      'A match may be fixed while the date is still open.', '', '',
      'roka ho gaya date nhi mili', 'rishta pakka hai ji\nab baat shaadi ki date ki hai'],
    ['proposal_stalls', /\b(?:rishte?|rishta|proposals?)\b.{0,30}\b(?:toot\w*|tut\w*|ruk\w*|cancel|aage nhi|aage nahi|reject\w*|break\w*)\b|रिश्ते टूट/u,
      'Identify where talks stop. Never attach blame or invent a dosha.', 'objection', 'koi wajah batate hain wo log?',
      'rishta pasand tha phir mana kar diya', 'pehle haan thi fir mana hua\nis se aapme koi kami nhi nikalti'],
    ['love_or_arranged', /\b(?:love|pya+r)\b.{0,25}\barrange[d]?\b|\barrange[d]?\b.{0,25}\blove\b|लव या अरेंज/u,
      'Find out whether this is about a particular partner or a general question.', 'proposal_stage', 'abhi koi pasand hai aapko?',
      'koi nhi hai love marriage hogi?', 'abhi koi nhi hai to bhi aage pasand se shaadi ho skti hai ji'],
    ['love_marriage', /\b(?:love marriage|love sha+di|pasand ki sha+di|usse sha+di|usi se sha+di|mere partner|apne partner|boyfriend|girlfriend|bf|gf)\b|लव मैरिज|पसंद की शादी/u,
      'Distinguish the couple’s decision from family approval.', 'commitment', 'aap dono ki shaadi ko leke baat hui hai?',
      'wo ready hai ghar pe pta nhi', 'aap dono ki haan hai\nghar pe batana baaki hai'],
    ['family_talk', /\b(?:parents|ghar|papa|mummy|gharwale|family)\b|घर|परिवार/u,
      'Use what each family knows. Do not assume resistance.', 'family_aware', 'ghar pe kisi ko bataya hai?',
      'sirf mummy ko pta hai', 'acha abhi mummy tak hi baat hui hai'],
    ['spouse', /\b(?:life ?partner|future (?:husband|wife|spouse)|kaisa (?:hoga|hogi)|kaisi hogi|naam ka|first letter)\b|जीवनसाथी/u,
      'Avoid making up a spouse’s name, looks, profession or whereabouts.', '', '',
      'future husband ka first letter?', 'naam ka pehla akshar pakka nhi bata skte ji'],
    ['marriage_timing', /\b(?:sha+di|vivah|marriage|marry|wedding|risht[ae]|proposal|sasural)\b|शादी|विवाह|रिश्ता|ससुराल/u,
      'Separate finding a match from setting a date. Use chart context only if supplied.', 'proposal_stage', 'abhi koi rishta chal rha hai?',
      'rishta aaya hai shaadi kab hogi?', 'rishta aaya hai ji\ndate tabhi banegi jab dono taraf se haan ho'],
  ],
  job: [
    ['offer_deadline', /\b(?:joining|offer|notice period)\b.{0,55}\b(?:result|deadline|exam|wait|extension)\b|\b(?:exam|result)\b.{0,55}\b(?:joining|offer)\b/u,
      'Keep a confirmed offer distinct from a pending result. Don’t choose for them.', '', '',
      'private joining kal hai govt result baaki', 'kal wali joining tay hai\nsarkari ka result abhi aaya nhi'],
    ['offers', /\b(?:two|2|do|multiple|dono) (?:job )?offers?\b|\boffers? (?:mein|me) se\b|दो ऑफर/u,
      'Compare only differences the customer named.', 'options', 'dono me farak kya hai?',
      'ek me salary zyada dusri ghar ke paas', 'ek taraf paisa zyada hai\ndusri me ghar ke paas reh paoge'],
    ['joining', /\b(?:joining|offer letter|onboarding|offer (?:aaya|mila|aa gaya|mil gaya)|appointment letter)\b|जॉइनिंग|ऑफर लेटर/u,
      'Separate selection, written confirmation and joining. No invented HR date.', '', '',
      'offer aa gaya joining nhi aayi', 'offer mil gaya ji\nab bas joining ki date baaki hai'],
    ['exam_setback', /\b(?:failed|fail|clear (?:nhi|nahi)|attempts?|cut[- ]?off|marks? se|number se)\b|फेल|कटऑफ/u,
      'Use any actual marks gap. Do not project failure onto the next attempt.', 'exam_name', 'konsa exam tha?',
      '2 number se reh gya', '2 number se ruka tha is baar\nagli baar ka abhi tay nhi hai'],
    ['job_rejection', /\b(?:reject(?:ion|ed)?|shortlist nahi|select nhi|select nahi)\b|रिजेक्ट/u,
      'Keep the rejection specific to this application.', 'exam_stage', 'interview tak baat pahunchi thi?',
      'final round me reject hua', 'final tak to gaye the ji\nis baar selection nhi hua'],
    ['interview', /\b(?:interviews?|hr round|final round|technical round|shortlist(?:ed)?)\b|इंटरव्यू/u,
      'Focus on the actual round. No fabricated odds.', 'result_status', 'ab result aana hai ya ek aur round hai?',
      'technical clear hr baaki hai', 'technical nikal gaya ji\nab hr wala round reh gaya'],
    ['waitlist', /\b(?:wait[- ]?list(?:ed)?|merit list|reserve list|waiting list|waiting me)\b|वेटिंग|मेरिट लिस्ट/u,
      'Distinguish a waiting list from final selection.', '', '',
      'waiting me hu chance hai?', 'haan abhi chance hai\nseat khaali hui to list aage badhegi'],
    ['pending_result', /\b(?:result|results|selection|select hoga|selected|niklega)\b|रिजल्ट|परिणाम|चयन/u,
      'Answer pending outcome or timing without assuming a particular exam or result.', 'exam_name', 'kis cheez ka result aana hai?',
      'selection hoga?', 'paper de diya hai ji\nselection ka pta result se hi chalega'],
    ['study_abroad', /\b(?:study abroad|abroad study|foreign stud\w*|bahar padh\w*|student visa|ielts)\b|विदेश में पढ़/u,
      'Separate admission from visa approval. No immigration advice.', 'exam_stage', 'admission hua hai ya abhi apply kiya hai?',
      'admission ho gaya visa baaki', 'college se haan aa gyi\nvisa ka jawab alag se aayega'],
    ['studies', /\b(?:padhai|studies|study|admission|college|stream|course|degree|graduation|school|boards?)\b|पढ़ाई|कॉलेज|एडमिशन/u,
      'Identify what they’re studying or deciding without launching a study plan.', 'options', 'kis course ko leke soch rhe ho?',
      'bcom kar rha hu mba ka socha hai', 'acha bcom ke baad mba ka soch rhe ho'],
    ['competitive_exam', /\b(?:exam[s]?|govt|sarkari|government|prelims?|mains?|tier ?[123]|ssc|cgl|neet|jee|upsc|mpsc|rrb|ibps|ctet|cuet|clat|bank po)\b|परीक्षा|सरकारी|एसएससी|यूपीएससी|नीट/u,
      'Locate the current stage before discussing selection.', 'exam_stage', 'abhi taiyari chal rhi hai ya paper de diya?',
      'ssc ka tier 1 clear hai', 'pehla paper nikal gaya ji\nab agle round ki baat hai'],
    ['promotion', /\b(?:promotion|appraisal|increment|hike|promoted|padonnati)\b|प्रमोशन|पदोन्नति/u,
      'Distinguish a nomination or raise from a confirmed change in role.', '', '',
      'manager ne naam bheja promotion hoga?', 'naam aage bheja hai to baat chali hai ji\nfinal haan baaki hai'],
    ['job_loss', /\b(?:layoff|laid off|fired|terminated|job (?:gayi|chali|chhut)|lost (?:my )?job|nikal diya)\b|नौकरी (?:गई|चली)/u,
      'Separate actual job loss from fear about layoffs.', 'job_field', 'kis field me kaam krte ho?',
      'team me layoff hua meri bhi jayegi?', 'team me hua hai ji\npar aapka naam aayega ye tay nhi hai'],
    ['transfer', /\b(?:transfer|posting|relocat\w*|onsite|work abroad|job abroad|videsh|foreign job)\b|ट्रांसफर|पोस्टिंग|विदेश/u,
      'Clarify which location is desired and what has been approved.', '', '',
      'transfer approve hai city nhi mili', 'transfer ki haan aa gyi ji\nsheher abhi tay hona hai'],
    ['switch', /\b(?:switch|resign\w*|notice period|change job|job change|job chhod\w*|private ya|job ya business)\b|नौकरी बदल/u,
      'Reflect what they would leave and what is actually on offer.', 'options', 'dusri jagah se offer hai ya abhi dekh rhe ho?',
      'switch chahiye par offer nhi hai', 'acha abhi switch ka socha hai\noffer milna baaki hai'],
    ['workplace', /\b(?:manager|boss|colleague|office politics|work pressure|workplace)\b|बॉस|ऑफिस/u,
      'Discuss what happened without assigning a hidden motive.', 'trigger', 'kisi baat ke baad se dikkat shuru hui?',
      'boss ne project change kar diya kya naraz hai?', 'project badla hai\nus se narazgi ka pta nhi lagta'],
    ['job_search', /\b(?:job[s]?|naukri|nokri|career|work|kaam|fresher|employment)\b|नौकरी|करियर|रोजगार/u,
      'Distinguish first job, return to work and change of employer.', 'job_status', 'pehli job dekh rhe ho ya pehle bhi kaam kiya hai?',
      'pehle kaam kiya tha ab gap hai', 'acha gap ke baad fir se job ki baat hai'],
  ],
  business_money: [
    ['partnership', /\b(?:business partner|partnership|partner ke saath|partner ke sath|joint venture)\b|साझेदारी/u,
      'Distinguish a proposed partnership from an existing dispute. Avoid reading a partner’s mind.', 'business_type', 'kis kaam me partnership hai?',
      'partner ne abhi hisaab nhi bheja', 'hisaab baaki hai ji\nis se niyat ka pta nhi chalta'],
    ['salary_due', /\b(?:salary|tan[ak]h?a|wages?)\b|सैलरी|वेतन/u,
      'Distinguish delayed pay from general income concerns.', '', '',
      'salary 2 mahine se ruki hai', 'do mahine ka paisa baaki hai ji\nkab denge ye company se hi pta chalega'],
    ['receivable', /\b(?:atak\w*|atka|fasa|phasa|udhaa?r|lent|payment|refund|owe\w*|wa+pas|pending|invoice)\b|अटका|फंसा|उधार|वापस/u,
      'If the source is clear, ask only whether they were given a date. No accusation or new date.', 'money_source', 'udhaar diya tha ya kaam ka paisa hai?',
      'client ne aadha payment diya', 'aadha aa gaya\nbaaki ka din abhi tay nhi hai'],
    ['debt', /\b(?:debt|karza?|karja|loan|emi|credit card)\b|कर्ज|लोन/u,
      'Do not recommend borrowing, repayment decisions or rituals for debt.', '', '',
      'emi kab khatam hogi?', 'emi ka aakhri mahina loan ke hisaab se hi pta chalega ji'],
    ['property', /\b(?:property|plot|flat|land|zameen|makan|makaan|ghar (?:kharid|ban|bech))|जमीन|मकान/u,
      'Separate plans to buy from a pending sale. No price or contract advice.', '', '',
      'buyer mila hai registry kab hogi', 'buyer mila hai ji\nregistry ki date dono taraf se tay hogi'],
    ['investment', /\b(?:trading|crypto|stocks?|invest\w*|share market|mutual funds?|lottery|satta)\b|शेयर|निवेश/u,
      'Do not give investment picks, lucky numbers or returns.', '', '',
      'kaunsa share profit dega?', 'share ka munafa kundli se nhi bata skte ji'],
    ['business_start', /\b(?:start|shuru|khol\w*|naya|new business|apna kaam|startup)\b|शुरू|खोल/u,
      'Separate the idea from an already running business.', 'business_type', 'kya kaam shuru krna hai?',
      'nayi dukan kholi abhi ek hafta hua', 'abhi ek hi hafta hua ji\nitne me poore saal ka andaaza mushkil hai'],
    ['business_down', /\b(?:loss|nuksan|nuksaan|sales|customers?|bikri|ghata|manda|slow)\b|नुकसान|बिक्री/u,
      'Distinguish fewer customers, smaller orders and delayed payment.', 'business_type', 'kis cheez ka kaam hai?',
      'customer aate hain lete kam hain', 'log aa rhe hain\ndikkat kharidari me hai'],
    ['income', /\b(?:money|paisa|paise|finance|income|earning|business|vyapar|dukaan|dukan)\b|पैसा|पैसे|व्यापार|दुकान/u,
      'Locate the source of the concern without asking for amounts or account details.', 'money_source', 'kamai kam hui hai ya paisa kahin atka hai?',
      'kamai wahi hai kharcha badh gaya', 'acha kamai kam nhi hui\nkharcha badha hai'],
  ],
  family_general: [
    ['in_laws', /\b(?:saas|sasur|sasural|nanad|in[- ]laws|mother in law)\b|सास|ससुराल/u,
      'Keep family roles clear. Avoid assigning blame.', 'trigger', 'kis baat se dikkat shuru hui thi?',
      'saas se nhi banti pati theek hain', 'acha pati se koi dikkat nhi hai\nbaat saas ko leke hai'],
    ['siblings', /\b(?:bhai|behe?n|sister|brother|sibling\w*)\b|भाई|बहन/u,
      'Keep the sibling’s situation separate from the customer’s own chart.', 'contact_status', 'abhi aap dono ki baat hoti hai?',
      'bhai ghar aaya par baat nhi hui', 'ghar aaye the par baat abhi baaki hai ji'],
    ['child', /\b(?:beta|beti|bachch\w*|bacch\w*|daughter|son|child|children)\b|बेटा|बेटी|बच्च/u,
      'Clarify whose concern this is. Never attribute the customer’s chart to a child.', '', '',
      'beti ki chinta hai wo ghar se door hai', 'acha beti door hai isliye fikr ho rhi hai'],
    ['parents', /\b(?:parents|papa|mummy|father|mother|maa)\b|माँ|पापा/u,
      'Separate each parent’s actual view from expected resistance.', 'objection', 'unko kis baat pe dikkat hai?',
      'papa raazi hain mummy ko bataya nhi', 'papa ki haan hai\nmummy ko batana baaki hai'],
    ['conflict', /\b(?:fight|argument|jhagda|ladai|kalesh|tension|jhagde)\b|झगड़|कलह/u,
      'Keep to the reported disagreement. Never infer a curse or encourage confrontation.', 'family_member', 'ghar me kis se anban hai?',
      'ghar me roz paise pe jhagda hota hai', 'acha har baar paise ki baat pe hi hota hai'],
    ['family', /\b(?:family|ghar|parivar|gharwale)\b|घर|परिवार/u,
      'Establish who the question concerns before interpreting.', 'family_member', 'ghar me kiski baat kr rhe ho?',
      'ghar pe tension hai', 'haan ji ghar ki baat bataye'],
  ],
};

const clean = s => typeof s === 'string' ? s.toLowerCase().replace(/\s+/gu, ' ').trim() : '';
const questionKey = text => clean(text).replace(/[?？.!\s]+$/u, '');
const questionSlots = new Map(Object.values(scenarios).flat()
  .filter(([, , , slot]) => slot)
  .map(([, , , slot, ask]) => [questionKey(ask), slot]));
const suggestedQuestionSlot = text => questionSlots.get(questionKey(text)) || '';
const correction = /\b(?:actually|correction|mera matlab|chh?odo|instead)\b|\b(?:nhi|nahi),|मेरा मतलब/u;
const deniesBlock = /\b(?:block (?:nhi|nahi|ni)|(?:not|never|didn.t) block(?:ed)?|(?:nhi|nahi) kiya block)\b|ब्लॉक नहीं/u;
const match = (topic, text) => {
  if (!text || !Object.hasOwn(scenarios, topic)) return null;
  return scenarios[topic].find(([id, rx]) => rx.test(text) && !(id === 'blocked' && deniesBlock.test(text)));
};

// Read only the active topic. An explicit revision must not resurrect a
// scenario from earlier context. Never put user-provided text in the brief.
function selectScenario({ topic, latest, context, known = [] }) {
  const current = clean(latest);
  if (!current) return null;
  const clause = current.split(/\b(?:chh?odo|instead|mera matlab|actually|correction)\b|मेरा मतलब/u).at(-1).trim();
  // "online", "chat" and "new" alone can refer to many things. They must
  // never select a betrayal or business scenario out of the blue.
  if (!Object.hasOwn(scenarios, topic)) return null;
  let row = match(topic, clause);
  if (!row && !correction.test(current) && !deniesBlock.test(current)) {
    const lines = typeof context === 'string' ? context.split('\n').slice(-8).reverse() : [];
    for (const line of lines) {
      const text = clean(line);
      row = match(topic, text);
      if (row || correction.test(text) || deniesBlock.test(text)) break;
    }
  }
  if (!row) return null;
  const [id, , brief, slot, ask, user, reply] = row;
  // A round already identified in conversation makes "which result?" redundant
  // even if there is no named exam, e.g. a job interview.
  const answered = !slot || known.includes(slot) || SLOT_RULES[slot].test(current) ||
    (id === 'pending_result' && /\b(?:interview|round|exam|tier ?[123]|paper)\b|इंटरव्यू|परीक्षा/u.test(clean(context) + ' ' + current)) ||
    (id === 'love_or_arranged' && (known.includes('relationship_duration') ||
      /\b(?:boyfriend|girlfriend|bf|gf|relationship)\b/u.test(current)));
  return { id, topic, brief, slot, question: answered ? '' : ask, example: 'U: ' + user + '\nA: ' + reply };
}

module.exports = { selectScenario, SLOT_RULES, suggestedQuestionSlot };
