// Floating hearts and emojis on a live. The customer app has an identical copy
// (src/components/live/FloatingReactions.js); keep them the same.
//
// Purely visual: `ref.current.add('❤️', n)` floats up to n of that emoji from the
// bottom-right. A cap on how many are on screen at once keeps a busy room smooth on
// a cheap phone; extra reactions in a burst are simply not drawn.

import React, { forwardRef, useImperativeHandle, useRef, useState, useCallback } from 'react';
import { Animated, Easing, StyleSheet, Text, View } from 'react-native';

const MAX_ON_SCREEN = 24;
const DURATION_MS = 2400;
let seq = 0;

const Floater = ({ item, onDone }) => {
  const progress = useRef(new Animated.Value(0)).current;
  React.useEffect(() => {
    Animated.sequence([
      Animated.delay(item.delay),
      Animated.timing(progress, {
        toValue: 1,
        duration: DURATION_MS,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
    ]).start(() => onDone(item.id));
  }, [progress, item.id, item.delay, onDone]);
  const translateY = progress.interpolate({ inputRange: [0, 1], outputRange: [0, -item.rise] });
  const translateX = progress.interpolate({
    inputRange: [0, 0.25, 0.5, 0.75, 1],
    outputRange: [0, item.sway, 0, -item.sway, 0],
  });
  const opacity = progress.interpolate({ inputRange: [0, 0.1, 0.75, 1], outputRange: [0, 1, 1, 0] });
  const scale = progress.interpolate({ inputRange: [0, 0.15, 1], outputRange: [0.4, 1.15, 0.9] });
  return (
    <Animated.View style={[styles.floater, { right: item.right, opacity, transform: [{ translateY }, { translateX }, { scale }] }]}>
      <Text style={styles.emoji}>{item.emoji}</Text>
    </Animated.View>
  );
};

const FloatingReactions = forwardRef(({ style }, ref) => {
  const [items, setItems] = useState([]);
  const remove = useCallback((id) => setItems((prev) => prev.filter((i) => i.id !== id)), []);

  useImperativeHandle(ref, () => ({
    add(emoji, count = 1) {
      const n = Math.max(1, Math.min(6, Number(count) || 1));
      setItems((prev) => {
        if (prev.length >= MAX_ON_SCREEN) return prev;
        const next = [...prev];
        for (let i = 0; i < n && next.length < MAX_ON_SCREEN; i++) {
          next.push({
            id: ++seq,
            emoji,
            right: 8 + Math.random() * 40,
            sway: 6 + Math.random() * 14,
            rise: 220 + Math.random() * 120,
            delay: i * 140,
          });
        }
        return next;
      });
    },
  }), []);

  return (
    <View style={[styles.layer, style]} pointerEvents="none">
      {items.map((item) => <Floater key={item.id} item={item} onDone={remove} />)}
    </View>
  );
});

export default FloatingReactions;

const styles = StyleSheet.create({
  layer: { position: 'absolute', right: 0, bottom: 140, width: 90, height: 360 },
  floater: { position: 'absolute', bottom: 0 },
  emoji: { fontSize: 28 },
});
