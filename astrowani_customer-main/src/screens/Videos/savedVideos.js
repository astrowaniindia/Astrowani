// "My saved videos": a list of video ids kept on this phone.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';

const KEY = 'saved_videos';
const listeners = new Set();
let ids = null;

async function load() {
  if (!ids) {
    try {
      const stored = JSON.parse(await AsyncStorage.getItem(KEY));
      // A tap may have filled the list while this read was in flight.
      ids = ids || (Array.isArray(stored) ? stored : []);
    } catch (_) {
      ids = ids || [];
    }
  }
  return ids;
}

/** Newest first. Every screen using the hook below is told. */
export async function toggleSaved(id) {
  const current = await load();
  ids = current.includes(id) ? current.filter(x => x !== id) : [id, ...current];
  listeners.forEach(listener => listener(ids));
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(ids));
  } catch (_) {}
  return ids.includes(id);
}

export function useSavedVideos() {
  const [saved, setSaved] = useState(ids || []);
  useEffect(() => {
    listeners.add(setSaved);
    load().then(setSaved);
    return () => {
      listeners.delete(setSaved);
    };
  }, []);
  return saved;
}
