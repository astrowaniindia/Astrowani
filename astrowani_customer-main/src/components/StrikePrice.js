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
import {Text, StyleSheet} from 'react-native';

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
});
