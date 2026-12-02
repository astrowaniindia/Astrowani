import React from 'react';
import {ScrollView, StyleSheet, Text, View} from 'react-native';
import {moderateScale} from '../../../utils/Scaling';
import {ASTRO, ReportShell, SectionCard, Callout} from '../../../components/astro/AstroUI';
import ZoomableChart from '../../../components/astro/ZoomableChart';
import {useReportLanguage, TranslatingOverlay} from '../../../components/astro/ReportLanguage';
import {LanguageContext} from '../../../context/LanguageContext';
import useConfirmLeaveReport from '../../../hooks/useConfirmLeaveReport';

// Divisional charts are identified by their D-number (d1, d9, …); show which one this is
// rather than an unlabelled square, since the whole point of the report is choosing a
// specific division. The one-line purpose is included because "Chaturthamsa" alone tells a
// non-astrologer nothing about what they just paid for.
//
// The purposes are translated into all six app languages. These live here rather than in LanguageContext because the set is closed, local to this
// one screen, and each entry is a name + gloss pair that only makes sense together.
const DIVISIONS = {
  d1: ['Lagna (Rashi)', 'The main birth chart — the whole life at a glance', 'मुख्य जन्म कुंडली — सम्पूर्ण जीवन का सार',
    {Tamil: 'முக்கிய ஜாதகம் — முழு வாழ்க்கையும் ஒரே பார்வையில்', Telugu: 'ప్రధాన జాతక చక్రం — జీవితమంతా ఒక చూపులో', Kannada: 'ಮುಖ್ಯ ಜನ್ಮ ಜಾತಕ — ಇಡೀ ಜೀವನ ಒಂದೇ ನೋಟದಲ್ಲಿ', Malayalam: 'പ്രധാന ജാതകം — ജീവിതം മുഴുവൻ ഒറ്റനോട്ടത്തിൽ'}],
  d3: ['Drekkana', 'Siblings, courage and initiative', 'भाई-बहन, साहस और पहल',
    {Tamil: 'உடன்பிறப்புகள், தைரியம் மற்றும் முன்முயற்சி', Telugu: 'తోబుట్టువులు, ధైర్యం మరియు చొరవ', Kannada: 'ಒಡಹುಟ್ಟಿದವರು, ಧೈರ್ಯ ಮತ್ತು ಉಪಕ್ರಮ', Malayalam: 'സഹോദരങ്ങൾ, ധൈര്യം, മുൻകൈ'}],
  d4: ['Chaturthamsa', 'Property, home and inner contentment', 'संपत्ति, घर और आंतरिक संतोष',
    {Tamil: 'சொத்து, வீடு மற்றும் மன நிறைவு', Telugu: 'ఆస్తి, ఇల్లు మరియు మనశ్శాంతి', Kannada: 'ಆಸ್ತಿ, ಮನೆ ಮತ್ತು ಆಂತರಿಕ ಸಂತೃಪ್ತಿ', Malayalam: 'സ്വത്ത്, വീട്, ആന്തരിക സംതൃപ്തി'}],
  d6: ['Shashtamsa', 'Health, illness and obstacles', 'स्वास्थ्य, रोग और बाधाएँ',
    {Tamil: 'உடல்நலம், நோய் மற்றும் தடைகள்', Telugu: 'ఆరోగ్యం, అనారోగ్యం మరియు అడ్డంకులు', Kannada: 'ಆರೋಗ್ಯ, ಅನಾರೋಗ್ಯ ಮತ್ತು ಅಡೆತಡೆಗಳು', Malayalam: 'ആരോഗ്യം, രോഗം, തടസ്സങ്ങൾ'}],
  d7: ['Saptamsa', 'Children and progeny', 'संतान और वंश',
    {Tamil: 'குழந்தைகள் மற்றும் சந்ததி', Telugu: 'సంతానం', Kannada: 'ಮಕ್ಕಳು ಮತ್ತು ಸಂತಾನ', Malayalam: 'മക്കളും സന്താനങ്ങളും'}],
  d8: ['Ashtamsa', 'Longevity and sudden events', 'आयु और आकस्मिक घटनाएँ',
    {Tamil: 'ஆயுள் மற்றும் திடீர் நிகழ்வுகள்', Telugu: 'ఆయుష్షు మరియు ఆకస్మిక సంఘటనలు', Kannada: 'ಆಯುಷ್ಯ ಮತ್ತು ಹಠಾತ್ ಘಟನೆಗಳು', Malayalam: 'ആയുസ്സും പെട്ടെന്നുള്ള സംഭവങ്ങളും'}],
  d9: ['Navamsa', 'Marriage, dharma and the strength behind every planet', 'विवाह, धर्म और प्रत्येक ग्रह का बल',
    {Tamil: 'திருமணம், தர்மம் மற்றும் ஒவ்வொரு கிரகத்தின் பின்னுள்ள பலம்', Telugu: 'వివాహం, ధర్మం మరియు ప్రతి గ్రహం వెనుక ఉన్న బలం', Kannada: 'ವಿವಾಹ, ಧರ್ಮ ಮತ್ತು ಪ್ರತಿ ಗ್ರಹದ ಹಿಂದಿನ ಬಲ', Malayalam: 'വിവാഹം, ധർമ്മം, ഓരോ ഗ്രഹത്തിന്റെയും പിന്നിലെ ബലം'}],
  d10: ['Dasamsa', 'Career, profession and public standing', 'करियर, व्यवसाय और सामाजिक प्रतिष्ठा',
    {Tamil: 'தொழில், உத்தியோகம் மற்றும் சமூக அந்தஸ்து', Telugu: 'కెరీర్, వృత్తి మరియు సమాజంలో స్థానం', Kannada: 'ವೃತ್ತಿ, ಉದ್ಯೋಗ ಮತ್ತು ಸಾರ್ವಜನಿಕ ಸ್ಥಾನಮಾನ', Malayalam: 'കരിയർ, തൊഴിൽ, സാമൂഹിക നില'}],
  d12: ['Dwadasamsa', 'Parents and ancestry', 'माता-पिता और पूर्वज',
    {Tamil: 'பெற்றோர் மற்றும் முன்னோர்', Telugu: 'తల్లిదండ్రులు మరియు వంశం', Kannada: 'ತಂದೆ-ತಾಯಿ ಮತ್ತು ವಂಶಪರಂಪರೆ', Malayalam: 'മാതാപിതാക്കളും പൂർവ്വികരും'}],
  d16: ['Shodasamsa', 'Vehicles, comforts and luxuries', 'वाहन, सुख और विलासिता',
    {Tamil: 'வாகனங்கள், வசதிகள் மற்றும் ஆடம்பரங்கள்', Telugu: 'వాహనాలు, సుఖాలు మరియు విలాసాలు', Kannada: 'ವಾಹನಗಳು, ಸೌಕರ್ಯಗಳು ಮತ್ತು ಐಷಾರಾಮಗಳು', Malayalam: 'വാഹനങ്ങൾ, സൗകര്യങ്ങൾ, ആഡംബരങ്ങൾ'}],
  d20: ['Vimsamsa', 'Spiritual practice and devotion', 'साधना और भक्ति',
    {Tamil: 'ஆன்மிகப் பயிற்சி மற்றும் பக்தி', Telugu: 'ఆధ్యాత్మిక సాధన మరియు భక్తి', Kannada: 'ಆಧ್ಯಾತ್ಮಿಕ ಸಾಧನೆ ಮತ್ತು ಭಕ್ತಿ', Malayalam: 'ആത്മീയ സാധനയും ഭക്തിയും'}],
  d24: ['Chaturvimsamsa', 'Education and learning', 'शिक्षा और विद्या',
    {Tamil: 'கல்வி மற்றும் கற்றல்', Telugu: 'విద్య మరియు అభ్యాసం', Kannada: 'ಶಿಕ್ಷಣ ಮತ್ತು ಕಲಿಕೆ', Malayalam: 'വിദ്യാഭ്യാസവും പഠനവും'}],
  d27: ['Bhamsa', 'Overall strength and weakness', 'समग्र बल और दुर्बलता',
    {Tamil: 'ஒட்டுமொத்த பலம் மற்றும் பலவீனம்', Telugu: 'మొత్తం బలాలు మరియు బలహీనతలు', Kannada: 'ಒಟ್ಟಾರೆ ಬಲ ಮತ್ತು ದೌರ್ಬಲ್ಯ', Malayalam: 'പൊതുവായ ബലവും ബലഹീനതയും'}],
  d30: ['Trimsamsa', 'Misfortune and moral character', 'कष्ट और चरित्र',
    {Tamil: 'துரதிர்ஷ்டம் மற்றும் ஒழுக்க குணம்', Telugu: 'దురదృష్టం మరియు నైతిక స్వభావం', Kannada: 'ದುರದೃಷ್ಟ ಮತ್ತು ನೈತಿಕ ಸ್ವಭಾವ', Malayalam: 'ദുർഭാഗ്യങ്ങളും സ്വഭാവ ശുദ്ധിയും'}],
  d40: ['Khavedamsa', 'Maternal legacy and auspiciousness', 'मातृ पक्ष और शुभत्व',
    {Tamil: 'தாய்வழி மரபு மற்றும் சுப பலன்கள்', Telugu: 'మాతృ వారసత్వం మరియు శుభత్వం', Kannada: 'ತಾಯಿಯ ಕಡೆಯ ಪರಂಪರೆ ಮತ್ತು ಶುಭತ್ವ', Malayalam: 'മാതൃ പാരമ്പര്യവും ശുഭത്വവും'}],
  d45: ['Akshavedamsa', 'Paternal legacy and conduct', 'पितृ पक्ष और आचरण',
    {Tamil: 'தந்தைவழி மரபு மற்றும் நடத்தை', Telugu: 'పితృ వారసత్వం మరియు ప్రవర్తన', Kannada: 'ತಂದೆಯ ಕಡೆಯ ಪರಂಪರೆ ಮತ್ತು ನಡವಳಿಕೆ', Malayalam: 'പിതൃ പാരമ്പര്യവും പെരുമാറ്റവും'}],
  d60: ['Shashtiamsa', 'Past-life karma — the finest division', 'पूर्व जन्म का कर्म — सूक्ष्मतम वर्ग',
    {Tamil: 'முற்பிறவி கர்மா — மிக நுண்ணிய பிரிவு', Telugu: 'పూర్వజన్మ కర్మ — అత్యంత సూక్ష్మ విభాగం', Kannada: 'ಪೂರ್ವಜನ್ಮದ ಕರ್ಮ — ಅತ್ಯಂತ ಸೂಕ್ಷ್ಮ ವಿಭಾಗ', Malayalam: 'പൂർവ്വജന്മ കർമ്മം — ഏറ്റവും സൂക്ഷ്മമായ വിഭാഗം'}],
  sun: ['Sun Chart', 'The chart cast from the Sun', 'सूर्य से बनाई गई कुंडली',
    {Tamil: 'சூரியனை லக்னமாகக் கொண்டு அமைக்கப்பட்ட ஜாதகம்', Telugu: 'సూర్యుని నుండి వేసిన చక్రం', Kannada: 'ಸೂರ್ಯನಿಂದ ರಚಿಸಿದ ಜಾತಕ', Malayalam: 'സൂര്യനിൽ നിന്ന് കണക്കാക്കിയ ചാർട്ട്'}],
  moon: ['Moon Chart', 'The chart cast from the Moon', 'चंद्र से बनाई गई कुंडली',
    {Tamil: 'சந்திரனை லக்னமாகக் கொண்டு அமைக்கப்பட்ட ஜாதகம்', Telugu: 'చంద్రుని నుండి వేసిన చక్రం', Kannada: 'ಚಂದ್ರನಿಂದ ರಚಿಸಿದ ಜಾತಕ', Malayalam: 'ചന്ദ്രനിൽ നിന്ന് കണക്കാക്കിയ ചാർട്ട്'}],
  bhav_chalit_chart: ['Bhav Chalit', 'True house positions of the planets', 'ग्रहों की वास्तविक भाव स्थिति',
    {Tamil: 'கிரகங்களின் உண்மையான பாவ நிலைகள்', Telugu: 'గ్రహాల అసలైన భావ స్థానాలు', Kannada: 'ಗ್ರಹಗಳ ನಿಜವಾದ ಭಾವ ಸ್ಥಾನಗಳು', Malayalam: 'ഗ്രഹങ്ങളുടെ യഥാർത്ഥ ഭാവ സ്ഥാനങ്ങൾ'}],
  transit_chart: ['Transit', 'Where the planets are today', 'आज ग्रह कहाँ हैं',
    {Tamil: 'இன்று கிரகங்கள் எங்கே உள்ளன', Telugu: 'ఈరోజు గ్రహాలు ఎక్కడ ఉన్నాయి', Kannada: 'ಇಂದು ಗ್ರಹಗಳು ಎಲ್ಲಿವೆ', Malayalam: 'ഗ്രഹങ്ങൾ ഇന്ന് എവിടെയാണ്'}],
};

