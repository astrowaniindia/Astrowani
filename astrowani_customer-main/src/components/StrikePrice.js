// The one place a per-minute price is drawn with an admin-set "was" price struck
// through in front of it, e.g. a struck-through Rs 20 before "Rs 10/min".
//
// DISPLAY ONLY. The struck value comes from the backend's originalChatPrice /
// originalCallPrice / originalVideoPrice (astrowani-backend/src/originalPrice.js)
// and changes nothing about what is charged: every call/chat flow keeps reading
// chatPrice / chargePerMinute / videoPrice.
//
// Every card and the profile dock use this component so the rule cannot drift
// between surfaces: the strike is shown only when it is HIGHER than a price above
// zero. The server already enforces that; checking again here means an old cached
// list or a hand-edited row can never show a fake "discount".
import React from 'react';
import {Text, View, StyleSheet} from 'react-native';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';

const ORIGINAL_FIELD = {
  chat: 'originalChatPrice',
  call: 'originalCallPrice',
  video: 'originalVideoPrice',
};

/** The live per-minute price the app already shows for a service. */
export function livePriceFor(item, service) {
  if (!item) return 0;
  if (service === 'chat') return Number(item.chatPrice) || 0;
  if (service === 'video') return Number(item.videoPrice) || 0;
  return Number(item.chargePerMinute || item.pricing) || 0;
}

/** The struck-through value for a service, or null when none should show. */
export function strikeFor(item, service, price = livePriceFor(item, service)) {
  const field = ORIGINAL_FIELD[service];
  if (!item || !field) return null;
  const raw = item[field];
  if (raw === null || raw === undefined || raw === '') return null;
  const o = Number(raw);
  const l = Number(price);
  if (!Number.isFinite(o) || !Number.isFinite(l) || o <= 0 || l <= 0) return null;
  return o > l ? o : null;
}

/**
 * The biggest discount across the given services, as a whole percent (e.g. 50),
 * or null when none of them has a strike to show.
 */
export function bestDiscountPercent(item, services = ['chat', 'call', 'video']) {
  let best = null;
  for (const service of services) {
    const price = livePriceFor(item, service);
    const original = strikeFor(item, service, price);
    if (original === null) continue;
    const pct = Math.round(((original - price) / original) * 100);
    if (pct > 0 && (best === null || pct > best)) best = pct;
  }
  return best;
}

/**
 * Small "Limited time offer" pill. Renders nothing unless the astrologer has a
 * strike price, so it can never advertise a discount that is not there.
 * `label` is a function of the percent so the caller supplies the translation.
 */
// `style` positions the wrapper (e.g. absolute and centred); the pill keeps its look.
export function OfferBadge({item, services, label, style, small}) {
  const pct = bestDiscountPercent(item, services);
  if (pct === null) return null;
  return (
    <View style={style} pointerEvents="none">
      <View style={[styles.badge, small && styles.badgeSmall]}>
        <MaterialIcons name="local-offer" size={small ? 11 : 13} color="#5C2A19" style={[styles.badgeIcon, small && styles.badgeIconSmall]} />
        <Text
          style={[styles.badgeText, small && styles.badgeTextSmall]}
          numberOfLines={1}
          // Narrow cards (the list card beside its Chat button) would otherwise
          // cut the percent off; shrink the text a little instead.
          adjustsFontSizeToFit
          minimumFontScale={0.9}>
          {label(pct)}
        </Text>
      </View>
    </View>
  );
}

function formatRupees(n) {
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, '');
}

/**
 * Renders `label` (the caller's existing price text, unchanged) with the struck
 * original in front of it when there is one. Nested <Text> so it inherits the
 * caller's font, colour and numberOfLines.
 */
export default function StrikePrice({item, service, price, label, style, strikeStyle, numberOfLines}) {
  const original = strikeFor(item, service, price ?? livePriceFor(item, service));
  return (
    <Text style={style} numberOfLines={numberOfLines}>
      {original !== null ? (
        <Text style={[styles.strike, strikeStyle]}>{`₹${formatRupees(original)}`}</Text>
      ) : null}
      {original !== null ? ' ' : null}
      {label}
    </Text>
  );
}

const styles = StyleSheet.create({
  strike: {
    textDecorationLine: 'line-through',
    fontWeight: 'normal',
    opacity: 0.6,
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFF3D1',
    borderRadius: 14,
    paddingVertical: 5,
    paddingHorizontal: 12,
  },
  badgeSmall: {
    borderRadius: 10,
    paddingVertical: 3,
    paddingHorizontal: 7,
  },
  badgeTextSmall: {
    fontSize: 11.5,
  },
  badgeIcon: {
    marginRight: 5,
  },
  badgeIconSmall: {
    marginRight: 3,
  },
  badgeText: {
    flexShrink: 1,
    color: '#5C2A19',
    fontSize: 12,
    fontWeight: 'bold',
  },
});
