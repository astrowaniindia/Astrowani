// The signed-in pandit. The token is kept in the iOS Keychain.
//
// Sign-in is the ordinary account OTP (/api/users/mobile-otp-request + verify), the
// same account the website's "Join as a Pandit" page uses. A pandit is that
// account's row in Pandit Applications: `me.pandit` is null until they apply, and
// only an application the team has APPROVED opens the app's pujas.

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import * as SecureStore from 'expo-secure-store';
import { api, configureApi } from './api';

const KEY = 'pandit_session_v1';
const Ctx = createContext(null);

export function SessionProvider({ children }) {
  const [token, setToken] = useState(null);
  const [loading, setLoading] = useState(true);
  const [me, setMe] = useState(null);          // { phone, pandit, lists }
  const [meError, setMeError] = useState('');
  const tokenRef = useRef(null);

  const save = useCallback(async (t) => {
    tokenRef.current = t;
    setToken(t);
    try {
      if (t) await SecureStore.setItemAsync(KEY, t);
      else await SecureStore.deleteItemAsync(KEY);
    } catch (_) { /* still works for this launch */ }
  }, []);

  const signOut = useCallback(async () => { await save(null); setMe(null); }, [save]);

  const refresh = useCallback(async () => {
    if (!tokenRef.current) return null;
    try {
      const r = await api.get('/api/pandit/me');
      const next = { pandit: r.pandit, lists: r.lists };
      setMe(next);
      setMeError('');
      return next;
    } catch (e) {
      setMeError(e.message);
      return null;
    }
  }, []);

  useEffect(() => {
    configureApi({ getToken: () => tokenRef.current, unauthorized: () => signOut() });
    (async () => {
      try {
        const t = await SecureStore.getItemAsync(KEY);
        if (t) { tokenRef.current = t; setToken(t); await refresh(); }
      } catch (_) { /* start signed out */ }
      setLoading(false);
    })();
  }, [refresh, signOut]);

  const requestOtp = useCallback((phone) => api.post('/api/users/mobile-otp-request', { phoneNumber: phone }, { auth: false }), []);

  const verifyOtp = useCallback(async (phone, otp) => {
    const r = await api.post('/api/users/mobile-otp-verify', { phoneNumber: phone, otp, devicePlatform: 'ios' }, { auth: false });
    if (!r.token) throw new Error(r.message || 'Could not sign you in.');
    await save(r.token);
    await refresh();
  }, [save, refresh]);

  const value = useMemo(() => ({
    loading, signedIn: !!token, me, meError, pandit: me && me.pandit, lists: me && me.lists,
    requestOtp, verifyOtp, refresh, signOut, setPandit: (p) => setMe((m) => ({ ...m, pandit: p })),
  }), [loading, token, me, meError, requestOtp, verifyOtp, refresh, signOut]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useSession = () => useContext(Ctx);

export const SLOT_LABEL = {
  morning: 'Morning (6 am – 12 pm)',
  afternoon: 'Afternoon (12 – 4 pm)',
  evening: 'Evening (4 – 9 pm)',
  any: 'Any time / as per muhurat',
};

export function fmtDate(iso, opts = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', opts);
}

export function todayIso() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}

export function nextDays(n) {
  const out = [];
  const base = new Date();
  for (let i = 0; i < n; i++) {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i);
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
  }
  return out;
}