export default function ChartResultScreen({route, navigation}) {
  const {t, language} = React.useContext(LanguageContext);
  const {data, busy} = useReportLanguage(route, navigation);
  // Paid content: confirm before a reflex back-press throws it away.
  useConfirmLeaveReport(navigation, !busy);

  const div = String(data?.division || '').toLowerCase();
  const entry = DIVISIONS[div];
  const name = entry ? entry[0] : (div ? div.toUpperCase() : 'Chart');
  // entry = [name, English, Hindi, {Tamil, Telugu, Kannada, Malayalam}]; English if missing.
  const purpose = entry ? (language === 'Hindi' ? entry[2] : (entry[3]?.[language] || entry[1])) : null;

  return (
    <View style={styles.main}>
      <ScrollView showsVerticalScrollIndicator={false}>
        <ReportShell
          title={name}
          subtitle={div ? t('report.divisionalChart', {div: div.toUpperCase()}) : undefined}>
          <SectionCard title={name} glyph="✧" subtitle={div ? div.toUpperCase() : undefined} index={0}>
            {!!purpose && <Callout icon="sparkles">{purpose}</Callout>}
            {data?.chartSvg ? (
              <ZoomableChart svg={data.chartSvg} title={name} />
            ) : (
              <Text style={styles.empty}>{t('report.chartFailed')}</Text>
            )}
          </SectionCard>
        </ReportShell>
      </ScrollView>
      <TranslatingOverlay visible={busy} label={t('report.translating')} />
    </View>
  );
}

const styles = StyleSheet.create({
  main: {flex: 1, backgroundColor: ASTRO.parchmentDeep},
  empty: {fontSize: moderateScale(12), fontFamily: 'Lato-Regular', color: ASTRO.muted},
});
