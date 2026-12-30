// Which side of the app Home shows: astrology (the original Home) or pujas.
//
// The "Astrology | Pujas" switch sits in the top bar (components/SideToggle.js), in the
// place where the word "Astrowani" used to be, the same switch the website has at the
// top of every page. The header and the Home screen are separate components, so the
// choice lives here, in one small store both of them read. It is remembered, so
// somebody who came for a puja lands back on the puja side next time.
import { useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY = 'homeMode';
// 'astrologers' is kept as the stored value of the astrology side, because builds that
// had the earlier in-page switch already wrote it.
export const HOME_MODES = ['astrologers', 'puja'];

let current = 'astrologers';
let loaded = false;
const listeners = new Set();

function emit() {
  listeners.forEach((fn) => fn(current));
}

async function load() {
  if (loaded) return;
  loaded = true;
  try {
    const v = await AsyncStorage.getItem(KEY);
    if (HOME_MODES.includes(v) && v !== current) {
      current = v;
      emit();
    }
  } catch (_) {
    // keep the astrology side
  }
}

export function getHomeMode() {
  return current;
}

export function setHomeMode(mode) {
  if (!HOME_MODES.includes(mode) || mode === current) return;
  current = mode;
  AsyncStorage.setItem(KEY, mode).catch(() => {});
  emit();
}

/** The current side, re-rendering whenever the switch changes it. */
export function useHomeMode() {
  const [mode, setMode] = useState(current);
  useEffect(() => {
    listeners.add(setMode);
    setMode(current);
    load();
    return () => { listeners.delete(setMode); };
  }, []);
  return mode;
}

// ── the one-time switch tip (components/SideToggle.js) ─────────────────────────────
// Home holds the tip back while one of its own popups (the free-call offer) is open, so
// two popups never stack on a first launch.
let tipBlocked = false;
const blockListeners = new Set();

export function setSideTipBlocked(blocked) {
  if (tipBlocked === !!blocked) return;
  tipBlocked = !!blocked;
  blockListeners.forEach((fn) => fn(tipBlocked));
}

export function useSideTipBlocked() {
  const [blocked, setBlocked] = useState(tipBlocked);
  useEffect(() => {
    blockListeners.add(setBlocked);
    setBlocked(tipBlocked);
    return () => { blockListeners.delete(setBlocked); };
  }, []);
  return blocked;
}
