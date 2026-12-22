// The app's building blocks, shaped after iOS's own grouped lists (Settings,
// Health): inset sections with 10 pt corners, hairline separators, a section
// header and footer in secondary text. Every control has an accessibility role
// and label so VoiceOver reads it properly, and text follows Dynamic Type.

import React from 'react';
import {
  ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { color, radius, space, type } from './theme';

export function Screen({ children, refreshControl, contentStyle, keyboard = false }) {
  return (
    <ScrollView
      style={{ backgroundColor: color.bg }}
      contentContainerStyle={[{ paddingBottom: space.xxl }, contentStyle]}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps={keyboard ? 'handled' : 'never'}
      keyboardDismissMode={keyboard ? 'interactive' : 'none'}
      refreshControl={refreshControl}
    >
      {children}
    </ScrollView>
  );
}

export function Section({ header, footer, children, style }) {
  const items = React.Children.toArray(children).filter(Boolean);
  return (
    <View style={[s.section, style]}>
      {header ? <Text style={s.sectionHeader} accessibilityRole="header">{header.toUpperCase()}</Text> : null}
      {items.length ? (
        <View style={s.group}>
          {items.map((child, i) => (
            <View key={i}>
              {i > 0 ? <View style={s.sep} /> : null}
              {child}
            </View>
          ))}
        </View>
      ) : null}
      {footer ? <Text style={s.sectionFooter}>{footer}</Text> : null}
    </View>
  );
}

export function Row({ title, subtitle, value, onPress, chevron, left, right, destructive, disabled, accessibilityHint }) {
  const body = (
    <View style={[s.row, disabled && { opacity: 0.4 }]}>
      {left ? <View style={{ marginRight: space.m }}>{left}</View> : null}
      <View style={{ flex: 1 }}>
        <Text style={[type.body, { color: destructive ? color.red : color.text }]}>{title}</Text>
        {subtitle ? <Text style={[type.footnote, { color: color.text2, marginTop: 2 }]}>{subtitle}</Text> : null}
      </View>
      {value ? <Text style={[type.body, { color: color.text2, marginLeft: space.s, flexShrink: 1, textAlign: 'right' }]}>{value}</Text> : null}
      {right}
      {chevron ? <Text style={s.chevron} importantForAccessibility="no">›</Text> : null}
    </View>
  );
  if (!onPress) return body;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityHint={accessibilityHint}
      style={({ pressed }) => pressed && { backgroundColor: color.fill }}
    >
      {body}
    </Pressable>
  );
}

export function Button({ title, onPress, kind = 'filled', busy, disabled, style, accessibilityHint }) {
  const filled = kind === 'filled';
  const tinted = kind === 'tinted';
  const off = disabled || busy;
  return (
    <Pressable
      onPress={onPress}
      disabled={off}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!off, busy: !!busy }}
      accessibilityHint={accessibilityHint}
      style={({ pressed }) => [
        s.button,
        filled && { backgroundColor: color.accent },
        tinted && { backgroundColor: color.accentSoft },
        kind === 'destructive' && { backgroundColor: color.fill },
        (pressed || off) && { opacity: off ? 0.45 : 0.75 },
        style,
      ]}
    >
      {busy ? <ActivityIndicator color={filled ? color.onAccent : color.accent} />
        : <Text style={[type.headline, { color: filled ? color.onAccent : kind === 'destructive' ? color.red : color.accent }]}>{title}</Text>}
    </Pressable>
  );
}

export function Field({ label, error, hint, style, ...input }) {
  return (
    <View style={[s.fieldRow, style]}>
      {label ? <Text style={[type.footnote, { color: color.text2 }]}>{label}</Text> : null}
      <TextInput
        placeholderTextColor={color.text3}
        style={[type.body, { color: color.text, paddingVertical: 6 }]}
        accessibilityLabel={label}
        clearButtonMode="while-editing"
        {...input}
      />
      {error ? <Text style={[type.footnote, { color: color.red }]} accessibilityLiveRegion="polite">{error}</Text>
        : hint ? <Text style={[type.footnote, { color: color.text3 }]}>{hint}</Text> : null}
    </View>
  );
}

/** A segmented control in the iOS shape: a grey track and a raised white thumb. */
export function Segmented({ options, value, onChange, accessibilityLabel }) {
  return (
    <View style={s.segTrack} accessibilityRole="tablist" accessibilityLabel={accessibilityLabel}>
      {options.map(([v, label]) => {
        const on = v === value;
        return (
          <Pressable
            key={v}
            onPress={() => onChange(v)}
            style={[s.segOpt, on && s.segOn]}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
          >
            <Text style={[type.subhead, { color: color.text, fontWeight: on ? '600' : '400' }]} numberOfLines={1}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Check({ checked }) {
  return <Text style={{ color: color.accent, fontSize: 18, fontWeight: '600', width: 22, textAlign: 'center' }}>{checked ? '✓' : ''}</Text>;
}

export function Pill({ label, tone = 'gray' }) {
  const fg = { gray: color.gray, green: color.green, orange: color.orange, blue: color.blue, red: color.red, accent: color.accent }[tone];
  return (
    <View style={[s.pill, { borderColor: fg }]}>
      <Text style={[type.caption, { color: fg, fontWeight: '600' }]}>{label}</Text>
    </View>
  );
}

export function Empty({ title, body, action }) {
  return (
    <View style={{ alignItems: 'center', padding: space.xxl, gap: space.s }}>
      <Text style={[type.title3, { color: color.text, textAlign: 'center' }]}>{title}</Text>
      {body ? <Text style={[type.callout, { color: color.text2, textAlign: 'center' }]}>{body}</Text> : null}
      {action ? <View style={{ marginTop: space.l, alignSelf: 'stretch' }}>{action}</View> : null}
    </View>
  );
}

export function Loading() {
  return <View style={{ padding: space.xxl, alignItems: 'center' }}><ActivityIndicator /></View>;
}

export function Inset({ children, style }) {
  return <View style={[{ paddingHorizontal: space.l }, style]}>{children}</View>;
}

export const s = StyleSheet.create({
  section: { marginTop: space.xl, marginHorizontal: space.l },
  sectionHeader: { ...type.footnote, color: color.text2, marginLeft: space.l, marginBottom: 6 },
  sectionFooter: { ...type.footnote, color: color.text2, marginHorizontal: space.l, marginTop: 6 },
  group: { backgroundColor: color.card, borderRadius: radius.cell, overflow: 'hidden' },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: color.line, marginLeft: space.l },
  row: { minHeight: 44, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.l, paddingVertical: 11 },
  chevron: { fontSize: 22, color: color.text3, marginLeft: space.s, marginTop: -2 },
  button: { minHeight: 50, borderRadius: radius.card, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.l },
  fieldRow: { paddingHorizontal: space.l, paddingVertical: 8 },
  segTrack: { flexDirection: 'row', backgroundColor: color.fill, borderRadius: 9, padding: 2 },
  segOpt: { flex: 1, minHeight: 32, alignItems: 'center', justifyContent: 'center', borderRadius: 7, paddingHorizontal: 6 },
  segOn: { backgroundColor: color.card, shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 4, shadowOffset: { width: 0, height: 1 } },
  pill: { borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2, alignSelf: 'flex-start' },
});
