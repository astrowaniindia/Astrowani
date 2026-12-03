// The interactive preview shown on a feature's own screen.
//
// It is a DEMO, not the feature. Everything it touches is component-local state that dies
// with the screen — nothing is saved, no wallet or coupon is involved, and the wheel's
// result is chosen here on the device because it awards nothing. When these go live, the
// real surfaces will own their own state and talk to the server; this file does not become
// that. Delete a branch here as each feature ships.
//
// Kept separate from the screens so FeatureIntroScreen stays generic — it renders whatever
// the catalogue points at, with no per-feature code of its own.

import React, {useContext, useState} from 'react';
import {View, Text, StyleSheet} from 'react-native';

import DeepakStreak from './DeepakStreak';
import RashiChakra from './RashiChakra';
import ChartCompleteness from './ChartCompleteness';
import KalpavrikshaTree from './KalpavrikshaTree';
import MalaCounter from './MalaCounter';
import {GAME} from './gamificationTheme';
import {LanguageContext} from '../../context/LanguageContext';
import {moderateScale, verticalScale} from '../../utils/Scaling';

// Illustrative wedges. The live version gets these, and the winning index, from the server.
// [percent, prize key, rare]. The words come from LanguageContext (game.chakra.*).
const DEMO_WEDGES = [
  [5, 'consult'],
  [10, 'report'],
  [5, 'remedyItem'],
  [20, 'consult', true],
  [5, 'report'],
  [15, 'gemstone'],
  [10, 'consult'],
  [50, 'halfReport', true],
  [5, 'remedyItem'],
  [10, 'puja'],
  [5, 'consult'],
  [25, 'remedy', true],
];

const demoWedges = t =>
  DEMO_WEDGES.map(([pct, prize, rare]) => ({
    short: t('game.chakra.off', {pct}),
    text: t(`game.chakra.prize.${prize}`, {pct}),
    rare: !!rare,
  }));

function StreakDemo() {
  const [days, setDays] = useState(['lit', 'lit', 'lit', 'grace', 'pending', 'off', 'off']);
  const [count, setCount] = useState(4);
  return (
    <DeepakStreak
      days={days}
      streakCount={count}
      onLightToday={() => {
        setDays(d => d.map(x => (x === 'pending' ? 'today' : x)));
        setCount(c => c + 1);
      }}
    />
  );
}

function ChakraDemo() {
  const {t} = useContext(LanguageContext);
  const wedges = demoWedges(t);
  const [idx, setIdx] = useState(null);
  const [busy, setBusy] = useState(false);
  const [used, setUsed] = useState(false);
  return (
    <RashiChakra
      segments={wedges}
      resultIndex={idx}
      resultText={idx !== null ? wedges[idx].text : ''}
      busy={busy}
      available={!used}
      size={moderateScale(196)}
      onSpin={() => {
        setBusy(true);
        setTimeout(() => {
          setBusy(false);
          setIdx(Math.floor(Math.random() * wedges.length));
        }, 420);
      }}
      onSettled={() => setUsed(true)}
    />
  );
}

// The chart and the tree take REAL data from the screen, because both can be shown
// truthfully today — the profile is already loaded and the referral count already has an
// endpoint. Everything else is illustrative.
function ChartDemo({profile}) {
  return <ChartCompleteness profile={profile} size={moderateScale(200)} />;
}

function TreeDemo({referredCount = 0}) {
  const {t} = useContext(LanguageContext);
  return (
    <View style={{alignItems: 'center'}}>
      <KalpavrikshaTree count={referredCount} width={moderateScale(240)} />
      <Text style={styles.treeStat}>
        {t(referredCount === 1 ? 'game.tree.statOne' : 'game.tree.statMany', {
          count: referredCount,
          amount: referredCount * 50,
        })}
      </Text>
    </View>
  );
}

function MalaDemo() {
  const [beads, setBeads] = useState(0);
  const [rounds, setRounds] = useState(0);
  return (
    <MalaCounter
      count={beads}
      rounds={rounds}
      size={moderateScale(240)}
      onAdvance={() => setBeads(b => Math.min(108, b + 1))}
      onReset={() => {
        setRounds(r => r + 1);
        setBeads(0);
      }}
    />
  );
}

export default function FeatureDemo({id, profile, referredCount}) {
  switch (id) {
    case 'streak':
      return <StreakDemo />;
    case 'chakra':
      return <ChakraDemo />;
    case 'chart':
      return <ChartDemo profile={profile} />;
    case 'tree':
      return <TreeDemo referredCount={referredCount} />;
    case 'mala':
      return <MalaDemo />;
    default:
      return null;
  }
}

// Whether this feature's demo is showing the customer's own data or an illustration. The
// screen says which, because a made-up number presented as yours is the kind of small lie
// that costs trust when someone notices.
export const DEMO_USES_REAL_DATA = {chart: true, tree: true};

const styles = StyleSheet.create({
  treeStat: {
    marginTop: verticalScale(4),
    fontSize: moderateScale(12.5),
    fontWeight: '700',
    color: GAME.textSoft,
  },
});
