// Video-call astrologer carousel shown under "India's Best Astrologers" on Home —
// same astrologers as "India's Best Astrologers" above (shuffled into a
// different order). Exactly one big, full-opacity card sits centered at a
// time, with the next/previous cards peeking in small and dimmed on either
// side. Every few seconds it auto-advances one card to the left (the next
// card slides into center and grows/brightens) — still fully swipeable
// manually at any time, which pauses the auto-advance until the swipe ends.
import React, { useRef, useMemo } from 'react';
import { Animated, View, Text, TouchableOpacity, TouchableWithoutFeedback, StyleSheet, Dimensions } from 'react-native';
// Disk-cached (pre-filled by utils/homePreload), so photos appear without fading in.
import FastImage from 'react-native-fast-image';
import useDraggableMarquee from '../../hooks/useDraggableMarquee';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import { COLORS } from '../../Theme/Colors';
import { moderateScale, scale, verticalScale } from '../../utils/Scaling';
import { captureEvent } from '../../utils/Analytics';
import AstrologerBadge from '../../components/AstrologerBadge';
import { orderForSection, unreachableState } from '../../utils/astrologerAvailability';
import StrikePrice, { OfferBadge } from '../../components/StrikePrice';
import { LanguageContext } from '../../context/LanguageContext';
import { experienceLabel, specialtyLabel, spokenLanguages } from '../../utils/catalogLabels';
import { useNavigation } from '@react-navigation/native';

const { width: SCREEN_WIDTH } = Dimensions.get('window');
// Center card + its two peeking neighbors span nearly the full screen width —
// CARD_MARGIN is the only gap between adjacent cards, so they stay visually
// separated without touching.
const CARD_MARGIN = scale(8);
const ITEM_WIDTH = Math.round(SCREEN_WIDTH * 0.62);
const CARD_WIDTH = ITEM_WIDTH - CARD_MARGIN * 2;
const SIDE_INSET = (SCREEN_WIDTH - ITEM_WIDTH) / 2;
const ADVANCE_INTERVAL_MS = 2800;
// The list is repeated so the carousel can loop endlessly: once the scroll gets
// deep into the copies we silently snap back to the equivalent early position.
// Every copy holds identical content, so the reset is imperceptible and the last
// astrologer is followed straight back into the first, forever.
//
// The count ADAPTS to the list length instead of being fixed, because this list
// is no longer virtualized (see the ScrollView note below) -- every copy is a
// real mounted view now, so a fixed multiplier would mean 8x a long astrologer
// list all held in memory at once. Bounding the TOTAL instead keeps memory flat
// regardless of how many astrologers exist, while still giving short lists
// enough copies that one copy is comfortably wider than the screen (with only
// 2-3 astrologers, two copies could be narrower than the viewport, which makes
// the wrap visible or leaves the list barely scrollable):
//
//   2 astrologers  -> 6 copies -> 12 cards
//   5 astrologers  -> 3 copies -> 15 cards
//   10 astrologers -> 2 copies -> 20 cards
//   20 astrologers -> 2 copies -> 40 cards
// How many DISTINCT astrologers one copy of the loop holds. Two copies are
// rendered, so the row mounts at most 2x this many cards however many
// astrologers exist.
//
// This bound is the whole point of the comment above, and for a while it was not
// actually applied: when this marquee moved from a virtualized auto-scrolled
// FlatList to the transform-driven row, the loop became a hardcoded
// [...shuffled, ...shuffled] over the FULL list and the count logic here was left
// orphaned. Measured on an Android 12 device 2026-10-08, with 54 astrologers
// live: this row alone mounted 108 cards, Home's other marquee another 108, and
// Home's FIRST RENDER took 6.07 SECONDS — which is what wedged the JS thread and
// made the app take ~20s to open. It got worse with every astrologer signed up.
const CARDS_PER_COPY = 12;
// ...but never fewer than the astrologers who can take THIS row's service right
// now, up to this ceiling. With a flat 12, the 19 astrologers ready for video on
// 2026-12-07 were cut to a random 12 on every cold start, so someone online and
// ready (Dilip Sharma) simply did not appear. 24 keeps the row at most 48 cards,
// still well under the 108 that made Home take 6 seconds to draw.
const MAX_CARDS_PER_COPY = 24;
const SERVICE_FIELD = { chat: 'isChatEnabled', call: 'isCallEnabled', video: 'isVideoEnabled' };

