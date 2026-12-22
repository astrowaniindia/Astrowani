// Who is signed in. The token lives in the iOS Keychain (expo-secure-store),
// never in plain storage.
//
// It is the SAME customer account as the website's puja booking: verifying a
// number here signs into the account that number already has.

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { api, configureApi } from './api';

const KEY = 'puja_session_v1';
const Ctx = createContext(null);

export function SessionProvider({ children }) {
  const [state, setState] = useState({ loading: true, token: null, user: null });
  const tokenRef = useRef(null);

  const persist = useCallback(async (token, user) => {
    tokenRef.current = token;
    setState({ loading: false, token, user });
    try {
      if (token) await SecureStore.setItemAsync(KEY, JSON.stringify({ token, user }));
      else await SecureStore.deleteItemAsync(KEY);
    } catch (_) { /* the session still works for this launch */ }
  }, []);

  const signOut = useCallback(() => persist(null, null), [persist]);

  useEffect(() => {
    configureApi({ getToken: () => tokenRef.current, unauthorized: () => signOut() });
    (async () => {
      try {
        const saved = JSON.parse((await SecureStore.getItemAsync(KEY)) || 'null');
        if (saved && saved.token) {
          tokenRef.current = saved.token;
          setState({ loading: false, token: saved.token, user: saved.user || {} });
          return;
        }
      } catch (_) { /* start signed out */ }
      setState({ loading: false, token: null, user: null });
    })();
  }, [signOut]);

  const requestOtp = useCallback(async (phone) => {
    await api.post('/api/users/mobile-otp-request', { phoneNumber: phone }, { auth: false });
  }, []);

  const verifyOtp = useCallback(async (phone, otp, name) => {
    const body = { phoneNumber: phone, otp, devicePlatform: Platform.OS };
    if (name) body.name = name;
    const res = await api.post('/api/users/mobile-otp-verify', body, { auth: false });
    if (!res.token) throw new Error(res.message || 'Could not sign you in.');
    const user = {
      id: res.user && res.user.id,
      phone: (res.user && res.user.phoneNumber) || phone,
      name: name || (res.user && res.user.name) || '',
    };
    await persist(res.token, user);
    return user;
  }, [persist]);

  const updateUser = useCallback((patch) => persist(tokenRef.current, { ...(state.user || {}), ...patch }), [persist, state.user]);

  const value = useMemo(() => ({
    ...state, signedIn: !!state.token, requestOtp, verifyOtp, signOut, updateUser,
  }), [state, requestOtp, verifyOtp, signOut, updateUser]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useSession = () => useContext(Ctx);
