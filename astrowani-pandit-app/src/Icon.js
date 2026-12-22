// SF Symbols on iPhone (the icons Apple's own apps use); a plain glyph elsewhere.
import React from 'react';
import { Text } from 'react-native';
import { SymbolView } from 'expo-symbols';
import { color } from './theme';

const FALLBACK = {
  'flame': '🔥', 'calendar': '📅', 'person.crop.circle': '👤', 'checkmark.circle.fill': '✓',
  'house': '⌂', 'video': '▶', 'phone': '☎', 'star.fill': '★', 'star': '☆', 'bell': '🔔',
  'square.and.arrow.up': '⤴', 'doc.on.doc': '⧉', 'clock': '◷', 'mappin.and.ellipse': '⌖',
  'list.bullet.rectangle': '☰', 'map': '⌖', 'xmark.circle': '✕', 'hourglass': '⌛',
};

export default function Icon({ name, size = 22, tint = color.accent, style }) {
  return (
    <SymbolView
      name={name}
      size={size}
      tintColor={tint}
      style={[{ width: size, height: size }, style]}
      fallback={<Text style={{ fontSize: size * 0.8, color: '#C2410C' }}>{FALLBACK[name] || '•'}</Text>}
    />
  );
}