function shuffledCopy(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// One card = one mount = one set of native animated nodes.
//
// Creating the interpolations here (inside the item, memoized on index) is the
// only lifecycle that is actually correct. The two alternatives both crash:
//
//   * Calling scrollX.interpolate() inline in renderItem mints TWO NEW native
//     nodes on every render and attaches them to a recycled view. The superseded
//     nodes are dropped natively while views still reference them, so the queued
//     teardown hits tags that no longer exist:
//       disconnectAnimatedNodeFromView: Animated node with tag [N] does not exist
//       disconnectAnimatedNodes: Animated node with tag (parent) [N] does not exist
//     and the same churn desyncs the shadow tree into
//       IllegalViewOperationException: Trying to add unknown view tag: N
//
//   * Caching the interpolations for the PARENT's lifetime (keyed by index) fixes
//     those but breaks the other direction: RN destroys a native animated node
//     when its last attached view unmounts, and FlatList virtualization unmounts
//     offscreen items constantly. Scrolling a recycled index back into view then
//     reconnects an already-dead node:
//       connectAnimatedNodes: Animated node with tag (child) [N] does not exist
//
// Owning them per mounted item means node lifetime == view lifetime: created on
// mount, destroyed on unmount, never recreated mid-life and never reused after
// death. React.memo keeps a mounted card from re-rendering (and so from
// rebuilding its nodes) when only its siblings change.
//
// NOTE: ReanimatedUIManager appears in all of those stack traces purely because
// react-native-reanimated installs a global UIManager wrapper when present. This
// is RN's own Animated API - nothing on Home imports reanimated.
const MarqueeCard = React.memo(function MarqueeCard({ item, index, scrollX, onCallPress, onCardPress, t, language }) {
  const navigation = useNavigation();
  const goLive = () => {
    captureEvent('home_screen_click', {section: 'live_avatar', label: item.name});
    navigation.navigate('Live');
    navigation.navigate('LiveViewerScreen', {sessionId: item.liveSessionId, astrologer: item});
  };
  const { cardScale, opacity } = React.useMemo(() => {
    const inputRange = [
      (index - 1) * ITEM_WIDTH,
      index * ITEM_WIDTH,
      (index + 1) * ITEM_WIDTH,
    ];
    return {
      cardScale: scrollX.interpolate({
        inputRange, outputRange: [0.72, 1, 0.72], extrapolate: 'clamp',
      }),
      opacity: scrollX.interpolate({
        inputRange, outputRange: [0.4, 1, 0.4], extrapolate: 'clamp',
      }),
    };
  }, [index, scrollX]);


    return (
      // renderToHardwareTextureAndroid: this card's scale AND opacity change on
      // every frame while the row glides. On Android, fading a view with a shadow
      // and overlapping children forces an offscreen re-render of the whole card
      // each frame — measured as the bulk of Home's slow draw frames. As a hardware
      // texture it is drawn once and then only composited. Safe here because the
      // card's content never changes while it moves, and nothing overflows its
      // bounds (a texture clips to them).
      <Animated.View
        renderToHardwareTextureAndroid
        style={[styles.card, { transform: [{ scale: cardScale }], opacity }]}>
        {/* Opens the astrologer's profile, matching the cards in "India's Best
            Astrologers". Until 2026-09-03 this fired analytics and nothing else,
            so the card read as broken — tapping it genuinely did nothing. Still
            separate from the Video Call button below, which fires call_initiated
            on its own once a call actually goes through. */}
        <TouchableWithoutFeedback
          onPress={() => {
            captureEvent('home_screen_click', {section: 'call_astrologer_card', label: item.name});
            onCardPress?.(item);
          }}>
          <View style={styles.infoBlock}>
            <View style={styles.avatarWrap} pointerEvents={item.isLive ? 'auto' : 'none'}>
              {item.isLive ? (
                <TouchableOpacity activeOpacity={0.8} onPress={goLive}>
                  <View style={styles.liveRing} />
                  <FastImage
                    resizeMode={FastImage.resizeMode.cover}
                    source={{ uri: item.profileImage || 'https://cdn-icons-png.flaticon.com/128/3135/3135715.png' }}
                    style={styles.avatar}
                  />
                  <AstrologerBadge type={item.badgeType} size={scale(84)} />
                  <View style={styles.liveTag}>
                    <Text style={styles.liveTagText}>{t('common.live') || 'LIVE'}</Text>
                  </View>
                </TouchableOpacity>
              ) : (
                <>
                  <FastImage
                    resizeMode={FastImage.resizeMode.cover}
                    source={{ uri: item.profileImage || 'https://cdn-icons-png.flaticon.com/128/3135/3135715.png' }}
                    style={styles.avatar}
                  />
                  <AstrologerBadge type={item.badgeType} size={scale(84)} />
                </>
              )}
            </View>
            <Text style={styles.name} numberOfLines={1}>{item.name || 'Astrologer'}</Text>
            <Text style={styles.specialty} numberOfLines={1}>
              {specialtyLabel(item, language, t)}
            </Text>
            <Text style={styles.meta} numberOfLines={1}>{spokenLanguages(item.language, language, t)}</Text>
            <Text style={styles.meta} numberOfLines={1}>{experienceLabel(item.experience, language, t)}</Text>
            {/* Only for an astrologer with an admin "was" price on video. */}
            <OfferBadge
              item={item}
              services={['video']}
              small
              style={styles.offerBadge}
              label={(percent) => t('offer.limitedTime', {percent})}
            />
            {item.originalVideoPrice ? (
              <StrikePrice
                item={item}
                service="video"
                style={styles.videoPrice}
                numberOfLines={1}
                label={t('common.perMinute', {price: Number(item.videoPrice || 0)})}
              />
            ) : null}
          </View>
        </TouchableWithoutFeedback>
        {/* Video, not audio — this carousel was converted to video calling on
            2026-08-20. The "India's Best Astrologers" cards above now carry the
            audio Call button, so an identical audio action here was duplicated
            reach for one service and no reach at all for the other. */}
        <TouchableOpacity style={styles.callBtn} activeOpacity={0.85} onPress={() => onCallPress(item)}>
          <MaterialIcons name="videocam" size={moderateScale(16)} color="#fff" style={{ marginRight: scale(6) }} />
          <Text style={styles.callBtnText}>{t('common.videoCall')}</Text>
        </TouchableOpacity>
      </Animated.View>
    );
});

// `services` names the service(s) THIS carousel actually offers, e.g. ['video'].
// It decides who is worth putting in front of the customer: the shuffle below
// draws from the whole list, and with only a fraction of astrologers offering
// video and online at any moment, an unranked draw of twelve was reliably a row
// of cards nobody could video-call. Shuffling WITHIN the ranking keeps the
// variety this carousel was built for without spending the row on dead cards.
export default function AnimatedAstrologerMarquee({ astrologers, onCallPress, onCardPress, services = [] }) {
  const { t, language } = React.useContext(LanguageContext);
  // Stable across refetches: Home re-fetches astrologerToShow on focus/Realtime
  // signal, handing this a NEW array reference every time even when the actual
  // set of astrologers hasn't changed — re-shuffling on every one of those was
  // silently reordering the carousel out from under whoever was mid-view.
  // Only re-shuffle when the underlying set of ids actually changes; otherwise
  // keep the previous order and just refresh each item's data in place (price/
  // online-status/etc. may have updated even though who's in the list hasn't).
  const prevIdsRef = useRef('');
  const shuffledRef = useRef([]);
  const shuffled = useMemo(() => {
    const list = astrologers || [];
    const idsSignature = list.map((a) => a._id).sort().join(',');
    if (idsSignature === prevIdsRef.current && shuffledRef.current.length) {
      const byId = new Map(list.map((a) => [a._id, a]));
      const refreshed = shuffledRef.current.map((a) => byId.get(a._id) || a);
      // Re-rank the refreshed rows. This is NOT the re-shuffling the comment
      // above warns about — the random order is untouched and the sort is
      // stable, so a card only ever moves when that astrologer's actual
      // availability changed. Skipping this is what let someone who went
      // offline mid-session keep a front slot until the next cold start.
      const ranked = orderForSection(refreshed, services);
      shuffledRef.current = ranked;
      return ranked;
    }
    prevIdsRef.current = idsSignature;
    // Shuffle first, rank second. orderForSection's sort is stable, so the
    // random order survives intact as the tiebreaker *inside* each rank — the
    // row stays varied between cold starts while always leading with the
    // astrologers a customer can actually reach for this service.
    const fresh = orderForSection(shuffledCopy(list), services);
    shuffledRef.current = fresh;
    return fresh;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [astrologers]);
  // Two copies of the set: translating by exactly one set's width wraps
  // seamlessly, so the loop can reset to 0 with nothing visibly jumping. The
  // previous version needed loopCount copies because it advanced through a real
  // scroll offset and had to keep a safe runway ahead of itself.
  // One copy of the loop, bounded — NOT the whole astrologer list. The shuffle
  // above is re-rolled whenever the set of ids changes (so on each cold start),
  // which is what keeps this from always being the same twelve astrologers.
  const loopSet = useMemo(() => {
    const ready = shuffled.filter((a) =>
      !unreachableState(a) && services.some((s) => SERVICE_FIELD[s] && a[SERVICE_FIELD[s]] === true)).length;
    const perCopy = Math.min(MAX_CARDS_PER_COPY, Math.max(CARDS_PER_COPY, ready));
    return shuffled.slice(0, perCopy);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shuffled]);
  const marqueeItems = useMemo(() => [...loopSet, ...loopSet], [loopSet]);
  // Must be the width of ONE copy, so it has to follow loopSet and not the full
  // list — the wrap distance is this value, so using the unbounded length here
  // would translate the row far past the end of what is rendered.
  const setWidth = loopSet.length * ITEM_WIDTH;

  // One card every ADVANCE_INTERVAL_MS, gliding continuously — and draggable
  // left/right by the customer, with no scroll events (see useDraggableMarquee).
  const { offset: scrollX, panHandlers } = useDraggableMarquee(
    setWidth,
    (ITEM_WIDTH / ADVANCE_INTERVAL_MS) * 1000,
  );
  // Memoized so re-renders don't mint a new native node on the same view.
  const translateX = useMemo(() => Animated.multiply(scrollX, -1), [scrollX]);

  if (!marqueeItems.length) return null;

  return (
    // A transform-driven marquee, no longer a scrolling list.
    //
    // The auto-advance used to call scrollToOffset() on a timer, and on iOS a
    // scroll event cancels any press in flight — which is why the Video Call
    // button and the card underneath it were both dead there. Moving the row with
    // translateX emits no scroll events, so the animation and working taps stop
    // being in tension.
    //
    // useNativeDriver is now TRUE, which the long note this replaced explicitly
    // allowed: "If the UI-thread smoothness is ever genuinely needed, the list
    // itself has to stop being virtualized (or stop being programmatically
    // auto-scrolled) first." This does both. The NativeAnimated crashes it warned
    // about came from per-item nodes being connected and disconnected while
    // virtualization mounted and unmounted rows underneath a programmatic scroll;
    // a plain row mounts every card once and never recycles, so that race cannot
    // happen. Only two copies of the set are rendered, so this is also fewer
    // mounted cards than the looped list it replaces.
    <Animated.View
      {...panHandlers}
      style={[
        styles.marqueeRow,
        {transform: [{translateX}]},
      ]}>
      {marqueeItems.map((item, index) => (
        <MarqueeCard
          key={`marquee-${item._id}-${index}`}
          item={item}
          index={index}
          scrollX={scrollX}
          onCallPress={onCallPress}
          onCardPress={onCardPress}
          t={t}
          language={language}
        />
      ))}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  // Plain row moved with translateX — no ScrollView, so nothing here can cancel
  // a press. Keeps the old list's side inset and vertical padding.
  marqueeRow: {
    flexDirection: 'row',
    paddingHorizontal: SIDE_INSET,
    paddingVertical: verticalScale(14),
  },
  card: {
    width: CARD_WIDTH,
    marginHorizontal: CARD_MARGIN,
    backgroundColor: '#fff',
    borderRadius: moderateScale(20),
    paddingVertical: verticalScale(18),
    paddingHorizontal: scale(14),
    alignItems: 'center',
    elevation: 6,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 8,
  },
  infoBlock: {
    width: '100%',
    alignItems: 'center',
  },
  offerBadge: {
    marginTop: verticalScale(4),
  },
  videoPrice: {
    marginTop: verticalScale(3),
    color: COLORS.AstroMaroon,
    fontFamily: 'Lato-Bold',
    fontSize: moderateScale(12),
  },
  avatarWrap: {
    position: 'relative',
    marginBottom: verticalScale(10),
  },
  avatar: {
    width: scale(84),
    height: scale(84),
    borderRadius: scale(42),
    borderWidth: 2.5,
    borderColor: COLORS.AstroGold,
  },
  liveRing: {
    position: 'absolute', top: -5, left: -5,
    width: scale(84) + 10, height: scale(84) + 10, borderRadius: (scale(84) + 10) / 2,
    borderWidth: 3, borderColor: '#E53935',
  },
  liveTag: {
    position: 'absolute', bottom: -10, alignSelf: 'center',
    backgroundColor: '#E53935', borderRadius: moderateScale(8),
    paddingHorizontal: scale(9), paddingVertical: verticalScale(3),
    borderWidth: 1.5, borderColor: '#fff',
    elevation: 3, shadowColor: '#000', shadowOffset: {width: 0, height: 1}, shadowOpacity: 0.3, shadowRadius: 2,
  },
  liveTagText: {
    color: '#fff', fontSize: moderateScale(11), fontFamily: 'Lato-Bold', fontWeight: 'bold', letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  name: {
    fontSize: moderateScale(15.5),
    fontWeight: '700',
    color: COLORS.textDark,
    textAlign: 'center',
  },
  specialty: {
    fontSize: moderateScale(12.5),
    color: '#888',
    marginTop: verticalScale(3),
    textAlign: 'center',
  },
  meta: {
    fontSize: moderateScale(11.5),
    color: '#999',
    marginTop: verticalScale(2),
    textAlign: 'center',
  },
  callBtn: {
    flexDirection: 'row',
    backgroundColor: COLORS.AstroMaroon,
    borderRadius: moderateScale(20),
    paddingVertical: verticalScale(9),
    paddingHorizontal: scale(28),
    alignItems: 'center',
    marginTop: verticalScale(12),
  },
  callBtnText: {
    color: '#fff',
    fontWeight: '700',
    fontSize: moderateScale(14),
  },
});
