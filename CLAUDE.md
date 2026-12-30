# Astrowani — Project State

## Architecture Overview

**Four** sub-projects in one monorepo:

| Directory | Role | Package |
|---|---|---|
| `astrowani-backend/` | Node/Express REST + Socket.io backend | `astrowani-backend` |
| `astrowani_customer-main/` | React Native customer app | `com.astrowanicustomer` |
| `astrowani_vendors-main/` | React Native vendor/astrologer app | `AstroIndia_Astrologers` |
| `astrowani-admin/` | React + Vite **admin dashboard** (web only) | `astrowani-admin` |

> **Living state note (updated 2026-10-01):** this file used to be a complete verbatim
> changelog back to 2026-06-20 and had grown to ~450KB, loaded into every session's context
> regardless of relevance. The architecture/reference sections below (tables, call flow, sync
> rules) are current-state docs and were kept. The dated subsystem changelog from 2026-06-20
> through 2026-09-14 (subsystems A through CU — admin dashboard, remedies commerce, reviews/
> favorites, live streaming, busy-gating, PostHog analytics, badges, coins/IAP, device-session
> handling, moderation, first hardening passes, etc.) was moved to
> [`MD files/CLAUDE-ARCHIVE-2026-06-to-09-14.md`](MD%20files/CLAUDE-ARCHIVE-2026-06-to-09-14.md)
> — open it deliberately when investigating that period. Everything from it that is still an
> active rule today was pulled forward into **"Standing rules, traps and gotchas"** further
> down. Sessions from 2026-09-16 onward are kept here in full, since they're current.
> **Store submissions:** the owner's step-by-step Apple enrolment → App Store and Play Store
> upload checklists are **CO** and **CP** under "Session 2026-09-16" below.
> Per-feature deep notes also live in the auto-memory index (`memory/MEMORY.md`).

### Backend (`astrowani-backend/`)
- **Entry**: `index.js` — Express server + Socket.io on port 4500
- **Session billing**: `src/sessionManager.js` — polls `chat_sessions` every 30 s, calls Supabase RPC `process_session_billing`
- **Earnings resets**: `src/sessionManager.js` also runs `checkEarningsResets()` every hour — resets `today_earnings = 0` daily (new calendar day detected), resets `total_earnings = 0` every 30 days. Tracking is in-memory (`lastDailyResetDate`, `lastMonthlyResetMs`); on server start, daily reset always fires once (initialised to `null`), monthly fires if 30+ days have elapsed (initialised to 31 days ago).
- **Database**: Supabase (PostgreSQL). Uses anon key for most reads, service role key for billing RPC
- **Auth**: JWT signed with the `JWT_SECRET` env var. There is **no fallback** — the server
  refuses to boot if it is unset, under 32 chars, or equal to the old hardcoded default.
  Never write the actual value into this file, source, or a deploy script.
- **Video/Voice**: EnableX (enx-rtc) — rooms and tokens created server-side via EnableX REST API
- **Key env vars**: `ENABLEX_APP_ID`, `ENABLEX_APP_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `JWT_SECRET`

### Customer App (`astrowani_customer-main/`)
- Navigation root: `src/routes/Navigation.js`
  - `BottomTabNavigator` fetches `customers.wallet_balance` on mount and subscribes to Supabase Realtime `UPDATE` — shows the live balance as small green text below the "Home" tab label. Tab bar height is `verticalScale(70)` to accommodate the extra line.
- **Audio call entry points (both identical flow)**:
  - `src/screens/Home/AstrologerInfo.js` → `initiateAudioCall()` — profile screen Call button
  - `src/screens/Call/Call.js` → `getRoomTokenWebCall(item)` — Talk To Experts screen Call button
  - Both: wallet check → `POST /api/call/initiate` → call_requests insert → socket listeners → `RequestingPopup` / waiting modal → navigate to `VoiceCallScreen` on acceptance
  - Both use a **mount-time socket** that joins the customer's personal room on connect, so `call_accepted` arrives reliably even if vendor accepts within seconds of the request
- **Video call entry point**:
  - `src/screens/Video/Video.js` → `initiateVideoCall(item)` — Video With Experts tab
  - Same pattern as audio: wallet check → `POST /api/call/initiate { callType:'video' }` → call_requests insert → mount-time socket → waiting modal → navigate to `VideoCallScreen` on acceptance
- Voice call screen: `src/screens/Video/VoiceCallScreen.tsx` — audio-only ENX screen
- **Video call screen**: `src/screens/Video/VideoCallScreen.tsx` — full video ENX screen with remote `EnxPlayerView` + local PiP `EnxStream`
- Chat session: `src/screens/ChatSessionScreen.js`
- Socket URL config: `src/config/api.js` → `SOCKET_URL`
- **Legacy/unused**: `src/utils/EnxJoinScreen.tsx` — old broken flow, bypassed; do NOT use as call entry point

### Vendor App (`astrowani_vendors-main/`)
- Home/incoming call handler: `src/screens/Home/HomeScreen.js` — socket + Supabase Realtime listener, shows `NotificationPopup` on incoming call
  - Routes `callType === 'audio' || 'voice'` → `AudioCall`
  - Routes `callType === 'video'` → `VideoCall`
  - `perMinuteCharge` uses `video_charge_per_minute` for video calls, `call_charge_per_minute` for audio
- Audio call screen: `src/screens/AudioCall.js` → re-exports `src/utils/EnxScreenVoice.tsx`
- **Video call screen**: `src/screens/VideoCall.tsx` → re-exports `src/utils/EnxScreenVideo.tsx` (full video with PiP)
- Socket URL config: `src/config/api.js` → `SOCKET_URL`

---

## Supabase Tables (key ones)

| Table | Purpose |
|---|---|
| `customers` | Customer accounts — `id` (UUID), `mobile`, `wallet_balance`, `name` |
| `astrologers` | Vendor accounts — `id` (UUID), `wallet_balance`, `today_earnings`, `total_earnings`, `is_available`, charges |
| `chat_sessions` | Active/ended call sessions — `caller_id` (customer UUID), `vendor_id` (astrologer UUID), `is_active`, `next_billing_at`, `per_minute_charge` |
| `call_requests` | Pending call requests — `customer_id`, `astrologer_id`, `status` (pending/accepted/rejected), `room_token`, `session_id` |
| `wallet_transactions` | Customer debit log |
| `vendor_wallet_transactions` | Vendor credit log |

Billing RPC: `process_session_billing(p_session_id uuid)` — deducts from customer, credits vendor, advances `next_billing_at` by 60 s.

---

## Service-Toggle Visibility Sync (Vendor ⇄ Customer)

A vendor's service toggles drive which per-card buttons are **active vs. disabled** in the
customer app. **Astrologers are NEVER hidden** — every astrologer shows in every section;
when a service toggle is off, that button turns **red and reads "Unavailable" / "No Chat" /
"No Call"** and, on tap, shows an "X is not available for … right now" alert. (Disappearing
cards looked unprofessional — explicitly rejected.) `is_available` (GO LIVE) still gates only
the dedicated "Live" section.

| Toggle column (`astrologers`) | Drives this button | When OFF |
|---|---|---|
| `is_chat_enabled` | Chat (Home + Chat-with-Astrologers) | red "No Chat" / "Unavailable", tap → alert |
| `is_call_enabled` | Call/audio (Home + Talk-To-Experts `Call.js`) | red "No Call" / "Unavailable", tap → alert |
| `is_video_call_enabled` | Video (Video-With-Experts `Video.js`) | red "Unavailable", tap → alert |
| `is_available` | Live section (`Live.js`) listing | — (Live still filters by availability) |

**Backend** (`astrowani-backend/index.js`):
- Both `/api/astrologers` and `/api/astrologers/liveAstrologers` include in each formatted
  row: `isChatEnabled`, `isCallEnabled`, `isVideoEnabled`, `isAvailable`, `chatPrice`,
  `videoPrice`. These flags were previously dropped — the root cause of buttons not reflecting
  vendor toggles.
- `/api/astrologers` still accepts `?service=chat|audio|video` (filters by `is_*_enabled`),
  but the customer app no longer uses it — all list screens fetch the full list so nobody
  disappears. The param is kept for potential future use.

**Customer app** (all fetch the FULL list — no service filter):
- `Chat.js`, `Video.js`, `Call.js` (Talk-To-Experts), `Home.js` all call `/api/astrologers`
  (no `?service`). `Home.js` shows the whole carousel (slice(0,7) removed). `Live.js` keeps
  `/liveAstrologers`.
- `ReusableList.js` `renderButton`: enabled → normal button; disabled → red
  `actionBtnUnavailable` style + "Unavailable" label + `showUnavailable()` alert on tap
  (never returns `null`). `Home.js` cards use `unavailableBtn`/`unavailableBtnTxt` styles;
  `Call.js` card uses `actionBtnUnavailable`.
- **Astrologer profile** (`AstrologerInfo.js`) floating dock has all three buttons —
  **Chat, Call, Video**. `initiateVideoCall()` mirrors `Video.js` (callType `'video'` →
  `VideoCallScreen`) using `person.videoPrice`. Each button reflects the toggle
  (`chatEnabled/callEnabled/videoEnabled = person.is*Enabled !== false`); a disabled
  service turns the button red with "Off" + an unavailable alert on tap.
- **Sync = refresh-on-focus + Realtime.** Each list screen (`Home`, `Chat`, `Video`, `Call`)
  re-fetches via `useFocusEffect` and subscribes to Supabase Realtime `postgres_changes` on
  the `astrologers` table, re-fetching on any change. So vendor toggle changes propagate
  near-instantly (Realtime) or on next focus.
- Home card "Call" button: now `callType:'audio'` → navigates to `VoiceCallScreen`
  (was `callType:'video'` → `EnxConferenceScreen`). Home's call flow now mirrors `Call.js`:
  mount-time socket joining the customer's personal room, wallet check, `navigatedRef`
  guard, `cancelCall()` (wired to the waiting-modal Cancel button), Supabase Realtime
  backup on `call_requests.id`, and a 45 s auto-cancel timeout.

**Realtime publication**: the `astrologers` table must be in the `supabase_realtime`
publication for the live-sync subscriptions to fire. Apply
`astrowani-backend/sql/enable_realtime_astrologers.sql` via the Supabase SQL editor
(it also sets `REPLICA IDENTITY FULL`). Until then, focus-refresh still works; live push does not.

**Vendor app**: `Registration.js` insert now seeds `is_chat_enabled / is_call_enabled /
is_video_call_enabled / is_available = false` and the three `*_charge_per_minute = 0`. A new
astrologer is therefore VISIBLE everywhere but with all buttons in the red "Unavailable" state
until they set charges (EditProfile, incl. Video Charges) and flip toggles (HomeScreen).
HomeScreen toggle/GO-LIVE writes were already correct.

---

## Call Cancellation Sync (customer abandons before vendor answers)

When a customer cancels/backs out of a pending call (Cancel button, hardware back, screen
unmount, or 45 s timeout), the vendor's incoming-call popup must dismiss. Both a socket
fast-path and a Supabase Realtime backup are used.

**Customer side** (all four call entry points — `Home.js`, `Call.js`, `Video.js`,
`AstrologerInfo.js`): each tracks the in-flight request in an `activeCallRef`
(`{ requestId, astrologerId, roomId }`), set right after the `call_requests` insert and
cleared in `goToCall` (acceptance) / on rejection. A `notifyVendorCancelled()` (or inline
`cancelCall`) helper, called on cancel/back/timeout:
1. `UPDATE call_requests SET status='cancelled' WHERE id=requestId` (Realtime backup), and
2. `socket.emit('cancel_call', { astrologer_id, requestId, roomId })` (fast path).
Waiting modals also wire `onRequestClose` to the cancel handler so Android back triggers it.
`AstrologerInfo.js` additionally cancels on screen unmount via a `useEffect` cleanup.

**Backend** (`index.js`): `socket.on('cancel_call')` relays `call_cancelled` to
`io.to(data.astrologer_id)`.

**Vendor side** (`HomeScreen.js`):
- `socket.on('call_cancelled')` → `dismissPopupIfMatches(data)`.
- Realtime UPDATE listener on `call_requests` (filter `astrologer_id`): if `status` leaves
  `pending` (and isn't `accepted`), `dismissPopupIfMatches({...})`.
- `dismissPopupIfMatches` uses a **functional `setPopupData` updater** (no stale closure) and
  accepts both camelCase + snake_case keys; matches on `requestId | roomId | callerId`.
- `handleAccept` guards: for `call_requests`, if no pending row resolves or the row's status
  isn't `pending`, it aborts with a toast ("Caller cancelled the request") instead of
  creating a dead session.

Also: vendor `connect_error` is logged via `console.log` (not `console.error`) so a transient
socket timeout doesn't throw a dev redbox.

---

## Call Cancellation Sync (Customer ⇄ Vendor)

When a customer backs out of a pending call (Cancel button, back gesture, or 45s timeout),
the vendor's incoming-call popup must dismiss automatically. Two independent paths ensure this:

**Fast path — socket:**
```
Customer cancelCall() / cleanupAndAlert() / timeout
  → activeCallRef.current holds { requestId, astrologerId, roomId }
  → notifyVendorCancelled():
      supabase.from('call_requests').update({ status: 'cancelled' }).eq('id', requestId)
      socket.emit('cancel_call', { astrologer_id, requestId, roomId })
  → Backend relays: socket.on('cancel_call') → io.to(astrologer_id).emit('call_cancelled', data)
  → Vendor HomeScreen: socket.on('call_cancelled') → dismissPopupIfMatches(data)
```

**Backup path — Supabase Realtime:**
```
Vendor HomeScreen subscribes to postgres_changes on call_requests
  filter: astrologer_id=eq.<vendorId>
  on UPDATE: if status not 'pending'/'accepted' → dismissPopupIfMatches(data)
```

**`dismissPopupIfMatches` (vendor HomeScreen)** — uses functional `setPopupData` updater to
avoid stale closure. Matches by `requestId`, `roomId`, OR `callerId` (tolerates camelCase vs
snake_case key differences across socket payloads):
```js
setPopupData((prev) => {
  if (!prev) return prev;
  const matches = (reqId && prev.requestId && reqId === prev.requestId) ||
    (roomId && prev.roomId && roomId === prev.roomId) ||
    (callerId && prev.callerId && callerId === prev.callerId);
  if (matches) { setPopupVisible(false); ToastAndroid.show('Caller cancelled', SHORT); return null; }
  return prev;
});
```

**`handleAccept` guard** — before creating `chat_sessions`, re-fetches the `call_requests` row
and bails if `status !== 'pending'` (handles the race where customer cancels right as vendor taps Accept).

**Files involved:**
- Backend: `astrowani-backend/index.js` — `cancel_call` → `call_cancelled` relay
- Customer: `Home.js`, `Call.js`, `Video.js`, `AstrologerInfo.js` — all have `activeCallRef` + `notifyVendorCancelled()`
- Vendor: `astrowani_vendors-main/src/screens/Home/HomeScreen.js` — `dismissPopupIfMatches` + `handleAccept` guard + Realtime backup

---

## Call Flow (Voice/Audio) — Current Correct Flow

```
Customer taps "Call" in AstrologerInfo.js
  → initiateAudioCall() checks wallet balance via Supabase (needs ≥ 5 min worth)
  → shows RequestingPopup (isCallWaiting = true)
  → POST /api/call/initiate { receiverId, callType:'audio' }
      → backend creates ENX room + 2 tokens (callerToken, vendorToken)
      → backend looks up real Supabase UUID by phone number from JWT
      → backend emits io.to(vendorId) 'incoming_call' { callType:'audio', callerId: realUUID, vendorToken, sessionId, roomId }
  → customer inserts call_requests row (status:'pending', room_token: vendorToken)
  → customer connects socket → join_room(userId) + emit 'initiate_call'
  → customer subscribes to Supabase Realtime on call_requests.id
  → 45-second auto-cancel timeout if vendor doesn't respond

Vendor HomeScreen receives 'incoming_call' socket → shows NotificationPopup
Vendor taps Accept (handleAccept)
  → creates chat_sessions row (caller_id: real customer UUID, vendor_id: astroId)
  → updates call_requests (status:'accepted', session_id)
  → emits socket 'accept_call' { customer_id: callerUUID, sessionId }
  → navigates to AudioCall → EnxScreenVoice with { token: vendorToken, sessionId, callerName, perMinuteCharge }

Customer receives 'call_accepted' socket.once OR Supabase Realtime UPDATE on call_requests
  → goToCall(sessionId) → navigates to VoiceCallScreen { token: callerToken, sessionId, recieverName, recieverImage }

VoiceCallScreen (customer):
  → Enx.initRoom() → roomConnected → Enx.publish() → state: 'ringing' + ripple animation + 30s countdown
  → streamAdded fires when vendor's stream arrives → state: 'in_call', timer starts (activeTalkerList kept as fallback)

EnxScreenVoice (vendor):
  → Enx.initRoom() → roomConnected → Enx.publish() + emit 'signal_connection' { sessionId }
  → backend activates chat_sessions (is_active = true)

SessionManager polls every 30 s → calls billing RPC → deducts customer, credits vendor

Hangup (either party):
  → Enx.disconnect() (NOT Enx.destroy())
  → ENX fires roomDisconnected / userDisconnected on remote
  → isEndingRef guard prevents double doEndCall()
  → doEndCall() → POST /api/call/end → sessionManager.terminateSession
  → io emits 'session_ended' to caller room + vendor room + session room
  → both screens call doEndCall() → navigate to DrawerNavigator
```

---

## Call Flow (Video) — Current Correct Flow

```
Customer taps "Video" in Video With Experts tab (Video.js)
  → initiateVideoCall(item) checks wallet balance via Supabase (needs ≥ 5 min worth)
  → shows waiting Modal (isWaiting = true)
  → POST /api/call/initiate { receiverId, callType:'video' }
      → backend creates ENX room + 2 tokens (callerToken, vendorToken)
      → backend looks up real Supabase UUID by phone from JWT
      → backend emits io.to(vendorId) 'incoming_call' { callType:'video', callerId: realUUID, vendorToken, sessionId, roomId }
  → customer inserts call_requests row (status:'pending', call_type:'video', room_token: vendorToken)
  → mount-time socket already connected → subscribes to call_accepted / call_rejected
  → Supabase Realtime backup on call_requests.id
  → 45-second auto-cancel timeout if vendor doesn't respond

Vendor HomeScreen receives 'incoming_call' socket → shows NotificationPopup
Vendor taps Accept (handleAccept)
  → creates chat_sessions row (caller_id: real customer UUID, vendor_id: astroId)
  → updates call_requests (status:'accepted', session_id)
  → emits socket 'accept_call' { customer_id: callerUUID, sessionId }
  → navigates to VideoCall → EnxScreenVideo with { token: vendorToken, sessionId, callerName, perMinuteCharge }

Customer receives 'call_accepted' socket OR Supabase Realtime UPDATE on call_requests
  → goToCall(sessionId) → navigates to VideoCallScreen { token: callerToken, sessionId, recieverName, recieverImage }

VideoCallScreen (customer):
  → requests RECORD_AUDIO + CAMERA permissions (Android)
  → Enx.initRoom() → roomConnected → Enx.publish() → state: 'ringing' + ripple + 30s countdown
  → streamAdded fires → setRemoteStreamId() → EnxPlayerView shows remote video full-screen → state: 'in_call'
  → local video shown as PiP (EnxRoom + EnxStream positioned in top-right corner throughout)

EnxScreenVideo (vendor):
  → requests RECORD_AUDIO + CAMERA permissions
  → Enx.initRoom() → roomConnected → Enx.publish() + emit 'signal_connection' { sessionId }
  → backend activates chat_sessions (is_active = true)
  → streamAdded → EnxPlayerView shows remote video full-screen
  → local video PiP in top-right corner

SessionManager polls every 30 s → calls billing RPC → deducts customer, credits vendor

Hangup (either party): same as audio — Enx.disconnect() → isEndingRef guard → doEndCall()

session_ended from backend (insufficient balance or remote hangup):
  → sessionId filter skips events for other sessions
  → isEndingRef guard prevents double-call
  → doEndCall() → POST /api/call/end → navigate to DrawerNavigator
```

---

## ENX Screen Architecture Pattern

All four call screens (`VoiceCallScreen.tsx`, `VideoCallScreen.tsx`, `EnxScreenVoice.tsx`, `EnxScreenVideo.tsx`) use this pattern for stable handlers:

```typescript
// State read in handlers via refs (avoids stale closures)
const isEndingRef = useRef(false);      // guard against double doEndCall
const isConnectedRef = useRef(false);
const callDurationRef = useRef(0);
const sessionIdRef = useRef(initialSessionId); // customer only — can be updated via socket

// ENX event handlers — stable object, no deps, all state reads via refs
const roomEventHandlers = useMemo(() => ({
  roomConnected: ...,
  roomDisconnected: (event) => { if (isEndingRef.current) return; isEndingRef.current = true; doEndCall(); },
  userDisconnected: (event) => { if (isEndingRef.current) return; isEndingRef.current = true; doEndCall(); },
}), []); // empty deps — intentional

// ENX config defined OUTSIDE component (never re-created)
// Audio-only: { audio: true, video: false, audio_only: true, ... }
// Video:      { audio: true, video: true,  audio_only: false, ... }
const localStreamInfo = { ... };
const enxRoomInfo = { allow_reconnect: false, ... };
```

**Video-specific ENX pattern** (`VideoCallScreen.tsx`, `EnxScreenVideo.tsx`):
```typescript
const [remoteStreamId, setRemoteStreamId] = useState('');

// In streamAdded handler:
Enx.subscribe(event.streamId, () => {});
setRemoteStreamId(String(event.streamId));

// In render: remote video full-screen
{remoteStreamId && isActive && (
  <EnxPlayerView style={StyleSheet.absoluteFillObject} streamId={remoteStreamId} isLocal="remote" />
)}

// Local video PiP — plain container (NO overflow/borderRadius/elevation — these break ENX native video on Android)
<View style={styles.localVideoPiP}>
  <EnxRoom token={token} eventHandlers={...} localInfo={localStreamInfo} roomInfo={enxRoomInfo}>
    <EnxStream style={styles.localStream} />
  </EnxRoom>
</View>
// Decorative border as a separate pointerEvents="none" overlay — does NOT wrap EnxRoom
<View style={styles.localVideoPiPBorder} pointerEvents="none" />

// Camera controls:
Enx.muteSelfVideo(localStreamId, muted);  // toggle camera
Enx.switchCamera(localStreamId);           // flip front/back
```

**session_ended handler pattern** (all four call screens):
```typescript
socket.on('session_ended', (data) => {
  // Filter: ignore events for other sessions (stale events from previous calls arrive on personal room)
  if (data.sessionId && currentSessionId && data.sessionId !== currentSessionId) return;
  if (!isEndingRef.current) {
    isEndingRef.current = true;
    if (isConnectedRef.current) { try { Enx.disconnect(); } catch (_) {} }
    doEndCall(); // ALWAYS call doEndCall() — never navigate directly; this hits POST /api/call/end
  }
});
```

Socket rooms:
- **Customer VoiceCallScreen / VideoCallScreen**: joins personal room (`join_room(userId)`) + session room (`join_session(sessionId)`)
- **Vendor EnxScreenVoice / EnxScreenVideo**: joins session room ONLY (`join_session(sessionId)`). Do NOT emit `join_room(astroId)` here — HomeScreen socket already owns the personal room. Joining it in the call screen causes double `session_ended`.

---


## Testing note — call routing depends on which astrologer is tapped
The backend routes `incoming_call` to exactly the `receiverId` sent in `POST /api/call/initiate` (`item.userId`). When testing, the vendor device must be logged in as the same astrologer that the customer tapped "Call" on.

---

## Running Locally

```bash
# Backend
cd astrowani-backend
npm run dev          # nodemon on port 4500

# Customer app (separate terminal)
cd astrowani_customer-main
npx react-native start
# Android: npx react-native run-android

# Vendor app (separate terminal)
cd astrowani_vendors-main
npx react-native start --port 8082
# Android: npx react-native run-android
```

Both apps must point `SOCKET_URL` to the same backend IP (not localhost — use LAN IP for real devices).

---

## Important Notes

- **Re-login required** after any JWT fix deployment — stale tokens in AsyncStorage will continue to use old IDs until the user logs out and back in.
- **`EnxJoinScreen.tsx` is dead code** — the call flow no longer uses it. The correct entry point is `AstrologerInfo.js` → `initiateAudioCall()`.
- The `process_session_billing` Supabase RPC must exist. If billing fails silently, check that the function exists and the service role key has execute permission.
- For audio-only calls: `localStreamInfo.audio_only: true` in ENX stream info. For video calls: `audio_only: false, video: true`. ENX room `media_type` is `audio_video` in both cases.
- Both apps use the same ENX `room_token` pattern: customer gets `callerToken`, vendor gets `vendorToken` from the same room.
- **Video call screens are live** — `VideoCallScreen.tsx` (customer) and `EnxScreenVideo.tsx` (vendor) are complete. `VideoCall.tsx` re-exports `EnxScreenVideo`. Entry point: Video With Experts tab (`Video.js`).
- Video screens require both `RECORD_AUDIO` + `CAMERA` Android permissions. Audio-only screens only need `RECORD_AUDIO`.
- **ENX PiP container must be plain** — do NOT add `overflow: 'hidden'`, `borderRadius`, or `elevation` to the `View` that directly wraps `EnxRoom`. Use a separate `pointerEvents="none"` overlay for visual decoration.
- **`session_ended` must always call `doEndCall()`** — never navigate directly. `doEndCall()` hits `POST /api/call/end` which finalizes billing. Navigating directly bypasses this.
- **Earnings reset is in-memory** — if the backend server restarts, `lastMonthlyResetMs` resets and the 30-day clock restarts. For production, migrate to DB-backed timestamps.
- `RequestingPopup` component is used in `AstrologerInfo.js` both for chat (`requesting` state) and for calls (`isCallWaiting` state). Two instances, both visible conditionally.
- **`ReusableList.js` video button** calls `actionButton(item)` (parent-provided handler). `Video.js` owns the video call logic.
- **Supabase Realtime channel names must be unique per mount** — always suffix with `_${Date.now()}_${Math.floor(Math.random() * 1e6)}`. A fixed name causes `supabase.channel()` to return the already-subscribed channel, making any subsequent `.on()` call throw `cannot add postgres_changes callbacks ... after subscribe()`. Subscriptions inside focus listeners must also `removeChannel` the previous channel before creating a new one.
- **Call cancellation sync uses two paths** — socket `cancel_call` (fast) + Supabase UPDATE `status='cancelled'` (backup). Both trigger `dismissPopupIfMatches()` on the vendor side. `activeCallRef` on the customer side tracks the in-flight request; cleared to `null` on acceptance so `notifyVendorCancelled()` is a no-op after the vendor accepts.


## Next Steps (original list, 2026-06-20) — superseded, kept for history only

This section predates almost the entire current app. Most items (1, 2, 3, 6, 7) were marked
DONE in the original text; the rest (4, 5, 8, 9, 10, 11) were never re-verified against current
state. The full original list, with 2026-10-01 status notes on each still-open item, is in
[`MD files/CLAUDE-ARCHIVE-2026-06-to-09-14.md`](MD%20files/CLAUDE-ARCHIVE-2026-06-to-09-14.md)
under "Original 'Next Steps' list". Two items there look like they might still be genuinely
open and worth a look: **#8 (low-wallet warning during an active call)** and **#10 (earnings
reset is still in-memory, not DB-backed — confirmed still true as of this file's architecture
section above)**. For other outstanding work, check the end of this file and `MD files/` for
the latest checklists (Apple/Play submission, hardening rollout, backups).

## Video transport reality (IMPORTANT)

Despite the ENX docs in this file, the **actual** customer↔vendor call video uses **WebRTC
peer-to-peer** (`react-native-webrtc`) signalled over our own Socket.io
(`webrtc_offer/answer/ice_candidate`). EnableX env vars exist but are **not used** in the live
code path. `/api/call/initiate` returns crypto-UUID room/session ids; tokens in the payload are
vestigial. Live streaming reuses this same WebRTC stack as a **mesh** (see below).

---


---

## Standing rules, traps and gotchas (carried forward from archived history)

> Full narrative, verification detail, and dated subsystem write-ups for everything below live
> in [`MD files/CLAUDE-ARCHIVE-2026-06-to-09-14.md`](MD%20files/CLAUDE-ARCHIVE-2026-06-to-09-14.md)
> (not auto-loaded — open it deliberately). These are the facts from that period still true
> today and worth knowing before you touch the related code.

**Architecture / transport**
- **Calls are WebRTC peer-to-peer** (`react-native-webrtc`), signalled over our own Socket.io
  (`webrtc_offer/answer/ice_candidate`), **not** EnableX/ENX despite file names like
  `EnxScreenVoice.tsx` — those are historical names for WebRTC implementations. EnableX env
  vars exist but are unused in the live path. Live streaming reuses the same WebRTC stack as a
  mesh (~5 viewers before an SFU would be needed).
- **Never interpolate a request value into a `.or()` string or a `.in()` array** without
  `src/pgrstFilter.js`. This is NOT SQL injection (PostgREST parameterises the SQL it
  generates) — it is the FILTER LOGIC TREE, and it changes which rows come back.
  `.or()`: a value carrying `)` and `,` closes the `and()` group it lands in and appends
  its own predicates; this is how `GET /api/vendor/chat-threads/:customerId` let any
  astrologer read all of `chat_messages` on the service-role client (fixed 2026-10-02).
  `.in()`: postgrest-js 2.108.2 quotes a value only when it contains `[,()]` and never
  escapes a `"` inside it, so a value with both breaks out into several values. Use
  `isUuid()` for a uuid column (reject with a 400 — don't sanitise), `quoteLikePattern()`
  for a text search box, `safeInValues()` for an `.in()` array. All three are no-ops for
  ordinary values. Everything else is clean as of the 2026-10-02 audit: no raw SQL
  anywhere, every SECURITY DEFINER function pins `search_path`, and HogQL's interpolations
  are all regex/whitelist/clamp-bounded (`ISO_DATE`, `clampDays`, the UUID guard in
  `analyticsExclusions.parseIds`) — keep them that way.
- **Supabase Realtime channel names must be unique per mount** — suffix with
  `_${Date.now()}_${Math.floor(Math.random()*1e6)}`, or a fixed name returns the
  already-subscribed channel and any further `.on()` throws.
- `session_ended` must always call `doEndCall()` (which hits `POST /api/call/end` and finalizes
  billing) — never navigate directly.
- ENX/WebRTC PiP container must be a plain `View` — no `overflow:hidden`/`borderRadius`/
  `elevation` directly wrapping the room component, or Android's native SurfaceView breaks.
  Put decoration in a separate `pointerEvents="none"` overlay.

**Database / money — do not undo these**
- `JWT_SECRET` has **no fallback**; the server refuses to boot if unset/short/the old default.
- The backend's Supabase client uses the **service-role key**, not anon — it runs on a trusted
  VPS and this is what let anon privileges be revoked without breaking our own API.
- `anon` and `authenticated` now hold **zero** INSERT/UPDATE/DELETE privileges anywhere in
  `public` as of 2026-09-23/30 hardening passes — every write goes through the backend or the
  service role. When auditing Postgres access, enumerate grants for **every** role, not just
  `anon` — a dozen earlier audit passes all had this blind spot.
- **`CREATE OR REPLACE FUNCTION` cannot change a money function's parameter list** — a changed
  arg count creates a second overload instead of replacing it, and Node's named-argument calls
  become ambiguous (`PGRST203`). Always `DROP` the old signature explicitly in the same
  migration. (This took vendor withdrawals offline for weeks before being caught.)
- Any WHERE-less `UPDATE` inside a SECURITY DEFINER function is rejected by this database
  (a pg_safeupdate-style guard) — `admin_wallet`'s singleton-table updates must still use
  `WHERE id = ...` with a row lock.
- **Never boot `index.js`/the full backend locally** — it starts `sessionManager`'s 30s billing
  worker (and hourly earnings resets) against the **live production** Supabase DB. Mount
  individual route modules on a bare Express app for testing instead. See
  `local-backend-bills-production` memory.
- A PostgREST missing-table error is `PGRST205`, not `42P01` — a "table missing" branch that
  checks only `42P01` will 500 instead of degrading gracefully.
- ~~**There are no database backups**~~ — **RESOLVED 2026-10-19**: the org is on **Supabase
  Pro**, so daily backups exist. It was not bought for the backups; it was bought because the
  Free plan's cached-egress quota ran out and dropped every request to the project. See **EC**.

**OTA / builds**
- `versionName` must stay the same across store builds so OTA bundles keep matching
  (`versionCode` goes up, `versionName` doesn't) — e.g. customer stays `24.1`, vendor `6.6`.
- OTA bundles ship the **whole JS bundle at the current commit**, not just the intended change —
  always check `git log` on files about to be touched, and check whether a native dependency
  changed before shipping (compare the native bridge API between versions; see the
  react-native-razorpay 2.3.0→3.0.0 case).
- `npm run deploy:ota -- -m "message with spaces"` breaks on Windows (npm drops the quotes and
  the arg gets split) — call `node scripts/deployOta.js -m '"message"'` directly, quoted twice.
- OTA bundles live in Cloudflare R2 now (`astrowani-ota-customer` / `-vendor` buckets), not
  Supabase Storage (which hit its free-tier quota). Prune superseded R2 bundles periodically —
  10GB free isn't unlimited either.
- Vendor `android/build.gradle` has signing config set TWICE — a second `android {}` block at
  the bottom overrides the first with the real release key. Deleting that block silently
  produces a debug-signed AAB that Play rejects. Always `keytool -printcert -jarfile` a vendor
  build to confirm the signer.
- Gradle must be driven from **PowerShell**, not the Bash tool, on this machine — Bash mangles
  `JAVA_HOME` and a build can report exit 0 having compiled nothing.

**Testing methodology (repeated lessons, worth not re-learning)**
- A test harness that only calls your own helper function proves the helper, not the delivery
  path — grep every caller of what you changed and assert on what a real client actually
  receives, not on the function in isolation.
- "Nothing happened" is not a passing assertion unless something could have happened — pair
  every negative check with a positive control, or a dead code path looks like a passing test.
- Compare timestamps by `getTime()`, never by string equality (`+00:00` vs `Z`).
- A migration's `DROP INDEX`/`CREATE INDEX` can silently not take effect if wrapped in explicit
  `BEGIN/COMMIT` in some tooling — give any index-swap migration a self-verifying `DO $$` tail
  that raises if the expected end state isn't there.
- Set an async guard/latch **before** the first `await` in it, never after — every `await`
  yields the event loop, so concurrent callers can all pass a check before any of them sets the
  flag.

**Operational**
- Node 20 has no global `WebSocket`, which `@supabase/realtime-js` needs at import — anything
  importing it throws without a `ws` shim. **This rule used to end "never fix this in repo
  code; it doesn't affect the VPS's actual Node version situation". THAT WAS WRONG**, and it
  cost the blog agent entirely: the VPS runs **v20.20.1** (measured 2026-10-29), so every
  scheduled run of `scripts/runBlogAgent.js` died on its first require, and nobody noticed
  because the installer had never been run. That script now shims it itself (EO3); `ws` is
  already a transitive dependency, so a shim installs nothing. The original warning holds for
  one thing only: do not shim it in order to boot `index.js` locally — that starts the billing
  worker against production (see the `local-backend-bills-production` memory).
- The VPS runs backend + Socket.io + TURN relay + OTP sending + billing — all single points of
  failure on one Hostinger box. A past ~13h outage took all of them down together.
- GEMINI_API_KEY (free chat AI) and all other third-party secrets live only in the VPS `.env`,
  set via the `set-backend-env.yml` GitHub Action (the local `deploy` SSH user cannot write
  that file directly).
- The live Razorpay key is in git history (old deleted screen) — needs rotation in the Razorpay
  dashboard; no code depends on it being the specific value, both payment paths read the key
  from the VPS env at runtime.


---

> **The detailed dated history from 2026-06-20 through 2026-09-14 (subsystems A through
> CU, including admin dashboard, reviews/favorites, live streaming, missed sessions,
> busy-gating, analytics, badges, remedies commerce, referral commissions, coins/IAP,
> device-session handling, moderation, and the first security hardening passes) now
> lives in
> [`MD files/CLAUDE-ARCHIVE-2026-06-to-09-14.md`](MD%20files/CLAUDE-ARCHIVE-2026-06-to-09-14.md).
> It is NOT loaded automatically — read it when investigating something from that window
> or when a recent note below references a lettered subsystem you don't recognize. The
> "Standing rules" section just above already carries forward everything from it that's
> still operationally true today.

---

## Session 2026-09-16: first App Store submission prep + store checklists

> **READ CO and CP BEFORE doing anything with Apple or the Play Store.** They are the owner's
> step-by-step checklists. Tick items off in this file as they are done (change `[ ]` to
> `[x]` and add the date), so the next session knows where things stand.

### CN. What changed today (record)

**Nothing from today has been sent by OTA.** The owner is testing on an iPhone via a new
Sideloadly build first. Backend and database changes ARE live in production. Installed
apps only get today's app changes through the next OTA or store build.

| Commit | What | Where it lives |
|---|---|---|
| `b09986d` | **Account deletion purges all personal data**, not only profile columns: name ("Deleted user"), addresses, favourites, reviews (ratings recomputed), voice notes, free-call bookings, notifications, support tickets/conversations, WhatsApp conversations, chat messages, and the photo/voice-note FILES in the public `app-images` bucket. Astrologers: bank/UPI, photo, reviews about them, devices; upcoming free calls go back to the unassigned queue. KEPT (tax law): sessions, wallet/vendor/coin/gift ledgers, orders (+invoice name/phone/address), withdrawals, referrals, safety reports. 30/30 verified on live DB. | `astrowani-backend/src/accountRoutes.js` (purge runs BEFORE the row delete, throws on failure so a retry finishes it) |
| `279aecf` | **iOS hides every digital purchase** for the first App Store build: Astro Reports (Home section + Reports circle), ₹1 Free Services section, gifts (profile + live), StoreKit init; purchase hooks refuse too. Android unchanged. Also fixed the **profile Video button doing nothing on all platforms** (`isVideoWaiting` was undefined). | switch: `DIGITAL_PURCHASES_ENABLED` in customer `src/utils/payments.js` |
| `f2d12e1` | **iPhones never get a Play Store link or the custom "rate us" popup** (App Store 2.3.10 / 5.6.1). The admin-saved store URL used to be served to iOS too. | `astrowani-backend/src/appPromptRoutes.js`, both apps' `src/utils/appPrompts.js` |
| `6a9e629` | **Live comment moderation (both platforms)**: backend verifies sender, name from DB, word filter (EN + Hindi), 1/sec, 200 chars, admin ban, host block; customer can report a comment / block the person / report the stream; astrologer can report / report+block / block (reuses `customer_blocks`, also clears their comments from every viewer via `live_hide_sender`). New admin **Moderation (Reports)** page (live comment reports + the astrologer-filed customer reports, which had no page before). **Free 5-minute AI chat hidden on iOS** (Gemini under a persona with no AI disclosure/consent — 5.1.2(i)). 30/30 verified. | `src/liveModeration.js`, `sql/live_comment_moderation.sql` (APPLIED), `components/LiveReportSheet.js`, vendor `ReportCustomerSheet.js`, admin `pages/Moderation.jsx`; iOS switch `FREE_BOT_CHAT_ENABLED` in customer `src/utils/featureFlags.js` |
| `fc964c0` | **Wani Shop health claims reworded** (7 items, e.g. "will revoke death if critical condition in hospital", "cure severe illnesses", fertility/pregnancy promises, "Medicine Charging", "Cure" titles). APPLIED to production. Original text kept for rollback. | `sql/remedy_copy_health_claims_20260916.sql` |
| `38a8ce3` | **Store reviewer astrologer approved but hidden from customers.** New column `astrologers.hidden_from_customers` (APPLIED), checked by `astrologerVisibleToCustomers` + the `/api/astrologers` query. The reviewer astrologer (9999999999) had been stuck on `pending` since 2026-08-14. | `index.js`, `sql/astrologer_hidden_from_customers.sql`; memory `store_reviewer_accounts` |

**Owner documents written today** (in `MD files/`):
- `Astrowani-Policy-Page-Fixes.docx`: exact find/replace for Privacy Policy (4), Terms (3), Refund (4), Child Safety (2). Safety Guidelines needs nothing.
- `Astrowani-Delete-Account-Page.docx`: full text for `astrowani.com/delete-account/`, which currently returns **404**.

**Work from ANOTHER session, seen but not made here:** customer `versionCode` 40 → **41**, Meta SDK switched ON for Android (`react-native.config.js` android exclusion removed, ids in `strings.xml` + `adTracking.js`), and `D:\Astrowani-Releases\astrowani-customer-24.1-41.aab` built **2026-09-16 22:10**. Those files were committed by that session in `a4687e5` (`adTracking.js` had already been swept into `279aecf` by mistake). Build 41's merged manifest was checked: it DOES contain `com.google.android.gms.permission.AD_ID`, `ACCESS_ADSERVICES_*` and `FacebookActivity`. Firebase Analytics is still `android: null`. **Build 41 was built BEFORE `279aecf`…`38a8ce3`**, so it does NOT contain today's live-report UI (checked: the bundle has no `liveReport` strings).

**Reviewer logins (both apps, both stores):** mobile **9999999999**, OTP **123456** (no SMS sent). Customer = "Test User"; astrologer = "Play Store Reviewer" (approved, `hidden_from_customers = true`).

**Review notes to paste** (App Store Connect → App Review Information → Notes):

- Customer app:
  > Astrowani connects users with human astrologers for live, real-time one-to-one chat, voice and video consultations (App Store Review Guideline 3.1.3(d), Person-to-Person Services). The in-app wallet is used only to pay for these live consultations and for physical products (gemstones, puja items) shipped to the user (3.1.3(e)). No digital content is sold in the iOS app.
  >
  > Demo login: mobile 9999999999, OTP 123456.
- Astrologer app:
  > Astrowani Astrologer is the app used by verified astrology experts to take live one-to-one chat, voice and video consultations booked through the Astrowani customer app, and to track their earnings. New astrologer sign-ups are reviewed by our team before they can take consultations, so please use the approved demo account below.
  >
  > Demo login: mobile 9999999999, OTP 123456.
  >
  > The demo account is kept out of public listings, so it will not receive real customer requests during review.

**Positioning, decided by the owner:** Astrowani is a **lifestyle** app (live guidance from experts, pujas, gemstones), NOT a fortune-telling app. App Store primary category **Lifestyle**. In the name, subtitle, description, keywords and screenshots avoid "fortune telling", "predict your future", "horoscope predictions" and "lucky numbers". Screenshots should show live consultations, experts and the shop, not reports or horoscopes (those are hidden on iOS anyway).

### CO. OWNER CHECKLIST: Apple Developer enrolment → first App Store submission

Two iOS apps: **Astrowani** (`com.astrowanicustomer`, version 24.1) and **Astrowani Astrologer** (`com.astrowaniVendor`, version 6.6). Both are iPhone-only — **`TARGETED_DEVICE_FAMILY = "1"`, set explicitly in both `.pbxproj` files on 2026-10-23.** This file previously said they were iPhone-only *because* the setting was absent, which is backwards: **absent means Xcode's default of `1,2`, i.e. iPhone AND iPad.** Both apps would have built universal. That matters twice over — App Store Connect demands iPad screenshots for a universal app, and Apple may review on an iPad, where Home cards are still untappable (memory `ios_home_touch_investigation`, OPEN and unexplained after 7 eliminated causes). **Do not remove this setting to "add iPad support"** — adding iPad is flipping it to `"1,2"` *after* that bug is solved, plus iPad screenshots, as an ordinary update: same app record, same listing, same reviews. Steps marked **(Claude)** are for Claude, and only need the owner to send the values asked for.

#### Phase 1: website (can be done today, before Apple)
- [ ] **Publish `astrowani.com/delete-account/`**, using `MD files/Astrowani-Delete-Account-Page.docx` (copy everything below the yellow box). The slug must be exactly `delete-account`. It is **404 right now** and both apps link to it.
- [ ] **Apply the policy fixes** in `MD files/Astrowani-Policy-Page-Fixes.docx`: Privacy Policy (4), Terms & Conditions (3), Refund & Cancellation (4), Child Safety (2).
- [ ] If the owner will run Meta ads (build 41 already has the Meta SDK), add **Meta** to the Privacy Policy's third-party list (Change 4 in the doc).
- [ ] Confirm the **8-year retention** figure with the accountant (delete-account page, "What we keep, and why").
- [ ] Send a test email to **support@astrowani.com** and **security@astrowani.com** and confirm both arrive. If the Contact Us page has no "Security / Vulnerability Report" option, delete that line on the Report Vulnerability page.
- [ ] Fix the website title typo **"Exprienced"** → "Experienced" (WordPress → Settings → General → Site Title/Tagline). It shows in every browser tab, including to reviewers.
- [ ] **(Claude)** Re-read all 7 pages in a real browser and confirm every change landed. Note: curl gets **429** from Hostinger on these pages, so use the Browser pane.

#### Phase 2: test the current build on an iPhone (Sideloadly, no Apple account needed)
- [ ] Build a new unsigned IPA from `main` (GitHub Actions → "iOS unsigned IPA" → target `device`) and sideload it.
- [ ] Log in with 9999999999 / 123456.
- [ ] Confirm these are **NOT visible**: Astro Reports section, Reports circle, Free Services section, gift buttons (profile + live), the free-chat banner/popup, the "Coming soon" strip, and any "Rate on Play Store" text.
- [ ] Start a chat and send messages.
- [ ] Place an audio call and a video call to a real astrologer.
- [ ] Recharge the wallet: once with UPI (should jump to PhonePe/GPay and back), once with a card, and once closing the sheet without paying (nothing charged, no error shown).
- [ ] Place one Wani Shop order.
- [ ] Watch a live stream: see the ⋮ on other people's comments, report one, block one, and use the flag to report the stream.
- [ ] Open Menu → Settings → Delete Account → cancel. Do **not** delete the reviewer account.
- [ ] Tap every legal link in the app and check each page opens.
- [ ] If an iPad is available, sideload there too. The old "Home cards can't be tapped on iPad" bug (memory `ios_home_touch_investigation`) is still unexplained, and Apple sometimes reviews iPhone apps on iPad.
- [ ] Report anything broken to Claude **before** enrolling. Fixes then go into the first real build.

#### Phase 3: Apple Developer Program enrolment
- [x] **ENROLLED 2026-10-23 as INDIVIDUAL. Team ID `U49M3S8V97`.** Paid, enrolment complete.
  **This reverses the 2026-10-12 decision in DW, deliberately and with the owner's agreement
  (2026-10-23): Individual now, convert to Organization later.** Individual needs no D-U-N-S
  number and no verification phone call, which is why it completed in a day — Organization
  would have blocked the first submission behind a ~1-week D&B lead time for no launch benefit,
  because **the first build sells nothing through Apple** (`DIGITAL_PURCHASES_ENABLED = false`,
  subsystem CN), so the Paid Apps agreement, bank details and tax forms are not required yet.
  - **THE TWO COSTS, and neither blocks launch — they come due later.**
    1. **The App Store seller name is the OWNER'S PERSONAL LEGAL NAME, not ASTROWANIINDIA.**
       It is public on both listings, and it contradicts Google Ads (payments profile
       "ASTROWANIINDIA") and the Privacy Policy rewrite that names ASTROWANIINDIA as the
       registered entity. Three records, two different answers.
    2. **IAP revenue would land on the individual's PAN, not ASTROWANIINDIA's PAN/GSTIN** —
       the exact problem the Play Console personal account already has (DW). Converting
       before coins/IAP avoids having it on both stores at once. Confirm with the accountant.
  - **CONVERT BEFORE ENABLING COINS/IAP (CO Phase 9), not after.** Apple's Individual →
    Organization path was NOT verified in this session — it is believed to be a Developer
    Support request plus a D-U-N-S number rather than a self-service button, but check it
    with Apple rather than planning around that. The D-U-N-S for ASTROWANIINDIA is still
    worth requesting (free, ~5 working days) since the Play personal → organization
    conversion needs it too.
  - Note: the Privacy Policy still says "astrowani.com is not a registered firm" while also
    calling it "the firm Astrowaniindia". Both are wrong — it must name ASTROWANIINDIA as
    the registered entity. Unchanged by this; it is about the firm, not about who holds the
    Apple account.
- [x] Apple Account: two-factor authentication ON, card charged (US$99/year).
- [ ] D-U-N-S number for ASTROWANIINDIA — **no longer blocks Apple**, still needed for the
  Play personal → organization conversion and for the later Apple conversion. Request at
  developer.apple.com/enroll/duns-lookup, company name exactly as registered with the MCA.
- [x] Team ID noted: **`U49M3S8V97`** (not a secret — it ships inside every binary and is
  part of the APNs topic).

#### Phase 4: agreements (App Store Connect → Business)
- [ ] Accept the latest **Apple Developer Program License Agreement**. Nothing can be submitted until it is accepted, and Apple re-asks when it changes.
- [ ] The **Free Apps agreement** is automatic. The first build sells nothing through Apple, so the **Paid Apps agreement, bank details and tax forms (PAN/GST)** are NOT needed yet. They become required only when coins/In-App Purchase are turned on (Phase 9).

#### Phase 5: identifiers, push keys, server config
- [ ] Certificates, Identifiers & Profiles → **Identifiers**: confirm (or create) App IDs `com.astrowanicustomer` and `com.astrowaniVendor` with the **Push Notifications** capability enabled. EAS/Xcode may create these automatically on the first signed build. **(Claude** can do this via EAS with the owner signed in.)
- [x] **APNs key created 2026-10-23. Key ID `49V28JX3XB`, Team ID `U49M3S8V97`.**
  File `AuthKey_49V28JX3XB.p8` (PEM, EC P-256, 257 bytes) is at **`D:\secrets\`** on the
  owner's machine — **deliberately OUTSIDE the repo, which is PUBLIC**, alongside
  `sentry.env`. It cannot be downloaded from Apple a second time; if it is lost, revoke and
  make a new one rather than hunting for a copy.
  - Registered **Environment: Sandbox & Production** and **Key Restriction: Team Scoped (All
    Topics)** — one key therefore serves the customer app, the astrologer app AND the
    astrologer `.voip` topic. **A Topic-Specific key would have to be replaced**, because
    three topics are in play.
  - No other service (DeviceCheck, Sign in with Apple, Maps) is attached, on purpose: a
    `.p8` is a private key, so it carries only what it must. Sign in with Apple is not
    needed at all — the apps are phone + OTP only, with no third-party social login.
- [x] **Firebase APNs auth key uploaded 2026-10-23 — BOTH Apple apps, BOTH rows.**
  Project `astrowani-b1845` holds four apps (Android + Apple of each), and the Apple ones
  carry the right bundle ids. Under Project settings → Cloud Messaging → Apple app
  configuration, each Apple app has **two separate slots — "Development APNs auth key" and
  "Production APNs auth key"** — and the SAME key (`49V28JX3XB` / `U49M3S8V97`) is uploaded
  to both, for both apps. **Filling only one is a real trap**: Development serves sideloaded
  and dev builds, Production serves TestFlight and the App Store, so a half-filled app pushes
  fine on the test phone and goes silent in TestFlight (or the reverse) with no error
  anywhere. This is the Firebase-side twin of the `APNS_PRODUCTION` flag below.
  - **APNs Certificates** (the section underneath) is the older mechanism and is deliberately
    left empty — auth keys supersede it.
  - **Web Push certificates** is deliberately left empty too: no browser push here. Do not
    "Generate key pair".
- [x] **VoIP push env SHIPPED 2026-10-23** (rings the astrologer's phone when the app is
  killed - FCM cannot do this, which is why it is separate from the Firebase upload above).
  All five GitHub secrets were set with `gh secret set` (the private key piped straight from
  `D:\secrets\APNS_PRIVATE_KEY_oneline.txt`, never through a clipboard), then the **Set backend env keys** workflow
  was run: run `39899385862`, success, log confirms all five written and `restarted`. The
  backend answered 200 on `/api/astrologers` afterwards.
  - [x] `APNS_KEY_ID=49V28JX3XB`
  - [x] `APNS_TEAM_ID=U49M3S8V97`
  - [x] `APNS_PRIVATE_KEY` - one line, newlines escaped. **The workflow hard-FAILS on a
        secret containing a real newline**, deliberately: a raw multi-line `.p8` would write
        a truncated value into the `.env` and the backend would start with a key that is
        silently WRONG rather than absent. `D:\secrets\APNS_PRIVATE_KEY_oneline.txt` is the pre-escaped copy.
  - [x] `APNS_VOIP_TOPIC=com.astrowaniVendor.voip` (**the `.voip` suffix is required**;
        without it APNs answers `TopicDisallowed`, which reads like a credential problem)
  - [ ] **`APNS_PRODUCTION` is `false` and MUST become `true` the day TestFlight/App Store
        builds are in use** - one more run of the same workflow, no code change. It is the
        #1 cause of VoIP push silently doing nothing: a sandbox token sent to the production
        host (or the reverse) fails `BadDeviceToken`.
  - **NOT verified at runtime.** `voipPush.js` logs `[voipPush] APNs VoIP enabled` at boot,
    but that goes to the root-owned pm2 log and the `deploy` SSH user has no `sudo`, so it
    could not be read from here. `getVoipDebugInfo()` is exported but NOT routed; the only
    observable signal is `voipConfigured` on the `POST /api/vendor/voip-token` response,
    which needs a real vendor JWT. What IS confirmed is that the five values are in the
    `.env` and the process restarted with them. **The real proof is a killed-app iPhone
    actually ringing** (CO Phase 7).
  - Details: `astrowani_vendors-main/ios/README-iOS-SETUP.md`.

#### Phase 6: App Store Connect records (both apps)
- [x] **DONE 2026-10-27, both apps.** appstoreconnect.apple.com → **My Apps → + → New App**, for each app: platform iOS; name (must be unique on the App Store, e.g. "Astrowani" / "Astrowani Astrologer", with a fallback ready); primary language English; bundle ID; SKU (e.g. `astrowani-customer-ios`, `astrowani-astrologer-ios`).
- [x] **DONE 2026-10-27.** **Category:** primary **Lifestyle** for both (see CN positioning).
- [x] **DONE 2026-10-27, both at 18+ via Override to Higher Age Rating.** **Age rating questionnaire → 18+.** The Terms and Child Safety pages say 18+. Answer honestly: users can chat and interact (yes); user-generated content (yes, live comments); web access limited to our own shop.
- [x] **DONE 2026-10-27.** **Privacy Policy URL:** `https://astrowani.com/privacy-policy/`. **Support URL:** e.g. `https://astrowani.com/` or a contact page. **Copyright:** "2026 <legal name>".
- [x] **ENTERED 2026-10-27, deliberately NOT PUBLISHED.** **App Privacy (nutrition labels)** must match the Privacy Policy and the app:
  - **Contact info:** name, email, phone.
  - **User content:** photos (profile, palm), other user content (chat messages, reviews, live comments, birth details), customer support.
  - **Location:** precise, only when "use my current location" is used for an address.
  - **Purchases:** purchase history.
  - **Identifiers:** user ID.
  - **Usage data:** product interaction (PostHog).
  - **Diagnostics:** crash data, performance (Sentry).
  - All **linked to the user**.
  - **Tracking: No.** The iOS build has no ad SDKs: Meta and Firebase Analytics are `ios: null`. If that ever changes, the App Tracking Transparency prompt and a "Yes" are required.
  - Payment details are handled by Razorpay and not collected by us.
- [x] **DONE 2026-10-27 - free, 174 regions, China mainland removed from BOTH apps.** **Pricing:** Free. **Availability:** your choice, but **untick China for Astrowani Astrologer** (it uses CallKit, and Apple rejects CallKit apps on the China storefront).
- [ ] **STILL OPEN - the one blocker left for submission.** **Screenshots:** the CUSTOMER app is DONE (4 uploaded 2026-10-27); the ASTROLOGER app has none. **The required size is 1206×2622 or 1179×2556 (iPhone 6.1"/6.3"), NOT the 1320×2868 this line used to claim** - App Store Connect rejected that outright with "File dimensions are invalid" and names the accepted set itself. Om's iPhone 14 Pro captures at 1179×2556 natively, so screenshots can come straight off the phone with no resizing. No iPad screenshots — the apps are iPhone-only by explicit build setting (see Phase 3 above). Show live consultations, experts, chat and the shop. Do **not** show reports, horoscopes, gifts, free services or the free chat (hidden on iOS, and they don't fit the lifestyle positioning).
- [x] **DONE 2026-10-27.** **Description, subtitle, keywords:** lifestyle wording (CN). Don't mention Android, Google Play, or prices that differ by platform.
- [x] **DONE 2026-10-27.** **App Review Information:** contact name/phone/email, **sign-in required: Yes**, demo account **9999999999 / 123456**, and the Notes text from CN (a different note for each app).
- [x] **DONE 2026-10-27, both set to manual.** **Version release:** "Manually release this version", so the owner controls launch day.
- [x] Export compliance: `ITSAppUsesNonExemptEncryption=false` is already in both Info.plists, so there are no encryption questions per build.

#### Phase 7: signed builds + TestFlight
- [x] **ASTROLOGER DONE 2026-10-27; the customer app still needs a rebuild at 24.1.** **(Claude)** With the Team ID: set up signing (EAS `credentialsSource: remote` is already in both `eas.json`), build `production` for both apps, and submit to App Store Connect (`eas submit` or Transporter).
  - `CURRENT_PROJECT_VERSION` is 1 in both projects and must go up on every upload.
  - Check that iOS OTA targets the same `24.1` / `6.6` versions.
- [x] **DONE 2026-10-27 - internal group "Astrowani Team", automatic distribution on, 2 testers.** Wait for processing (~15–30 min), then add the owner and testers under **TestFlight → Internal Testing**.
- [ ] **Two real iPhones**, one with each app:
  - [ ] **Push:** a customer chat request reaches the astrologer iPhone.
  - [ ] **VoIP:** with the astrologer app **fully killed**, a customer call rings full-screen (CallKit), answering lands in the call, and hanging up ends it on both phones. If it doesn't ring, check `APNS_PRODUCTION=true` first.
  - [ ] Audio and video both ways, mute/speaker/camera, and a call with the astrologer app backgrounded.
  - [ ] Everything from Phase 2 again, on the signed build.
  - [ ] Astrologer app: log in with 9999999999, toggle online/offline, go live, and report/block a comment.

#### Phase 8: submit for review
- [ ] Attach the TestFlight build to the version in App Store Connect, check the review notes and demo login again, then **Submit for Review**, for each app.
- [ ] Review usually takes 24–48 h. **If rejected, paste Apple's full message to Claude** before changing anything. Most fixes are JS and can ship in a new build quickly.
- [ ] After approval: **Release** manually.

#### Phase 9: after the first approval
- [ ] **(Claude)** Once the App Store IDs exist:
  - [ ] set `APP_STORE_URL` in customer `src/config/api.js` and `CUSTOMER_APP_STORE_URL` in vendor `src/config/api.js` to `https://apps.apple.com/app/id<ID>` (adds the iPhone line to share messages);
  - [ ] fill `APP_STORE_URLS` in `astrowani-backend/src/appPromptRoutes.js`;
  - [ ] add the App Store link on astrowani.com;
  - [ ] OTA both platforms.
- [ ] **Later builds, not the first:**
  - **Coins / In-App Purchase:**
    - Paid Apps agreement + bank + tax forms.
    - Create the 5 products in App Store Connect; ids must equal `coin_packs.product_id`.
    - Apple root certificates in `astrowani-backend/certs/apple/`.
    - `APPLE_IAP_APP_APPLE_ID` in the VPS `.env`.
    - App Store Server Notifications V2 URL `https://backend.astrowani.com/api/apple/notifications` (Production + Sandbox).
    - Set `DIGITAL_PURCHASES_ENABLED` to `true` (see subsystem BA).
  - **Free AI chat on iOS:** first add a clear "AI assistant" label and a consent screen before any birth details go to Gemini, then set `FREE_BOT_CHAT_ENABLED` to `true`.
  - **Review prompt on iOS:** only via Apple's own `SKStoreReviewController`, never the custom popup.
  - **iPad support:** only after the iPad touch bug is solved.

### CP. OWNER CHECKLIST: Play Store uploads

#### Customer app: build 41
Artifact: `D:\Astrowani-Releases\astrowani-customer-24.1-41.aab` (versionCode 41, versionName 24.1). Contains the **Meta SDK** → `AD_ID` permission.
- [x] **(Claude)** Commit the other session's files (`build.gradle` versionCode 41, `strings.xml` Meta ids, `react-native.config.js`), so git matches build 41. Done 2026-09-16 in `a4687e5`.
- [ ] **Play Console → App content → Advertising ID:** change to **"Yes"**, with purposes **Analytics** and **Advertising or marketing**. **The release is rejected without this**, because build 41 declares `AD_ID`. Builds 37–40 did not, which is why the earlier answer was "No".
- [ ] **App content → Data safety:** update and resubmit.
  - [ ] Device or other IDs: **collected and shared** (Meta) for advertising/analytics.
  - [ ] App activity / app interactions: collected (PostHog, Meta).
  - [ ] Keep: personal info (name, email, phone), photos, messages, location (approximate/precise, optional), financial info (purchase history), crash logs.
  - [ ] Data encrypted in transit: Yes.
  - [ ] **Users can request deletion: Yes**, with the URL `https://astrowani.com/delete-account/`. **Publish that page first** (CO Phase 1).
  - [ ] If the free AI chat stays on for Android: name, gender and birth details are shared with Google (Gemini). Declare it.
- [ ] **App content → Child safety standards:** URL `https://astrowani.com/child-safety/` + contact email `support@astrowani.com` (after applying the Child Safety fixes).
- [ ] **App content → Target audience:** 18+ (matches Terms). **Content rating** questionnaire: users interact/communicate; shares location (optional); digital purchases.
- [ ] Meta developer app: confirm Android platform settings are complete (package `com.astrowanicustomer`, class `com.astrowanicustomer.MainActivity`, key hash from Play Console → App integrity → App signing SHA-1, which Claude can convert), app is **Live**, and events show in Events Manager → Test events after install (see CH).
- [ ] Upload: Play Console → **Test and release → Internal testing** (recommended first) → Create new release → upload the AAB → release notes.
  - Install from the internal track on a real phone: login, chat, call, recharge, live stream.
  - Then **Production** → Create release → **staged rollout** (e.g. 20%) → review → roll out.
- [ ] **Build 41 lacks today's app changes** (the live comment report/block UI; the deletion purge and comment filtering are server-side and already live). Deliver them to Android by **OTA after build 41 is live** (`node scripts/deployOta.js -p android -m '"live comment reporting"'` from each app folder; see the traps in CB), or build 42. **Ask the owner before any OTA.**

#### Astrologer app: build 27
Artifact: `D:\Astrowani-Releases\astrowani-vendor-6.6-27.aab` (versionCode 27, versionName 6.6, built 2026-09-13). No native changes since, so later vendor JS changes (live report/block sheet, iOS guards) go by OTA.
- [ ] If not already uploaded: Internal testing → check on a phone → Production (staged).
- [ ] **Data safety:** users can request deletion → `https://astrowani.com/delete-account/`; bank/UPI details (financial info) collected for payouts; photos; messages; crash logs; app activity.
- [ ] **App content → Child safety standards** URL + contact, same as the customer app.
- [ ] **App access** (reviewer login): phone 9999999999, OTP 123456. The astrologer account is now approved (it was stuck on pending until 2026-09-16, so earlier Play reviews could only ever see "pending approval").
- [ ] Advertising ID: **No** (the vendor app has no ad SDKs).

#### Both apps, whenever uploading
- [ ] The signing key must be the upload key: customer CN=Astrowani Customer (SHA-256 `55:01:0B:59…`), vendor CN=Astrowani (`76:FC:45:AF…`). Check with `keytool -printcert -jarfile <aab>`. See the vendor `build.gradle` signing trap in CE.
- [ ] `versionName` stays **24.1** (customer) / **6.6** (vendor), so OTA bundles keep reaching the new build. Only `versionCode` goes up.
- [ ] Sentry source maps are not uploaded (no auth token on the build machine), so crash stack traces from these builds are minified.

#### Not store steps, but still open and related
- [ ] **Rotate the Razorpay live key** (still in git history): `MD files/razorpay-key-rotation-runbook.md`.
- [ ] Set `RAZORPAY_WEBHOOK_SECRET` + add the webhook in the Razorpay dashboard (BT item 7).
- [x] Apply `hardening_13`, then `11` + `12` — **DONE 2026-09-23**, plus `hardening_17` (BZ, CU).
- [x] **Supabase Pro** for database backups (CA) — **DONE 2026-10-19**, forced by the egress outage (EC), not chosen.
- [ ] Moderation: check admin → **Moderation (Reports)** at least daily once live. Both stores expect reported content to be handled promptly (aim for within 24 h).

### CQ. Google Ads live + customer build 42 (2026-09-17)

- **Google Ads account 819-134-9882** ("Astrowani", astrowaniindia@gmail.com) created. Payments profile is
  **Organization "ASTROWANIINDIA"**, tax info **Accepted** (GSTIN, Rajasthan), Postpay, no backup card yet.
  **Advertiser verification is due 2026-11-10 or the account is paused — and it must be done as
  ASTROWANIINDIA, never the parent Nexetern. See DW at the end of this file.**
- **Promotion 4DNF3-V3XPT-RMGW**: spend ₹20,000 (ex-GST) **by 2026-11-16** → ₹40,000 credit, which must be used
  within 60 days of being granted (~₹670/day). When the credit appears, raise the budget.
- **Campaign App-1**: App → App installs, Android `com.astrowanicustomer`, India, English + Hindi, All users,
  Maximize conversions, no target CPI, ₹400/day. Went Eligible (Learning) the same day.
- **Linked** to Analytics property `astrowani-b1845` (Personalized Advertising ON). Key events
  (`sign_up`, `purchase`, `consultation_connected`) still to be marked and imported **after build 42 has data**
  (CH steps 9–10). Then consider an in-app-action campaign.
- **Build 42** (`4274696`): `@react-native-firebase/analytics` Android exclusion removed (iOS still null), versionCode 42,
  versionName 24.1. Verified: signed CN=Astrowani Customer (SHA-256 55:01:0B:59…), merged manifest has AD_ID,
  FacebookActivity and `google_analytics_*` meta-data, no BILLING; invertase analytics, AppEventsLogger, RNShare and
  hotupdater in the dex; JS bundle includes the 2026-09-16 live-report UI. Built in 7m 58s after closing Notion.
  Artifact `D:\Astrowani-Releases\astrowani-customer-24.1-42.aab`. **Supersedes build 41** — upload 42, not 41.
  Play Console: Advertising ID "Yes"; Data safety must list Google as well as Meta.
- **Build 42 sent for Play review 2026-09-17** (production, replaces 39). Play blocked it at first with "an active artifact
  lacks AD_ID": the cause was OLD TEST TRACKS, not build 42 — Internal testing (build 2) and Closed testing Alpha (build 5)
  were still active. Both were **paused**; Open testing was already inactive. Any future "active artifact" manifest error:
  check every testing track, not just the release being edited.
- **Meta developer app 28499438753050213** (matches strings.xml/adTracking.js): switched **Live** 2026-09-17 (the header
  label kept saying "Development"; the Alerts inbox confirmed Live). Android platform: package `com.astrowanicustomer`,
  class `com.astrowanicustomer.MainActivity`, key hashes `JbM/6HQK1e+qnlMpzAK3AHybl9k=` (Play app-signing key) and
  `bpklq6iV+jKXLIXVzb8WDV4gOaY=` (upload key); auto-log in-app purchases OFF (no Play Billing). Privacy / terms
  (`https://astrowani.com/term_conditions/` — NOT terms-and-conditions, that 404s) / data-deletion
  (`/delete-account/`, now live) URLs set; App domains left EMPTY (adding astrowani.com demands a Website platform).
  Business verification not done (not needed for app events). Still to do: Events Manager data source, check events
  after build 42 installs, Meta ad account (INR + GSTIN), campaign.
- **Meta ad account "Astrowani Ads" 2075297189792991** (INR, inside the Astrowani business portfolio 1799253787875184),
  created 2026-09-17 — USE THIS ONE. The older personal ad account 768984796279174 could not be claimed into the portfolio
  (Meta requires a past payment first) and is unused. Add 2075297189792991 under the Meta app's Authorized ad account IDs.

---

## Feature added 2026-09-17: free-call invites by push (works while the offer is off)

### CR. Invite customers to the free 12-minute call

An admin sends a push + in-app notification; tapping it opens the same booking flow
(birth details, then time slot). **It works whether `free_call_offer.enabled` is on or off.**

- **Who can be invited:** anyone without a live (non-cancelled) free-call booking. For an
  invited customer the "brand-new customers only" rule is dropped. Once-per-customer is still
  the `free_call_bookings_customer_live_uniq` index.
- **DB:** `sql/free_call_invites.sql` — **APPLIED 2026-09-17.** One row per customer
  (unique `customer_id`, upsert refreshes `expires_at`), RLS on, service-role only.
- **Backend** (`src/freeCallRoutes.js`): `findActiveInvite()` (fails to null) is checked by
  `/api/free-call/offer` (adds `invited`), `/slots` and `/book`. Admin:
  `POST /api/admin/free-call-invites/preview`, `POST .../send`
  (`audience: all_not_booked | customers`, `validDays` 1-60, default 7), `GET .../summary`.
  Send writes invites FIRST, then `notifications` rows (`type: free_call_invite`), socket
  `new_notification`, data-only FCM, and a `notification_broadcasts` row with audience
  `free_call_invite:<audience>`. Soft-deleted customers and already-booked ones are skipped.
- **Customer app:** `utils/freeCallInvite.js` (`openFreeCallFromInvite` navigates to Home and
  queues the request if Home isn't mounted yet). Wired from `PushNotification.js` and
  `NotificationScreen.js`. Home re-fetches the offer and opens the sheet (source `invite`), or
  shows "already booked" / "offer ended". 4 new i18n keys, EN + HI.
- **Admin:** "Invite customers to a free call" card at the top of Free Call Bookings
  (`components/FreeCallInviteCard.jsx`) with a live recipient count.
- **Verified 25/25** against the live DB (bare Express harness, push stubbed, offer-off faked
  in memory, Test User 9999999999). Teardown left 0 invites / bookings / broadcasts.
  **Not tested on a device.** Installed apps need the customer OTA before a tap opens the
  booking; until then the tap only opens the app.
- **Shipped 2026-09-17:** backend + admin deployed (commit `80a9a9a`); customer OTA from R2,
  android `01a0affc-09dd…`, ios `01a0b004-83ef…`. The first iOS build attempt failed with no
  error shown and succeeded on a plain re-run of `deployOta.js -p ios`.

### CR. Excluding customers from analytics (2026-09-17)

Admin → Analytics → **"Excluded from analytics"** card (`astrowani-admin/src/components/AnalyticsExclusionsCard.jsx`):
search a customer by name/mobile, add or remove them. Stored as a JSON list of customer ids in
`app_settings.analytics_excluded_customers`, applied server-side by `astrowani-backend/src/analyticsExclusions.js`
(same in-memory + refresh-on-save pattern as `analyticsSince.js`).

- **A filter, not a delete.** Covers past data too; removing someone brings their numbers back.
- **PostHog cards:** `ENV_FILTER` in `postHogRoutes.js` adds
  `person_id NOT IN (SELECT person_id FROM person_distinct_ids WHERE distinct_id IN (...))`. Excluding by PERSON also
  drops events from before they logged in on that phone (PostHog merges them on identify). Anonymous visitors who never
  logged in can't be excluded. Any new HogQL query must include `${ENV_FILTER}` or it will count excluded customers.
- **Database cards** (`adminRoutes.js` analytics routes): rows filtered with `withoutExcluded(rows, <customer column>)`
  on `wallet_recharges.customer_id`, `chat_sessions.caller_id`, `wallet_transactions.user_id`,
  `call_requests.customer_id`, `chat_requests.caller_id`. A new analytics route must do the same.
- `parseIds` keeps only well-formed UUIDs — that is also the HogQL injection guard. The settings PATCH normalises the value.
- Does NOT stop the apps sending events, and does not affect Meta/Google Ads conversions (option 2, not built).

Verified 2026-09-17: 10/10 module checks; against real PostHog, excluding one customer removed exactly their 135 screen
views and 1 unique user; all 15 PostHog routes and all 7 database routes answer 200 with the filter in place.

---

## Subsystem added 2026-09-19: Sentry → Claude auto-fixer → one-tap merge → deploy

### CS. The pipeline (replaces the paused 8-hourly `/bug-scan` routine)

```
Sentry issue created / regressed (production, error|fatal)
  -> POST /api/sentry/webhook      (src/sentryWebhookRoutes.js: HMAC verify, drop development
                                    + warnings, 24h dedupe, cap 6/hour 20/day)
  -> GitHub issue "Sentry <SHORT-ID>: …" labelled `sentry-alert`
  -> routine "Astrowani Sentry auto-fixer (webhook)" trig_01QMpuUSurEHBU7vnpKNHhQ4
     (GitHub issues.labeled trigger, Opus 5, env_01Cfa57DfbVUBXfUxyVQWJf8)
  -> either a `sentry-fix/<short-id>` PR ("Fixes #n", RISK line, "Ships as") or findings
     as a comment on the issue, or closes it as not worth fixing
  -> OWNER merges on the GitHub mobile app (the only human step)
  -> backend: deploy-backend.yml (existing) | apps: .github/workflows/ota-on-merge.yml
```

- **The routine's label filter was silently dropped at creation**, so the routine fires on
  EVERY `issues.labeled` event in the repo; its prompt's STEP 0 exits unless the label is
  `sentry-alert` and the title starts `Sentry `. Don't use labels heavily on this repo, or
  each one costs a (short) run.
- Routine connectors: the create call attached Supabase + Claude_Code_Remote by default.
  They were removed (only Claude_Docs left, with no permitted tools). **Never give this
  routine Supabase** (production write access) or Claude_Code_Remote (lets it schedule
  self-rearming check-ins, which is how the old bug-scan spammed).
- `ota-on-merge.yml` runs ONLY for merged `sentry-fix/*` PRs, OTAs only the app whose
  `src/` changed, and **refuses** a PR touching `package.json`/`android/`/`ios/`.
  `workflow_dispatch` = dry run (checks + both bundles, no upload).
- Both apps: `Sentry.init({enabled: !__DEV__})` — emulator errors no longer reach Sentry
  (they were 20 of 27 customer issues on 2026-09-19).

### Setup state (2026-09-19)
- [x] routine created, `sentry-alert` label created, relay + workflow committed
- [x] VPS `.env`: `SENTRY_WEBHOOK_SECRET`, `SENTRY_AUTH_TOKEN` (read-only), `GITHUB_ALERT_TOKEN`
      (fine-grained, this repo, Issues read+write only; GitHub secret name `ALERT_GITHUB_TOKEN`
      because secret names can't start with GITHUB_). Written by **`set-backend-env.yml`**
      (manual): it copies an allowlist of keys from GitHub secrets into the root-owned VPS
      `.env`, backs it up and restarts. The local `deploy` SSH user CANNOT write that file.
- [x] Sentry → Settings → Custom Integrations → Internal Integration, Webhook URL
      `https://backend.astrowani.com/api/sentry/webhook`, "issue" webhook on; its Client
      Secret = `SENTRY_WEBHOOK_SECRET`
- [x] GitHub secrets `HOTUPDATER_ENV_CUSTOMER` / `HOTUPDATER_ENV_VENDOR` (= each app's
      `.env.hotupdater`), then one `workflow_dispatch` dry run per app
- [ ] Owner: GitHub mobile app with notifications on for this repo

### Two things to know before touching this pipeline

- **THE REPO IS PUBLIC** (checked 2026-09-19). Every `sentry-alert` issue, routine comment
  and PR is world-readable, so the relay writes only the error title, culprit, counts,
  release and a Sentry link (login needed); the routine prompt forbids posting breadcrumbs,
  ids, phone numbers, URLs with ids or tokens. Do not "improve" the issue body with stack
  traces or breadcrumbs. Same reason: `android/gradle.properties` in both apps is tracked
  and holds the upload-keystore passwords, so they are public (the .keystore files are not).
- **The routine's Sentry token lives in its prompt** (claude.ai routine settings, not the
  repo). The first one (`f925…`, from the 08-04 bug-scan setup) is dead since the new
  "sentry bug fix agent cloud" integration was created; if the routine starts getting 401
  from Sentry, update the prompt with the integration's current token. Local copies of all
  three keys: `D:secretssentry.env` (outside the repo).
- Verified 2026-09-19: unsigned POST -> 401 "Bad signature"; signed test for REACT-NATIVE-Y
  created issue #19 and started the routine within seconds; OTA dry run (customer) built
  both bundles on the runner (7.7 MB each).

---

## Session 2026-09-23: the `authenticated` role was wide open (Supabase advisory)

### CT. Every table granted full access to a role nobody was watching

A Supabase advisory email (`rls_disabled_in_public` + `sensitive_columns_exposed`) led to
the largest security hole this project has had. **Applied to production the same day** —
`sql/hardening_15_revoke_authenticated_role.sql` and `sql/hardening_16_lock_call_history.sql`.

**What was exposed.** All **55** tables in `public` granted the Postgres `authenticated`
role full INSERT/SELECT/UPDATE/REFERENCES on **every column**: `admins` (login rows),
`otp_codes`, `withdrawal_requests`, both wallet ledgers, `astrologers`
(`bank_account_number`, `bank_ifsc`, `upi_id`, `wallet_balance`, `today_earnings`,
`phone_number`, `voip_token`) and `customers` (`mobile`, `wallet_balance`, `coin_balance`,
`dob`).

**Nobody granted it.** It is the Supabase project template's DEFAULT PRIVILEGES:

```
pg_default_acl, schema public, objtype 'r' (tables):
  supabase_admin -> {anon=arwdDxtm, authenticated=arwdDxtm, service_role=…}
  postgres       -> {authenticated=arwdDxtm, service_role=…}
```

so every `CREATE TABLE` auto-granted it from the day the project was created.

> **THE RULE THIS PRODUCES — and it is the important part of this section.**
> `hardening_01` … `hardening_14` are a long, careful, genuinely good sequence of access
> audits. **Every single one of them reasoned only about `anon`** — the key shipped inside
> both APKs, the obvious attacker path — and not one looked at `authenticated`. A dozen
> passes over "who can reach this table" all shared the same blind spot, because they all
> started from the same mental model. **When auditing Postgres access here, enumerate
> `information_schema.role_table_grants` by grantee with no WHERE clause first, and check
> `pg_default_acl` as well** — the roles you did not think to name are exactly the ones that
> will be open, and a default privilege re-opens the hole on the next migration no matter how
> many REVOKEs precede it.

**Why it was exploitable.** The apps do not use Supabase Auth — they use our own Express JWT,
which is why `auth.uid()` is always NULL and why RLS policies are not expressible on the core
tables (subsystem U). `select count(*) from auth.users` = **0**. But GoTrue is enabled by
default on every Supabase project and is reachable with the publishable key baked into both
APKs. Anyone could have signed up through Supabase directly — no app involvement at all —
and received a valid `role: authenticated` JWT carrying full read/write on everything above.
RLS being off on the core tables meant there was no second line of defence behind the grant.

**Why the fix was safe.** Nothing legitimate uses that role: the backend runs on the
**service role** (bypasses grants and RLS), the apps and admin read through **`anon`**
(untouched — its 16 tables are exactly as they were), and `grep -r "supabase.auth."` across
both apps and the admin returns zero hits. `hardening_15` revokes tables, sequences and
functions, **and fixes the `postgres` default privileges** so new tables do not re-open it.

**`hardening_16`** closed `call_history`, found during the same pass: fully anon-readable —
`client_name`, `astrologer_name`, avatars, `charge_per_minute`, `total_charge`,
`duration_minutes`. A downloadable log of who consulted whom and for how much. It has **zero
readers** in all three codebases; its only references are the two account-deletion UPDATEs in
`src/accountRoutes.js` that scrub exactly those columns as PII, and those run on the service
role. Revoked from anon, RLS enabled.

### Verified against production 2026-09-23

`authenticated` now holds **0** privileges on tables, routines and sequences; `anon` still
has its **16** tables. Through the real REST API with the publishable key: `customers`,
`otp_codes`, `admins`, `withdrawal_requests`, `wallet_transactions`, `call_history` and
`astrologers.bank_account_number` all answer **42501**, while `astrologers`, `app_settings`
and `chat_sessions` still answer **200** (so the apps keep working), and every backend
endpoint answers 200. The Supabase `rls_disabled_in_public` ERROR went from **8 tables to 2**.

### Still open (deliberately — these need app changes first)

- **`chat_requests`** — anon can SELECT all 8 columns (`caller_id`, `caller_name`,
  `receiver_id`, …) and UPDATE `status`/`responded_at` on ANY row. Read directly by the
  vendor app in 3 places (`MissedSessionsHome.js`, `CustomDrawer.js`, `HomeScreen.js`).
- **`chat_sessions`** — anon can SELECT 13 columns. Read directly by both apps in 8+ places.

  These are the same move-to-backend-then-revoke pattern as BU/BV/BW: add an endpoint,
  migrate the app reads, OTA, wait for adoption, then revoke. Much lower severity than what
  was just closed (session metadata and names, not bank details or OTP codes), but real.
- **`supabase_admin`'s default privileges still auto-grant to `anon` AND `authenticated`**
  on new tables. Could not be altered from here (owned by a Supabase-internal superuser;
  `ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin` fails as `postgres`). Latent rather than
  live: tables created from the SQL editor / MCP / migrations are owned by `postgres`, whose
  default is now clean. **If a future table somehow comes back world-open, this is why** —
  check `pg_default_acl` before assuming a migration misfired.
- **The 31 `rls_enabled_no_policy` INFO lints are FINE, not a to-do.** RLS on with no policy
  means deny-everyone, which is the correct posture for a table only the service role should
  touch. Do not "fix" them by adding permissive policies.

### CU. The overdue write-revokes are applied — and the log check that unblocked them

`hardening_11`, `12`, `13` (written 2026-09-11, scheduled for "on or after 2026-09-18",
still unapplied on 2026-09-23) plus a new **`hardening_17`** are all **APPLIED to production
2026-09-23**. Net result, asserted globally by hardening_17's own tail:

> **`anon` and `authenticated` now hold ZERO INSERT/UPDATE/DELETE privileges anywhere in
> `public`.** Every write to this database now goes through the backend or the service role.

What was still open until then, on any row, to anyone holding the publishable key that ships
inside both APKs: `astrologers.fcm_token` (redirect an astrologer's incoming-call pushes) and
the five availability toggles (take any astrologer offline, or switch a suspended one on),
`call_requests.status` / `chat_requests.status` (cancel other customers' pending
consultations), and `notifications.is_read`.

**`hardening_17` is new and finishes `hardening_13`.** That file revoked only `status`, but
the app used to write companion columns in the *same* statement — `call_requests.responded_at`
and `session_id`, `chat_requests.responded_at`. After hardening_13 those were the last write
grants left in the database. `session_id` is the one worth naming: a table-wide UPDATE meant a
request row could be repointed at a different session.

> **THE METHOD THAT ACTUALLY UNBLOCKED THIS, and the one to reuse.** BZ's precondition was a
> device test ("toggle online/offline on a real phone, confirm a call still rings"), which is
> one phone, once, and had gone undone for five days. BZ also offers a second route — "apply
> sooner if the Supabase API logs show no direct anon writes for a day or two" — and that is
> strictly better evidence, because it covers the entire installed base. Use
> `query_logs` on `source = 'edge_logs'` and group by
> **`log_attributes['request.sb.jwt.apikey.payload.role']`**.
>
> **Do not read the raw request counts and stop there.** The trailing 24h showed 2,888 PATCHes
> to `chat_requests`, 2,876 to `call_requests` and 159 to `astrologers` — which reads as
> "thousands of live direct writes, do not touch this." Broken down by role, **every single
> one** was `service_role` with `x_client_info: supabase-js/2.108.2; runtime=node` — i.e. our
> own backend, which bypasses column grants entirely and cannot be affected by a revoke. The
> only non-service-role traffic in the whole window was 814 OTA update-check RPCs
> (`get_target_app_version_list`, `get_update_info_by_app_version`). **Zero anon writes to any
> table.** The apps had fully migrated; the raw count was measuring the thing that was never
> at risk. Corroborated in code: every remaining `.from('call_requests')` /
> `.from('chat_requests')` call in both apps is a `.select()`.
>
> That 814/day figure is also why `hardening_15` deliberately left `anon`'s EXECUTE on the
> hot-updater routines alone — revoking it would stop OTA updates reaching every installed app.

**Verified against production afterwards**, through the real REST API with the publishable
key: `astrologers.is_online`, `astrologers.fcm_token`, `call_requests.status`,
`chat_requests.status`, `notifications.is_read` and `call_requests.session_id` all answer
**401/42501** to a PATCH, while `astrologers`, `chat_sessions`, `chat_requests`,
`call_requests`, `notifications` and `app_settings` still answer **200** to a SELECT so the
apps keep working. All backend endpoints 200; the three replacement endpoints
(`/api/vendor/availability`, `/api/vendor/fcm-token`, `/api/notifications/read`) still routed.

**Still open** — unchanged from CT, and now the only remaining public exposure: anon SELECT on
`chat_requests` (8 columns incl. `caller_name`) and `chat_sessions` (13 columns). Those have
live app readers and need the move-to-backend-then-OTA-then-revoke treatment; the two
Supabase `rls_disabled_in_public` ERRORs are exactly these.

---

## Subsystem added 2026-09-23: offline QR poster attribution

### CV. One printed code per location, and what each one actually brought in

Posters going up in Haridwar and Rishikesh. Each carries its own Play Store link, so a
customer who scans it is tagged with that poster for life, and the admin can see which
walls produce paying customers rather than which produce scans.

**THE RULE THE WHOLE THING RESTS ON: every poster's `utm_source` starts with `qr_`.**
Google Ads sets its own `utm_source` and organic Play browsing sends
`utm_source=google-play&utm_medium=organic`, neither of which can begin with that
prefix — so "is this a QR customer" is a prefix test and the three channels can never
be mixed. There is no channel column and none is needed. `src/acquisition.js` owns the
rule, `qrRoutes.js` enforces it server-side on create (400), and a poster registered
without it would silently never match.

**The chain:** poster QR → Play Store link with `referrer=utm_source=qr_<place>` →
Play retains it → `InstallReferrerModule.kt` reads it → sent with the OTP verify →
`customers.acquisition_source`.

| Piece | Where |
|---|---|
| `sql/acquisition_source.sql` | `customers.acquisition_source` + `acquisition_raw` + partial index. **APPLIED 2026-09-23.** |
| `src/acquisition.js` | parsing, sanitising, the `qr_` rule, channel bucketing |
| `index.js` `mobile-otp-verify` | accepts `acquisitionSource`/`acquisitionRaw`, writes on the INSERT branch only |
| `src/qrRoutes.js` | `/api/admin/qr/sources` (+ `/:source`, PUT, DELETE) |
| customer `android/.../InstallReferrerModule.kt` + `Package.kt` | the native read |
| customer `src/utils/acquisition.js` | reads it at signup, guarded + timed out |
| admin `pages/QrCodes.jsx` | the page; generates the printable QR with `qrcode` |

**Things that are load-bearing — do not "simplify" them:**

- **Attribution is written ONLY on the branch that creates the account**, never on the
  existing-customer branch. A returning customer who reinstalls after scanning carries
  that poster's referrer, and crediting it would re-attribute someone the poster did
  not win. Acquisition is a property of the account's origin, not of a login.
- **It is a SEPARATE update, not part of `insertAccountRow`.** That helper drops its
  optional columns as one group on a missing-column error, so folding these in would
  mean an unapplied migration silently costs the terms-acceptance record too — legally
  meaningful, where this is only marketing. Best-effort: the account already exists by
  then and a failure here must never fail a signup.
- **The client is not the authority on what gets stored.** `resolveFromRequest` always
  re-derives the source from the raw referrer and re-sanitises; a hand-crafted request
  cannot write an arbitrary string into a column the admin reads back.
- **Sent on BOTH the signup and login paths.** The login screen's own notice also
  creates accounts for a new number (`termsAccepted`'s `login_notice` branch), so
  gating on `isSignup` would drop attribution for anyone who tapped Login.
- **`null` means UNKNOWN, not organic** — every pre-2026-09 customer, every iOS
  customer, every sideload. Do not write a query that folds them together.
- **The overview is the UNION of the registry and the sources seen in the data.** A
  registered poster with no signups must appear (it is how you check the link was
  printed right), and an unregistered source appearing in the data must also appear, or
  a typo'd poster reads as a dead location rather than a bad link.
- **Deleting a poster removes its label, never its attribution** — its customers keep
  `acquisition_source` and it reports on under its raw code.
- **`chat_sessions` has NO `duration_minutes` column** (CLAUDE.md claimed it did —
  wrong, measured 2026-09-23). Duration is `ended_at - started_at`, with the same
  12-hour implausible-session exclusion as `/api/admin/analytics/session-volume`.

**iOS gets nothing here and that is expected** — there is no Play Install Referrer
equivalent without a paid attribution SDK. An iPhone-heavy spot can look dead while
working. The page says so.

**What this can and cannot answer.** Scans happen in a phone's camera and installs that
never sign up leave no row, so neither is here — those are Play Console → Grow →
Acquisition, grouped by `utm_source`. This page starts at signup and covers everything
after it, which is the half Play Console cannot give you.

### ⚠️ This needs a STORE RELEASE, not an OTA
`InstallReferrerModule.kt`, its Gradle dependency and the `MainApplication` registration
are native. The JS is OTA-safe (the native module is presence-guarded, so an older build
running this bundle simply reports no attribution) — but **no attribution is captured
until a build carrying the native module is on the Play Store**, which is also the build
a poster-scanner downloads. Merged manifest gains exactly one permission,
`com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE` (normal-level,
no user prompt, no Play Console declaration); verified no BILLING permission appears.

### Verified 2026-09-23
- Parsing/sanitising **27/27** offline.
- Routes **43/43** over HTTP against the LIVE database via a bare Express harness
  (**`index.js` never booted** — it starts sessionManager's billing worker against
  production): auth refusals, the `qr_` enforcement, a zero-signup poster still listed,
  the funnel arithmetic (2 recharges from 1 customer = 1 paying customer, not 2), the
  12-hour session exclusion (20 minutes counted, a 40-day zombie session counted as a
  session but contributing 0 minutes), no leakage between two posters, `google-play`
  refused as a QR source, unregistered sources still visible, and delete/archive keeping
  attribution. Teardown asserted 0 synthetic rows and the registry restored exactly.
- **QR round trip 27/27**: the generated PNG was decoded with a real decoder (`jsqr`)
  and the decoded text equals the link byte-for-byte across four source lengths; its
  referrer then resolves back to the same poster through the real backend parser, while
  Google Ads / organic referrers never match. **This is the check that matters** — a QR
  encoding the wrong thing is a wall poster that tracks nothing for weeks.
- Admin page driven in a browser against that harness (gitignored `.env.local`, removed
  after): stats correct, the zero-signup poster listed, drill-down renders the QR and
  the right 6 customers, the create form auto-prefixes and strips illegal characters.
- `:app:compileDebugKotlin` **BUILD SUCCESSFUL** (13 tasks executed, so the new Kotlin
  genuinely compiled) — from **PowerShell**, not the Bash tool. Admin `npm run build`
  succeeds. Customer app lint clean.

**Not exercised on a device.** The native read needs a real Play-installed build; that
is the one thing only a store release can prove.

---

## Subsystem added 2026-09-25: off-platform contact flags (chat)

### CW. Detecting astrologers moving customers off the platform

Every chat message is described by `src/contactLeakDetector.js` (pure, no I/O): phone
numbers (digits, +91/0 prefixes, Devanagari digits, spelled-out English/Hindi digits,
"double nine", keycap emoji), emails, UPI ids, links, social handles (HIGH), and channel
names / "give me your number" wording (LOW). A match is written to `session_flags`
(`sql/session_flags.sql`, **APPLIED 2026-09-25**, service-role only) by
`contactLeakRoutes.recordChatFlag()`, called fire-and-forget from `POST /api/chat/message`.
**It records; it never blocks or delays a message.** (Updated same day: the server now also MASKS contact details -- see the end of this section.) Admin review: sidebar "Off-platform
Contact Flags" (`pages/SessionFlags.jsx`) with severity/status/sender filters, the
surrounding conversation, and a 30-day repeat-offender tally.

- A phone only counts when, after stripping a +91/91/0 prefix, a run is EXACTLY ten digits
  starting 6-9. Birth details ("15 08 1995 10 30") are twelve digits in a row and must not
  flag; commas and slashes end a run. Do not loosen this to windows/substrings -- a DOB
  like "26 09 1995 06 45" contains a valid-looking mobile as a sliding window.
- Flags survive account deletion (person links become NULL), like `customer_reports`.
- Verified: detector 28/28, routes 11/11 against the live DB (bare Express harness,
  `index.js` never booted), admin build OK. Not exercised from a real chat on a device.
- **NOT built: call recording.** Calls are P2P WebRTC; the server never sees media.
  Options and the consent/legal prerequisites are in the 2026-09-25 session notes.
  Also unresolved: account deletion (subsystem CN) purges `chat_messages`, which
  conflicts with keeping chats as evidence -- needs an owner retention decision.

- **Masking (2026-09-25, later):** `maskContacts()` in the detector runs in `POST /api/chat/message`
  BEFORE the insert, so phone numbers, emails, UPI ids, links and handles are saved as stars
  (one star per digit/letter, separators kept). The response carries `masked: true`. Wording-only
  matches ("whatsapp", "apna number de do") are flagged but NOT masked. The flag keeps the
  ORIGINAL text as evidence (`session_flags.excerpt`, admin only); `chat_messages`, the socket
  relay, the history endpoint and the vendor's push notification all carry the masked text.
  Only the SENDER of a masked message sees a warning popup (the receiver gets no notice --
  the owner asked for warnings to go to whoever tried, never both at once; a permanent
  banner shown to both sides was built and removed); keys `chatSession.*` (customer) / `call.*` (vendor), EN + HI.
  Messages saved before this stay unmasked. **App-side warning needs an OTA to reach installed
  apps; the masking itself is server-side and live on deploy.**
- **Proof view (2026-09-25):** admin "View proof" on a flag shows astrologer/customer, session
  times and the conversation with the flagged message highlighted, showing the text AS TYPED
  (from `session_flags.excerpt`) plus what the other side saw; "Copy proof" gives plain text.
  Chat only -- there is no call recording, so calls have no proof to show.

### CX. Call audio recording (2026-09-25) -- BUILT, DORMANT, needs a store build + R2

Audio only, no media server. Calls stay peer-to-peer WebRTC. Each phone records ITS OWN
microphone and uploads it; the server transcribes it (Gemini audio input) and runs the same
`contactLeakDetector` as chat; a hit becomes a `session_flags` row with `source='call'`.

**Capture (Android only, NATIVE -> needs a Play Store release; not OTA-able):**
- `MainApplication.onCreate` sets `WebRTCModuleOptions.getInstance().audioDeviceModule =
  RecordingAudioDeviceModule(this)`. react-native-webrtc 124 exposes this option, so NO library
  patch. The wrapper builds a FRESH `JavaAudioDeviceModule` per `getNativeAudioDeviceModulePointer()`
  because react-native-webrtc releases the module it is given and rebuilds its factory when the JS
  context is recreated (hot-update reload); one long-lived module would be reused after release.
- The module's `setSamplesReadyCallback` feeds `CallRecorder` (AAC-LC ADTS, 32 kbps, ~240 KB/min,
  bounded queue + writer thread; drops buffers rather than blocking audio; 40 MB cap).
- **MUTE RULE:** that callback sees the RAW hardware mic, before WebRTC applies the app's mute.
  Every mute toggle must call `setCallRecordingMuted(next)` (done in all four call screens) or a
  muted user is still recorded. Any NEW mute control must do the same.
- Own-mic only: on speakerphone the other person's voice can bleed into a track; the admin proof
  panel says so. Hardware AEC (default on) reduces it.
- JS: `src/utils/callRecording.js` in both apps. Start at `call_connected`, stop+upload in
  `doEndCall` (not awaited). NO in-call notice is shown (owner's decision 2026-09-25, after a notice popup was built and
  removed). Consent therefore rests on the Terms/Privacy wording alone -- keep that step.

**Server:** `src/callRecordingRoutes.js`, `src/objectStorage.js` (R2 via `aws4fetch`, private bucket,
presigned PUT for phones / GET for admin), `sql/call_recordings.sql` (APPLIED 2026-09-25).
`POST /api/call-recordings/start` answers `{enabled:false}` (HTTP 200) unless
`app_settings.call_recording_enabled = 'true'` AND storage is configured -- so shipping the apps
first is safe. Participant-checked against `chat_sessions`; identity always from the JWT. Retention:
`expires_at` default 90 days, hourly purge deletes the object.

**TO TURN ON (owner):**
1. Cloudflare R2: create bucket `astrowani-call-recordings` (private) + an API token scoped to THAT
   bucket only (separate from the OTA token). Set on the VPS: `R2_ENDPOINT`, `R2_CALL_BUCKET`,
   `R2_CALL_ACCESS_KEY_ID`, `R2_CALL_SECRET_ACCESS_KEY` (`set-backend-env.yml` allowlist).
2. Update Terms/Privacy/consent wording (calls may be recorded) -- legal, before enabling.
3. Ship customer + vendor store builds carrying the native recorder.
4. Admin -> Off-platform Contact Flags -> "Call recording" -> Switch ON.
iOS is NOT covered (different audio-device mechanism) -- iPhones simply never start a recording.
Account deletion does not yet purge call recordings/transcripts (decide with the chat-retention
question).

## Subsystem added 2026-09-25: offer abuse guard (delete + re-register exploit)

### CY. New-customer offers cannot be re-claimed by deleting the account

**The exploit (confirmed in code):** delete the account, sign up again with the same number,
and the free 12-minute call and free 5-minute chat were available again -- a re-registered
number is a fresh `customers` row, and the old account's sessions stay under the OLD id.
**Do not "fix" this by removing account deletion:** Google Play and Apple both require it.

`src/offerGuard.js` (`sql/offer_guard.sql`, **APPLIED 2026-09-25**): when an account is deleted
(customer self-delete in `accountRoutes.js`, admin delete in `adminRoutes.js`),
`snapshotCustomer()` looks at what it really used and stores it against an HMAC-SHA256 hash of
the canonical 10-digit number (`offer_claims`; last 4 digits kept for the admin). Later accounts
on that number are refused: `free_call` (booking/offer routes, fails CLOSED -- it is a real
astrologer's time), `free_chat` (stamped used at signup, in `mobile-otp-verify`, fails open),
`welcome_session` (had a real consultation -> not a new customer). Refusals land in
`offer_blocks`; admin page "Offer Abuse Guard".
- The snapshot runs BEFORE the purge (the purge deletes the bookings it reads) and never throws:
  a deletion must always succeed.
- A 'missed' or 'cancelled' free-call booking does NOT count as used.
- The hash key is `OFFER_GUARD_SECRET`, falling back to `JWT_SECRET`. **Rotating that secret
  forgets every remembered number.** Set a dedicated one if JWT_SECRET might ever rotate.
- **Adding a new offer:** add its key to `OFFERS`, add one line to `snapshotCustomer()`, call
  `claimedByOther()` where it is granted. No migration.
- Not covered: a different phone number, and accounts deleted before 2026-09-25 (nothing was
  recorded). The Privacy Policy should say a hashed number is kept to prevent offer misuse.
- Verified 14/14 against the live DB (same number in `+91`/bare formats matches; other numbers
  unaffected; snapshot idempotent; test rows removed).

## Admin/API slowness investigation 2026-09-25 (READ BEFORE CHASING "THE SERVER IS SLOW")

**Symptom:** `deploy-admin.yml`'s final "confirm live" step failed (curl exit 28 x5, 15 s each)
right after a successful file swap; manu.astrowani.com and even backend.astrowani.com felt slow
from a developer PC, with a 1.9 MB script taking ~20 s.

**Verdict: the server is healthy. The variance is between Cloudflare and the origin.** Measured
with a one-off read-only diagnostic workflow (since deleted; it SSHed in with the deploy key):
- VPS idle: load 0.00, 4.6 GB RAM free, nginx + pm2 up, disk 9%. `sudo -n` works for the deploy
  user (ufw, ip6tables, journalctl, tcpdump), so deeper checks are possible via a workflow.
- Cloudflare-**cached** files (the JS bundle, `cf-cache-status: HIT`) arrive in 40-55 ms every time
  from the runner. Anything that must go back to the **origin** through Cloudflare (index.html,
  the API, the shop) takes 0.3 s minimum (LAX edge to a far-away origin) and ~1 request in 6
  takes over 1 s, with spikes of 2.5 / 4 / 7 / 15 / 22 s and a few with no answer in 25 s.
- Connecting to the origin **directly** (bypassing Cloudflare) is a steady 0.24 s connect /
  0.74 s first byte. A tcpdump during the test showed **every SYN arriving exactly once and
  answered in ~0.1 ms, none retransmitted, none lost**. So the origin never sees the delay.
- Ruled out with evidence: CPU/RAM, ufw (443 open v4 and v6, nginx on both), the Cloudflare-only
  allow-list (matches Cloudflare's published ranges exactly, only 19 non-CF requests dropped
  all day), IPv6, path MTU (1500 works end to end), TCP retransmit rate (0.35%, normal),
  conntrack (239 / 262144), fail2ban (0 bans).
- **Two things in the "slow" reports were the developer's own connection:** GitHub's API and
  SSH to the VPS also timed out intermittently from that PC, and its requests were routed to a
  Marseille Cloudflare edge (`cf-ray` ...-MRS). The GitHub runner and the VPS itself do not
  have this problem. A fail2ban ban was suspected and disproved (0 banned).

**What was changed:** the deploy's confirm step now runs **on the VPS** and checks that the page
references the new build's bundle (stronger than "200") instead of curling from GitHub's US
network with a 15 s limit. It no longer reports a false failure when the runner's path is slow.

**Not changed, needs the owner (Cloudflare dashboard) if the slowness ever matters to users:**
1. A Cache Rule for `manu.astrowani.com` (cache the SPA shell a few minutes) so the admin never
   touches the origin. Hashed assets are already cached. Purge on deploy or keep the TTL short.
2. Argo Smart Routing (~$5/month + per-GB) or a Cloudflare Tunnel (free) makes the
   Cloudflare-to-origin leg reliable. The origin is in Malaysia; Indian visitors normally use the
   Mumbai edge, where a request from the VPS through Cloudflare measured 30-170 ms.
3. Do not spend more time on nginx / kernel tuning for this; nothing there is wrong.

### Store builds 2026-09-25: customer 47 and vendor 29 (built, NOT uploaded)
- Customer `versionCode 47` (name 24.1), vendor `versionCode 29` (name 6.6); names unchanged so OTA
  bundles keep matching. AABs: `D:\Astrowani-Releases\astrowani-customer-24.1-47.aab` and
  `astrowani-vendor-6.6-29.aab`. Signed with the correct upload keys (customer CN=Astrowani
  Customer, SHA-256 55:01:0B:59...; vendor CN=Astrowani, 76:FC:45:AF... -- checked with
  `keytool -printcert -jarfile`, the vendor debug-key trap did not trigger).
- New in these builds over customer 46 / vendor 28: the **native call recorder**
  (`CallRecorder` / `RecordingAudioDeviceModule` / `CallRecordingModule`, subsystem CX; dormant until
  the admin switch is on AND R2 is configured) and the JS since then (chat number masking + the
  sender-only "Contact details hidden" popup, offer guard is server-side). Both manifests were read
  back: `enableOnBackInvokedCallback="false"`, no BILLING permission.
- The vendor manifest declares `AD_ID` / `ACCESS_ADSERVICES_AD_ID` in its own AndroidManifest since
  at least build 27 -- so the astrologer app's Play "Advertising ID" answer must be Yes; this is not new.
- Sentry source maps are not uploaded (no auth token on the build machine).

### OTA 2026-09-25: chat number masking popup (both apps, android + ios)
Customer bundle `01a0d812-c52e-70a8-99bf-7f982ae75625`, vendor bundle deployed the same afternoon
from commit `ac525b6` (`npx hot-updater bundle disable <id>` to roll back). Installed builds pick it up
on their next launch. The JS also carries the dormant call-recording hooks, guarded by
`NativeModules.CallRecording`, so builds without the native recorder simply skip them.

### Retention decisions 2026-09-25 (owner) -- supersedes the chat purge in subsystem CN
- **Deleting an account no longer erases chat messages or call recordings.** All four
  `chat_messages` deletes (customer + astrologer self-delete in `accountRoutes.js`, the two admin
  delete routes) were removed; the profile/personal data purge is unchanged. Verified against the
  live DB: after a self-delete the account is gone and both chat messages remain.
- **Call recordings are kept 90 days**, then the hourly purge clears the audio AND the transcript
  (`callRecordingRoutes.purgeExpired`); the flagged sentence in `session_flags.excerpt` stays.
- **Nothing ever purges `chat_messages`** -- there is no retention period for them. If one is
  chosen, add a scheduled delete.
- In-app delete confirmations (customer + vendor, EN + HI) now say chats/recordings are kept; that
  text ships by OTA. The website pages must be updated by the owner: see
  `MD files/Astrowani-Website-Text-Changes.docx` (exact find/replace text for the delete-account page, Privacy Policy and Terms, written against the live pages on 2026-09-25).

---

## Session 2026-09-30: the 50/50 consultation split, audited — and an unmerged branch

### DB. Consultation revenue is split 50/50 — read this before touching billing

Every billed minute of chat/audio/video now pays the astrologer **half** of what the
customer is charged; the platform keeps the rest in `admin_wallet`. The customer is quoted
and debited the FULL per-minute rate as before — the split is invisible to them.

**Where it lives: `sql/process_session_billing.sql`, and that file IS the source of truth
again.** It had drifted: the split was applied straight to the live database while the
committed file still said 100%-to-the-astrologer, so re-running the file — which its own
header instructs you to do — would have silently reverted the platform's entire
consultation revenue. Synced 2026-09-30; keep it that way.

**Two details in the function are load-bearing:**
- `astro = ROUND(charge*0.5, 2)` and `admin = charge - astro`. The platform takes the
  REMAINDER, so the halves always sum to exactly what the customer paid. Rounding both
  independently would leak or mint a paisa on an odd charge.
- The `admin_wallet` UPDATE is keyed `WHERE id =` after `SELECT ... FOR UPDATE`. A
  WHERE-less UPDATE is rejected by this database even inside SECURITY DEFINER — that is
  what kept `adjust_admin_wallet` silently failing for months (hardening_07). The row is
  picked the same way `adjust_admin_wallet` picks it (`ORDER BY updated_at LIMIT 1`) so
  both money paths credit the same wallet.

**The bug that was fixed, and the rule from it** (`hardening_21_…`, applied):
the platform leg originally `RAISE`d when `admin_wallet` held no row. The function is ONE
transaction, so that rolled back the customer debit, the astrologer credit, the ledger rows
**and the `next_billing_at` advance** — and `sessionManager.processBilling` only logs a
failed RPC, so the session just came due again 30s later, forever. One missing row meant
**every consultation on the platform ran FREE, silently**. It now sits in its own
`BEGIN/EXCEPTION` sub-block: a failure is a WARNING and billing continues. Losing one
minute's ledger entry is recoverable (the customer's `wallet_transactions` debit is the
authoritative record); refusing to bill is not. **Do not turn that WARNING back into an
EXCEPTION** — and note this is the same log-only posture `astroRoutes.js`,
`orderRoutes.js`, `freeServicesRoutes.js` and the gift path already take with
`admin_wallet`, for the same reason: by then the customer has been charged.

Because that failure is now silent by design, `scripts/dbHealthCheck.js` gained an
**'Admin wallet singleton'** check — CRITICAL unless `admin_wallet` holds exactly one row.
Zero means platform revenue is going unrecorded; more than one means the balance
alternates between rows and neither holds the true total.

> **It was NEVER 50/50 before.** `v_astro_share` appears in no committed version of that
> file, and the copy exported *out of production* on 2026-08-08 already credited the
> astrologer the full charge — so the dashboard function paid 100% from the day it was
> first written, and no later change converted it. The 50/50 that did exist in code was
> always the **gift** one (`GIFT_VENDOR_SHARE`).

### DC. Gifts now reach `admin_wallet` (they never did)

`platformCut` was computed and written to `gift_transactions.platform_cut`, but there was
no `adjustAdminWallet` call on the gift path — so the astrologer got their 50% and the
platform's 50% never entered the balance the admin dashboard reports. Paid reports
(`astroRoutes.js`) and the ₹1 free services have always credited it; gifts were the one
money path that did not. Added in `index.js` with `serviceKey: 'gift'`, keyed
`${giftIdempotencyKey}:admin` so it is stable across a retry of one tap, log-only.
Recorded in rupees for a COIN gift too — 1 coin == ₹1 of catalogue price and nothing is
credited when coins are bought, so there is no double count.

### DD. The astrologer's own screens showed the CUSTOMER's rate

`VendorChatSession.js`, `EnxScreenVoice.tsx` and `EnxScreenVideo.tsx` rendered
`₹{perMinuteCharge}/min • billing active` on the astrologer's screen. That is what the
customer pays, and they now earn half of it — ten minutes of "₹25/min" followed by ₹125 in
the wallet is a support ticket every time. Now `t('call.customerRate')` → **"Customer:
₹25/min"** (EN + HI). **Deliberately does not do the maths in the app**: the share lives
server-side and hardcoding 0.5 in the client would drift the day it changes.

### DE. The Platform Wallet screen is LIVE (this section used to say it was unmerged)

**Admin → Executive Center → Platform Wallet is in production.** Verified 2026-10-12:
`astrowani-admin/src/pages/AdminWallet.jsx` plus its `App.jsx` route (`/admin-wallet`) and
`Layout.jsx` sidebar entry are on `main`, and production answers **401** (not 404) on
`GET /api/admin/wallet` to an unauthenticated request, so the route is mounted.

- `GET /api/admin/wallet` in `adminRoutes.js` serves balance, ledger and revenue-by-source,
  and does the per-minute **row folding** that turns 8 × ₹25 ticks into one
  "Call with X (platform share) +₹200" entry. `DELETE /api/admin/wallet/:id` was added later
  (`31f4f91`) for deleting a ledger line.
- The work **re-landed directly on `main`** in `0cc6afc` rather than being merged, so
  `origin/claude/billing-astrologer-split-issue-wb5k72` is **not an ancestor of HEAD** and
  `git branch --merged` still lists it as unmerged. That branch is redundant — **do not merge
  it**; everything in it is on `main` already, and merging would re-raise the `index.js` gift
  conflict for nothing. It can be deleted.
- `sql/hardening_19_billing_50_50_split.sql` and `sql/hardening_20_admin_wallet_session_id.sql`
  **no longer exist in the repo** — they were superseded by `process_session_billing.sql`
  (the source of truth, see DB) and `hardening_21`/`22`. The old warning about re-running 19/20
  and reinstating the free-consultation outage is therefore moot, but the rule behind it still
  stands: **`process_session_billing.sql` + `hardening_21` are the authority, and nothing may
  turn the platform leg's WARNING back into an EXCEPTION.**

**The split is confirmed running on real consultations** (it never had, as of 2026-09-30).
Measured 2026-10-12 against production: 123 sessions in 24 h, **59**
`admin_wallet_transactions` rows with `service_key = 'session_billing'`, `admin_wallet`
holding exactly 1 row at ₹2462.50, and zero active sessions with an overdue `next_billing_at`.

### Verified 2026-09-30
Against the LIVE database, each case run for real inside a transaction that was then
aborted so nothing persisted (synthetic session on the store-reviewer accounts):
- **`admin_wallet` deleted entirely, charge ₹21** → RPC returned **true**, customer
  500→479, astrologer +10.50, `today_earnings` +10.50, customer ledger 21, vendor ledger
  10.50, admin ledger rows 0, `next_billing_at` advanced. The outage is gone.
- **Normal, charge ₹25** → customer −25, astrologer +12.50, `admin_wallet` +12.50, admin
  ledger 12.50, halves sum exactly to the charge, and an immediate second call for the same
  minute returned **false** (no double-bill).
- **Gift leg** → `adjust_admin_wallet` 189→199.50, a replay under the same key credited
  **nothing**, exactly one ledger row.
- Deployed function re-read afterwards: best-effort guard present, split present,
  `session_id` still written (nothing of hardening_20 was clobbered).
- `node --check` clean on `index.js` and `dbHealthCheck.js`; the new health check runs and
  reports `1 admin_wallet row(s)`; vendor eslint clean on all 4 changed files; vendor i18n
  **497 keys, zero one-sided**.

**Not yet exercised on a device.** A real 2-minute paid call is still the test worth doing:
check customer −₹X, astrologer +₹X/2, `admin_wallet.balance` +₹X/2, and one
`service_key='session_billing'` ledger row per minute. Note `admin_wallet_transactions`
had **zero** `session_billing` rows as of this session, so the split had never yet run on a
real consultation.

> **RESOLVED 2026-10-12 — the split has since run on real consultations.** The zero-rows
> observation above is a record of 2026-09-30 only; production now shows 59
> `service_key='session_billing'` ledger rows in a 24 h window across 123 sessions, with
> `admin_wallet` a single row and no overdue `next_billing_at`. See DE.

---

## Session 2026-09-30 (later): calls and chat were not connecting — acceptance delivery had no backstop

### DF. What was actually broken, measured before anything was changed

Reported: "the call is not getting connected, neither video nor audio — it just rings until
the timer is done"; "in chat the astrologer gets connected and comes to the chat room but on
the customer side only 'request sent' shows"; and later, "video was working fine, chat and
audio call were the problems".

**The backend was never the problem. Acceptance DELIVERY to the customer was.** Evidence
gathered first, in this order:

- `chat_requests` / `call_requests` rows were reaching `status='accepted'` with `responded_at`
  set, and `chat_sessions` rows were being created. `logs/errors.log` on the VPS had nothing
  but the usual SMS-failover lines.
- A live end-to-end probe against production proved BOTH transports work when everything is
  online and subscribed in time: socket `call_accepted` arrived, and the Supabase Realtime
  UPDATE arrived, for a real `/api/call/initiate` -> `/api/session/accept` cycle.
- **PostHog dated the break to within one hour.** Customer-side `chat_started` and
  `call_connected` collapse to ~zero from **2026-09-29 22:00 UTC** while `chat_initiated` and
  `call_initiated` continue at the same rate. (The customer Android OTA `01a0eefb`, commit
  `dc94f4b`, shipped at 21:03:46 UTC — the last working chat session started 21:11 UTC on the
  still-running old bundle, the first broken one at 22:23 UTC after a relaunch.)
- `$screen` events said how far the app got: in the 07:00 UTC 2026-09-30 test window,
  **`ChatSessionScreen` = 0 views against 3 `chat_initiated` and one accepted chat** — the
  customer never navigated at all. For audio, one accepted call produced one `VoiceCallScreen`
  view and **zero `call_connected`**, and its session died at 34s with `next_billing_at` still
  NULL, i.e. never activated.
- `chat_messages` agreed: accepted chats after 21:11 UTC had `from_customer = 0`. The customer
  auto-sends its birth details on connect, so zero means it was never in the room.

**THE CAUSE, and it is a design gap rather than one bad line: the customer learned the outcome
from exactly ONE push-style message, and nothing anywhere reconciled state if it was missed.**

| Path | Before |
|---|---|
| chat acceptance | ONE Supabase Realtime UPDATE. No socket path existed at all. |
| call acceptance | socket `call_accepted` **emitted only by the vendor app's HomeScreen**, plus one Realtime UPDATE |
| rejection | Realtime only — the vendor app emitted nothing |
| `join_session` | fire-and-forget. Every failure was a silent `return`. Never retried. |
| pre-connect state | no deadline of any kind (the 30s countdown only starts at `'ringing'`) |

Ways that single message was lost, all real:
1. **The astrologer accepted from the heads-up notification or the new draw-over-other-apps
   overlay.** Both run with no HomeScreen and no socket, so `accept_call` was never emitted
   and Realtime was the only signal that ever existed.
2. The Realtime channel was still SUBSCRIBING when the accept landed (accepts as fast as 4s
   were measured; the channel needs ~1s and the socket's verified `join_room` does a DB
   round trip first).
3. The customer's phone was locked or the app backgrounded — which is what happens while the
   tester looks at the *other* handset. That drops both sockets, and neither redelivers.

**And separately, the media path:** `webrtc_ready` -> `webrtc_offer` -> `webrtc_answer` all
travel through the session socket room. `join_session` does TWO database round trips before
joining and used to `return` silently on any failure, with no retry and no ack — so a customer
that was never in the room heard no `webrtc_ready`, never sent an offer, and sat on "Ringing..."
while the astrologer never reached ICE-connected and never emitted `signal_connection`. That
is the audio symptom exactly; video survived on timing luck, not design.

### DG. Second reported bug: hanging up inside the connecting window told nobody

"the time between accepting request and getting connected — if one side cuts, the other shows
connecting connecting connecting ... and it doesn't even tell why."

`terminateSession` does emit `session_ended` to both personal rooms AND the session room, and
its claim is correctly keyed on `ended_at IS NULL` (not `is_active`), so ending a
never-connected call is not treated as already-ended. But:

- **a socket that has not finished joining is in none of those rooms, and Socket.io never
  replays to a room you join afterwards**; and
- **the astrologer's call screen is in the session room ONLY** (HomeScreen owns the personal
  room) **and HomeScreen has no `session_ended` listener** — so a customer hanging up early
  reached the astrologer's app nowhere at all.

Found while fixing it: **`sessionManager.io` was assigned only inside `start(io)`, which is
gated on `ENABLE_SESSION_MANAGER`.** Every client notification in `terminateSession` sits
behind `if (this.io)`, so on any process without that flag a session could end with NOBODY
told. Production sets the flag so no real customer hit it, but tying "can we tell people the
call ended" to "do we run billing here" is the wrong dependency — and it is what hid this bug
during local testing. There is now `sessionManager.attachIo(io)`, called unconditionally
before the gate. **Do not fold it back into `start()`.**

### DH. What changed

**Backend (`index.js`, `src/sessionManager.js`)**
- `/api/session/accept` **emits the acceptance itself** — `call_accepted` for
  `call_requests`, `chat_accepted` for `chat_requests` — to the caller's personal room. The
  notification is now a property of the acceptance, not of which button the astrologer
  pressed. The vendor's own emit is kept; it is a harmless duplicate because every
  customer-side handler is idempotent. `/api/session/reject` does the same with
  `call_rejected` / `chat_rejected`. Both are wrapped so a failed emit can never fail an
  accepted call.
- **`join_session` now takes an optional ack callback** and answers `{ok}` plus a `retry`
  flag, and also emits `session_joined` / `session_join_failed`. `session_not_found` is
  marked retryable (the row may legitimately not be visible yet); `not_a_participant`,
  `unauthenticated` and `session_ended` are not. Old builds that pass no callback behave
  exactly as before.
- **`GET /api/requests/:kind/:id/status`** — the customer's authoritative "has the astrologer
  picked up yet?", returning `{status, sessionId}` and resolving a chat request's session id
  for the chat screen. Scoped to the caller's own row, and **refuses an astrologer token
  outright**: one phone number can be both a customer and an astrologer (the store-reviewer
  account is), and `resolveCustomerFromReq` works by phone, so a vendor token would otherwise
  be served the customer's row. Same trap and same fix as `/api/notifications/read`.
- **`GET /api/session/:id/state`** — `{ended, endedAt, active, viewer}` for the two
  participants only. This is what un-sticks a screen stuck on "Connecting...".
- `sessionManager.attachIo(io)`, above.

**Both apps — three new shared utilities, duplicated per app as every other cross-app util here is**
- `utils/sessionRoom.js` -> `joinSessionWithRetry(socket, sessionId)`: re-emits every 1.5s
  until the server acks, gives up only on a non-retryable refusal, and re-arms on reconnect.
  **Wired into all four call screens and both chat screens.** This is the audio-call fix.
- `utils/awaitRequestOutcome.js` (customer only) -> polls the status endpoint every 2s while a
  request is ringing, plus immediately on `AppState` -> active. **Wired into `useChatRequest`
  and all five call entry points** (`Call.js`, `Video.js`, `Home.js` x2, `AstrologerInfo.js`
  x2, `ExpertsList.js`). It never decides anything itself — it calls the screen's existing
  `goToCall` / cleanup, which are already guarded, so whichever path arrives first wins.
- `utils/preConnectWatchdog.js` (both apps) -> while unconnected, asks
  `/api/session/:id/state` every 3s. If the session ended, leave AT ONCE naming the other
  side ("The astrologer ended the call before it connected. You have not been charged." /
  "The customer ended the call before it connected."). If still alive past 45s, give up with
  "We could not connect this call." **Its deadline only applies once the endpoint has
  actually answered** — against a backend without the route it stays a no-op rather than
  killing slow-but-real connections, so the app half is safe to ship before the backend.
- `useChatRequest` gained a socket path (it had none) and all three paths funnel into one
  `resolveAccepted` / `resolveClosed` pair behind a `resolvedRef`. Its ring timeout now
  **re-checks the server before writing the request off as missed**, so an accept that landed
  in the last second cannot strand the astrologer.
- 3 new i18n keys per app, EN + HI (customer 1198 keys, vendor 488, zero one-sided).

**The draw-over-other-apps overlay was deliberately left completely alone** at the owner's
request. It benefits for free: its accept path goes through `/api/session/accept`, which now
notifies the customer itself.

### Verified 2026-09-30 — 29/29 over real sockets and HTTP

A harness (`verify.js`, session scratchpad, not the repo) drives a real customer and a real
astrologer through production's own login, then asserts on **what the customer-shaped client
receives** — not on the helpers (CLAUDE.md subsystem BN: a harness that only tests your own
module reports green while the call sites that ignore it stay broken).

Run first against the OLD code as a baseline: **15 failures**, including no server-side
acceptance notification, no ack from `join_session`, and no status endpoint. Then against the
fixed code: **29 passed, 0 failed**, teardown confirming 0 leftover call_requests,
chat_requests or sessions.

Covers: the astrologer accepting over HTTP ONLY (the notification/overlay case) still
reaching the customer; the session keeping its pre-generated id so both sides address the same
room; `join_session` acked, and refused with a reason for an unknown session; `webrtc_ready`
actually reaching the customer; the polling backstop reporting `accepted` + `sessionId`, and
refusing both an unauthenticated read and an astrologer token; **the hangup-during-connecting
case** — the astrologer receiving `session_ended` in the session room, both sides' state reads
agreeing it ended, a late joiner being refused `session_ended`, and a non-participant refused;
the whole chat flow including its new socket event; and rejection reaching the customer.

> **Run the local backend with `node --env-file=.env scripts/devServer.js` and on a spare
> `PORT=`.** `index.js` must never be booted directly here, and the first attempt of this
> session silently lost 15 assertions to `EADDRINUSE` against the dev server already on
> :4500 — the harness happily tested the OLD code and reported failures as if they were new.
> **Check the boot log for EADDRINUSE before trusting a local result.**

> **Harness lesson, the fourth recorded in this file: do not blind-retry a POST.**
> `/api/call/initiate` and `/api/chat/initiate` hold a per-customer in-flight mutex, so a
> retry of a request the server had already accepted came back `409 selfBusy` — which reads
> exactly like a product bug and sent me looking for one. GETs retry; POSTs get one long
> attempt.

Both apps bundle clean for Android (customer 7,963,122 bytes; vendor 6,184,270). `node --check`
clean on both backend files. Lint on every changed file is back to exactly the pre-existing
`exhaustive-deps` / unused-var errors, confirmed by linting the HEAD versions side by side.

### Deploy order and what is NOT yet done

1. **Deploy the backend FIRST.** The app half degrades safely without it (the pollers 404 and
   are ignored, the watchdog's deadline stays disarmed, the join retry just re-emits), but
   nothing is actually fixed until the routes exist.
2. **Then OTA both apps, both platforms.** `node scripts/deployOta.js` from each app folder;
   quote a multi-word message twice on Windows (see subsystem CB).
3. **Not exercised on two real devices.** The one test worth doing: accept from the
   *notification* or the *overlay* (not the in-app card) and confirm the customer connects;
   then start a call and cut it from each side during "Connecting..." and confirm the other
   side leaves with a reason instead of hanging.
4. Not changed, noticed in passing: a **vendor HomeScreen crash**
   (`TypeError: Cannot read property 'length' of undefined`, Sentry `ASTROWANI-VENDOR-6`, 3x
   at 2026-09-29 23:57-23:58 UTC, caught by the AppRoot ErrorBoundary) on a transient
   versionCode-31 dev build. It stopped before `5569d70` and `popupQueue` is declared above
   its uses at HEAD, so it appears already fixed — but if the astrologer dashboard ever shows
   the error fallback again, that crash also disables HomeScreen's socket listeners, its
   Realtime channel and the ringtone teardown.

---

## Session 2026-10-01: the two free-call offers are now separate, and audience-targeted

### DI. Audience Targeting — what it is (it was never written down here)

`astrowani-backend/src/audience.js` + admin **Audience Targeting** (`pages/Audience.jsx`).
It answers one question: **is THIS customer allowed THIS welcome offer**, based on where
they came from.

- Reads `customers.acquisition_source`, written at signup by `src/acquisition.js` (the QR
  poster / install-referrer work, subsystem CV). It never writes anything.
- Config lives in `app_settings.audience_rules`:
  `{segments: [{id, label, match: {kind, value}}], features: {<key>: {mode, segments}}}`.
  `kind` is `prefix` | `exact` | `raw_contains` | `null`. `mode` is `block` ("everyone
  except these") or `only` ("only these"); anything else means everyone.
- Default segments: QR posters (`qr_`), tracked ad links (`ad_`), Google Ads / Play
  (`google`), and **`unknown`** — no source at all, which is every iPhone customer, every
  sideload, and everyone who signed up before the referrer build.

**The three guarantees, and do not weaken them:**
1. Every feature defaults to `everyone`. The module changes nothing until an admin
   writes a rule.
2. `unknown` is only ever affected by a rule that NAMES it. A rule about "google" cannot
   silently catch the 700-odd customers with a null source.
3. It **fails OPEN** — missing key, bad JSON, unreachable DB all answer "allowed". This
   is deliberately the opposite of `freeCallRoutes.isNewCustomer()`, which fails closed.
   A wrongly-granted free call is one astrologer hour; a wrongly-WITHHELD offer is a
   customer who bounced. This layer can only ever take an offer away, so its failure
   direction is "take nothing away".

Two safeguards inside `normalizeRules` worth knowing: a `prefix` rule with an empty
value is dropped (it would match everyone), and an `only` rule with an empty segment
list degrades to `everyone` (it would block everyone).

### DJ. The booking offer and the instant offer are now separately targetable

**What was wrong:** the two free-call flows were marketed as separate offers but the code
had no idea. All three paths asked the SAME audience key — `/api/free-call/offer` (960),
the instant ring (1065) and the booking write (1659) all called
`isAllowed(customer, 'free_call')`. So a rule written for one flow silently governed both.

Now `FEATURES = ['free_call', 'free_call_instant', 'free_chat']`, and each path asks for
the flow it is actually serving (`audienceFeatureFor(offer)` on the shared `/offer`
endpoint, which keys off `offer.mode`).

> **The compatibility rule that makes this safe — `FEATURE_FALLBACKS`.** Instant had no
> key of its own until today, so any existing `free_call` rule was written with BOTH
> flows in mind. Dropping it off the instant path would have LOOSENED an admin's
> restriction without anybody asking. So instant uses its own rule when one exists and
> **falls back to `free_call`'s when it does not**. Adding the key therefore changed
> nothing on its own, and from the moment an instant rule is written it is the only one
> that applies to instant. Verified 13/13, including that exact case.

### DK. Admin: two offers, two sections, settings behind a big button

`FreeCallSettings.jsx` is no longer a page. It is a **panel** taking `flow="booking" |
"instant"`, collapsed behind a full-width button ("⚙️ Free Call Booking Offer Settings —
click here to change") that also shows LIVE/OFF at a glance.

- **`/free-call-bookings` — "Free Call Booking Offer"**: the panel plus the bookings
  list, merged onto one page. Collapsed by default, because the list is what an admin
  opens that page for.
- **`/free-call-instant` — "Free Instant Call Offer"** (new): the same panel with
  `flow="instant"`.
- `/free-call-settings` is now a redirect to `/free-call-bookings`, so old links land.

**Both panels edit the SAME `free_call_offer` blob**, because the flows are mutually
exclusive — `offer.mode` (`scheduled` | `instant` | `off`) decides which one customers
reach, and the backend reads one config. So every shared setting is deliberately shown in
BOTH panels rather than parked in a third place; only the slot/operating-hours card is
hidden from instant, which genuinely has no slots, lead time or calendar.

**There is no bookings list on the instant page on purpose:** an instant call produces the
same `free_call_bookings` row as a booked one, so it already appears in the list on the
booking page. Two lists over one table disagree the moment one is filtered.

### FOUR WAYS THE FREE CALL CAN BE LIVE WHEN YOU THINK IT IS NOT (2026-10-01 incident)

An astrologer's phone rang with a real free intro call while the feature was believed to
be off. It was not off: `free_call_offer.enabled` was `true` with `mode: 'instant'`.

1. **`enabled` is the only real kill switch.** It gates all three paths
   (`/offer`, `/book` → 403 `OFFER_CLOSED`, `/instant/ring` → 403 `OFFER_CLOSED`).
   Switch it off and both flows stop within the 60s config cache.
2. **Emptying the instant pool does NOT stop it.** With instant mode on and an empty
   pool, `loadOffer` logs a warning and **falls back to `scheduled`** — it does not turn
   anything off.
3. **Invites bypass `enabled` entirely.** A customer holding an active
   `free_call_invites` row sees the offer and can ring astrologers with the offer
   switched off — deliberate (subsystem CR), and the one route by which a phone can still
   ring after the master switch is off. Check the invite card before concluding it is
   closed.
4. **EVERY NEW SIGNUP NOW HOLDS AN INVITE** (added 2026-10-19, subsystem EF). The
   gift-box reveal promises a free call to every signed-out first launch, so
   `src/welcomePromise.js` grants each new account the same `free_call_invites` row at
   sign-up. By route 3 above, that means `free_call_offer.enabled = false` **no longer
   stops the free call reaching new customers** — only the ones who already existed.
   Their switch is `app_settings.free_call_welcome_promise` (`{"enabled": false}`), and
   it must be turned off together with the reveal screen
   (`CAMPAIGN_GIFT_REVEAL_ENABLED`), or the screen promises what the server refuses.

Also: `mode` survives the master switch. Turning `enabled` back on resumes whichever flow
was last selected — so set the flow first, then enable.

### Still to verify
The two admin sections build clean (`npm run build`) but were **not driven in a browser**
this session. The audience split is unit-tested (13/13) but was **not exercised over HTTP**
against a real customer row.

---

## Session 2026-10-01: load ceiling measured, and the WebRTC relay actually checked

### DL. The fanout was re-broadcasting every billed minute to every connected app

**The amplifier.** `process_session_billing` does
`UPDATE astrologers SET wallet_balance…, today_earnings…, total_earnings…` once per billed
minute **per active session**. `astrologerFanout` subscribes to `*` on that table. So every
one of those writes used to (1) call `onChange()`, dropping the server's astrologer-list
cache **immediately and per-change, not coalesced**, and (2) feed a `io.emit(...)` broadcast
to **every connected socket** every ≤3s, after which every client with a list screen focused
refetched `/api/astrologers`.

In production some session is essentially always billing, so **the list cache was permanently
cold and every connected user re-downloaded the list every few seconds, forever, triggered by
nothing any user did.** At ~1,000 connected users that is ~200+ req/s and ~16 Mbps of pure
noise, on a single-core Node process against a free-tier database.

**Fix:** `isNonDisplayChange(payload)` in `src/astrologerFanout.js`. An UPDATE whose only
differing columns are in `NON_DISPLAY_COLUMNS` (the three money columns, `fcm_token` /
`voip_token` / `voip_platform`, bank + UPI fields, `admin_notes`, `charges_locked_at`,
`logged_out_at`, the `terms_*` columns) is dropped — no broadcast, no cache invalidation.

- It is an **IGNORE list, not an allow list**, on purpose: a column added later is treated as
  customer-visible until someone decides otherwise. The failure direction is "broadcast
  something harmless", never "silently stop telling customers an astrologer came online".
- **Fails safe everywhere else**: INSERT/DELETE, a payload whose `old` has ≤1 key (REPLICA
  IDENTITY not FULL, so no diff is possible), or any thrown error all relay as before.
- Depends on `astrologers` being `REPLICA IDENTITY FULL` — **verified against production**,
  and the live check prints a loud warning if that ever stops being true.
- A 5-minute `[astrologerFanout] 5m: relayed N, skipped M` line exists so "the fanout went
  quiet" and "the filter is eating real changes" cannot look identical from the outside.

**Verified:** `scripts/testFanoutFilter.js` **34/34** (no DB, no network) — most cases assert a
change IS relayed, since a false positive here is the expensive, invisible one. Then
`scripts/verifyFanoutFilterLive.js` against **real production Realtime payloads**: `oldKeys=50`
(REPLICA IDENTITY FULL confirmed), the exact billing write → **SKIP**, a `badge` change →
**RELAY**. Every test value restored exactly.

### DM. The WebRTC backup, measured rather than assumed

**TURN is the automatic same-call backup** — ICE gathers direct and relay candidates in
parallel during one attempt and switches to the relay by itself if the direct path fails.
No redial, invisible to the user. Mid-call drops are additionally covered by
`utils/iceRecovery.js` (ICE restart ×2 on the same peer connection, 5-minute window, session
and billing survive).

Measured 2026-10-01 with a real STUN/TURN protocol client (Binding + long-term-credential
Allocate), not a port check:

| | Result |
|---|---|
| our coturn `76.13.243.165:3478` **UDP** | ✅ Allocate SUCCESS, relay address returned |
| our coturn `76.13.243.165:3478` **TCP** | ✅ Allocate SUCCESS |
| `openrelay.metered.ca` :443/tcp, :80/udp | ❌ **DEAD** — TCP connects, never answers STUN/TURN |
| our coturn TLS `:5349` | ❌ closed — **no TURNS/TLS relay exists** |

> **`openrelay.metered.ca` was 3 of the 7 ICE entries and the only relay besides our own.**
> Its free `openrelayproject` credentials are no longer served. The config *looked* like it
> had a backup relay; it had none. Removed from both apps — a dead entry is not a safety net,
> just ICE gathering latency.

**`GET /api/call/ice-servers`** (`src/iceServers.js`, registered in `index.js`) now serves the
list so a relay can be repaired, rotated or added for every installed app in **one backend
deploy** instead of a store release. Both apps' `utils/iceServers.js` fetch it with a 3.5s
timeout and **fall back to a bundled list on any failure** (no token, offline, 401, malformed
JSON) — this endpoint can only improve a call's chances, never block one. All six call screens
(customer Voice/Video/LiveViewer, vendor EnxScreenVoice/EnxScreenVideo/GoLive) now build their
peer connection from it.

Credential modes, in order: `TURN_STATIC_AUTH_SECRET` → coturn time-limited credentials
(`username = <expiry>:<label>`, `credential = base64(HMAC-SHA1(secret, username))`), else
`TURN_USERNAME`/`TURN_CREDENTIAL`, else the pair currently compiled into the apps — so
deploying this changes nothing until it is configured. Relay URLs come from `TURN_URLS`
(comma-separated), which is how a second provider or a `turns:` entry gets added.
**Verified 19/19** on a bare Express app (`index.js` never booted).

### DN. Load ceiling

**Measured constraints:** the backend is **one Node process on one core** (`pm2 start index.js`,
fork mode — and the shop's `/api/` proxies into the same process). Supabase is **Free tier**,
in Tokyo while the VPS is in Malaysia: `max_connections` **60 with 29 already used at idle**,
and the PostgREST pool is **9**. nginx is untuned, so `worker_connections` is the Ubuntu
default **768**, and every websocket costs **two** of those.

**Estimate — comfortable ~300–500 concurrent connected users; degradation ~500–800; hard wall
~750–1,000** (nginx `worker_connections` and the default 1024 file-descriptor limit, whichever
bites first). Concurrent *calls* is far higher — call media is peer-to-peer and never touches
the server; the limit there is TURN bandwidth for the ~20–30% that relay, and video relaying
is ~10× costlier than audio.

> **This estimate is NOT a measured ceiling.** It could not be measured from the dev machine:
> that connection drops SYN packets (TCP connect times of 0.22s / 3.25s / **24.27s** to the
> same endpoint, while time-to-first-byte after connecting stayed 0.3–1.5s). Any throughput
> number from here measures the ISP, not the backend — the same false-positive recorded in the
> 2026-09-25 slowness investigation. A load test from a GitHub Actions runner is the way to
> turn this into a real number.

`vps-deployment/scripts/apply-scaling-limits.sh` (idempotent, `sudo`) raises nginx
`worker_connections`→16384 + `worker_rlimit_nofile`, writes `/etc/security/limits.d`, and adds
a systemd drop-in with `LimitNOFILE=65535` for the pm2 unit. **A systemd service ignores
`limits.conf`, so both are needed**, and the pm2 unit must be *restarted*, not reloaded.
It deliberately does NOT enable pm2 cluster mode: that **requires a Socket.io Redis adapter
first**, or workers cannot see each other's rooms and calls/chat break.

### Still outstanding (owner)

1. **Add a second, independent TURN provider** (Cloudflare Calls TURN / Twilio / Metered paid)
   — our coturn is currently a single point of failure for relay. Set `TURN_URLS` + credentials;
   no app release needed now.
2. **Add TURNS on 443 (TLS).** Until then, a network that blocks UDP and non-standard TCP ports
   has **no working relay path at all** and the call simply cannot connect — the most common
   cause of "it sometimes doesn't connect".
3. Run `apply-scaling-limits.sh` on the VPS and restart the pm2 unit.
4. ~~**Supabase Pro**~~ — **DONE 2026-10-19** (EC). The 60-connection/nano ceiling and the
   missing backups are both lifted; the project moves off `nano` to `micro` compute.
5. Rotate the TURN credential once `TURN_STATIC_AUTH_SECRET` is set (the old static pair is in
   both shipped APKs and in git history).

---

## Session 2026-10-01 (evening): the 60-second cap that made 12 consultations free

### DO. One stale variable paused billing and killed live chats mid-sentence

Astrologer **Astro Soni** and one customer had **12 consecutive chats** between 15:49 and
17:54 IST. Every one was cut off by the backend after 2-4 minutes. **Every one billed ₹0.**
The owner paid Soni out of pocket for work the server had already written off.

**The defect, in `utils/sessionRoom.js` (BOTH apps), introduced the previous evening in
`9122d6a` and OTA'd at 21:03 UTC:**

```js
const startedAt = Date.now();                        // captured ONCE, at screen mount
...
if (Date.now() - startedAt > MAX_WAIT_MS) return;    // 60s, and a SILENT return
```

Sixty seconds after a chat/call screen mounted, `joinSessionWithRetry` was dead. Its
`onConnect` handler still fired on every reconnect, still reset `joined = false`, then called
`attempt()` — which tripped the cap and **returned without emitting anything**. The socket was
healthy and kept rejoining its personal room; only the SESSION room was never re-entered.

Server-side that is indistinguishable from the customer having left:
`bothParticipantsPresent()` logged `caller not connected — billing paused`, and ~2 min later
`scheduleSessionAbandonCheck`'s timer force-ended the consultation.

> **WHY NOBODY NOTICED FOR A WHOLE EVENING, and the lesson worth keeping: the chat kept
> working perfectly.** `ChatSessionScreen` sends over HTTP (`POST /api/chat/message`) and
> re-fetches history on every `connect`, so neither person saw a thing. The production
> transcript has the customer typing at 10:23:08, 10:23:14 and 10:23:20 UTC — a full minute
> AFTER the server had already concluded they were gone. **Socket-room membership is not a
> proxy for "the user is here" when the product also works over HTTP.** Any future presence
> guard must assume the app can be alive, visible and in active use while holding no socket.

### DP. How it was actually proven (reusable method)

Theorising from `CLAUDE.md` would have landed on the pm2-cluster/Redis-adapter theory. It was
wrong. What settled it, in order:

1. **DB first, from the repo's own `.env`** — `chat_sessions` for the 12 rows. `next_billing_at`
   sat 76-123s in the PAST at `ended_at` on every one, and several had been shifted forward by
   `resumeAfterPause` — proving presence FLAPPED rather than simply failing.
2. **`chat_messages`** — both people replying to each other within seconds throughout. This is
   what killed every "the customer's app died" theory.
3. **VPS pm2 logs** (`/root/.pm2/logs/astrowani-backend-{out,error}.log`, grep the session id).
   This gave the answer in one screen: it was the **warn** branch, not the `catch` — so
   `fetchSockets()` was fine — and the kill came from the socket abandon timer, not the
   presence grace.
4. **The decisive grep**: the customer id in the out log. `User <CUST> joined their personal
   room (verified)` appeared **five more times** after their last `joined session room` line.
   The app was online the whole time and simply never re-joined the session room.
5. `pm2 describe` → `fork_mode`, and nginx's error log had **one** unrelated line in the whole
   two-hour window. Infrastructure was never involved.

**Hostinger VPS access for this:** hPanel → VPS → Manage → Browser console. The terminal is
xterm.js, so **`get_page_text` reads it cleanly** — screenshots are not needed and `grep`
output comes back as text. The terminal tab drops out of the browser tool-group after a few
minutes; re-open it from the overview page.

### DQ. The fix

- **`sessionRoom.js` (both apps):** the fast-retry budget is now **per connection and reset in
  `onConnect`**. Past it the helper slows to 15s rather than stopping. **Never give up while
  the screen is open** — being out of the session room is not cosmetic, it is the server
  concluding this participant left, which pauses billing and ends the consultation.
- **`index.js` `scheduleSessionAbandonCheck`:** before force-ending, it now **asks the room**
  (`io.in(sessionId).fetchSockets()`) whether the participant is really missing, instead of
  trusting that `cancelPendingSessionTermination` must have run. That trust was misplaced
  twice over — a dead socket's `disconnect` can be processed AFTER its replacement has already
  joined (so the cancel runs before there is anything to cancel, and the timer is then
  unstoppable), and any client-side join bug reaches that line with both people mid-chat.
  **This does not weaken the money-leak guard**: billing stays gated continuously by
  `bothParticipantsPresent()`, so someone genuinely gone is still never charged for. If the
  re-check itself throws, the kill is SKIPPED rather than guessed at.

**Verified** by running the regression against the actual shipped code: with `HEAD`'s version
a reconnect 90s after mount emits **nothing**; with the fix it re-joins. Both apps lint clean
(0 errors). Deployed in `ca8e2f7` — backend auto-deploy green, then OTA to both apps.

**Still worth doing:** a real two-device test — start a chat, leave it running past 60 seconds,
drop and restore the phone's network, and confirm billing keeps ticking and the session is NOT
killed. The unit-level proof is solid but nothing has exercised this on a handset.

---

## Session 2026-10-03: the free intro call is 11 minutes, pays a flat ₹5, and ends silently

### DR. Three changes, and the one that is NOT in the code

Owner's decision, all three applied together:

| | Before | Now |
|---|---|---|
| Call length | 12 minutes | **11 minutes** |
| Astrologer payout | ₹5 at 3 min, ₹5 more at 9 (₹10 max) | **one mark: ₹5 at 4 min, flat** |
| After the call | up to four modals in a row | **nothing — straight Home** |

> **THE LIVE VALUES ARE IN THE DATABASE, NOT IN `DEFAULTS`.** `loadOffer()` is
> `{...DEFAULTS, ...parsed}` over `app_settings.free_call_offer`, and that blob already
> carried `durationMinutes: 12` and `payoutMilestones: [{3,5},{9,5}]` — so editing
> `freeCallRoutes.DEFAULTS` or `freeCallPayout.DEFAULT_MILESTONES` alone would have
> changed **nothing in production**. The row was updated in the same session
> (`durationMinutes: 11`, `payoutMilestones: [{"minutes":4,"amount":5}]`,
> `headerText: 'Your first 11-minute call is on us'`). The code defaults were changed too,
> so a fresh database and the live one agree — but **the database is the authority, and
> any future change to either of these numbers has to be made there as well.**
> Rollback value for the three keys is `12` / `[{3,5},{9,5}]` / `'Your first 12-minute
> call is on us'`. The offer was `enabled: false, mode: 'instant'` throughout.

**The payout is FLAT above the mark, which is the part worth not misreading.** ₹5 at 4:00,
₹5 at 10:00, ₹5 on a call that runs the full 11 — nothing accrues with length. 3:59 pays
zero. The milestone *machinery* is untouched and still cumulative, so making it tiered
again is one more row in the admin's "What the astrologer earns" card; there is simply one
row in it today. `MIN_DAKSHINA_SECONDS` (180) was deliberately **left alone**: it is not
the payout line, it is the line that decides whether an astrologer hanging up early burns
the customer's one free call (`abandonedByAstrologer`), and moving it would change who
loses their offer.

### DS. The four post-call modals are hidden — and the server-side hold with them

`FREE_CALL_CONTINUE_ENABLED`, `CALL_FEEDBACK_PROMPT_ENABLED`, `DAKSHINA_PROMPT_ENABLED`
and `FREE_CALL_RATING_PROMPT_ENABLED` in customer `src/utils/featureFlags.js`, all `false`,
both platforms (a product decision, unlike `FREE_BOT_CHAT_ENABLED` above them). Hidden,
not deleted: every component, endpoint and route stays put and each flag flips back on its
own.

Three things about how it is wired that are load-bearing:

- **The three hosts are NOT MOUNTED, rather than mounted-and-silent.**
  `FreeCallContinueHost` re-offers itself: on every app resume it asks the server whether a
  live `decision`-phase hold exists and raises the sheet if so, precisely so a customer
  whose phone died mid-call still sees it. A mounted host would therefore keep showing the
  sheet no matter what the call screen does. `RateAstrowaniPromptHost` **stays mounted** —
  only its free-call trigger is gone; the admin dashboard (`show_review_popup`) and a
  tapped review push still need a host listening.
- **Each step in `VoiceCallScreen.doEndCall` falls through to the next when switched off**,
  instead of one flag short-circuiting the chain. All four off reaches `goHome()` and then
  does nothing; any one back on reappears in its original place in the order.
- **`sessionManager.UPSELL_SHEET_ENABLED = false` must track the app flag.** The hold is
  not cosmetic — `holdAstrologerForUpsell` takes the astrologer off the market for
  `holdDecisionSeconds` (90s) and shows them busy to everyone else. Reserving them for a
  sheet that is never drawn is pure lost availability **on every single free call**.

### Verified 2026-10-03
- Payout boundaries against the real module: 0 / 59 / 180 / **239s → ₹0**, **240s → ₹5**,
  and 241 / 300 / 600 / 660s → **₹5**, never more. 12/12. **660s (11 min) is the real
  ceiling** — the screens' countdown ends it there, and if the app dies instead,
  `endOverdueFreeCalls` records the duration as exactly `start + durationMinutes`, not the
  two minutes of slack plus however long the sweep took. The suite's 3600s case is a
  PROPERTY test, not a scenario: `freeCallPayout` is pure and pays out whatever
  second-count it is handed, so that case asserts there is no per-minute term in it that
  could run away on a clock skew or a bad `endedAtMs`. Do not read it as an hour-long
  free call being possible.
- `scripts/freeCallInstantCheck.js` rewritten to the new scheme and green (**51/51**);
  `freeCallSlotCheck.js` **23/23** (needs `node --env-file=.env`; it does slot arithmetic
  only and `index.js` is never booted). Its 12-minute fixture passes its own duration in
  and is unaffected.
- Customer app bundles for Android (8,067,176 bytes); eslint on every changed app file
  reports **0 errors** (pre-existing warnings only); `astrowani-admin` `npm run build` OK;
  `node --check` clean on all changed backend files.
- Live `app_settings` row re-read after the write: `11`, `[{"minutes":4,"amount":5}]`.

**Not exercised on a device.** The test worth doing: ring a free call, hang up at ~2 min
(astrologer paid ₹0), then again past 4 min (₹5 exactly, one
`vendor_wallet_transactions` row, `admin_wallet` down ₹5), and confirm the call screen
goes straight Home both times with no sheet, no "how was your call?", no Dakshina and no
stars — and that the astrologer is immediately available again rather than busy for 90s.

### DT. A paid session DOES show the astrologer busy on the free screen (verified, not assumed)

Asked 2026-10-03 and worth not re-deriving: `src/busyStatus.js` is the single definition of
busy for **both** the paid lists and the free 11-minute instant screen, and its
`chat_sessions` query filters on `is_active = true` with **no `is_free` filter**. A paid
chat / audio / video session, a still-ringing request, and a live stream all mark the
astrologer busy on the free screen exactly as a free call does.

The stale-list race is covered separately and is the part that actually matters:
`POST /api/free-call/instant/ring` re-runs `checkAstrologerBusy` at the moment of the tap
and answers **409 `ASTROLOGER_BUSY`**, so a list rendered a minute ago cannot ring somebody
who has since accepted a paid call. The list is a hint; the ring is the authority.

**Verified against production** by inserting a synthetic `is_free = false` active session
for the reviewer astrologer and running the real module against it — `buildBusyMap` →
`{isBusy: true, reason: 'session'}`, and the ring guard refused for a third customer, for
the session's own customer, and with `isFreeCall: true`. 5/5, then the row was deleted
(0 remaining, 0 active sessions, 0 vendor ledger rows). The probe set
`per_minute_charge = 0` and `next_billing_at = now() + 1 day` **on purpose**: the live
sessionManager polls this table every 30s, so a synthetic active session with a due
billing time would have been billed for real.

### DU. "Shagun Recharge" — a new skin on the Dakshina payment, not a new payment system

Owner, 2026-10-03: replace the post-free-call thank-you sheet with a 3x3 grid of nine
fixed amounts (₹11, 21, 51, 101, 251, 501, 1100, 2100, 5100), the astrologer's avatar +
a Hinglish note underneath, and a RED circular ✕ top-right (every other sheet in the app
uses a cream one).

**Built as a new component calling the SAME backend**, deliberately: `ShagunRechargePrompt.js`
(customer app) calls the exact same `/api/dakshina/*` endpoints Dakshina always did
(`getDakshinaOptions` / `createDakshinaOrder` / `verifyDakshinaPayment`) — same server-side
pricing, same Razorpay-signature-before-credit rule, same 50/50 split
(`DAKSHINA_VENDOR_SHARE`), same `dakshina_payments` ledger table. Building a second payment
pipeline for the same "say thank you" flow would have been needless duplication; only the
amounts offered and the layout changed.

- **The live config row IS the authority**, same lesson as the free-call offer (DR above):
  `app_settings.dakshina_config` already held `amounts: [21,51,101]` from before, so it was
  updated directly (`amounts: [11,21,51,101,251,501,1100,2100,5100]`, `allowCustom: false`,
  `maxAmount: 5100`), not just the code `DEFAULTS`. Verified by calling the real
  `loadDakshinaConfig()` against production afterward — all nine amounts came back in
  order, nothing clamped.
- **The old 4-amount cap in `normaliseMilestones`-style clamping (`.slice(0, 4)`) was
  raised to 12.** Missing this would have silently dropped the 6th–9th buttons no matter
  what the admin config said — exactly the kind of clamp worth checking before assuming a
  config change takes effect.
- **`SHAGUN_RECHARGE_ENABLED = true`, `DAKSHINA_PROMPT_ENABLED` stays `false`** in customer
  `utils/featureFlags.js`. The post-call chain in `VoiceCallScreen.tsx` checks Shagun first
  and falls back to the old Dakshina sheet only if Shagun is ever switched off — so turning
  one flag off doesn't silently skip the ask entirely, it falls back a step, matching the
  fall-through pattern the rest of the chain already uses (DS above).
- **No admin page edits the Dakshina amounts** — none exists; the only way to change this
  ladder is the two places above (`DEFAULTS` in `dakshinaRoutes.js`, and the live
  `app_settings` row). Worth building a real admin page if this changes often.
- **PLACEHOLDER COPY, not final.** `shagun.title`, `shagun.subtitle` and, most
  importantly, `shagun.astrologerNote` (the text in the speech-bubble next to the
  astrologer's avatar) are stand-ins pending the owner's actual Hinglish wording — see the
  file header comment in `ShagunRechargePrompt.js` and the `'en'`/`'hi'` blocks in
  `context/LanguageContext.js`. Nothing else needs to change once the real text arrives.

**Verified:** `loadDakshinaConfig()` against the live DB returns the nine amounts in order,
`maxAmount: 5100`, `enabled: true`. Customer app bundles clean for Android with the new
component wired through Navigation and VoiceCallScreen. `eslint` 0 errors on every changed
file (warnings only, matching the pre-existing codebase style). No duplicate i18n keys.

**Not exercised on a device**, and the astrologer-note/title copy is not final. The owner
still needs to supply: (1) the popup's heading/subtitle text, and (2) what the astrologer's
speech bubble says.


---

## Session 2026-10-05: the free intro call is now an admin ALLOWLIST

### DV. Only selected astrologers get the feature — and that gates the pool, not just the card

Owner, 2026-10-05: "only the selected astrologers should get the free instant call, and the
toggle should only appear on their dashboard." Most of the machinery already existed and was
simply inverted — `free_intro_call_visibility` was a BLOCKLIST (`hiddenForAll` +
`hiddenAstrologerIds`), so every approved astrologer saw the opt-in card by default and 41 of
the 82 had already switched themselves on.

**The same `app_settings.free_intro_call_visibility` key now carries two different controls,
and the difference is the thing to not forget:**

| | What it gates |
|---|---|
| `mode: 'selected'` + `allowedAstrologerIds` (NEW) | **Membership.** The only astrologers who see the switch AND the only ones who can be in `effectiveInstantPool`. |
| `hiddenForAll` / `hiddenAstrologerIds` (unchanged) | **The card only.** Someone already opted in keeps receiving free calls, they just cannot see or change the setting. |

- **The allowlist is applied inside `loadOffer`, over the top of BOTH the self-opt-in list and
  the admin pin list (`instantPoolAstrologerIds`), and BEFORE the empty-pool fallback.** So
  de-selecting somebody removes them from the pool even though `free_intro_call_enabled` is
  still true on their row — which is what an admin taking a name off a list actually means. An
  allowlist that leaves nobody eligible therefore degrades instant mode to `scheduled` (logged)
  rather than showing customers a screen with nobody on it.
- **Selection is not opt-in.** A selected astrologer sees the switch OFF and still has to turn
  it on themselves. That is the point of the toggle; pinning somebody into the pool regardless
  is the older, separate `instantPoolAstrologerIds` (which also sets `managedByAdmin` and takes
  their switch away).
- **An empty allowlist in `selected` mode means NOBODY, deliberately** — unlike
  `src/audience.js`, where an empty `only` list degrades to everyone. Degrading here would hand
  the feature to all 82 astrologers at the moment an admin was half-way through curating the
  list. The admin card shows a red warning when the selection is empty.
- **THE TWO HALVES OF THIS KEY FAIL IN OPPOSITE DIRECTIONS, on purpose.** A failed read of the
  key still hides the card (fail closed — re-showing a switch an admin hid is the worse
  mistake) but reports `mode: 'everyone'` (fail OPEN), because the allowlist now gates pool
  membership and a transient DB blip that emptied the pool would take the whole instant offer
  down for every customer.
- **`mode` is only ever `'selected'` when it is that literal string.** An older row, a typo or
  a half-written blob reads as `everyone`, so nothing can silently restrict the feature.

**The 10-call lock stays** (`minFreeCallsBeforeOptOut: 10`, owner's choice when asked): a
selected astrologer who switches the toggle ON still cannot switch it off until they have
completed 10 free calls. Worth knowing because it is NOT "toggle on and off as they like" —
if that is ever wanted, the value is one admin field.

**Admin:** the "Astrologer's Free Introductory Calls card" panel in `FreeCallSettings.jsx`
gained a radio pair (Every astrologer / Only the astrologers I select) plus a checkbox list,
saving to the same key with the same dedicated Save button. **No app release and no OTA** —
the vendor app already renders nothing for `available: false`, so this takes effect on the next
dashboard load.

**Applied to production the same day:** `free_intro_call_enabled` reset to false for all **42**
rows that had it (41 active + 1 suspended), and the visibility key written as `mode: 'selected'`
with an empty list — a clean slate, so nobody is in the pool until the owner picks names and
those astrologers switch themselves on. The offer was `enabled: false` throughout, so no
customer was affected. Rollback list of the 42 ids: the scratchpad file
`free-intro-optin-rollback-2026-10-05.sql` from that session.

### Verified 2026-10-05 — 26/26 against the live database
A bare Express harness (**`index.js` never booted**) mounting only `freeCallRoutes`, driving
the real `GET/POST /api/vendor/free-intro-call` with locally signed vendor JWTs and calling the
real exported `loadOffer()`, writing and then restoring only the visibility key (teardown
asserted the row went back to absent).

Covers: **a positive control first** (`mode: 'everyone'` — all three test astrologers see the
card and the two opted-in ones are in the pool, so the later exclusions prove something); an
allowlist of one dropping an opted-in astrologer out of the pool and refusing their
`POST .../free-intro-call` with `503 NOT_CONFIGURED`; a selected-but-not-opted-in astrologer
seeing the card while staying out of the pool; an empty allowlist meaning nobody plus the
fallback to `scheduled`; a legacy row with no `mode` field meaning everyone; and the old hide
control still hiding the card while keeping the astrologer in the pool.

> **A local `.env` can invalidate an assertion and look like a code bug.** The first run failed
> exactly one case — "instant degrades to scheduled" — because `FREE_CALL_LOCAL_TEST=true` in
> the local `.env` arms `freeCallLocalTest`, which forces `mode = 'instant'` *after* every
> clamp and fallback by design. The fallback had fired (its warning was in the log). Re-running
> with `FREE_CALL_LOCAL_TEST=false`, which is how production runs, gave 26/26.

**Not exercised on a device.** The test worth doing: select one astrologer, confirm the card
appears on their dashboard and not on another's, switch it on, then de-select them in the admin
and confirm the card disappears and they stop being offered for free calls.

---

## Session 2026-10-12: the legal entity for every platform is ASTROWANIINDIA

### DW. One entity everywhere — ASTROWANIINDIA, never the parent

Owner confirmed 2026-10-12: **ASTROWANIINDIA is separately registered.** Nexetern is the
parent company and **must not appear on any platform record** — Google, Apple, Play, the
bank/card, the GSTIN/PAN or the website policies.

**The rule:** every platform verifies the entity that **pays**, and the payer here is
ASTROWANIINDIA — that is already the Google Ads payments profile (Organization
"ASTROWANIINDIA", GSTIN Rajasthan, CQ above). So the legal name, the registration
certificate, the D-U-N-S record, the card holder and the tax id must all read
ASTROWANIINDIA, character-for-character as registered with the MCA. **Submitting the
parent's documents against a child's payments-profile name is the standard rejection
cause**, and repeated rejections are what actually pauses an account.

**Google Ads advertiser verification — ALL TASKS SUBMITTED 2026-10-12**, four weeks inside the
2026-11-10 pause deadline. The account page shows every task under "Completed tasks" and the
disclosure preview reads *Advertiser identity verified — ASTROWANIINDIA, IN*.
- [x] Organization questions — answered 2026-10-12.
- [x] **Dun & Bradstreet info** — answered 2026-10-12. **The D-U-N-S number itself is an
      OPTIONAL field on this step**; Google matches the organization details against D&B's
      records, allows 3 resubmissions, and falls back to identity documents. So the D&B lead
      time never gated this deadline — it is only needed for Apple and the Play conversion.
- [x] EU political ads → No.
- [x] Who pays for your ads → ASTROWANIINDIA (the disclosure was already correct).
- [x] Financial products & services ads application → **dismissed, correctly.** We advertise
      astrology consultations, not financial products. The `wa.me` tag on that task means a
      destination pointed at WhatsApp; leave the task dismissed, it is not deadline-bound.
- **Do NOT click "Reset verification"** on that page — it wipes the submission and restarts
  the whole process, deadline included.
- Review is 1–10 days. If Google emails asking for documents (the D&B no-match fallback),
  have the registration certificate, GST certificate, entity PAN and the owner's photo ID
  ready.

**Play Console is a PERSONAL account in the name of Dilip Sharma** (checked 2026-10-12);
"Nexetern" is only the public **developer name**, a display field — Nexetern was never verified
with Google and is not the legal publisher of anything. So:
- [ ] Change the public developer name off "Nexetern" (Settings → Developer account →
      Developer page). Users currently see the wrong publisher, and iOS will say ASTROWANIINDIA.
- [ ] **Convert the Play account personal → organization (ASTROWANIINDIA).** Google supports
      this conversion in place — **no new account and no app transfer**, installs/reviews/
      listings/signing key all stay put. It is **one-way** (organization → personal is not
      possible). Prerequisites: the **account owner** does it, **astrowani.com verified** in
      Play Console (the "change account type" option only appears after website verification),
      an **organization payments profile** (a personal one cannot be reused) which needs the
      **D-U-N-S number** above, and the payout bank account in ASTROWANIINDIA's name.
      Do it when no release is in review or mid-rollout.
      Note: an organization account **publicly displays the verified legal name and address**
      on the store listing — ASTROWANIINDIA's registered address becomes public.
- **This is the forcing function for coins/IAP** (CO Phase 9): on a personal account, Play
  payouts and tax forms belong to **Dilip Sharma personally**, not to ASTROWANIINDIA's
  PAN/GSTIN. Convert before enabling IAP, or the revenue lands in the wrong entity. Confirm
  with the accountant.

**Knock-ons:**
- **Apple was enrolled as INDIVIDUAL on 2026-10-23, Team ID `U49M3S8V97`** — the owner chose
  Individual now and Organization later, so the App Store seller name will be the owner's
  personal legal name, NOT ASTROWANIINDIA. This is a deliberate, recorded exception to the
  one-entity-everywhere rule above, taken because Organization needed a D-U-N-S number the
  first submission did not. It must be converted before coins/IAP are enabled, or Apple
  payouts land on the individual exactly as Play's do today. See CO Phase 3.
- **The Privacy Policy's "astrowani.com is not a registered firm" is now factually wrong** and
  contradicts what Google and Apple are being told. Fix it to name ASTROWANIINDIA as the
  registered entity (already on the CO Phase 1 website checklist).

---

## Subsystem added 2026-10-12: photos in a consultation chat (both apps + the website)

### DX. Attaching an image, with crop, drawing and writing — and why none of it is rasterised on the device

A customer can photograph a horoscope, a palm or a document and send it mid-chat;
an astrologer can send a chart back with the relevant house circled. Crop, 90°
rotation, freehand drawing and text-on-the-photo are all available **before** sending.
Images only — no documents, no video — and the picker says so.

**THE DESIGN DECISION EVERYTHING ELSE FOLLOWS: the device sends the ORIGINAL photo
plus a small JSON description of the edits, and the backend replays them with sharp.**
Nothing is flattened on the phone or in the browser.

- The obvious alternative — draw it into a view and rasterise with
  `react-native-view-shot` — is **a new native dependency in both apps**, i.e. a Play
  Store *and* App Store build before a single user could attach a photo, and **no OTA
  path at all**. As built, `react-native-image-picker` is already autolinked in both
  apps and both already declare CAMERA + the iOS photo-library usage strings, so
  **this whole feature ships by OTA. Zero native changes.** (Verified: both apps bundle
  clean for Android; the vendor app has no `react-native-svg`, which is also why the
  in-app stroke preview is drawn with plain `<View>`s, not SVG.)
- It also keeps **full resolution**. A screenshot-based approach would have given an
  astrologer ~1080px of a 2000px chart to zoom into.
- The cost is that the editor is a **faithful preview, not the artefact**. Geometry
  matches exactly (everything is normalised); text metrics are close but not identical,
  because the astrologer app has no Poppins to preview with while the server renders
  with it. See `TEXT_TOP_CORRECTION` in the composer.

**THE COORDINATE RULE — every bug in this subsystem will be a coordinate bug.** Every
number in the edit spec is normalised 0..1 against the **ORIENTED** photo: after the
user's 90° taps, **before** the crop. x/widths divide by the oriented WIDTH, y/heights
by the HEIGHT, a brush width by the WIDTH, a font size by the HEIGHT. The server
composites in exactly that order — auto-orient → user rotation → **annotate** → crop →
downscale — which is what makes a stroke anchored to the PHOTO rather than to the crop
frame: re-cropping afterwards slides nothing, and a stroke running off the frame is
correctly cut. Rotating in the editor **transforms the existing crop, strokes and
captions** rather than discarding them (`rotateEditsClockwise`), and rescales brush
widths and font sizes because the sides they normalise against have just swapped.

| Piece | Where |
|---|---|
| `sql/chat_image_messages.sql` | `chat_messages.message_type / image_url / image_width / image_height`. **APPLIED 2026-10-12.** Two CHECK constraints; **no new grants** (`anon`/`authenticated` stay at zero). |
| `src/chatImageComposer.js` | the sharp pipeline + `normaliseEdits`. No I/O, so it is unit-testable. |
| `index.js` `POST /api/chat/image` | deliberately **next to `POST /api/chat/message`** — see below |
| `astrowani-backend/assets/fonts/Poppins-Bold.ttf` | bundled, 150 KB, covers Devanagari |
| customer/vendor `src/components/chatImage/*` + `src/utils/chatImage.js` | the editor, the bubble, the picker sheet — **duplicated byte-for-byte** between the two apps |
| website `aw/chat-image.js`, `aw/chat-image-geometry.js`, CSS in `aw/aw.css` | same spec, same endpoint |

**Things that are load-bearing — do not "tidy" them:**

- **The route lives in `index.js` beside the text one, on purpose.** The gate it shares
  — you must be a participant, the session must not have ended, and you must pass
  `senderMayBeServed` — *is* the security of chat, and `POST /api/chat/message` shipped
  **without** it (2026-08-08: anyone could inject a message into any session by guessing
  its id). A second writer to `chat_messages` in its own module would drift away from
  those three checks one refactor at a time. Only the pixels are factored out.
- **`sessionId` is REQUIRED here**, unlike the text endpoint which still tolerates a
  legacy caller without one. An image costs the server far more, and allowing it would
  be an upload path with no session check at all.
- **`message` is still filled in** — `📷 Photo`, or `📷 <caption>`. Far more things read
  that column than will ever know about `message_type`: the push notification body, the
  admin off-platform-contact proof view, a dispute transcript, and **every installed app
  build that predates the OTA**. All of them degrade to something sensible with no change.
- **A caption goes through the same `maskContacts`** as a typed message. A phone number
  is a phone number whether it is typed in the box or under a photo. **THE PIXELS ARE
  NOT SCANNED** — a number written on paper and photographed walks straight past the
  off-platform detector. Closing that needs OCR on every chat image; it is a separate
  decision, not an oversight.
- **Throttles are claimed BEFORE the first `await`** (one photo per 2.5s per sender, 60
  per session). Every `await` yields the loop, so two taps landing together would
  otherwise both pass the check. Same rule as every other async guard in this project.
- **The editor stays OPEN on a failed send**, with the crop and annotations intact.
  Closing it would make an astrologer re-circle the house they just circled because of
  one dropped request.
- **`textDropped`** is returned when the deployed libvips cannot rasterise text (probed
  once, cached). The photo still goes with its drawings and the sender is TOLD — rather
  than believing a caption they typed went through.
- **The express error handler now maps `entity.too.large` → 413 and a bad JSON body → 400.**
  `express.json()` rejects before any route runs, so a route's own 413 can never be
  reached; it used to answer **500**, i.e. "something went wrong, try again" for a photo
  that would never fit. This affects every base64 endpoint, not just this one.
- **`chat-images/` is its own folder in the public `app-images` bucket.** Names are
  unguessable (timestamp + 12 hex) and this matches what profile photos and voice notes
  already do — but it IS a public bucket. Moving chat photos behind signed URLs is a
  follow-up, and the separate folder is what makes it possible without touching anything
  else. Note account deletion deliberately does NOT purge them, consistent with the
  2026-09-25 decision to keep `chat_messages`.

### DY. The three copies, and the two scripts that stop them drifting

The editor exists three times — customer app, astrologer app, website — because all
three post the same spec to the same endpoint. Duplication is this repo's established
pattern; its one real cost is drift, and drift here is silent (a photo cropped on the
website coming back cropped somewhere else, with nothing erroring).

- `astrowani_customer-main/scripts/checkSharedChatImageFiles.js` — hashes the 8 shared
  app files, checks every `chatImage.*` key exists in **both** apps in **both**
  languages, and re-derives the website's geometry to confirm it still matches.
  **Verified to actually fail on an introduced one-character change** (exit 1), which is
  the only reason to trust it.
- `astrowani-website/aw/sync-chat-image-geometry.js` — regenerates the website's ESM
  copy from the apps' CommonJS one, rewriting only the export syntax and refusing if
  anything else would have to change. Run it after editing the app copy.

Note the website's `?v=N` cache-busting version was bumped to **22** for this
(`node aw/bump-version.js 22`), as every change under `aw/` requires.

### Verified 2026-10-12

- **Composer, 53/53** (`astrowani-backend/scripts/testChatImageComposer.js`). Asserts on
  PIXELS, not on "it didn't throw": a crop of a four-quadrant image keeps the green
  quadrant and loses the red one; a stroke lands where it was drawn and the rest of the
  photo stays untouched; a stroke outside the crop is cut and one inside survives;
  Devanagari text renders to real glyphs; white text still carries a dark shadow; EXIF
  does not survive. Every annotation case is paired with a positive control.
- **Editor geometry, 63/63**, run against both apps' copies. Includes four quarter turns
  returning a point exactly where it started, a 1:1 crop of a 2:1 photo being square **in
  output pixels** (not in normalised units — the easy bug), a ratio lock not drifting
  over 25 drags, a canvas→photo→canvas round trip, and **4000 random crop drags** never
  leaving the photo, inverting or producing NaN.
- **Route, 38/38 over real HTTP against the live database** (devServer on a spare port;
  `index.js` never booted, and the boot log checked for EADDRINUSE first — a port clash
  did occur and was caught). A stranger with a VALID token → 403, an ended session → 409
  `SESSION_ENDED`, a disconnected sender → 409 `NOT_CONNECTED`, an audio file dressed as
  a photo → 400, an oversized body → 413, a second send inside the gap → 429 — each
  paired with a positive control first. Teardown asserted 0 rows and 0 objects left.
  (`chat_sessions` has a `uq_one_active_session_per_vendor` unique index, so a test
  needing two sessions must retire the first — worth knowing before writing another.)
- **Website editor, 34/34 in a real browser** (`aw/chat-image-selftest.html`, dev-only
  and excluded from the deploy), driving real pointer gestures through the real
  `aw/chat-image.js` and asserting on the spec it posts. Then the spec it produced was
  replayed through the **real backend composer**, which rendered exactly the quadrant the
  browser had selected, at the size the crop implies — the join between the two halves.
- Both apps bundle for Android (customer 8,194,983 B; vendor 6,336,878 B). Lint: vendor
  0 errors, customer 1 — the same pre-existing one `HEAD` has, checked side by side.

**Two real defects were found by this verification and fixed, both of which would have
shipped silently:**
1. **sharp applies a pipeline in a FIXED internal order** (rotate, extract, resize,
   composite) regardless of call order, so `.composite().extract()` cropped *first* and
   then failed to lay a full-size overlay over the smaller crop. Annotating and cropping
   are now separate passes.
2. **`requestAnimationFrame` is not a safe trigger for a first paint.** The website
   editor's initial render hung off one, and in a throttled or hidden document rAF simply
   never fires — a blank editor with no error anywhere. It now paints immediately and
   uses a `ResizeObserver` for the settle.

**Not exercised on a device, and that is the test worth doing:** send a photo both ways
in a real consultation on two handsets — check the crop and the drawing arrive as drawn,
the caption is masked if it contains a number, the bubble does not make the chat jump
while it loads, and the astrologer's push notification reads sensibly.

---

## Subsystem added 2026-10-13: the blog agent — three SEO articles a day, unattended

### DZ. What it is, and the two things it must never do

`astrowani-backend/src/blogAgent/` plus `scripts/runBlogAgent.js`. Three systemd timers a day
(03:30 / 09:30 / 17:30 IST) each write ONE article — English and Hindi, with a photograph —
into the `blogs` table, which is what the **new** website's blog section (`astrowani-website`,
served today at `shop.astrowani.com/test-site`) and the customer app's `BlogList`/`BlogScreen`
both read. The owner's brief: 3 posts/day forever, on different topics, Astrowani named several
times in each, free APIs only.

**Everything is free, and that is a constraint not a happy accident.** Gemini writes the article
through the same six-key chain `src/freeChatAi.js` already runs (plus a seventh, `rajiv`, added
2026-10-13); photographs come from Pexels → Pixabay → Unsplash; with no image key at all it
draws a branded card locally with `sharp`. No new npm dependency was added for any of it.

**Hindi is written by Gemini in the same call, NOT by `src/autoTranslate.js`.** That module uses
MyMemory, whose free allowance is ~5k characters a day; three long articles is ~24k, so it would
be exhausted before breakfast and the Hindi columns would sit empty — the exact bug autoTranslate
was built to fix. The agent therefore also deliberately writes to `blogs` with the service role
rather than through `POST /api/admin/blogs`, because that route fires `queueBlogTranslation()` and
would spend that quota re-translating text that is already finished.

> **THE TWO INVARIANTS. First: it publishes to a live website with nobody reading first, so
> everything about it fails CLOSED.** `enabled` defaults to `false`; a config row that cannot be
> read or parsed leaves it off; a missing `blog_agent_runs` table makes it refuse to publish at
> all. This is the deliberate opposite of `src/audience.js`, which fails OPEN — there, failing
> open withholds nothing from a customer; here it would publish unreviewed. **Second: it must
> never write the same article twice.** Duplicate content does not merely fail to rank, it drags
> down the pages that were already ranking, and an agent out of ideas does not stop — it starts
> rewriting last month's post under a new title.

### EA. The parts that are load-bearing — do not "simplify" these

- **The quality gate (`quality.js`) has TWO STAGES, and conflating them breaks everything.**
  The prompt forbids the model from writing any `<a>` tags (an invented URL is a 404, and the
  real links are added afterwards by code that knows them). The first version of the gate
  nonetheless checked the link count on the DRAFT, so **every article was rejected on
  `TOO_FEW_LINKS` and the agent could never have published anything at all.** `stage: 'draft'`
  checks what the model is responsible for; `stage: 'final'` runs after `generate.assemble()` has
  added the links, FAQ, CTA and JSON-LD — which change the word count, link count, brand-mention
  count and keyword density, so the numbers that passed the draft are not the published ones.
  A draft containing a link now fails `MODEL_WROTE_LINKS`, because that means the sanitiser leaked.
- **`sanitiseHtml` is a WHITELIST that strips every attribute**, not a blacklist. The model is a
  third party writing markup that lands in a web page *and* in the app's
  `react-native-render-html`. Dropping all attributes is what makes it safe without parsing: no
  `href`, `src`, `style` or `on*` can survive, so there is nothing to sanitise individually.
- **Topic dedup is on a STABLE `topic_key`, read from `blog_agent_runs`, not from `blogs`.** The
  model rewrites the title every run, so the title cannot identify a subject. The ledger records
  **failed and rejected** attempts too — counting only published posts would make the agent loop
  forever on a topic the model cannot write well, and a quiet agent and a broken one would look
  identical from outside (the same failure mode `astrologerFanout` is noted for).
- **The catalogue walks its generated topics in order, with a prime stride — never `Math.random()`.**
  A random walk over a large space revisits far sooner than intuition suggests (birthday problem)
  and every revisit wastes a run slot. 2,383 topics ≈ **2.2 years** at 3/day, verified by
  simulating 1,000 days with zero repeats. When it runs out the agent **stops and says so**.
- **The gate runs BEFORE the image is fetched.** Checking afterwards would leave an orphaned
  object in the public `app-images` bucket on every rejection, and nothing ever deletes those.
- **`BANNED_PATTERNS` is not an SEO rule.** It rejects medical, fertility, guaranteed-wealth,
  black-magic and caste claims outright, because `fc964c0` already had to reword seven Wani Shop
  items for the App Store and a blog is a worse place to make those claims, not a safer one. Each
  pattern is paired in the test suite with a legitimate sentence that must still PASS, or the
  agent silently stops writing about health, money and marriage.
- **`HINDI_NOT_HINDI` exists because a loaded model returns the English body again for
  `contentHi`**, and nothing downstream would notice — the app's Hindi toggle would just show
  English. It requires at least 25% Devanagari.
- **Each article is TWO calls, in the order English -> gate -> Hindi.** One reply cannot hold
  two articles: measured against the real API, asking for both gave ~8,000 characters split
  across them, i.e. **391-553 English words against a 700-word floor, rejected three times in a
  row.** Split, the same model gave 885 English / 1,117 Hindi and passed first time. The Hindi
  pass runs only AFTER the English gate passes — running it first meant every discarded article
  paid for a translation, and 3 attempts x 2 calls x up to 130s exceeds the systemd unit's
  TimeoutStartSec (raised to 1200s for the same reason; a healthy run is ~105s).
- **Hindi is judged by `quality.checkHindi()`, separately, and a failure DROPS THE HINDI rather
  than the article.** The Hindi columns are allowed to be empty and both apps already fall back
  to English, so rejecting 1,100 good English words over one weak translation would be the wrong
  trade. `check()` therefore judges no Hindi at all, in either stage. `checkHindi` returns
  `skipped: true` when there is no Hindi, so "never asked for" cannot be read as "came back bad".
- **Model names must be probed, never remembered.** `DEFAULT_MODELS` originally named
  `gemini-2.5-flash` / `2.0-flash` and **every call 404'd** — both retired, the API itself
  pointing at the 3.x line. Measured 2026-10-13: the full flash tier is routinely **503
  "high demand"** on free while the *lite* tier answers instantly, so the chain falls through
  flash → lite and **ends on the alias `gemini-flash-lite-latest`, which cannot 404 when a
  numbered version retires.** `GET /v1beta/models` is the authority.
- **Brand casing is normalised, brand MISSPELLINGS are rejected.** "AstroWani" is the same token
  to a search engine as "Astrowani", so `generate.normaliseBrand()` fixes the casing silently
  rather than discarding a good 1,400-word article over a capital W. "Astro Wani" and "Astrovani"
  are *different* tokens — mentions split across them are mentions thrown away — so those fail
  `BRAND_MISSPELT`.
- **`maxPerDay` (4) is a hard ceiling counted from the ledger**, and it is the guard against a
  misconfigured timer or two overlapping schedules quietly publishing twenty articles overnight.
- **The live config row wins over `config.js` DEFAULTS**, the same trap recorded at DR (free-call
  duration) and DU (Dakshina amounts). To change a live value, change `app_settings.blog_agent_config`.

### EB. What shipped alongside it, and the SEO blocker that remains

`sql/blog_agent.sql`, **APPLIED 2026-10-13**: `blogs.slug` (plus a partial unique index, so the
five pre-agent rows stay valid with NULL), and the `blog_agent_runs` ledger (RLS on, service-role
only, zero anon/authenticated grants).

It also adds `blogs.excerpt_hi` and `blogs.meta_description_hi` — and **that fixed a live bug
nobody had noticed since 2026-08-16.** `sql/blog_meta_description_hindi_schema.sql` was written
for those two columns and never applied, but `astrowani-admin`'s `Blogs.jsx` always sends them
(they are in its `EMPTY` object) and `adminRoutes.js` `crud('blogs')` has both in `allowed` — so
PostgREST refused the whole statement and **every admin blog save had been failing for two
months.** CLAUDE.md's old claim that `excerpt_hi` was "blank on every live row" was wrong: it did
not exist.

- `GET /api/blogs` now returns `slug`. `aw/blog.js` accepts **`?slug=` or `?id=`** forever, so no
  shared link can break, and sets a per-article canonical plus Open Graph/Twitter tags — the
  canonical matters because one article is reachable at both URLs and a crawler finding both
  treats them as duplicate pages, splitting whatever the article earns.
- `src/blogSitemap.js` serves `GET /api/blogs/sitemap.xml`, generated from the table. It is a
  ROUTE and not a file because the agent publishes three a day and cannot commit to the
  git-deployed website directory. A post with **no slug is excluded deliberately** — submitting
  a `?id=<uuid>` URL invites Google to index an address that changes the moment the row gets a
  slug. On a database error it still returns the static pages, because a crawler that gets an
  error page may back off for days.
- `astrowani-website/robots.txt` points at that route. **Every `Disallow` here must be absent
  from the sitemap and vice versa** — an earlier draft blocked `chat.html` and `call.html`, which
  look like app screens but are the "Chat with an Astrologer" / "Call an Astrologer" landing
  pages carrying the highest-intent keywords on the site. `testBlogAgent.js` now cross-checks the
  two files and asserts every submitted page exists as a real file.
- `aw/blog.js`'s `bestDescription()` keeps `meta_description` only when it reads as prose. The
  five pre-agent rows hold a keyword list in that column ("numerology, Palmistry, Astrology, …"),
  which `Home.js` renders as the visible line under a blog card; preferring it unconditionally
  made those five posts *worse*. ("Fewer than N commas" does not work — a good sentence has three.)

> **THE REAL SEO BLOCKER IS NOT CONTENT, AND THE AGENT CANNOT FIX IT.** `blog.html` and
> `blog-post.html` render **entirely in JavaScript**, and the new site is not on `astrowani.com`
> yet (that is still the old WordPress, with its own ThinkRank sitemap). Google does run JS, but
> on a second pass days-to-weeks behind, and only for URLs it already knows — and there is no
> server-rendered `<a href>` anywhere pointing at an individual article. The sitemap takes
> rendering out of the *discovery* path, which is why it matters disproportionately here, so
> **submit it in Search Console once the site is on its final domain.** What would actually solve
> it is server-rendered article pages (prerender at publish time, or an nginx route per post).
> That is website work, not agent work, and it is the highest-value SEO change left.

**`BLOG_SITE_BASE_URL` is the one setting that will need changing.** It defaults to
`https://shop.astrowani.com/test-site` because that is where the new site actually answers (all
13 internal link targets verified there 2026-10-13); those paths 404 on astrowani.com today.
Internal links are absolute, not relative, because the same `content_en` renders in the website,
the app and the admin. When the new site takes the domain, set it to `https://astrowani.com` and
run a one-off UPDATE over `blogs.content_en` / `content_hi` for the articles already published.

### Verified 2026-10-13
- **A real end-to-end generation was run** (owner-supplied key, 2026-10-13). Two topics, both
  accepted on the FIRST attempt after the two-call split: Mangal Dosh 885 EN / 1,117 HI words,
  Kundali Milan 868 EN / 1,057 HI (78.9% Devanagari), finishing at ~1,090 words with 9-11 brand
  mentions, 6 internal links and keyword density 0.74-1.27%. The prose is specific (houses,
  *bhanga* cancellation rules, Mars exalted in Capricorn, Tuesday remedies) and correctly frames
  readings as tendencies rather than verdicts. **The published article itself has still never
  been seen on the site** — these were `--dry-run`.
- **`scripts/testBlogAgent.js` — 210 offline checks** (no network, no DB, no keys). Every gate
  rule is paired with a positive control, because a gate that rejects everything passes a
  negative-only suite. **The suite was itself verified to FAIL on four deliberately introduced
  regressions** (gate ignoring banned claims, slug keeping Devanagari, assembly dropping JSON-LD,
  both slug guards removed) — the Devanagari one needed BOTH guards removed, which is how it was
  discovered that the `[^a-z0-9]+` catch-all already covers it.
- **`scripts/testBlogAgentLive.js` — 84 checks against the LIVE database and storage bucket**,
  model stubbed (the Gemini keys live only in the VPS `.env`). `index.js` is NEVER booted. It
  publishes a real row as a **draft**, asserts the columns, the rendered HTML (every `href` is
  ours, anchors balanced, no `<h1>`, no `style`/`class`), the parsed JSON-LD, the thumbnail
  actually fetching as a 1200x675 JPEG with EXIF stripped, the ledger row, and that
  `GET /api/blogs` does **not** serve it — with a positive control that the endpoint returned 5
  published posts, so the check is not passing on an empty list — then deletes everything and
  **asserts its own teardown**. Production confirmed unchanged after: 5 blogs, 0 slugs, 0 ledger rows.
- Two real bugs were found by that live suite and fixed, both of which would have shipped:
  **(1)** `sharp` refuses a composite larger than its base, and a long title at dpi 150 overflows
  1200x675 — and because `.composite()` is LAZY it threw at `.toBuffer()`, *outside* the
  try/catch meant to contain it, taking the whole article down. Same family as the
  fixed-pipeline-order trap at DX. **(2)** The teardown checked the public URL, which keeps
  answering 200 from Supabase's CDN after a delete, reporting a leak that was not there — storage
  deletion must be verified through the storage API.

### Still to do (owner)
- A **free Pexels key** (`PEXELS_API_KEY`, 2 minutes, no attribution required). Without it every
  article gets a generated gradient card instead of a photograph.
- `sudo bash vps-deployment/blog-agent/install.sh`, then `--dry-run` to read one, then `--enable`.
  **The agent ships disabled** — the timers fire and do nothing until it is switched on.
- Submit the sitemap in Google Search Console once the site is on its final domain.
- Operator guide, including every failure mode and the SQL to inspect the ledger:
  [`vps-deployment/blog-agent/README.md`](vps-deployment/blog-agent/README.md).

---

## Session 2026-10-19: the free tier ran out of BANDWIDTH, and nothing in the database was the cause

### EC. "Supabase limits are over" was not about space — and looking for space wastes the day

The org was hard-blocked: **Cached egress 6.25 GB against a 5.5 GB cap**, Fair Use Policy
applied, **every request to the project answering 402** until the cycle refilled on 11 Nov.
The owner's reading of it — and the obvious one — was "we are out of space, find what is
taking it up and delete it."

**Nothing was out of space, and deleting data could not have lifted the block.**

| | Used | Allowance |
|---|---|---|
| Database size | **40 MB** | 500 MB — 8%, irrelevant |
| Storage size | **688 MB** | 1 GB — 69%, not the blocker |
| **Cached egress** | **6.25 GB** | 5.5 GB — the one that was spent |

> **THE RULE: a Supabase quota mail names the quota. Read it before measuring anything.**
> "Cached egress" is bandwidth served from the storage CDN, it is a per-ORGANISATION monthly
> figure, and it is spent — it cannot be refunded by deleting the files that spent it. The
> first two rows of that table took one query each and ruled out the entire premise.

**How the real cause was found, and the query to reuse.** `query_logs` on `source='edge_logs'`,
summing `log_attributes['response.headers.content_length']` bucketed by path prefix, over the
24 h before the block:

```
/storage/v1/object/public/...   4,965 req   651 MB   (134 KB per image)
/storage/v1/render/image/...    8,449 req    83 MB   ( 10 KB per image)
every REST table combined     110,000 req   < 5 MB
```

**735 MB/day — ~22 GB/month against a 5.5 GB allowance — on roughly 130 app opens a day.**
89% of it was the `app-images` bucket. Every table in the database put together was under 5 MB.

**Three admin-uploaded files were 403 MB/day, 55% of all egress**, each fetched by ~120-130
DISTINCT IPs:

| File | Size | req/day | uniq IPs | MB/day | Column |
|---|---|---|---|---|---|
| `card-image/…3b04b1237be2.jpeg` | 1.23 MB | 139 | 124 | 171 | `astro_services.image` |
| `customer-profiles/…0cd47f678b94.png` | 1.05 MB | 147 | 130 | 154 | `customers.profile_image` |
| `card-image/…8d4eaffaa1b3.png` | 608 KB | 132 | 120 | 78 | `astro_services.image` |

The unique-IP counts are the whole diagnosis: these are SHARED SCREENS, so one oversized
upload is re-downloaded by every user who opens the app. A reviewer's own 1 MB selfie was
being served to 130 strangers a day because the reviews carousel rendered it full size.

> **DO NOT CIRCUMVENT A RESTRICTION. Two ideas were investigated and abandoned**, and they are
> written down so nobody re-derives them: (1) connecting **directly to Postgres**, whose port
> answers separately from the 402-ing API gateway, and (2) creating a **second free
> organisation** for a fresh quota. Both would have worked. Both are circumvention of an
> enforcement the provider applied — the mail already says "violations" — and the second is
> textbook multi-account quota evasion. The owner's instruction was explicit: never risk the
> account. The legitimate options are exactly three: reduce usage, wait for the refill, pay.

### ED. The fix was already in this repo, wired to ONE surface — plus the PNG trap

`thumbnailUrl` in `index.js` (added 2026-09-09) rewrites a Supabase `object/public` URL to the
`render/image` endpoint, which resizes and re-encodes on demand and caches the result. It was
only ever applied to **astrologer profile photos**. That is precisely the cheap half of the
table above: the 8,449 requests at 10 KB. The expensive half was every surface nobody extended
it to.

**`src/imageUrl.js` is now the single definition**, with widths named by SURFACE, not by caller
— the render endpoint caches per distinct URL, so every extra width is another full-cost miss:

| Width | Value | Why that number |
|---|---|---|
| `AVATAR` | 300 | unchanged; the 2026-09-09 measured value, covers list avatar + profile header |
| `AVATAR_SMALL` | 120 | reviewer/customer avatars, never render above ~40px |
| `ICON` | 240 | category + remedy-category tiles |
| `CARD` | **520** | the report grid is `width: '48%'`, two per row ≈ **518 physical px** on a 1080px phone |
| `BANNER` | **1080** | the banner box is `Dimensions.get('window').width` with NO margin — a 1:1 pixel match |

**`BANNER` is the one width NOT to trim.** Lowering it to 720 saves ~36 KB per banner and
upscales the most prominent image in the app on the device. At 2% of the Pro allowance that is
a bad trade. `CARD` went the other way: 600 was buying 24% more bytes than the screen can
physically show, measured across the real card art (320→22K, 480→47K, 600→68K, 1080→177K).

Applied to `/api/astro-services`, `/api/reviews/astrologers/reviews`, `/api/banners/all` (both
the resolved and the Hindi image), `/api/blogs`, `/api/categories`, `/api/remedy-categories`
and four vendor-side list routes. **No app, admin or website file was touched** — none of them
builds a storage URL itself, they all render whatever the API returns, so this reaches every
installed build with a backend deploy and no OTA.

**`src/uploadRoutes.js` also caps the SOURCE** (1024px for faces, 1600px for artwork). Nothing
on that path had ever resized anything. Four things in it are load-bearing: `.rotate()` runs
BEFORE resize (sharp strips metadata on re-encode, so a phone portrait would store sideways),
`withoutEnlargement`, keeping the original whenever re-encoding comes out bigger, and keeping
alpha images as PNG rather than introducing a format on a path with no device coverage.

> **THE PNG TRAP — the half of this that resizing cannot fix.** The render endpoint
> **preserves the source format**, and a photograph saved as PNG barely compresses however
> much it is resized. One live service card went 608 KB → 491 KB (**−21%**) and a blog
> thumbnail came back **1 KB LARGER than the original**. Two files, 59 MB/day, after the
> "fix". Both declared an alpha channel with **minimum alpha 255** — transparency present but
> never used — so converting to JPEG was visually lossless. **Always check `stats()` on the
> alpha channel, not `metadata().hasAlpha`**: the flag says a channel exists, the stats say
> whether anything uses it. Converted in production 2026-10-19 (originals left in storage, one
> UPDATE from rollback):
>
> - `astro_services.image` numerology card → `card-image/1792365865136-9be171f3e786.jpeg`,
>   608 KB → 63 KB, **78.4 → 4.5 MB/day**
> - `blogs.thumbnail` "The Light of Numbers" → `thumbnail-url-or-upl/1792365866645-0a6a88c56c00.jpeg`,
>   112 KB → 17 KB, **9.9 → 1.2 MB/day**

**It makes the app FASTER, not slower.** Measured from a Delhi Cloudflare edge on the 1.2 MB
card: the cached original **2.57 / 2.65 / 2.60 s**; warm through the render endpoint
**0.34 / 0.40 / 0.38 s**; and a **COLD miss — the first ever request at a given width, where
the server must fetch and resize — 1.77 s**, i.e. the worst case of the new path still beats
the steady state of the old one. That cold miss happens once per image per size, ~650 times
across the whole library.

### EE. Free is no longer enough for this app — and the grace period is gone

**Measured end to end** (real files through the real module, weighted by the request counts in
those same edge logs): the twelve heaviest files **520 MB/day → 45 MB/day (−91%)**, and the
project **735 MB/day → ~165 MB/day, about 5 GB/month**.

> **That is still over the Free plan's 5.5 GB once anything grows, so do not plan on
> downgrading.** An earlier estimate in this session said ~1.5 GB/month; it was wrong, because
> it assumed ~10 KB per image when a card at 520px is ~55 KB. The measured figure supersedes
> it. Roughly **half of the remaining 165 MB is the astrologer avatars**, which already go
> through the render endpoint at ~10 KB and are simply requested 8,449 times a day — the
> remaining cost is VOLUME, not waste, and there is no easy ground left.

**The org is on Pro as of 2026-10-19** (~$25/mo: $25 plan + $10 compute − $10 included compute
credits, one project). Restrictions lift immediately on upgrade. Spend Cap stays **ON**.
Knock-ons worth knowing:

- **Daily database backups now exist** — the thing flagged in "Standing rules" for months.
- Compute moves `nano` → `micro`; the 60-connection ceiling from **DN** is lifted.
- Billing is per ORGANISATION. Address and Tax ID are **ASTROWANIINDIA + GSTIN** per **DW**,
  entered BEFORE the first invoice because a finalised invoice cannot be regenerated.
- **The grace period is spent.** Supabase's own docs: after it ends, exceeding limits again
  brings restriction with **no second grace period**, and the warning only clears after
  several clean cycles.
- **Image transformations are listed as "unavailable on Free"** (Pro: 100 origin images
  included, then $5/1000). Ours have been serving regardless, so something is grandfathered —
  but the delivery fix now leans on a feature Free is not supposed to have. On Pro it costs
  ~$2-3/mo for ~650 distinct images. **This is the real argument for the R2 move**: images on
  R2 with resizing at upload needs no transformation service at all.

**Still open:**
- **Not deployed.** Commits `8b50292a` and `48e5a557` are on a branch; until the backend ships,
  the apps still request raw URLs. The two PNG conversions ARE live (they changed stored files,
  not code).
- ~~626 MB of dead OTA bundles~~ — **PRUNED 2026-10-19, but only 427 MB of it.** The two
  legacy `hot-updater-*` buckets held 307 objects; **101 of them (199 MB) are still
  referenced by 31 `bundles` rows that are `enabled = true`**, targeting app versions still
  in the wild (customer `24.0`/`24.0.0`/`24.0.x`, vendor `6.5`/`6.5.0`/`6.5.x`) plus 33
  `bundle_patches` delta rows. Deleting those would silently stop OTA reaching anyone who
  has not taken the native update — i.e. break the one channel that could fix it for them.
  **Never prune these buckets by bucket; prune by reference.** The safe set is objects with
  no row in `bundles` (`storage_uri`, `manifest_storage_uri`, `asset_base_storage_uri`) or
  `bundle_patches` (`patch_storage_uri`). Storage went **688 MB → 261 MB**.
  Note `asset_base_storage_uri` is a bare folder prefix (`…/assets`) with no object behind
  it, so an integrity check will always report it as 2 "missing" references — that is
  expected, not damage. Verified after: 3 kept bundles still download (5.1-5.3 MB), and the
  `update-server` function served **373 × HTTP 200** to real devices in the same 24 h.
- `scripts/testImageEgress.js` (**46 offline checks**, verified to fail on three deliberate
  regressions) and `scripts/recompressStorageImages.js` (dry-run by default, resizes in place
  without touching paths or formats).
- One row in `customers.profile_image` holds an on-device path
  (`file:///data/user/0/com.astrowanicustomer/cache/rn_image_picker_lib_temp_….jpg`) saved
  straight into the database. Unrelated pre-existing bug; the helper passes it through untouched.

---

## Subsystem added 2026-10-19: the welcome promise (EF)

### EF. The app says "you win" before anything has agreed — so the entitlement is granted

`screens/FreeCall/CampaignGiftReveal.js` tells a signed-out visitor **"YOU WIN!"** and
*"aapne jeet li hai 11 minute ki free call"*, with **no eligibility check of any kind**,
before they have an account. Four things could then refuse it after signup
(`free_call_offer.enabled`, the `mode:'selected'` allowlist, `audience_rules`,
`offerGuard`). Found during the App Store rejection audit — see
[`MD files/Apple-Rejection-Audit-2026-10-19.md`](MD%20files/Apple-Rejection-Audit-2026-10-19.md).

**Owner's decision: if we say "you win", they get the reward.** So the promise is made
true at account creation rather than the wording softened. `src/welcomePromise.js`
`grantOnSignup()` is called from `mobile-otp-verify`, **on the create branch only** (same
rule as acquisition attribution — a returning customer logging in has just been promised
nothing), best-effort, never throws.

> **THE REVEAL IS NOT CAMPAIGN-GATED, AND THE NAME LIES.**
> `acquisition.isTargetCampaignFirstOpen()` is `if (PROMPT_SHOWN_KEY) return false; return
> true;` — it does not look at the referrer at all (corrected 2026-10-10, comment in
> `App.js`). So **every** signed-out first cold start sees the promise: organic installs,
> and every iPhone, which has no install referrer and therefore
> `acquisition_source = null`. Keying the grant off `acquisition_source` — the obvious
> move, and what was first asked for — would have honoured it for a minority and left
> everyone else with exactly the broken promise being fixed.

**It grants the SAME `free_call_invites` row the admin card writes** (subsystem CR), which
already means "this customer gets the offer whatever is switched off". Nothing new was
allowed to bypass anything. **The consequence is in the FOUR WAYS section above: turning
`free_call_offer.enabled` off no longer stops new signups.**

**Who gets it is the Audience Targeting feature `welcome_promise`** (`src/audience.js`
`FEATURES`, admin → Audience Targeting), matched against the `acquisition_source` written a
few lines earlier in the same signup. Unset = everyone, which is today's answer and who the
screen promises it to. Narrowing it later to particular ad sources is an admin edit, no
deploy — which is the whole reason the hook exists before anyone needs it. It is read
**once per customer**, so narrowing never takes the call away from someone already granted.

**Fail directions, deliberately not uniform:**
- The **config read fails OPEN** (grant). This is the opposite of `freeCallRoutes
  .isNewCustomer`, which fails closed because a free call is a real astrologer's time — and
  the reason for the inversion is that by the time this runs the app has already told the
  person they won. A DB blip must not turn that into a lie. Bounded to one per number by
  `offerGuard`.
- Only a **literal `false`** switches it off; a typo or half-written blob reads as on.
- The **one refusal kept** (owner's instruction) is `offerGuard` FREE_CALL with
  `failClosed: true`: this number already used its free call on an account it then deleted.
  Honouring a promise is not the same as letting it be farmed (subsystem CY).
- An empty instant pool is **not** a broken promise — `loadOffer` falls back to
  `scheduled`, so the call is booked rather than instant.

### Verified 2026-10-19 — 37/37 against the live database and over real HTTP
`scripts/welcomePromiseCheck.js` (**`index.js` never booted** — a bare Express app on an
ephemeral port, so no EADDRINUSE to mistake for a product failure). Run it with
`node --env-file=.env scripts/welcomePromiseCheck.js`; it passed with
`FREE_CALL_LOCAL_TEST` both true and **false**, which is how production runs (the 2026-10-05
lesson: that flag has invalidated an assertion before).

The section that matters is the last one: `grantOnSignup` writing a row proves the module,
not that the row unlocks anything. So it signs a real customer JWT, reads the real
`GET /api/free-call/offer`, and asserts `invited: true` — **with a negative control first**
(no invite → not reported as invited), which is also what proves local-test mode is not
forging that field. Every refusal case is likewise preceded by a positive control.

Covers: the config normalisation (the string `"false"` and `0` do **not** switch it off);
the grant, its `invited_by: 'welcome_promise'` marker, and a ~30-day expiry; that the row is
found by **the query `findActiveInvite` actually runs**, not merely present; idempotency on
a retried OTP verify (compared by `getTime()`, never string equality); `enabled: false`
refusing and writing nothing; an `only` audience rule excluding an unknown-source customer
while **granting** a `qr_` one; and the `offerGuard` refusal with another number as its
control. Teardown is asserted, and production was re-read afterwards: 3 invite rows as
before, 0 from the promise, 0 synthetic claims, `audience_rules` byte-identical, the
welcome-promise key still absent.

> **A segment id is not its label.** The first version of the narrowing check wrote
> `only: ['qr_posters']` because the segment reads "QR posters" in the admin — its id is
> `qr` — and the grant went through, which looked exactly like a broken gate. It was not:
> `normalizeRules` drops an `only` naming no known segment and degrades to **everyone**,
> deliberately (DI), since the alternative is blocking everybody over a typo. There is now
> a named check for that behaviour.

**Not exercised on a device.** The test worth doing: install fresh, tap the gift box open,
sign up, and confirm the free call is actually offered — then again pressing ✕ instead of
the CTA, since both are meant to keep it.

### The demo login — FIXED 2026-10-23, and the state is different again from this note

**Customer side: fixed.** `customers` now holds exactly **ONE** row for 9999999999 —
`2e23b19d-3221-42bd-b967-2dcc9dd8cbbd`, created 2026-10-22, renamed **"Ansh" → "Test User"**
on 2026-10-23 so the App Store / Play review notes are true again. Safe to rename: the row
had 0 sessions, 0 wallet transactions, 0 orders and 0 free-call bookings (just the one
`free_call_invites` row every signup now gets, subsystem EF) — it is a test signup, not a
real customer. **The `parked-reviewer-9999999999` row and the ids in the old version of this
note (`550e8400-…`, `bcf31426-…`) NO LONGER EXIST.** Do not look for them.

> **THE RULE, now demonstrated three times: never quote a reviewer-account id or name from
> this file or from the `store_reviewer_accounts` memory — re-read the live DB.** The row is
> deleted and recreated whenever someone tests the delete-account flow on that number, so
> every recorded id goes stale and the name reverts to whatever the tester typed. The only
> durable facts are the NUMBER (9999999999) and the OTP (123456).

**Astrologer side: STILL BROKEN, and it is a submission blocker.**
`astrologers` row `1f70210e-6234-4f49-a764-13e851968e1e` ("Play Store Reviewer", created
2026-08-14) is `approval_status = 'approved'` and `hidden_from_customers = true` as intended
— but **`is_suspended = true`**. CLAUDE.md's 2026-09-16 record (subsystem CN) says approved
and says nothing about suspension, so this was set later. A reviewer logging into the
astrologer app on that number hits the suspended path, not the dashboard. **Clear it before
submitting either astrologer app**, and re-check it on the day of submission rather than
trusting this line.

---

## Subsystem added 2026-10-19: telling iPhone and Android customers apart (EG)

### EG. One dashboard with a platform filter — never a second admin

Astrowani is becoming **four store listings** (customer × Play, customer × App Store,
vendor × Play, vendor × App Store) over **one backend, one database, one admin**. That
is deliberate and must stay that way; nobody forks a codebase per store. The gap was
that the admin could not *see* the difference, so nothing could answer "how many
customers are on iPhone", "is recharge failing only on iOS", "is this refund Razorpay or
Apple IAP", or "which platform produced that crash".

`vendor_devices.platform` has recorded this for ASTROLOGERS since 2026-09. The customer
side had nothing, and the customer app sent nothing at all.

**`sql/customer_platform.sql` — APPLIED to production 2026-10-19.** Two nullable columns
on `customers`, both `CHECK (… IN ('ios','android','unknown'))` matching `vendor_devices`,
plus a partial index. No grants, so `anon`/`authenticated` stay at zero (verified `NONE`
after applying).

| Column | Written | Answers |
|---|---|---|
| `platform` | **every login**, latest wins | the operational question — is iOS recharge broken, which platform is this ticket |
| `signup_platform` | **account creation only**, never again | the reporting question — how many of last month's signups were iPhone |

> **WHY TWO COLUMNS, and why this had to ship BEFORE the App Store launch.** A single
> latest-wins column cannot answer the signup question once anybody changes handset, and
> **platform is not backfillable** — there is no record anywhere of what a past signup was
> running. Applying this after the first iPhone signs up means those customers are
> permanently unattributable. The split mirrors one the codebase already makes:
> `acquisition_source` is create-branch-only because origin is a property of the account,
> while `fcm_token` is rewritten every login because reachability is a property of the
> device in someone's hand.

**It also separates two things that previously looked identical.** `acquisition_source` is
Android-only (Play Install Referrer, no iOS equivalent without a paid SDK), so every
iPhone customer lands there as null alongside every pre-2026-09 Android customer. Null in
*that* column is permanent and normal for iOS; null in `platform` is temporary and shrinks
as customers log in. **Do not fold them together.**

**Things that are load-bearing — do not "simplify" them:**

- **ABSENT IS NOT `'unknown'`.** `src/devicePlatform.js` `normalizePlatform()` returns
  **null** for a missing/empty value and `'unknown'` only for something unrecognised.
  Callers must then write *nothing* — stamping `'unknown'` over a value an earlier login
  established correctly is strictly worse than leaving it alone, and every installed build
  predating this sends nothing.
- **The signup write is SEPARATE from the acquisition write, and that is the whole point.**
  The acquisition update only runs `if (acqSource || acqRaw)`, and both are **always null
  on iOS** — folding platform into it would silently skip the exact platform the column
  exists to measure. Not folded into `insertAccountRow` either: that helper drops its
  optional columns as one group on a missing-column error, so an unapplied migration would
  also cost the terms-acceptance record.
- **The login write is a patch object, not `if (fcmToken)`.** The old customer update was
  gated on having a push token, so a customer who never granted notification permission
  would have had no platform recorded *ever* — a large, invisible hole in the one column
  this exists for. Mirrors the vendor branch's `loginPatch`.
- **All THREE customer OTP call sites send it** (`SignupGatePopup`, `OtpScreen/VerifyOtp`,
  `OtpScreen/OtpScreen`) via one shared `utils/devicePlatform.js`. The login screen creates
  accounts too, so gating on "is this signup" would drop it — the same trap already
  recorded for acquisition.
- **The admin list route has a THREE-TIER column fallback** (platform+removal → removal →
  base). A column PostgREST does not know **400s the whole query** rather than omitting the
  field, so without it a backend deployed before the migration renders the Customer
  Tracking page completely empty. Only a missing-column error falls through; anything else
  is rethrown so a real fault cannot hide behind a silently narrower column set.
- **`vendorDevices.registerDevice` now uses the shared helper** instead of its own inline
  whitelist. Identical for every value either app sends, additionally tolerant of casing
  and whitespace (which the old line recorded as `'unknown'`).

**Admin:** a `ChipGroup` **Platform** filter (All / Android / iPhone / Unknown, with counts
taken from what the other filters leave) plus a Platform column and both columns in the CSV
export, on the existing Customers page. **No new page, and there must never be one** —
per-store dashboards diverge the moment one is filtered.

**Release ledger:** "What's live where" at the top of
[`MD files/deployment-and-releases.md`](MD%20files/deployment-and-releases.md) — four
listings × store version × build × newest enabled OTA bundle, seeded with real values
(customer 24.1/63, vendor 6.6/35, both iOS rows not submitted) and the SQL to read the
live state back.

### Verified 2026-10-19 — 53/53 through the real route, plus 7/7 on the vendor path
`scripts/customerPlatformCheck.js`, run as
`PORT=4599 node --env-file=.env scripts/customerPlatformCheck.js`. It drives the **real**
`mobile-otp-verify` via `scripts/devServer.js` (so `index.js` is never booted directly and
the billing worker never runs), forces `FREE_CALL_LOCAL_TEST=false` for production parity,
and **refuses to start if the boot log shows EADDRINUSE** — a port clash silently tested
stale code once before (DH). Uses the no-SMS QA number `9123450001`, and refuses to run if
that number already has a row.

Covers: the helper including absent-vs-unknown and parity with the line it replaced; a
signup on Android (**the positive control — everything after it is "X did not change"**);
a signup on iPhone; a login from the other platform moving `platform` while
`signup_platform` stays; a login with **no fcmToken** still recording it; a build sending
nothing leaving both values alone rather than writing `'unknown'`; a garbage value stored
as `'unknown'` and never raw; the database CHECK rejecting a direct bad write; the admin
route actually serving both fields (with a populated-list control); and that an unknown
column really does error, which is why the tiers exist. Teardown asserted — production back
at 4,058 customers, 0 welcome-promise invites.

> **THE SUITE WAS VERIFIED TO FAIL on three deliberately introduced regressions**, which is
> the only reason to trust it: absent→`'unknown'` (2 failures), the login branch also
> overwriting `signup_platform` (3 failures, across three independent sections), and the
> create branch recording nothing (9 failures). `scripts/` had no vendor-path coverage for
> `registerDevice`, so that was checked separately against the live DB (7/7, synthetic
> device row removed).

Also: customer app bundles for Android (**8,204,248 bytes**, `devicePlatform` present in the
shipped JS), `astrowani-admin` `npm run build` clean, `node --check` clean on all changed
backend files, and eslint on the changed app files **identical to HEAD** (45 problems, the
same 1 pre-existing error — compared side by side).

**Not exercised on a device, and that is the test worth doing:** sign up fresh on Android
and on an iPhone, then check the Platform column and filter in admin. Note the column will
read "Unknown" for all 4,058 existing customers until each of them next logs in on a build
carrying this — **which needs the customer OTA; the backend half alone records nothing.**

---

## Session 2026-10-21: 14% of calls were killed by a timer while the mic dialog was still open

### EH. The permission prompt raced the connect watchdog, and the watchdog won

Reported as "calls get cut under one minute, most calls go this way". It was not most calls,
and the shape of the data is what gave it away.

**Measured first, 7 days to 2026-10-21.** The distribution is BIMODAL — survivors run a
median 5-6 minutes, and a separate population dies almost immediately:

| | calls | died <60s | never activated |
|---|---|---|---|
| free audio | 394 | 143 (36%) | 98 |
| paid audio | 81 | 21 (26%) | 12 |
| chat | 107 | 10 (9%) | 3 |

The deaths are not spread across that minute. They are a spike at **47-51s: 63 sessions, 56
of them with `next_billing_at` still NULL**, i.e. no media ever flowed. Humans hanging up do
not cluster in a 5-second window; a timer does.

**THE CAUSE.** Every call screen asked for `RECORD_AUDIO` on mount inside `setupWebRTC()`,
and armed `createPreConnectWatchdog()` in the same effect — but the watchdog captured
`startedAt = Date.now()` at creation, while `setupWebRTC()` was still sitting on
`await PermissionsAndroid.request(...)`, **which blocks on a human tapping "Allow"**. 45s
later the watchdog ended the call with "We could not connect this call", underneath a dialog
the customer had not answered yet. 45s deadline + 3s poll + the `/api/call/end` round trip is
exactly the observed 47-51s.

> **THE CONFIRMING NUMBER, and the one to reuse: a customer's FIRST EVER call failed 16.4%
> of the time against 7.3% for every later call.** Android shows that dialog once. That gap
> *is* the dialog. It also explains why the free intro call is worst hit — a free call is
> almost always someone's first-ever call, on an app installed two minutes earlier.

**This is the same bug family as the 60-second `sessionRoom` cap (DO): a clock captured at
mount that outlived what it was meant to measure.** When a deadline and the thing it bounds
start at different moments, say so explicitly.

### What was ruled out, with evidence — do not re-derive this

- **The relay is healthy.** A real TURN `Allocate` against `76.13.243.165:3478` using the
  exact credentials compiled into the shipped APKs → **SUCCESS**, relay allocated. UDP and
  TCP both answer Binding too. coturn listens on **3478 only** (checked `ss -lntup`): there is
  no TLS listener, and **443 is nginx** (a raw STUN probe there returns `0x4854`, i.e. "HT").
  Note a TCP probe of 5349 can look like a connection that never answers — that is a false
  positive from a script printing on timeout, not a listener.
- **Not capacity.** The busiest hour (16:00 IST, 51 calls) has the LOWEST failure rate (6%);
  quiet hours are worst. Saturation would do the opposite.
- **Not one bad astrologer or handset.** Spread 7-38% across all 23 astrologers, 370 distinct
  customers, and 14 of 35 repeat customers got MIXED outcomes.
- **Not the backend.** `logs/errors.log` holds no entry for any of these sessions — only SMS
  failures and billing reconciliation. The server behaved correctly throughout.
- **VPS access for this:** `ssh -i ~/.ssh/astrodilip_deploy -p 2222 deploy@76.13.243.165`.
  That user has **no `sudo`** (so `/root/.pm2/logs` is unreachable), but
  `/var/www/astrowani-monorepo/astrowani-backend/logs/errors.log` is world-readable.

### The fix

**Primary — ask at the tap, not on mount.** `customer src/utils/callPermissions.js`
(`ensureCallPermissions({video})`), called from `InstantAstrologers.onCall` **before**
`ringInstantAstrologer`. By the time the call screen mounts the permission is settled, so
there is nothing to race. It also means a customer who denies the mic **never rings an
astrologer and never spends their one-per-customer free call** on a call that could not have
carried audio (`free_call_mic_denied` is captured). Reuses the existing `call.permissionRequired`
/ `call.micPermissionMsg` keys — no new i18n. `check()` runs before `request()` so a repeat
caller never sees a dialog on a tap that used to be instant.
- **It FAILS OPEN.** Only an explicit denial returns false; a thrown bridge error or an
  unreadable result proceeds, because the call screen asks again and handles a real denial
  itself. Refusing to place a call because a permission probe misfired is the worse failure.
- **iOS has no `PermissionsAndroid`**, so there the prompt is raised by opening a
  `getUserMedia` stream and releasing it immediately; the OS caches the grant, so the call
  screen's own `getUserMedia` a moment later does not prompt again.

**Secondary, the safety net — `preConnectWatchdog` now takes `isMediaReady`**, and
`deadlineMs` runs from the moment media is genuinely open rather than from mount. A caller
passing no `isMediaReady` keeps exactly the old behaviour. Wired in all four call screens via
a `mediaReadyRef` set where `getUserMedia` resolves. A **new `setupDeadlineMs` (120s)** still
bounds "media never opened at all", because *nothing may sit on "Connecting…" forever* — but
on the long clock, since what it is waiting for is a human reading a dialog.
**Crucially, `ended_by_other` is still detected throughout the permission wait**, so a hangup
during the dialog is reported as promptly as before.

### Verified 2026-10-21 — 23/23, no device, no network, no database
`astrowani_customer-main/scripts/testPreConnectWatchdog.js` drives the REAL module on a
virtual clock with a stubbed poll transport. It asserts the two app copies are byte-identical
(drift guard, per DY), that the 45s kill no longer fires while media is unopened, that it
still fires 45s after media opens late, that the old behaviour is preserved without
`isMediaReady`, and that all four screens declare, set and pass `mediaReadyRef`.

It also asserts the **delivery path** for all seven entry points: that each asks on every one
of its call paths, and that every `ensureCallPermissions` appears BEFORE every
`/api/call/initiate` / `ringInstantAstrologer` in that file. A call site that imports the
helper but asks AFTER the POST has already rung an astrologer, which is the thing this change
exists to stop — and that is the regression a naive "does it import it" check would miss.
Both failure modes were introduced deliberately and caught (2 failures for never asking,
1 for asking too late).

> **The suite was verified to FAIL on the original bug** — restoring
> `Date.now() - startedAt > deadlineMs` produces 3 failures while the two "behaviour must not
> change" cases still pass. Every negative check is paired with a positive control
> (`still bounded at 120s`, `ended_by_other still gets through`), because a watchdog that had
> simply stopped working would pass every "not killed" assertion on its own.

**All SEVEN call entry points now ask before they ring** (same session): the free instant
call, `Call.js`, `Video.js`, `Home.js` (audio + video), `AstrologerInfo.js` (audio + video)
and `ExpertsList.js`. Each asks **after** the wallet check and **before**
`POST /api/call/initiate`, so nobody is prompted for a permission they only need for a call
they cannot afford, and no astrologer is rung for a call with no microphone behind it. Video
paths pass `{video: true}` and use `call.micCameraPermissionMsg` (both languages already had
the key). Chat is deliberately untouched — it opens no media.
**Also still open and unrelated to this bug: there is no TURNS/443 relay path** (DM item 2),
which is the likely explanation for the ~7% floor that survives on repeat calls.

**Not exercised on a device.** The test worth doing: a FRESH install, tap "Call free", and
confirm the mic dialog appears BEFORE the astrologer's phone rings, that denying it rings
nobody and leaves the offer unspent, and that allowing it connects.

---

## Session 2026-10-23: the first iOS builds, and five failures worth not repeating (EK)

### EK. A build that COMPILES is not a build Apple ACCEPTS

The first ever signed iOS build of the customer app took five attempts. Every failure was
toolchain, not app code, and each only became visible once the previous one was fixed.

| # | Failed at | Cause | Fix |
|---|---|---|---|
| 1 | Apple sign-in | `iTunes service key is empty` | eas-cli **22.2.0 -> 25.3.0**. It bundles fastlane's Apple-auth code; Apple moved the endpoints. It died BEFORE asking for 2FA, which is how you tell it is not the password. |
| 2 | Xcode compile | `AppTransaction has no member 'appTransactionID'` | `react-native-iap` 13.0.4 reads an iOS 18.4 property. The `#available` guard is correct, but Swift still COMPILES the line, so it needs the 18.4+ SDK. |
| 3 | Xcode compile | `IPHONEOS_DEPLOYMENT_TARGET ... 9.0 ... supported is 15.0 to 27.1` | CocoaPods-GENERATED privacy-manifest and resource-bundle targets inherit each pod's ancient minimum. Podfile `post_install` raises them to 15.1. Older Xcode only warned. |
| 4 | Xcode compile | `call to consteval function 'fmt::basic_format_string<...>'` | RN 0.77 does not compile on Xcode 26. See below. |
| 5 | **Apple, after a successful upload** | **ITMS-90725** | **The one that matters — read on.** |

> **THE RULE: a green build tells you nothing about whether Apple will take the binary.**
> Build 1 compiled, signed, uploaded and was then refused at processing:
> *"This app was built with the iOS 18.5 SDK. All iOS and iPadOS apps must be built with the
> iOS 26 SDK or later."* The reaction to failure 2 had been to pin `"image": "latest"`; the
> reaction to failure 4 was to retreat to Xcode 16.4, which compiled — and produced exactly
> the binary Apple refuses. **Verify `DTSDKName` in the built `.ipa` BEFORE submitting**
> (see the check at the end of this section); it costs thirty seconds against a
> twenty-minute round trip and an email.

**APPLE'S FLOOR AND REACT NATIVE'S CEILING NOW OVERLAP.** Apple requires Xcode 26+; RN 0.77
does not compile on it. There is no older toolchain to retreat to, so `fmt` is patched:

- `ios/Podfile` `post_install` (BOTH apps) forces `FMT_USE_CONSTEVAL` to 0 in the fmt pod.
- **A `-DFMT_USE_CONSTEVAL=0` compiler flag DOES NOT WORK.** RN pins **fmt 11.0.2** through
  `RCT-Folly`, and in 11.0.2 the macro is set by an unguarded `#if/#elif` chain that
  overwrites anything passed with `-D`. The `#ifdef` guard that would honour a flag arrived
  in **fmt 12.1.0**, which RN has not adopted. Patching the header is the only route.
- **The hook RAISES when it finds nothing to patch**, deliberately. Every published version
  of this workaround shares one failure mode: the pattern stops matching after a dependency
  bump, the hook silently does nothing, and the same consteval error returns fifteen minutes
  later looking like a new problem. **Delete the whole block when RN ships fmt >= 12.1.0.**
- Ruby trap, caught before it cost a build: `gsub(..., '\\10')` is **backreference 10**, not
  group 1 followed by a zero. With one capture group it substitutes empty and emits a
  valueless `#define`. Use the block form.

**`"image"` IS PINNED AND MUST STAY PINNED** — `macos-sequoia-15.6-xcode-26.0`, the EARLIEST
image meeting Apple's floor. `"latest"` is not a stable target (it resolved to Xcode 27.1
today) and a floating alias on a React Native app means the toolchain moves under a release
that has not changed a line. Xcode 27 images additionally require the UIKit scene life cycle.
Move the pin deliberately, when RN is upgraded.

### What is live
- **Apple Developer Program: INDIVIDUAL**, Team ID `U49M3S8V97`, seller name **Ansh Sharma**
  (see CO Phase 3 for why Individual, and what it defers).
- **App Store Connect app: `Astrowani - Ask an Astrologer`, Apple ID `6826113999`**, primary
  language English (U.K.), bundle `com.astrowanicustomer`. Written into
  `astrowani_customer-main/eas.json` as `submit.production.ios.ascAppId`, so submits need no
  interactive lookup.
- **Customer build 24.1 (2)** uploaded and accepted for processing. Build 1 is spent.
- APNs key `49V28JX3XB`, Firebase (both apps, both slots), VoIP env on the VPS — all 2026-10-23.

> **THE App ID TRAP.** `developer.apple.com` holds THREE identifiers: the real
> `com.astrowanicustomer` (ugly EAS-generated name), plus `com.astrowanicustomer.U49M3S8V97`
> and `com.astrowaniVendor.U49M3S8V97` — two hand-made App IDs with the TEAM ID pasted into
> the identifier. **The tidy-looking names are the broken ones.** Pick by IDENTIFIER, never
> by name. The vendor app still has NO usable `com.astrowaniVendor` App ID; EAS registers it
> on that app's first build.

### Verify a built .ipa before submitting
Unzip `Payload/*.app/Info.plist` and `embedded.mobileprovision` and check four things:
`DTSDKName` (must be `iphoneos26.x` — this is ITMS-90725), `CFBundleVersion` (must exceed
every number already uploaded, accepted or not), `UIDeviceFamily` (`[1]` = iPhone only, see
CO Phase 3), and the profile's `aps-environment` (must be `production`, or push works on a
dev build and goes silent in TestFlight). Build 24.1(2) was confirmed as
`iphoneos26.0` / `2` / `[1]` / `production`, with no `ProvisionedDevices` (App Store, not ad hoc).

---

## Subsystem added 2026-10-23: a customer can finally block an astrologer (EJ)

### EJ. The two directions were asymmetric, and the customer had the weaker half

App Store Guideline 1.2 asks for three things where users contribute content: a filter,
a way to report, and **the ability to block abusive users**. Before today:

| Surface | Report | Block |
|---|---|---|
| Live-stream comments | yes | yes |
| Astrologer profile | yes | **no** |
| Astrologer's side of a chat | yes (`ReportCustomerSheet`) | yes |
| **Customer's side of a chat** | **no** | **no** |

So the astrologer could report AND block the customer mid-consultation, while the customer
could only report from the astrologer's PROFILE — never from inside the conversation — and
**could not block anybody, anywhere in the app**. That asymmetry is what a reviewer testing
a 1:1 chat app probes for, and it mattered more after 2026-10-12 (DX), when astrologers
gained the ability to send **photographs** into that chat: unmoderated image content from
one user to another, with the recipient unable to report it in context or stop the sender.

| Piece | Where |
|---|---|
| `sql/astrologer_blocks.sql` | the missing table. **APPLIED 2026-10-23.** RLS on, zero anon/authenticated grants, self-verifying `DO $$` tail |
| `src/customerModeration.js` | `isBlockedByCustomer`, `blockAstrologer`, `unblockAstrologer`, `listBlockedAstrologers`, and **`isContactBlocked`** |
| `src/moderationRoutes.js` | `POST /api/astrologers/block` / `unblock`, `GET /api/astrologers/blocked`, plus `customerFromReq` |
| customer `components/ChatModerationSheet.js` | the sheet; a ⋮ in `ChatSessionScreen`'s header opens it |
| 22 i18n keys, EN + HI | `context/LanguageContext.js` |

**Things that are load-bearing — do not "simplify" them:**

- **THE TABLE NAMES READ BACKWARDS, and both are correct.** `customer_blocks` holds
  "an astrologer has blocked a customer"; `astrologer_blocks` holds "a customer has
  blocked an astrologer". **Each is named after WHO IS BLOCKED**, not who did the
  blocking. Getting this backwards silently inverts a moderation decision.
- **The three contact paths call `isContactBlocked`, NOT `isBlocked`.** It asks both
  directions. `index.js` `/api/call/initiate`, `/api/chat/check-availability` and
  `/api/chat/initiate` were all switched. Leaving them on `isBlocked` would have meant a
  customer-side block was written, confirmed to the customer, and then **silently ignored
  on the one path where it has to bite** — which is exactly what the verification suite
  was confirmed to catch.
- **It FAILS OPEN**, like the astrologer-side check it mirrors, and for the same reason:
  this runs on the initiation path for every call and chat, so a transient database error
  must not take the whole marketplace dark. A blocked astrologer may get through during an
  outage; the alternative is every consultation on the platform failing on a blip.
- **`customerFromReq` REFUSES AN ASTROLOGER TOKEN before any lookup.** One phone number
  can be both a customer and an astrologer — the store-reviewer account 9999999999 is
  exactly that — and the lookup works by phone, so an astrologer's token would otherwise
  resolve to the customer sharing the number and let them block in that person's name.
  Same trap, same fix, as `/api/requests/:kind/:id/status` and `/api/notifications/read`.
- **Report and block stay INDEPENDENT.** Someone may want to flag an astrologer without
  cutting off a consultation they have paid for, or cut contact without filing a complaint.
  The sheet offers report, report-and-block, and block-alone; the server keeps them separate.
  On a combined submit the REPORT goes first and the block is best-effort, because the
  report is the record that matters and must not be lost to a failed block.
- **A block does NOT end the live session.** Tearing down a billing consultation from a
  moderation sheet would be worse than the problem: the customer may want to finish the
  minutes they paid for, and the End button is immediately beside the ⋮. The popup says the
  chat is still open. The block governs FUTURE contact.
- **The reason slugs must stay inside `moderationRoutes.REASONS`**, which the block endpoint
  validates against; anything else is a 400. The *report* sends an English label instead,
  because `astrologer_reports.reason` is free text read by an admin — same split, and same
  reason, as `LiveReportSheet`'s `STREAM_REASON_LABELS`.

### Verified 2026-10-23 — 26/26 over real HTTP against the live database
`scripts/chatModerationCheck.js` (`node --env-file=.env scripts/chatModerationCheck.js`).
**`index.js` is never booted** — only the moderation routes are mounted on a bare Express
app on an **ephemeral port**, so there is no EADDRINUSE to mistake for a product failure
(the 2026-09-30 lesson). It drives the real routes with real signed JWTs rather than calling
the module, because a harness that only tests its own helper reports green while the call
sites stay broken (BN).

Every refusal is preceded by a POSITIVE CONTROL, so a route that refused everything could
not pass: contact is asserted ALLOWED before the block and allowed again after the unblock.
Covers the write, the reason, idempotency via the UNIQUE pair, the caller-scoped list,
`isContactBlocked` seeing a customer-side block, the astrologer-side direction staying
independent, an unauthenticated refusal, **an astrologer token refused twice**, a missing
id, an unknown reason writing nothing, and unblocking twice being a success rather than a
404. Teardown is asserted.

> **The suite was verified to FAIL on a deliberate regression** — reducing
> `isContactBlocked` to the astrologer direction alone produces exactly one failure,
> "isContactBlocked sees a CUSTOMER-side block", which is the assertion that stands between
> this feature and a block that does nothing. That is the only reason to trust the 26.

Also: 22 i18n keys with zero one-sided (EN + HI both 22), `node --check` clean on all three
backend files, and eslint on the changed app files back to the single pre-existing
`exhaustive-deps` error at `ChatSessionScreen.js:757`.

**Not exercised on a device, and that is the test worth doing:** open a chat, tap the ⋮,
report with the block checkbox, then confirm from the astrologer's phone that a new chat or
call to that customer is refused with the neutral "not accepting consultations" message —
neutral on purpose, since naming who blocked someone invites retaliation.

---

## Session 2026-10-21 (later): free intro call 11 → 7 minutes — CODE ONLY, NOT LIVE

### EI. The change is staged in code; production is still on 11

Owner, 2026-10-21: the free introductory call becomes **7 minutes**, everything else
unchanged. Then, mid-change: *keep it local for now, we are not pushing it directly* — the
Google Ads creatives say 11 minutes and the owner will update them first.

> **PRODUCTION IS STILL 11 MINUTES. `app_settings.free_call_offer.durationMinutes` = 11 and
> `headerText` = "Your first 11-minute call is on us".** The row WAS briefly written to 7
> during this session and was reverted within minutes; `loadOffer()` was re-read afterwards
> and confirms 11 / 660s ceiling, with `enabled`, `mode`, `payoutMilestones`,
> `ringTimeoutSeconds` and `minFreeCallsBeforeOptOut` all untouched.

**TO GO LIVE, two things must happen TOGETHER — and this is the trap.** Per DR the database
is the authority, so the code alone changes nothing:

```sql
update app_settings
set value = ((value::jsonb) || jsonb_build_object(
      'durationMinutes', 7,
      'headerText', 'Your first 7-minute call is on us'))::text
where key = 'free_call_offer';
```

> **But the app's own copy is NOT server-driven.** `Login.js`'s `FREE_CALL_MINUTES`
> constant and every `campaignGift.*` / `campaignMetro.*` / `freeCall.giftHint` string are
> hardcoded, so an app build carrying this change will SAY 7 minutes while a database still
> on 11 GIVES 11 — and the reverse if the row is flipped before the OTA lands. **Flip the row
> and ship the OTA in the same window**, or the gift reveal promises one number and the call
> delivers another. Rollback is the same statement with `11` and the old header.

**What changed in code (nothing applied to the database):**
- `freeCallRoutes.js` — `DEFAULTS.durationMinutes` 11→7, `headerText`, `instantBodyText`,
  the `EMPTY` instant fallback, and 4 `|| 11` fallbacks.
- `sessionManager.js` — the `endOverdueFreeCalls` backstop `(row.duration_minutes || 11)`.
- `freeCallAnalyticsRoutes.js` — `TALK_BUCKETS` rebuilt around a 420s ceiling
  (`4 – 6`, `6 – 7`, `Full 7 min`) instead of 480/660.
- Customer: `Login.js` `FREE_CALL_MINUTES`, `FreeCallApi.js`, `FreeCallIncoming.js`,
  `InstantAstrologers.js`, `SignupWelcome.js`, and **14 i18n strings in EN + HI**.
- Vendor: `FreeCalls.js`. Admin: `FreeCallBookings.jsx`, `FreeCallSettings.jsx` DEFAULTS.
- A comment sweep across 36 files, so no source comment still claims 11 minutes.

**Deliberately NOT changed:**
- **`payoutMilestones` stays `[{minutes: 4, amount: 5}]`.** The mark is at 4 minutes, still
  comfortably inside 7, and the payout is FLAT above it (DR) — so the astrologer still earns
  ₹5 for any call past 4:00 and nothing accrues with length. `MIN_DAKSHINA_SECONDS` (180) is
  likewise untouched: it decides whether an astrologer hanging up early burns the customer's
  one free call, not what they are paid.
- **The Google Ads campaign name `"11 min call better geolocations"` is a PROPER NOUN** and
  must survive every sweep — it is matched against the install referrer in
  `customer src/utils/acquisition.js`. Renaming it in comments would misname a live campaign.
  The sweep asserted its occurrence count was unchanged.

### Verified 2026-10-21
`freeCallInstantCheck.js` **52/52** (its payout boundaries re-pointed at the 420s ceiling:
4:00 → ₹5, 6:59 → ₹5, 7:00 → ₹5; 3:59 → ₹0. The above-ceiling cases are PROPERTY checks —
`freeCallPayout` is pure and must not accrue with length on a clock skew — not scenarios, as
the screens end at 7:00 and `endOverdueFreeCalls` caps at `start + durationMinutes`).
`freeCallSlotCheck.js` **23/23**. `node --check` clean on every changed backend file, admin
`npm run build` clean, customer app bundles for Android with no "11 minute" copy left in the
shipped JS. **`index.js` was never booted** — `loadOffer()` was called directly, with a local
`ws` shim for Node 20.

---

## Session 2026-10-27: the astrologer app reached TestFlight, and both listings were filled in (EL)

### EL. Two App Store Connect records, one build, and the access trap that hid a teammate

The astrologer app went from "no App ID" to a build installable on a phone in one
session. Both listings were filled in; **nothing was published and nothing was submitted
for review** — both still read `PREPARE_FOR_SUBMISSION`.

| | Customer | Astrologer |
|---|---|---|
| Apple ID | `6826113999` | **`6827442905`** (new) |
| Bundle | `com.astrowanicustomer` | `com.astrowaniVendor` |
| ASC version | 1.0 → **24.1** | **6.6** |
| TestFlight | 24.1 (3) installed | **6.6 (1), VALID** |

> **THE CUSTOMER LISTING WAS COMPLETELY BLANK, and CLAUDE.md implied otherwise.** EK
> records the record being created and build 24.1(2) accepted — both true — so it read as
> "the customer app is ready and waiting on screenshots". It was not: `versionString` was
> still `1.0`, and description, keywords, promotional text, support URL, copyright and
> **every App Review field** were empty. TestFlight does not read any of that, which is
> exactly why it went unnoticed for four days. **A build in TestFlight says nothing about
> whether the App Store listing exists.** Both were filled in today.

**The App ID trap from EK bit again, in its other form.** The New App dialog offered only
`com.astrowanicustomer.U49M3S8V97` and `com.astrowaniVendor.U49M3S8V97` — both decoys with
the Team ID pasted into the identifier. The real `com.astrowaniVendor` was **absent because
it did not exist yet**, and picking the decoy would have bound the record permanently (the
bundle ID cannot be changed after Create). It was registered by hand at
developer.apple.com → Identifiers, Explicit, **Push Notifications only**; everything else
left off, because the app's `.entitlements` contains exactly one key (`aps-environment`)
and a provisioning profile must match the entitlements in the binary.
`AutoFill Credential Provider` is NOT how OTP autofill works — `react-native-otp-entry`
already sets `textContentType: "oneTimeCode"` and `autoComplete: "sms-otp"/"one-time-code"`
on its hidden input, so it needs no capability at all.

**The build compiled first time.** All five EK failures were pre-empted: the EAS image is
pinned to `macos-sequoia-15.6-xcode-26.0`, the Podfile carries the fmt
`FMT_USE_CONSTEVAL` patch and the pod deployment-target bump, and this app has no
`react-native-iap`. Certificate `KVP59Z2S2T` was **reused** from the customer app (a
distribution certificate is per TEAM, and an Individual account's slots are scarce); the
provisioning profile was newly generated, because a profile is per APP ID.

**Verified in the `.ipa` before submitting** (`DTSDKName` `iphoneos26.0`, `CFBundleVersion`
1, `UIDeviceFamily` `[1]`, `aps-environment` **production**, `get-task-allow` false, no
`ProvisionedDevices`). `eas submit` then resolved the destination from
`eas.json`'s new `submit.production.ios.ascAppId`, with no interactive lookup.

> **THE ACCESS TRAP — why a teammate can be invisible.** Om Naphade did not appear in the
> astrologer app's internal-tester picker, which read as "he is not on the team". He is:
> Users and Access, role **DEVELOPER**, and he already had the customer app **INSTALLED**
> (24.1 build 3, iPhone15_2). The cause is `allAppsVisible: false` — his account was scoped
> to `com.astrowanicustomer` alone, so for any other app he does not exist. **An internal
> tester is a team user filtered by VISIBLE APPS, not by team membership.** The fix is
> Users and Access → the user → Manage apps, not a new invitation. Granting it is a
> permission change and needs the owner.

**TestFlight:** internal group **Astrowani Team**
(`3ddc452f-66c0-4993-a9bb-d34e698a4911`), **automatic distribution ON** (it cannot be
changed later), 2 testers — `anshmanu2006@gmail.com` and `omnaphade199@gmail.com`, both
INVITED — with 6.6 (1) attached.

**Other facts worth keeping:**
- **Free Apps Agreement is Active** (22 Oct 2026 - 22 Oct 2027). The Paid Apps agreement is
  still not needed; the first builds sell nothing through Apple.
- `APNS_PRODUCTION` was flipped to **`true`** earlier the same day (`set-backend-env.yml`
  run `40460591096`). That is correct for TestFlight and **kills VoIP on sideloaded builds**.
- **China mainland was removed from BOTH apps.** CO only required it for the astrologer app
  (CallKit), but mainland China needs an ICP filing nobody has. Reversible before release.
- The reviewer astrologer `9999999999` currently has **`hidden_from_customers = false`**, so
  the customer-app review note's sentence about the demo account being kept out of public
  listings was **deliberately left out** — it would have been untrue.

**Still open:** screenshots (6.9" iPhone, both apps), publishing App Privacy on both, a
customer rebuild at 24.1, and the **EU Digital Services Act trader status**, which App Store
Connect is warning about and which blocks EU distribution for both apps.

**The test that still matters, and that nothing has ever proven:** kill the astrologer app
completely and have a customer call. `astrologers.voip_token` is **empty for every
astrologer in the database** — no device has ever registered one, because free-provisioned
sideloads strip the entitlement. If it does not ring, read that column first: empty means
the token never registered, populated means the push failed. Different bugs.

### EL (later the same day): build 4, the EU removed, and the screenshot size that is NOT 6.9"

**Customer build 24.1 (4) is uploaded and VALID** (`5715444c` bumped
`CURRENT_PROJECT_VERSION` 3 -> 4; `MARKETING_VERSION` stays **24.1**, because the iOS OTA
bundles target that exact string). App Store Connect now holds builds 2, 3 and 4.

> **Why a new build rather than submitting build 3: so the BINARY carries what the OTA
> carries.** Build 3 predates the second TestFlight round. Checked before bumping —
> `git diff --name-only 43563587..main -- astrowani_customer-main/` returns **zero files**,
> where `43563587` is the commit behind the newest enabled iOS bundle for 24.1
> (`01a179a7`). So build 4 and that bundle are the same JS, and a reviewer sees the real app
> on first launch instead of whatever the binary shipped with plus an OTA patch.

`.ipa` verified before upload: `iphoneos26.0`, `CFBundleVersion` 4, `UIDeviceFamily [1]`,
`aps-environment` **production**, `get-task-allow` false, no `ProvisionedDevices`,
`UIBackgroundModes` `audio, remote-notification` — **no `voip`, which is correct**: the
customer app places calls, the astrologer app receives them.

> **`eas submit` does NOT submit for review.** It uploads the binary to App Store Connect
> and makes it selectable in TestFlight and on the version page. Review is the separate
> "Add for Review" button. The name causes real alarm; it is worth saying out loud. Expect
> EAS's own queue ("waiting for an available submitter") to sit for 10-20 minutes on the
> free tier — the job is already scheduled server-side, so Ctrl+C stops the watching, not
> the upload. Do not re-run it; that queues a duplicate.

**THE SCREENSHOT SIZE IN THE CO CHECKLIST WAS WRONG, and it cost a render cycle.** The
checklist said 6.9" / 1320x2868. App Store Connect rejected all four with **"File dimensions
are invalid"** and states the real requirement itself:

> for iPhone 6.1" or 6.3" displays ... supported sizes include 2556 x 1179px, 1179 x 2556px,
> 2622 x 1206px and 1206 x 2622px

The set registers as `APP_IPHONE_61`. The aspect ratios are near-identical (2.1727 vs
2.1741) so it was a resize, not a redo — but **read the slot's own hint before rendering
anything**. Om's iPhone 14 Pro is 1179x2556, i.e. natively acceptable: no simulator, no Mac,
no resizing.

**Four customer screenshots uploaded**, built from the live Play Store artwork (1024x1536,
2:3) scaled to width and extended upward by stretching the top pixel row. The top third is
empty cream, because Play's canvas is far squarer than Apple's; it is valid but a designer
re-lay would be better.

> **TWO of the six Play screenshots MUST NOT be reused, and one of them is a live problem.**
> (1) A chat screenshot shows a customer asking *"Sir Will I have a boy or a girl"* and the
> astrologer answering that a boy is likelier. **Predicting the sex of an unborn child is
> prohibited in India under the PCPNDT Act, and advertising it is a separate offence.** It is
> public on the Play listing right now and should come down there too, not merely be left out
> of the App Store set. (2) The astrologer-profile screenshot shows a **Gift** button, and
> gifts are hidden on iOS (`DIGITAL_PURCHASES_ENABLED = false`) — a screenshot showing a
> feature the build does not have is a Guideline 2.3.3 rejection.

**Both apps dropped from 174 to 147 countries: the 27 EU states removed**, so the **EU
Digital Services Act trader declaration no longer applies**. The alternative was declaring as
a trader, which publishes name, address, phone and email on the EU product page — and on an
INDIVIDUAL account those are the owner's personal details, not ASTROWANIINDIA's (DW again).
Reversible in minutes: re-tick the countries and declare, once the Organization conversion is
done. UK, Norway and Switzerland are NOT in the EU and stayed ticked.

> **Apple lists Czechia as "Czech Republic".** An exact-name match on the modern name
> silently misses it and leaves 148 countries instead of 147. Apple's own confirmation
> dialog states the number being removed — read it, it is the check.

**One thing deliberately left ON**, owner's call: the customer app is still offered on Apple
Silicon Macs ("Make this app available", Automatic macOS 11.0). The app is WebRTC calls,
camera, mic and payments, none of it tested on macOS.

**Still open:** astrologer screenshots (none), attaching a build on both versions, publishing
App Privacy on both. Those last two are the final push and were deliberately not done.

### EL (2026-10-28): the customer app is in review, the astrologer app is staged, and the privacy labels were WRONG on both

**`Astrowani - Ask an Astrologer` 24.1 is `WAITING_FOR_REVIEW`** with `releaseType: MANUAL`,
so approval does NOT publish it — it waits in Pending Developer Release. **`Astrowani for
Astrologers` 6.6 is fully staged at `PREPARE_FOR_SUBMISSION`**: 7 screenshots, build 6.6 (1)
attached and VALID, Content Rights answered, App Privacy published with 17 data types.
Deliberately not submitted.

> **THE PRIVACY LABELS WERE UNDER-DECLARED ON BOTH APPS, and the fix is a check, not a
> judgement.** Every SDK ships a `PrivacyInfo.xcprivacy` manifest declaring what IT collects,
> and they are all inside the `.ipa` (16 in the customer build, 18 in the astrologer one).
> Unzip the build, read every manifest's `NSPrivacyCollectedDataTypes`, and diff that against
> the App Store Connect declaration. Doing that found:
>
> | App | Missing | Declared by |
> |---|---|---|
> | customer | **Payment Info** | `RazorpayStandard.framework` |
> | customer | **Device ID** | Firebase Messaging, Razorpay |
> | customer | **Other Diagnostic Data** | Firebase Installations, Messaging, GoogleDataTransport |
> | customer | **Other Data Types** | Firebase Messaging |
> | astrologer | **Other Diagnostic Data**, **Other Data Types** | the same Firebase trio |
> | astrologer | **Other Financial Info** | the app's OWN manifest — earnings and wallet balances |
>
> **Payment Info was reasoned away and that reasoning was wrong.** "Razorpay handles cards, we
> never store them" is irrelevant: Apple's own wording in that dialog is *"you're responsible
> for any third-party code that is added to your app, so if your third-party partners collect
> data from your app, you must represent that."* It is about what is IN THE BINARY.
> **Other Financial Info** is the same lesson from the other direction — a prediction of
> "two missing" was wrong because the repo's own manifest declares a third. **Read the
> manifests; do not reason about it.**

**App Privacy is editable and republishable after publishing**, including once the app is
live, so discovering this after pressing Publish costs nothing. Nothing is public until the
app is released.

**`Content Rights` blocks submission and is easy to miss.** `Add for Review` refused with
*"You must set up Content Rights Information in App Information."* It is per-app, so both
apps need it. The answer is **Yes, and I have the necessary rights** — the apps show
astrologer photos, live video, user chat and photos, blog articles and stock imagery. "No"
would be disprovable in thirty seconds. It needs a **Save on the App Information page**
afterwards; the dialog alone does not persist it.

**Screenshots: the customer app uses the owner's own Canva set (5, 1206x2622), the astrologer
app reuses the Play captures (7).** The Play ones are raw 1080x2400 Android screenshots, so
the **status bar and gesture bar were cropped** (TOP 118 / BOTTOM 52 px) before fitting —
the punch-hole dot and Android signal/battery icons are the only platform tells, and the
app's own header then starts at the top edge. Owner was told that customer screenshot #1 is a
stock portrait with **no app UI** (Guideline 2.3.3, and it sits in the search-results slot)
and chose to keep it; if Apple rejects, that is the first thing to swap, and swapping a
screenshot needs no new build.

> **Scripted clicks do NOT register with App Store Connect's React radios.** Setting
> `.checked` or calling `.click()` from JavaScript leaves the DOM looking right, the control
> looking selected, and the Next/Publish button **permanently disabled**, because React never
> sees a change event. Checkboxes and ordinary buttons are fine; radios are not. Use real
> mouse clicks for them, and click the LABEL rather than the radio circle — the circle is a
> small target and a near miss silently does nothing. The same class of failure left
> `releaseType` as `AFTER_APPROVAL` on the astrologer app for a day after a batch "Save" that
> looked successful. **Verify every setting by reading it back from `/iris/v1/...`, never
> from the page.**

**Also fixed today:** the reviewer astrologer `9999999999` had `hidden_from_customers = false`
— publicly listed, online, with charges set, able to take real customer calls during review.
Set back to `true`; verified by `GET /api/astrologers` returning 57 astrologers without it.
Login still works (`approved`, not suspended).

**Still open:** the astrologer app's `Add for Review`; the demo login proven on a device for
both apps; the "Exprienced" typo in the WordPress site title (it is in every browser tab,
including on the privacy policy a reviewer opens); the boy/girl prediction screenshot still
live on the Play listing; and the 7-minute screenshot copy against a database that still says
11.

---

## Session 2026-10-28/29: the chat that would not ring, and both apps submitted (EM)

### EM. Three wrong theories about a notification sound, and the fix that sidestepped it

The astrologer's phone did not make a sound for an incoming CHAT request, while CALLS rang
perfectly throughout. Three causes were proposed and shipped, and **all three were wrong**:
an unentitled `timeSensitive` interruption level, a missing foreground presentation option,
and `content-available` on the alert push silencing it. Each was plausible, each was deployed,
and the chat stayed silent.

> **THE LESSON, and it is the one worth keeping from this whole session: calls rang the entire
> time because CallKit DOES NOT USE THE NOTIFICATION SYSTEM AT ALL.** Three rounds were spent
> theorising about notification delivery while a working counter-example sat in the same app.
> When one path works and a neighbouring one does not, compare the two MECHANISMS before
> theorising about the broken one — and if two fixes in a row do not land, stop fixing and
> start measuring.

**So the chat now takes the call's road.** `POST /api/push/notify-chat-request` sends a VoIP
push alongside the ordinary one, and the astrologer gets the native full-screen incoming UI.
**Almost nothing new was needed** — `screenFor('chat')` already mapped to `VendorChatSession`,
`reqFromPayload` already set `table: 'chat_requests'`, `AppDelegate.mm` reports whatever
`callType` it is handed, and `pushTargetFor` already returned `voip_token`. The push was the
only missing piece.

- **KILL SWITCH: `app_settings.chat_callkit_enabled` set to `{"enabled": false}`.** One row, no
  deploy, no app update, no review. Apple intends VoIP pushes for calls and a chat arriving
  this way appears in the iPhone's call history, so this must stay one statement away.
  Cached 60s and **fails OPEN** — the whole reason it exists is that an ordinary notification
  could not be made to ring, so a transient blip must not silently drop the astrologer back
  to a notification they will not hear.

### EM1. The CallKit screen's text is ONE field, and it is native

iOS writes its own "app name + Audio" line from the provider configuration and **it cannot be
varied per call**. The caller name below it is the only text we control, and `AppDelegate.mm`
reads **`callerName` and nothing else** for both the handle and the localized caller name.
That is native, so the label has to be decorated SERVER-SIDE — which also means it ships
without a new build. Now "Chat from Ansh" / "Audio call from Ansh" / "Video call from Ansh",
set in `notify-chat-request`, `src/ringAstrologer.js` and the `/api/call/initiate` path.

> **`callerName` CANNOT SIMPLY BE RENAMED.** `/api/session/accept` echoes `reqBody.callerName`
> straight back in `navigationParams`, which becomes the chat/call screen's own header — so the
> astrologer would have landed in a consultation captioned "Chat from Ansh". The undecorated
> name travels alongside as **`callerRealName`**, and `reqFromPayload` prefers it, falling back
> to `callerName` so a call payload and any older bundle behave exactly as before.

### EM2. One bug behind "the popup goes invisible" AND "it keeps vibrating after I accept"

**Nothing ever removed a request from HomeScreen's `popupQueue` when it was handled OUTSIDE
HomeScreen.** That queue is emptied only by its own Accept button or by a socket cancellation,
and answering on the CallKit screen goes through neither. Since the ringtone is driven by
`popupQueue.length > 0`, the leftover entry meant the phone kept ringing after the chat had
opened, **and** the card went on rendering underneath whatever screen was on top — which is
what "the accept/reject popup gets invisible" actually was. One defect, two long-standing
symptoms that looked unrelated.

`callKeep` now emits `REQUEST_RESOLVED_EVENT` on answer and on decline and HomeScreen dismisses
the matching entry. **`stopRinging()` alone is not enough**: the queue effect re-arms on the
next state change, so the entry itself has to go.

### EM3. A cancelled request needs a poller, because the socket cannot be there yet

The socket path (`cancel_call` to `call_cancelled` to `dismissPopupIfMatches`) needs HomeScreen
mounted AND its socket already joined to the astrologer's room. **Neither holds in the case
CallKit exists for** — a VoIP push into a KILLED app, where the socket is still connecting and
Socket.io never replays what it missed. A customer cancelling within a second or two was simply
never heard, and the phone rang on for somebody who had already gone.

The ringing call now polls `/api/vendor/pending-requests` (the same endpoint HomeScreen's
catch-up uses) every 2.5s and ends itself once the request is no longer listed.
**Deliberately conservative:** a failed fetch returns nulls, which is indistinguishable from
"cancelled", so a disappearance only counts once the request has been seen at least once.
Otherwise one flaky poll would hang up on a real customer.

### EM4. iOS WILL NOT LET AN APP FOREGROUND ITSELF — and the function that pretends otherwise

Answering on the CallKit screen left the astrologer on the lock screen having to hunt for the
app; the consultation connected server-side, and while the app sat suspended a "network
problem" banner appeared about 30 seconds later for a connection that was fine.

**`RNCallKeep.backToForeground()` is literally an `isIOS` early return with no native
implementation.** The line meant to open the app has never done anything on iOS, and the
comment above it claiming otherwise was wrong. This is a platform rule, not a library gap —
which is also why VIDEO behaved identically; video gets no special privilege here.

What IS available is CallKit's own in-call banner, so the answered call is now **kept alive**
for every type, and tapping that banner opens the app. Chat was ending the call immediately,
which removed even that. **Chat has no `doEndCall`**, so `VendorChatSession.endSessionLocal`
closes it instead, or the call would outlive the conversation.

> **A test result is only valid once you know which bundle was running.** The owner reported
> "audio opens the app, chat and video do not", then later "none of them open", then finally
> "all three were working fine" — three different answers to the same question across three
> OTA bundles, because an iOS OTA needs TWO force-quit relaunches to take effect. Before
> theorising about a behaviour difference between screens, establish that both tests ran the
> same JS. Lock state matters too: iOS can foreground an app on answer from an UNLOCKED phone
> and cannot from a locked one.

### EM5. The brown band was a BLEND, which is why grepping for a colour never found it

A muted taupe band sat below the white card on Login and the OTP screen. Grepping for
`AstroMaroon` and for greys found nothing, through several rounds of guessing.

**Measured off the owner's screenshot by decoding the PNG: `#b29b93`, which is AstroMaroon
(`#592a19`) at about 45% over white.** Not either colour on its own — the screen ROOT showing
through a translucent layer in the gap below the card. The card carries `flex: 1` inside a
`flexGrow: 1` container and usually does reach the bottom; something intermittently shrinks
it (the `KeyboardAvoidingView`'s own padding is the likeliest).

Rather than win that argument, **the root is now white and the maroon belongs to the header
block that wants it**, so a gap is white on white and invisible whatever opens it.

> **Sample the pixels before theorising about a colour.** Two rounds were spent grepping for a
> colour that was never in the source.

### EM6. Both apps are WAITING_FOR_REVIEW (2026-10-29)

| | Apple ID | Version | Build | Release |
|---|---|---|---|---|
| Astrowani - Ask an Astrologer | 6826113999 | 24.1 | — | MANUAL |
| **Astrowani for Astrologers** | 6827442905 | **6.6** | **3** | MANUAL |

Astrologer build 3 (`CURRENT_PROJECT_VERSION` 2 to 3, `MARKETING_VERSION` still **6.6**) was
built from commit `90b01787`, the same commit the newest enabled 6.6 OTA bundle was built
from, so a reviewer sees the real app on first launch rather than the binary plus a patch.
Verified in the `.ipa` before upload: `iphoneos26.0`, `CFBundleVersion` 3, `UIDeviceFamily [1]`,
`aps-environment` production, `get-task-allow` false, no `ProvisionedDevices`,
`UIBackgroundModes` includes **voip**. Its `main.jsbundle` was also opened and confirmed to
carry the session's fixes — source being right does not prove the binary is.

App Review notes are **3,626 characters** (4,000 cap) and carry the demonstration video,
confirmed readable to an anonymous fetch. The reviewer astrologer was re-hidden before
submitting (`hidden_from_customers = true`; `/api/astrologers` went 58 to 57), because the
notes state it is kept out of public listings and that sentence had to be true.

> **"Add for Review" IS NOT THE SUBMIT.** It moves the version to `READY_FOR_REVIEW` and opens
> a **Draft Submission** panel; a second **"Submit for Review"** button inside that panel is
> what reaches `WAITING_FOR_REVIEW`. Stopping at the first button leaves a version that looks
> submitted and is not. Every step here was verified by reading `/iris/v1/...` back from the
> server rather than from the page, per EL.
>
> **The built-in browser pane has its own cookie jar and is NOT signed in to App Store
> Connect.** Use Claude in Chrome for ASC work; its Apple session restores itself. Do not try
> to sign in to Apple from the pane — that needs the owner's password and a 2FA code.

**Still open:** the demo login proven on a device for both apps; the "Exprienced" typo in the
WordPress site title; the boy/girl prediction screenshot still live on the Play listing; the
7-minute free-call copy against a database that still says 11; and
`MD files/astrologer-app-review-notes.txt` is deliberately **untracked** (it holds the video
link and this repo is public).

---

## Session 2026-10-29: the new website was built well and made invisible (EN)

Full measured audit: [`MD files/SEO-Audit-new-website-2026-10-29.md`](MD%20files/SEO-Audit-new-website-2026-10-29.md).
Every figure in it came from parsing all 24 pages, loading them in a real browser, reading the
HTTP headers and fetching both robots.txt files — not from reasoning about the code.

**The verdict in one line: the expensive half was already done and the cheap half was missing.**
The static pages are real server-rendered HTML with genuine content, clean heading hierarchy and
100% alt-text coverage — the thing most JS-heavy sites get wrong. But there was **no canonical
tag on any page, no Open Graph anywhere, no structured data on any static page, and no meta
description on 22 of 24**.

| | Before | After |
|---|---|---|
| pages with no meta description | 22 | 0 |
| pages with no canonical | 24 | 0 |
| pages with no Open Graph / Twitter | 24 | 0 |
| pages with no JSON-LD | 24 | 0 (of the indexable ones) |
| images with no width/height | 80 | 0 |
| favicon weight | 521 KB | 1.5 KB |
| service landing pages | 2 | 8 |

### EN1. THE DOMAIN LIVES IN ONE LINE — `SITE_BASE` in `aw/apply-seo.js`

The site is served from `shop.astrowani.com/test-site/` and moves to its real domain **at
launch, last** (owner's decision 2026-10-29). Every canonical, `og:url`, `og:image` and JSON-LD
`@id` is built from that one constant, so the move is: change the line, re-run the script,
commit. **A canonical pointing at the wrong host is worse than no canonical at all** — it tells
Google the real page lives somewhere else — which is why this is a script and not 24 hand-edited
`<head>` blocks. It **exits non-zero if a page exists with no entry in `PAGES`**, because such a
page silently gets nothing, which is the state the script exists to end.

Three scripts, all idempotent, all run from `astrowani-website/`:
- `aw/apply-seo.js` — titles, descriptions, canonicals, OG/Twitter, icons, manifest, noindex,
  and the JSON-LD graph. **Owns the `<title>` too**: a title and a description aimed at
  different intents is how a page ends up ranking for neither.
- `aw/apply-image-dims.js` — intrinsic `width`/`height` plus lazy-loading below the fold.
- `aw/make-icons.js` — favicon set, nav logo and the 1200×630 OG card, from `assets/logo.png`.
- `aw/service-pages.js` — generates the six service landing pages; `apply-seo.js` imports its
  `PAGES` for the titles, so neither file can drift from the other.

### EN2. The traps found, in the order they would bite somebody else

- **`robots.txt` ONLY WORKS AT A HOST ROOT.** While the site is at `/test-site/`, a crawler
  reads `shop.astrowani.com/robots.txt` — a Cloudflare content-signals file — and never sees
  ours. Its rules and its `Sitemap:` line do nothing today. The sitemap must be submitted by
  hand in Search Console until the domain move.
- **A MISSING URL RETURNS 200, NOT 404.** `GET /test-site/no-such-page-xyz` → `200 OK`. This is
  the most damaging single fault on the site: every typo and every crawler guess becomes a page
  Google may index, without limit. `404.html` now exists; **nginx still has to serve it with a
  404 status** — see `vps-deployment/website-nginx-seo.conf`, which also lifts the 4-hour cache
  on `?v=`-versioned assets. **NOT APPLIED — needs root on the VPS.**
- **`chat.html` and `call.html` are the LIVE CONSULTATION SCREENS, not landing pages**, and
  `robots.txt` stated the opposite *in writing* while the sitemap submitted both. Their entire
  content is "Connecting… / Mute / End chat / Billing is per minute from now"; neither has an
  `<h1>`. Indexed, Google could serve a page reading "Connecting…" for *chat with an
  astrologer*. Both are now `noindex`, disallowed, and out of the sitemap. **The real page for
  that intent is `consult.html`.** The blog agent's `chat`/`call` link targets pointed at them
  too and were repointed; a test now fails if any link target resolves to a noindex page.
- **44 MENU DESTINATIONS RESOLVED TO 5 INDEXABLE URLS.** 35 of the mega menu's entries are hash
  fragments (`calculators.html#numerology`) and **Google strips a fragment entirely** — it is
  not a URL and never was. The other 9 are query strings sharing one title and one H1. This is
  the single biggest finding of the audit and the reason the six service pages exist.
- **ADDING `width`/`height` WITHOUT `height: auto` SQUASHES EVERY IMAGE.** `style.css` had
  `img { max-width: 100%; display: block; }` with no height rule, so the attribute holds the
  height while max-width shrinks the width. `apply-image-dims.js` refuses to run if it cannot
  find that rule.
- **AND THE `?v=` BUMP IS LOAD-BEARING FOR THE SAME REASON, IN REVERSE.** The new HTML depends
  on the new CSS, and Cloudflare caches them independently — shipping without bumping would
  serve old CSS against new HTML and squash every image on the live site.
- **git checks these files out as CRLF; a script writing `\n` churns all 24 pages on every
  run**, a 24-line diff per page that changes nothing. It surfaced as "21 pages would change"
  for an edit touching 12. Both scripts now match the file's own endings.
- **A FOOTER PATTERN `index.html` DID NOT SHARE.** The footer pass reported "20 pages updated"
  and the homepage — the page that matters most — was not one of them. Found by reading the
  rendered DOM, not by trusting the count. **Check the homepage separately after any sweep;
  its markup differs from every other page.**
- **The misspelled `astrowani.com/astrologer-ragistration/` is the LIVE page** (200) while the
  correct spelling 404s. It appears in 20 links. "Correcting" them would break them — the fix
  belongs on the WordPress side.

### EN3. The six service landing pages

`kundli-reading` · `tarot-reading` · `numerology` · `career-astrology` · `vastu` · `lal-kitab`
— generated by `aw/service-pages.js`, ~450-510 words each, one H1, an FAQ block, breadcrumbs,
valid JSON-LD, priority 0.8 in the sitemap, and in the nav and footer.

- **EVERY ONE IS BACKED BY REAL COVERAGE**, checked against the live `categories` table before
  anything was written: Vedic Astrology 53 astrologers, Love 49, Business 47, Health 46,
  Marriage 43, Career 42, Palmistry 23, Vastu 20, Numerology 16, Tarot 13. **Lal Kitab had no
  category at all** and was built only after the owner confirmed the service is offered —
  **the category itself still needs creating in admin, with an icon** (every existing one has a
  JPEG in storage; a category without one renders blank in the app).
- **NOT DUPLICATED:** `marriage.html` keeps kundli matching and `panchang.html` keeps muhurat.
  Two pages chasing one phrase compete, Google picks one — often the wrong one — and both do
  worse than a single good page.
- **The prose was written, not pasted.** The supplied blueprint's long-form sections repeat the
  target phrases heavily and are in places ungrammatical ("So Astrowani explore to discover
  online astrology services"). Published as-is that reads as machine filler, which is exactly
  what Google's helpful-content systems demote — the opposite of what the keywords are for.
- **`FAQPage` schema is parsed from each page's own visible FAQ block**, not from a second
  list. Google requires the two to match; parsing what is rendered makes them unable to
  diverge. 24 question/answer pairs across 7 pages, each verified against the page's own
  rendered text with tags stripped.
- **`sameAs` is deliberately absent from the Organization schema.** The live WordPress site
  carries no social profile links at all — only one YouTube *video*, which is not a channel.
  A wrong `sameAs` misinforms the knowledge graph. Add real profile URLs when they exist.
  The postal address is omitted for the same reason.

### EN4. The blog agent's commercial keyword rotation

Owner's brief: three target keywords per article, nine a day across three articles, continuing
indefinitely. Implemented in `seo.COMMERCIAL` — 11 ordered link targets covering all ten
supplied keywords. Article N takes entries N*3, N*3+1, N*3+2 modulo the length, seeded by
`history.usedTopicKeys.size`, which only increases — so the rotation survives restarts and
never depends on the clock. Verified: 40 consecutive days each give **9 distinct** targets, and
every target is used within 14 days.

> **THE KEYWORDS ARE LINK TARGETS, NOT ARTICLE TOPICS, and that distinction is the whole
> design.** An article trying to rank for "vastu consultation" would compete with `vastu.html`,
> and at three posts a day that is a thousand competitors within a year — every one fighting
> the page that converts. Used as ANCHORS, the same thousand articles push authority toward it.
> Same keywords, same frequency, opposite effect. The agent's titles keep coming from its own
> 2,383-topic catalogue, which is what stops it duplicating itself for two years.

23 new checks (274 total), asserting the PROPERTY rather than the implementation, and **verified
to fail on two deliberate regressions** — freezing the rotation gives 2 failures, re-pointing
`chat` at the noindex page gives exactly 1.

### EN5. Other changes the same day

- **The light/dark toggle is gone; the site is dark maroon only** (owner's decision). It lived
  in FOUR places — the desktop nav button, its handler, the mobile drawer button and the drawer
  handler — **plus the inline boot script in every page's `<head>`**, which is the one that
  mattered: left in place, anyone whose `localStorage` still held `astro-theme: 'inverted'`
  would have kept the light theme forever with no button to change it. The
  `[data-theme="inverted"]` CSS is deliberately left in both stylesheets; it cannot activate
  without the attribute, and keeping it makes this reversible in one commit.
- **The homepage** H1 now reads "Guidance from **Verified** Astrologers" (keyword #1; "real"
  ranks for nothing), its concern cards resolve to the service pages for 7 of 10 categories,
  and a 3-section content block before the FAQ carries 13 contextual links and takes the page
  from ~900 to 1,373 words. **Health is deliberately untargeted** — a "your money or your life"
  topic held to a far higher bar, and the Wani Shop health claims already had to be reworded
  once for the App Store (`fc964c0`).

### Still open on the website (owner)

> **MOSTLY CLOSED — READ EQ BELOW BEFORE ACTING ON THIS LIST.** Six of the nine were
> done on 2026-10-30: the nginx work, the Hindi URLs and hreflang, the Palmistry page,
> the blog-agent timers (already stale here — see EO4), the robots.txt, and Palmistry
> in the sitemap. What is genuinely left is the DOMAIN MOVE, Search Console, the Lal
> Kitab category and the promotional artwork that still shows 11 minutes.

- **`vps-deployment/website-nginx-seo.conf` — NOT APPLIED.** 404 status and cache headers.
- **The domain move**, last, before launch. Then `BLOG_SITE_BASE_URL` and a one-off UPDATE over
  `blogs.content_en`/`content_hi`, whose internal links are absolute and point at the test path.
- **Submit the sitemap in Search Console** once the site is on its final domain.
- **Lal Kitab category** in admin, with an icon, then tag astrologers.
- **The blog agent timers were never installed** (`blog_agent_config` says enabled, 4 runs ever,
  last 2026-10-13, and `systemctl list-timers` on the VPS shows nothing). It is configured
  correctly and writes nothing until `vps-deployment/blog-agent/install.sh` is run as root.
- **Hindi has no URLs and no `hreflang`** — it is a client-side dictionary swap in `script.js`,
  so every Hindi query can only reach an English page. The largest single lever left, and the
  only item here that is days rather than hours.
- **Palmistry** has 23 astrologers, no page and no keyword.
- **The website still says 11 and 12 minutes** for the free call (`about.html` twice,
  `index.html` plus `assets/promo-free-11min-woman.webp`) while the database, the customer app
  and the blueprint all say **7**. Owner's decision: fix it last, before launch.

---

## Session 2026-10-29 (later): the VPS work — and the agent that could never have run (EO)

Three things applied on the server, and one discovery that mattered more than the other two.

### EO1. Getting root, and why the `deploy` user is not enough

`ssh -i ~/.ssh/astrodilip_deploy -p 2222 deploy@76.13.243.165` works, and that user has exactly
**one** sudo right — `sudo -n -l` prints it in full:

```
(root) NOPASSWD: /usr/bin/systemctl reload nginx
```

It cannot write `/etc/nginx`, cannot run `nginx -t`, and cannot install a systemd unit. CLAUDE.md
contradicted itself on this (DP says no sudo, the 2026-09-25 investigation says ufw/tcpdump are
allowed); **the list above is the live answer, so read it rather than trusting either note.**

Root comes from **hPanel → VPS → Manage → Web console**, which logs straight in as root. It is
xterm.js and typing into it works, but `get_page_text` on that tab can hang for its full 45s
timeout — screenshots are the reliable read. The terminal also needs a click to take focus
before the first keystroke.

> **A `curl` FROM the VPS to its own sites returns 000.** `snippets/astrowani-cloudflare-only.conf`
> allows only Cloudflare's ranges, and 127.0.0.1 is not one of them. Port 80 additionally 301s to
> HTTPS, so a quick `curl http://127.0.0.1/...` looks like a redirect and a `curl -k https://...`
> looks like a dead server. **Verify anything user-facing from OUTSIDE the box**, through the real
> hostname.

### EO2. The 404 cause was one line, and it belonged to the shop

`GET /test-site/no-such-page-xyz` answered **200** because the website is served inside the
shop's server block, which ends:

```nginx
location / {
    try_files $uri $uri/ /index.html;   # correct for the SHOP, wrong for the site under it
}
```

A SPA fallback is right for `astrowani-shop` and wrong for `astrowani-website` beneath it: every
typo and every stale link became a page Google is entitled to index, without limit.

**Fixed in `/etc/nginx/sites-available/astrowani-shop`** with a `location /test-site/` block
placed BEFORE `location /` (longest-prefix wins, so the shop is untouched), plus an internal
`404.html` and two regex locations giving the versioned CSS/JS `immutable` and images a week.
The config is backed up as `astrowani-shop.bak-<timestamp>` in the same directory; `nginx -t`
passed before the reload. **This change is NOT in the repo** — `vps-deployment/website-nginx-seo.conf`
is the generic version of it and the live file is the authority.

Verified from outside afterwards: missing page **404** with the styled page, real page 200,
homepage 200, shop root 200, `style.css?v=50` immutable, `vastu.html` no-cache.

> **A first read of the cache headers showed nothing on the CSS.** That was the uncached request
> racing the measurement, not a missing directive — the second read showed it. Re-read before
> reporting a header as absent.

### EO3. THE BLOG AGENT COULD NEVER HAVE RUN ON THIS VPS

Its first `require` died:

```
FATAL: Node.js 20 detected without native WebSocket support
```

The box runs **v20.20.1**, `@supabase/realtime-js` reaches for a global `WebSocket` at import, and
**every systemd run the installer schedules would have failed before doing anything.** The
installer had never been run, which is exactly why nobody had seen it — the agent was written,
tested, documented and shipped, and would have produced nothing but failed units.

> **CLAUDE.md's standing rule said "never fix this in repo code; it doesn't affect the VPS's
> actual Node version situation". THAT WAS WRONG.** It is the VPS's Node version that breaks it.
> The note was written about booting `index.js` locally and was never re-checked against the one
> script that actually runs there. Fixed in `scripts/runBlogAgent.js` (commit `761a4a1f`) with
> three guarded lines using `ws`, which is already a transitive dependency so nothing is installed.

### EO4. The install order, which is the part that would have published by accident

**`app_settings.blog_agent_config` was `{"enabled": true}`** — set during the 2026-10-13 build and
never turned back off. `install.sh` ends by printing "The agent is still DISABLED in the database",
which was true when it was written and false here. Running it first would have armed three timers
against a live `enabled: true` and published within hours.

**So: disable FIRST, install second.**

```
node --env-file=.env scripts/runBlogAgent.js --disable     # before anything else
bash vps-deployment/blog-agent/install.sh
```

State now: three timers installed and armed — `astrowani-blog-morning/midday/evening.timer`,
03:30 / 09:30 / 17:30 IST — and the agent **OFF**. The timers fire and exit immediately while the
flag is false, which is the designed resting state.

**The image provider is now set — `UNSPLASH_ACCESS_KEY`** (2026-10-29, later the same day).
`--status` had reported `image providers none set`, so every article would have published with
a locally generated gradient card. The key existed in the LOCAL repo `.env` all along and had
simply never been pushed — there was no GitHub secret for it either. `set-backend-env.yml`
already listed both `PEXELS_API_KEY` and `UNSPLASH_ACCESS_KEY` as optional keys, so it took a
`gh secret set` plus one run of that workflow, with no code change.

> **Unsplash asks for attribution and Pexels does not**, which is why `images.js` tries Pexels
> first. With only Unsplash configured, `images.creditHtml` appends a visible credit under
> every article that uses one of its photographs. A free `PEXELS_API_KEY` would remove that.

### EO5. The admin switch

`GET`/`PATCH /api/admin/blog-agent` plus `astrowani-admin/src/components/BlogAgentCard.jsx`, shown
at the top of the **Blogs** page — next to the list of what the agent produced rather than on a
page of its own. Shows ON/OFF, how many published in 24 hours, and the last ten runs with their
status and rejection reasons, because **a quiet agent and a broken one look identical otherwise**
(the same failure mode already recorded for `astrologerFanout`).

- **A switch, not a "run now" button, on purpose.** The timers fire whatever the flag says, so
  turning the agent on IS only this flag, and turning it off stops the next article without
  anybody touching the server.
- **It does not use the generic `PATCH /api/admin/settings`.** That route stores `String(value)`
  and would happily write `"[object Object]"` into the one setting that starts a publishing bot.
  The dedicated route takes a real boolean only and **MERGES** rather than replaces — the row also
  carries `articlesPerRun`, `maxPerDay` and the quality limits, and a replace would silently reset
  them to code defaults.
- Switching it ON asks for confirmation and states plainly that nobody reviews the articles first.

Verified in the live admin: the card renders `OFF`, reports 0 published in 24 h, and lists the
four runs from 2026-10-13 including the rejected Mangal Dosh attempt.

---

## Subsystem added 2026-10-30: the website finally measures something (EP)

### EP. PostHog on the website — one project, two surfaces, the app's own event names

The 2026-10-29 audit's A1 ("Search/traffic/conversion data unavailable") was literal: a
grep for `googletagmanager`, `gtag(`, `plausible`, `clarity.ms` and `G-XXXXXXXX` across
every HTML and JS file in `astrowani-website` returned **nothing**. The site had no
analytics of any kind.

**It is PostHog, not GA4, and two facts decided that before any code was written:**

1. **The Privacy Policy already named PostHog** and named no Google Analytics. Adding GA4
   means editing a live legal page (and those edits are still pending on the CO Phase 1
   checklist); adding PostHog meant widening four words — "app usage analytics" to **"app
   and website usage analytics"**, in `privacy-policy.html`, `hi/privacy-policy.html` and
   the `hindi-strings.json` key that regenerates the Hindi page.
2. **The admin dashboard IS PostHog** — `postHogRoutes.js`, `journeyRoutes.js`,
   `birdEyeRoutes.js`, `freeCallAnalyticsRoutes.js` and the Excluded-from-analytics
   feature all query this one project. GA4 numbers would land where nobody looks.

| Piece | Where |
|---|---|
| `aw/analytics.js` | init, super properties, identity, `track()`, the two delegated clicks |
| `aw/analytics-scrub.js` | **pure** — the URL allowlist and the property filter |
| `aw/test-analytics-scrub.mjs` | 50 checks, no browser, no network |
| `aw/vendor/posthog-1.438.12.js` | the SDK, vendored |
| event call sites | `boot.js`, `auth.js`, `consult.js`, `wallet.js`, `chat-page.js`, `call-page.js`, `blog.js` |

**Things that are load-bearing — do not "simplify" them:**

- **THE EVENT NAMES ARE THE APP'S, DELIBERATELY.** `recharge_started`, `wallet_recharged`,
  `chat_initiated`, `chat_started`, `chat_ended`, `call_initiated`, `call_connected`,
  `call_ended`, `consult_cta_click`, `consult_blocked`, `login_otp_sent`,
  `login_completed`, `signup_completed`, `login_failed`, `blog_opened`, `language_toggled`.
  The website is a second SURFACE on the same funnel, so the existing dashboards pick it up
  as a breakdown instead of needing charts of their own. Inventing `web_recharge_start`
  would produce a second set of numbers that never reconciles with the first.
  Only two names are new, because the apps cannot see them: **`recharge_abandoned`** (the
  Razorpay sheet closed without paying — the apps' checkout is native) and
  **`app_store_click`**.
- **`app: 'website'` + `environment` are registered as SUPER PROPERTIES.** Every HogQL
  query in the admin backend filters `environment = 'production'`, so an event without it
  is invisible to every chart — the app lost 873 events exactly that way. `environment` is
  decided from the HOSTNAME, synchronously, before the first event, and the stored
  `aw_analytics_env` override may only **downgrade** production to test. The reverse is
  what let the app count emulator sessions as real traffic and move its measured
  call-failure rate from 9.7% to 14.3%.
- **`shop.astrowani.com/test-site` reports `production`**, whatever the path is called —
  it is the live website. Only a developer machine reports `test`. This is also why the
  eventual move to astrowani.com needs no change here.
- **THE URL SCRUB IS NOT PARANOIA.** PostHog stamps `$current_url`, `$referrer` and the
  initial person properties onto every event, so one personal value in one URL is one
  personal value on every event of that session. `URL_PARAMS_KEPT` is an **allowlist** of
  the eight content selectors the site actually reads (`slug`, `id`, `cat`, `type`, `mode`,
  `astrologer`, `page`, `lang`); anything else — now or added later — is dropped, including
  inside `$set` / `$set_once`.
- **`SENSITIVE_KEY` matches `name` as a SUBSTRING, not a word.** It was `\bname\b` first,
  and `_` is a word character, so **`customer_name` sailed straight through** the guard
  that exists to stop exactly that. A call site naming an astrologer sends
  `astrologer_id`.
- **The vendored build is `module.slim.no-external.js`, and all three words matter.**
  "no-external" is what stops the SDK fetching further bundles from
  `us-assets.i.posthog.com` at runtime; the full build would reintroduce a third-party
  script host. The version is in the FILENAME, so the file is immutable and
  `aw/bump-version.js` deliberately does not rewrite that import.
- **`advanced_disable_flags`, not `advanced_disable_decide`** — the SDK warns the latter is
  deprecated and will be removed in a major version.
- **The scrub lives in its own module so it can be TESTED.** `analytics.js` needs
  `location` and `localStorage` at import time, so none of it is reachable from Node.
  The test imports a temporary `.mjs` copy because this directory cannot carry
  `{"type":"module"}` — `apply-seo.js`, `bump-version.js` and `make-hindi-pages.js` sit
  beside it and are CommonJS — and renaming the module to `.mjs` would be worse, since
  `bump-version.js` only versions `.js` imports and the browser would cache it forever.
- Autocapture, session recording and surveys are **off**; the SDK loads on
  `requestIdleCallback` after `load`, with events queued (bounded at 50) until it is up.

### Verified 2026-10-30
- `aw/test-analytics-scrub.mjs` **50/50**, every drop paired with a keep — a scrubber that
  returned `{}` for everything would otherwise pass every "does not leak" assertion and
  silently turn analytics off. **Verified to FAIL on three deliberate regressions:**
  allowlist disabled (9 failures), `name` back to a `\b` boundary (3, naming
  `customer_name` and `astrologer_name`), `sanitiseProps` dropping everything (27).
- **In a real browser** against `dev-server.js`: the vendored SDK serves from our own
  origin, PostHog initialises with `app: "website"` and `environment: "test"` in its
  persistence, and a `$pageview` reaches `https://us.i.posthog.com/e/`. Driving the real
  `scrubEvent` on a page loaded as
  `about.html?slug=keep-me&phone=…&otp=…&session=abc` returned `about.html?slug=keep-me`
  for both `$current_url` and `$initial_current_url`, with `customer_name` and `phone`
  dropped while `astrologer_id` and `amount` survived.
  (The payload bytes on the wire could not be read: posthog-js holds its own `fetch`,
  `console` and transport references from init, so patching any of them afterwards sees
  nothing. The Node suite is what covers the payload.)
- `apply-seo.js --check` **0 pages would change**; `make-hindi-pages.js` round-trips with
  only the one intended privacy-policy line changed; 52 pages of JSON-LD still parse with
  **0 invalid blocks and 0 FAQ text mismatches**; `hindi-strings.json` still **1,173
  entries**; every asset reference at `?v=55` with no `?v=50..54` anywhere.
  (Both numbers are a record of THAT commit and have moved since: the site is at
  **`?v=58`** with **1,203** Hindi strings as of the same evening — see EQ.)

**Not yet done, and the other half of A1: Search Console.** Verifying `astrowani.com` as a
Domain property is a browser job on the owner's account, and worth doing **before** the site
move so there is a baseline of the WordPress site's existing queries. Also still true: the
site has **no consent banner** (the policy's cookie section covers India; the EU is a live
question, since the 27 EU states were removed from the App Store but the website is still
reachable from there).

---

## Session 2026-10-30: deployed, measured, and the shift nobody on wifi could see (EQ)

Everything from EP and from the 2026-10-29 audit is now **live**. This section is what
happened after it shipped, and two of the four things in it were found only because the
deploy forced a real measurement.

### EQ1. The generators now have an ORDER, and getting it wrong is silent

`aw/` holds five generators. They must run in this order, because each consumes what the
previous one wrote:

```
node aw/apply-roster-reserve.js   # min-heights, from the roster count
node aw/apply-srcset.js           # srcset on the ROOT pages only
node aw/bump-version.js <N>       # ?v= on root html + aw/*.js imports
node aw/make-hindi-pages.js       # regenerates hi/ FROM the root pages
node aw/apply-seo.js              # the /hi/ pages have no SEO block until this runs
```

**`make-hindi-pages` copies the root pages, so anything that must reach Hindi has to be
written before it.** `apply-srcset` only touches root `.html`; `bump-version` only touches
root `.html` plus `aw/*.js` — neither knows `hi/` exists. Running the Hindi build first
produces 28 pages missing whatever you just added, and nothing errors.

`make-hindi-pages` prints `NOW RUN: node aw/apply-seo.js` for the same reason, and that is
not advice: it strips the SEO block as it regenerates.

> **A generator that is not idempotent lies about its own state.** `apply-roster-reserve`
> reported "would change: 2 pages" on every run until the block was built with the FILE's
> own line endings rather than a bare newline — these pages are checked out CRLF, so a
> re-written block differed from the identical one already there. The same CRLF trap as EN2,
> in a new place. Every generator here must report 0 on a second run; if one does not, that
> is the bug, not a quirk.

### EQ2. CLS 0.967 — and it was invisible to everyone who tested it

Lighthouse on a GitHub runner with simulated mobile throttling, the first real Core Web
Vitals this project has ever had:

| page | CLS before | after | score |
|---|---|---|---|
| consult.html | **0.967** | 0.023 | 73 → 93 |
| astrologers.html | **0.959** | 0.021 | 74 → 94 |
| an article | 0.206 | **0.000** | 82 → 92 |

The target is 0.1. Both grids ship EMPTY — the HTML holds a comment where the cards go —
and `script.js` fills them from `astrologers-data.js` once 119KB of JavaScript has parsed.
Until then the grid is zero pixels tall, so everything below is shoved down by the full
height of the roster: **over 23,000px at phone width**.

> **THE PART THAT MATTERS: on a fast connection the measured CLS is EXACTLY 0.** Confirmed
> in a real browser against the live site. The shift only exists under throttling — so it
> only ever happened to people on Indian mobile data, and never to anyone testing on wifi.
> Neither the audit nor a local browser pass could see it. **A layout-shift number from an
> unthrottled machine is not evidence of anything.**

`aw/apply-roster-reserve.js` writes a `min-height` per breakpoint, counting astrologers from
the snapshot so it stays right as the roster changes; the card heights were measured off the
live site at 1440/700/375px. `min-height` applies only while content is SHORTER, so once the
real cards render it stops mattering and no gap can persist — which is also why
over-reserving slightly is free and under-reserving is not.

**min-height rather than skeleton cards** because card heights are content-driven and vary
330–397px; placeholders would have to guess each one and would shift anyway.

**The article page was a different cause, and the first guess was wrong.** Reserving the
related-articles block moved it 0.206 → 0.188, i.e. barely. The actual cause was
`.blog-hero-image`: `width: 100%` with `max-height` and **no intrinsic dimensions**, so it
is zero pixels tall until the bytes arrive. A fixed `height` (the `object-fit: cover` was
already there) took it to **0.000**.

### EQ3. The nginx blog routes — shipped on 2026-10-29, dormant until today

`c4b04a13` added server-rendered blog pages and they did nothing, because the live nginx had
no route to them: the test site still served the empty `#blog-post-root` shell. That is **B2
in the audit, the single biggest technical item in it**, sitting inactive for a day.

Applied by `.github/workflows/apply-nginx-blog-routes.yml` — manual trigger, backup,
`nginx -t` gate, restore-on-failure, idempotent. **A workflow rather than the hPanel root
console**, because a console session leaves no record, cannot be reviewed before it runs and
cannot be repeated. Both files it uses are in the repo:
`vps-deployment/nginx/blog-locations.conf` and `vps-deployment/scripts/apply-blog-locations.sh`.

> **The `deploy` SSH user can READ `/etc/nginx/sites-available/astrowani-shop` even though it
> cannot write it.** That is what made this safe: the live file was pulled down, diffed
> against the repo mirror, and the splice dry-run against a copy of it BEFORE anything ran on
> the server — braces 14/14, all 8 Certbot lines intact, the `/test-site/` 404 fix untouched,
> 4,098 → 5,781 bytes. Do that before any future nginx change; it costs one SSH call.

Verified from outside: article 200/19,068 B with its own `<h1>`, an article-specific
canonical, `og:title`, `og:url` and Article JSON-LD **in the initial HTML**; archive
200/52,384 B; the Hindi article serving its Hindi title; an unknown slug a real **404**.
Previously: the generic "Blog — Astrowani" title, a canonical pointing at the bare template,
and **zero `<h1>`**.

### EQ4. robots.txt was a FILE, not an nginx problem

`shop.astrowani.com/robots.txt` answered 200 `text/plain` with Cloudflare's content-signals
policy **followed by the shop's entire index.html, ending in a closing html tag** —
Cloudflare prepends its managed block and proxies the origin, and the origin had no
robots.txt so the SPA fallback answered.

**No nginx change was needed.** `location /` already ends in `try_files $uri $uri/
/index.html`, so a real file is served before the fallback — confirmed against the live site
rather than assumed (`/store.css` sits in the same directory and returns 200 `text/css`). So
it lives at **`astrowani-shop/robots.txt`**, which `deploy-shop.yml` copies into the webroot:
version-controlled, reinstated by every deploy, no root needed.

> **The two robots.txt files must express the same policy from different roots**, and
> `scripts/testBlogAgent.js` now asserts their Disallow sets match. It failed on its first
> run — the new file blocked `/hi/chat.html`, `/hi/call.html` and `/hi/wallet.html`, none of
> which exist, because `make-hindi-pages` translates landing pages only.

### EQ5. Measuring Core Web Vitals at all

`.github/workflows/lighthouse.yml` (manual, five URLs, reports kept 14 days) plus
`.github/scripts/lighthouse-summary.js`.

It runs on a runner because this machine cannot do it: **PageSpeed answers 429 with
"Quota exceeded for quota metric 'Queries' and limit 'Queries per day'"** — the shared
anonymous quota, spent, across four attempts over two days — and a local Lighthouse crashed
Chrome twice (`ERR_INSUFFICIENT_RESOURCES`, then a DevTools timeout). Even working, the
numbers would describe this ISP, per the 2026-09-25 finding.

> **Run it twice before concluding anything.** Across two post-fix runs consult's LCP read
> 2268ms then 2608ms, with TTFB 321ms then 641ms. The pages sit ON the 2500ms line and the
> origin's response time decides which side. **TBT is the lab stand-in for INP and is a
> different metric**; INP and CrUX need Search Console and cannot be produced here.

### EQ6. Everything else that shipped today

- **srcset and image weight.** `aw/make-image-variants.js` + `aw/apply-srcset.js`, 18
  variants, density descriptors for the fixed-size images and width descriptors for the one
  fluid one. The shop cards are CSS backgrounds so srcset cannot reach them — resized in
  place, 592KB → 187KB — and `zodiac-wheel.png` has REAL transparency (min alpha 0, checked
  with `stats()` per EC) so it stayed PNG and was palette re-encoded, 156KB → 52KB.
  Homepage images at 375px: **757KB → 247KB**.
  > **A file resized IN PLACE keeps its URL, so Cloudflare never refetches it.** Measured
  > after the deploy: the edge still served 159,772 / 288,023 / 180,637 / 137,827 bytes at
  > `Age: ~52,000s` while the origin served 52,989 / 82,525 / 70,583 / 37,385. **A purge of
  > those four URLs is still outstanding**, and the durable fix is versioning image URLs the
  > way `style.css?v=` already works.
- **`palmistry.html`**, the seventh service page, EN + HI, backed by the 23 astrologers
  really in that category. 30 new Hindi strings → **1,203**.
- **`<main id="content">`** on `index.html` and both article templates. It was never
  site-wide: 51 of 58 pages already had one.
- **Editorial credibility.** Two new gate rules — `KEYWORD_STUFFED` (a pasted search phrase;
  it deliberately does NOT match "talk to an astrologer online in India", an ordinary
  sentence an earlier pattern rejected) and `VAGUE_SOURCE` ("ancient texts say", while a
  named text passes). Articles now show **"By Astrowani"** and an Updated date — the
  ORGANISATION, never an invented reviewer, because nobody reads these before they publish.
  Two published articles were corrected in production; 8 scanned, 0 violations left.
- **A stale assertion had been failing unnoticed**: `testBlogAgent`'s "degraded sitemap"
  check compared one url entry per static page against a sitemap that has emitted a second
  one per translated page since the Hindi URLs landed — 48 against 24. Now computed.

### Still open after today (and this list IS current)

1. **The Cloudflare purge** of the four resized assets, above. Owner's dashboard.
2. **The blog agent is OFF** (`app_settings.blog_agent_config`). Timers armed; nothing
   publishes until the admin switch is flipped.
3. **`assets/promo-free-11min-woman.webp` still SHOWS 11 minutes** on both homepages, under
   alt text that correctly says 7. Artwork, not code.
4. **The Lal Kitab category** in admin, with an icon, then astrologers tagged. `name_hi` is
   लाल किताब. Production has 10 categories, all with icons, and none is Lal Kitab.
5. **Search Console** — the owner's browser, and the only route to CrUX and INP.
6. **LCP**: homepage 3937ms and the blog listing 2998ms against a 2500ms target, with TTFB
   640–1630ms. That is load time and the Cloudflare-to-origin leg, not layout — it overlaps
   with the purge and with the Argo/Tunnel question in the 2026-09-25 notes.
7. **The domain move**, unchanged and still last.

---

## Subsystem added 2026-11-07: the notification platform (ER)

Full audit, the research it was built against and the measured numbers:
[`MD files/Notification-System-Audit-and-Design-2026-11-07.md`](MD%20files/Notification-System-Audit-and-Design-2026-11-07.md).

### ER. The number that started it

**A broadcast to "All Customers" reaches 289 phones out of 4,857. Six per cent.**
Measured on production 2026-11-07. The admin page had always shown it honestly
("289 can receive a push") while the history table said "4,849 recipients" beside it.

```
live customers                   4,857
 ├─ holding a usable FCM token     289   ← everyone a push can reach
 ├─ marked "app removed"         2,156
 └─ no token, no recorded reason ~2,412
```

The 2,156 are real and were dated precisely: a broadcast on 5 Nov 16:53 failed 2,126
tokens, the 6 Nov 11:46 one failed 2,153, and `push.js`'s deliberate
**two-sightings-five-minutes-apart** guard then cleared 2,119 of them between the two.
The 6 Nov 15:59 send failed only 42. **That guard worked exactly as designed; what
happened on those two days is the first time anybody measured the truth.** Before
5 Nov the reported reach was ~2,400 and roughly 88% of it was fiction.

> **THE ~2,412 WITH NO TOKEN AT ALL ARE THE POINT.** Four completely different
> realities — never asked, tapped "Don't allow", granted but the token never arrived,
> granted then switched off in Settings — were a single undifferentiated bucket,
> because nothing anywhere recorded any of them. Only "uninstalled" was answerable.
> `customer_devices.permission_status` is what changes that, and **it is only ever
> populated by the apps**, so the number stays mostly "never registered" until the
> customer OTA lands and people open the app.

### What was missing, and is now built

| | Before | Now |
|---|---|---|
| devices per customer | ONE `customers.fcm_token` column | `customer_devices`, like `vendor_devices` |
| permission state | nothing | granted / denied / blocked / undetermined, with dates |
| language | nothing (1,198 translated strings, one-language sends) | `customer_devices.locale`, and Hindi copy per campaign |
| images | none, ever | Android + in-app now; iOS needs an NSE (none exists) |
| deep links | `data` NULL on all 15,468 rows | `deep_link`, against an app-side ALLOWLIST |
| tracking | FCM's accept count | `notification_sends`: one row per person, sent/delivered/opened/clicked |
| scheduling | none | `scheduled_at` + a worker |
| automations | none | 10 seeded, **all off** |
| frequency cap / quiet hours / preference centre | none | all three |
| A/B | none | weighted variants, arm chosen from the recipient's own id |
| the in-app list | admin broadcasts only (3 types in 15,468 rows, 0.17% read) | every campaign lands there with a destination |

| Piece | Where |
|---|---|
| `sql/notification_platform.sql` | 6 tables + columns on `notifications`. **APPLIED 2026-11-07.** |
| `sql/notification_audience.sql` | `notification_audience(jsonb)` + `notification_reach_summary()`. **APPLIED.** |
| `src/notifications/{db,devices,targeting,sender,automations,worker,routes}.js` | the service |
| `src/push.js` | `imageUrl` / `collapseKey` / `ttlSeconds`, and per-device dead-token marking |
| `astrowani-admin/src/pages/NotificationCenter.jsx` | Compose / Campaigns / Automations / Templates / Reach |
| customer `src/utils/notificationDevice.js` | device id, permission probe, tracking, deep-link allowlist |
| customer `src/screens/drawerScreens/NotificationSettings.js` | the preference centre, EN + HI (23 keys each) |
| `scripts/notificationPlatformCheck.js` | **113 checks** |

### Things that are load-bearing — do not "simplify" them

- **`transactional` IS NEVER GOVERNED.** No quiet hours, no frequency cap, no
  category opt-out. A chat request, a call, an order update and a support reply have
  to arrive; holding one back means a customer missing a consultation they paid for.
  `GOVERNED` in `targeting.js` is the whole rule, and the suite asserts an opt-out
  does **not** stop a transactional send (and fails when `transactional` is added to
  that set).
- **THE OLD PATH IS UNTOUCHED AND STILL LIVE.** `src/notificationRoutes.js`'s
  `preview` / `send` / `history` are what the Quick Push page calls and what all 46
  prior sends went through. This is additive. **The new preview is
  `/api/admin/notifications/audience-preview`, NOT `preview`** — both modules share
  the `/api/admin/notifications/*` prefix, Express serves whichever registered first,
  and the old one does, so the new page would have read `wouldReach` as undefined and
  shown a reach of zero for every audience with nothing erroring. The harness now
  mounts **both** modules in index.js's order for exactly this reason.
- **`notification_audience` MUST BE PAGED, and the comment that said otherwise was
  wrong.** PostgREST's `db-max-rows` is 1000 on this project **and a set-returning
  function is no exception**: an audience of 4,858 came back as 1,000 with no error.
  The same defect `recipients.js` exists to kill. The function carries `order by c.id`
  because paging without a deterministic order can miss or repeat rows.
- **`array_agg(col order by (col is null), last_seen_at desc)`**, not `nulls last`.
  `NULLS LAST` applies to the ORDER BY key, not to the aggregated column, so a
  customer's newest device winning with a NULL locale erased a locale an older device
  had reported — a Hindi reader got the English copy.
- **The legacy `customers.fcm_token` fallback is for ASTROLOGERS ONLY.** It is written
  at login and knows nothing about the OS permission, so for a customer it bypassed
  the entire device table: a personal send to someone whose every device had
  permission *denied* went out anyway.
- **Suppressions are RECORDED with a reason, never dropped** (`no_device`,
  `opted_out`, `quiet_hours`, `frequency_cap`, `cooldown`, ...), and the
  nobody-to-send-to return carries the same breakdown as a normal send — it used to
  omit it, which is the one case where the reason is the entire answer.
- **Claims are conditional DATABASE updates, set before any other await.**
  `deliverCampaign` claims on `status in ('draft','scheduled')`; `runDueAutomations`
  claims on `next_run_at <= now()`. A JS check-then-write would let two ticks through,
  and for an automation that means everybody gets it twice. Plus
  `uq_notification_sends_campaign_{customer,astrologer}`.
- **Enabling an automation does NOT fire it.** The first tick only computes
  `next_run_at`, so switching on the weekly horoscope at 3pm on a Thursday schedules
  Monday rather than blasting 5,000 people. Every automation also has
  `cooldown_days` (a condition that stays true cannot re-send) and `max_per_run`.
- **The worker runs only where `ENABLE_SESSION_MANAGER === 'true'`**, reusing the flag
  that already means "this process is the real production one", so a laptop that boots
  `index.js` by accident cannot fire a campaign at 4,857 people. `NOTIFICATIONS_WORKER=off`
  is the kill switch. pm2 is fork mode, so there is exactly one worker.
- **`recharge_abandoned` has `delay_minutes` 0 on purpose** — the 30-minute wait is the
  worker's sweep window (`ABANDONED_MIN_AGE_MIN`), because "did they pay" can only be
  answered once that time has passed. Stacking both would make it an hour late.
- **No send id travels in the push payload.** Tracking resolves the row from
  `campaign_id` + the JWT's customer, which is what lets one identical message go to
  500 phones in a multicast instead of one per person — and means a phone cannot claim
  somebody else's open. The first timestamp per stage wins; `open_count` carries repeats.
- **`android.notification.imageUrl` is attached ONLY when a top-level `notification`
  already exists.** Adding it to a data-only message converts it into a notification
  message, which stops Android calling `setBackgroundMessageHandler` — the handler that
  draws Accept/Reject on a chat request and starts the ringtone service. That is the
  trade the 2026-10-26 iOS fix had to avoid and it must not be re-made for a picture.
- **The deep link is an ALLOWLIST** (`DEEP_LINK_SCREENS` in the customer app).
  `navigate()` with an unknown name does nothing visible, so an admin's typo would
  produce a notification that opens the app and then sits there. Keep it in step with
  `DEEP_LINKS` in `NotificationCenter.jsx`.
- **Every automation's copy and filters live in the database, which is the authority** —
  the same trap as the free-call duration (DR) and the Dakshina ladder (DU). Editing
  `sql/notification_platform.sql` changes nothing that is already applied.

### Verified 2026-11-07 — 113/113 against the live database
`scripts/notificationPlatformCheck.js` (`node --env-file=.env scripts/notificationPlatformCheck.js`).
`index.js` is **never booted**; only the two notification route modules are mounted on a
bare Express app on an **ephemeral** port. `sendPush` is stubbed before `sender.js` ever
reads it, returning FCM-shaped per-token responses so the delivery accounting is still
exercised, and every campaign names one synthetic customer (`9123450002`) explicitly.

Every refusal is preceded by a **positive control** — the same campaign is asserted to go
out before quiet hours, the cap and the opt-out are tested, and again afterwards — because
a governor that held everybody back would otherwise pass every "was suppressed" assertion.

> **A SUITE WHOSE RESULT DEPENDS ON THE WALL CLOCK PROVES NOTHING.** The first run
> failed sixteen assertions at once while the code was right: the platform's default
> quiet window is 22:00-08:00 IST and the run was at 03:00. Campaigns in this suite now
> set `respect_quiet_hours: false` except in the one case that tests it, and that case's
> control uses a ZERO-WIDTH window (`start === end`) rather than null, because null falls
> back to the platform default and is therefore still quiet at 3am.

> **The suite was verified to FAIL on four deliberately introduced regressions**, which
> is the only reason to trust the 113: restoring the customer `fcm_token` fallback (1
> failure), un-paging the RPC (3), governing `transactional` (1), and renaming the new
> preview back onto the old path (4). It also caught **four real bugs** on its first run
> — the paging cap, the NULL-locale ordering, the permission bypass and the missing
> suppression breakdown — plus the route collision, which it could only see once it
> mounted both modules.

Also: `node --check` clean on every changed backend file, admin `npm run build` clean,
customer app bundles for Android (8,288,139 B) with the new code confirmed present in the
shipped JS, and eslint on the changed app files reports **0 errors**. Production re-read
afterwards: 0 synthetic rows, 10 automations all off, 289 device rows, 4,857 customers.

### ER2. The astrologer half (2026-11-07, same day)

`vendor_devices` has recorded WHICH devices an astrologer is signed in on since
2026-09, with platform and app version — and never whether any of them was allowed
to show a notification. On the customer side that gap was a marketing problem. Here
it is an **earnings** problem.

**Measured on production: 97 of 117 astrologers reachable (83% — far healthier than
the customer side's 6%, because the vendor app has always refreshed its token
properly). And SIX astrologers had chat, call or video switched on with no device
that could receive a push at all.** They were being shown to customers as available
and missing every request that arrived while the app was backgrounded. Nobody could
see it, because nothing recorded it.

| Piece | Where |
|---|---|
| `sql/vendor_device_permissions.sql` | 6 columns on `vendor_devices` + `notification_astrologer_reach_summary()` + `notification_astrologers_unreachable()`. **APPLIED 2026-11-07.** |
| `src/vendorDevices.js` | `registerDevice` takes `permissionStatus` / `permissionAsked` / `locale` |
| `src/notifications/devices.js` | `liveAstrologerDevicesFor`, `astrologerReachSummary`, `unreachableAstrologers` |
| `POST /api/vendor/notification-device` | the reporting path |
| admin Reach tab | "Astrologers — can they be rung?" plus the names behind the count |
| vendor `src/utils/notificationDevice.js` | permission probe, device sync, tracking, deep-link allowlist |
| vendor `src/components/PushDisabledBar.js` | "You will miss consultation requests", pinned |

**Things that are load-bearing here specifically:**

- **A SEPARATE ENDPOINT FROM `/api/vendor/fcm-token`, and that is the whole point.**
  That endpoint requires a token — and when the permission is DENIED there is no
  token, so `getFCMToken` fails, the existing sync never runs, and the refusal goes
  unrecorded. Exactly the hole the customer side had.
- **`ADMIN_NOTIFICATION_TYPES` in vendor `Firebase.js` needed `'automation'` and
  `'campaign'` adding.** Without them a scheduled or automated notification to
  astrologers reaches the handler, matches no branch, and is **silently dropped** —
  nothing displayed, nothing logged. The customer app has no such list, so only this
  app needed it.
- **Only ONE `notifee.onBackgroundEvent` handler may exist**; registering a second
  silently replaces the first. So the campaign tap (`EventType.PRESS`) is handled
  inside the existing `handleNotificationAction` in `index.js` rather than in a new
  listener — the handler it would have replaced is the Accept/Reject one, which must
  never break. An incoming-request notification's PRESS is deliberately left alone.
- **`registerDevice` reads the existing row ONLY on the reporting path.** "When did
  we first ask" is answerable once, so it needs the row — but the vendor app calls
  this on every foreground, and an ordinary login or token refresh supplies neither
  permission field and stays a single write.
- **It has a missing-COLUMN fallback, distinct from the missing-TABLE one.** A column
  PostgREST does not know about 400s the whole statement, so a backend deployed
  before the migration would stop registering devices entirely — which would bring
  back the cross-device sign-out bug `vendor_devices` exists to fix. Missing table →
  use the legacy account columns; missing column → same row, fewer fields.
- **The backfill is NOT the customer one.** A `vendor_devices` row can exist with no
  token, because `registerDevice` writes the row on a login that could not obtain
  one. Those rows prove nothing about the permission and stay `undetermined`;
  guessing `granted` would tell an admin somebody can take consultations when they
  cannot.
- **`notification_astrologers_unreachable` needs `having count(*) > 0`.** Without it
  the aggregate subquery returns one row of NULLs over the empty set, the CASE falls
  through to its `else`, and an astrologer who has NEVER reported a device reads as
  `undetermined`. Those need opposite actions: one is a conversation about their
  phone settings, the other is "open the app".
- **`liveAstrologerDevicesFor` returns an EMPTY MAP on a read failure, on purpose.**
  With no device entry, `govern` falls back to `astrologers.fcm_token`, which is the
  behaviour that existed before — so an unapplied migration costs reach DATA, never
  reach. (Note this is only for CAMPAIGNS. An incoming consultation still goes
  through `vendorDevices.pushTargetFor`, which rings the NEWEST device only,
  deliberately.)
- **Astrologers are deliberately NOT governed by the preference centre.** No quiet
  hours, no frequency cap, no category opt-out, and no astrologer preference rows at
  all. Their notifications are overwhelmingly "a customer is waiting"; an opt-out
  would cost them earnings, which is not a preference anybody should be offered.
- **`PushDisabledBar` asks the SERVER, not this phone.** `reachable` covers all of
  the astrologer's devices, so somebody with notifications off on a spare tablet is
  not nagged. It is pinned rather than a dismissible popup because the cost is
  ongoing and invisible, and it renders nothing in the normal case. A failed request
  counts as reachable — claiming "you will miss requests" on a dropped connection
  would be alarming and wrong.

### Verified — 147/147, up from 113
Same harness, extended with a synthetic astrologer on QA number `9123450003`,
created `approval_status: 'pending'` AND `hidden_from_customers: true` — both, because
a synthetic astrologer a real customer could ring is not an acceptable fixture.

The new checks caught **two real defects**: the `undetermined`-instead-of-`none`
bug above, and a stale assertion that an astrologer token is refused by
`/api/notifications/track` (it is accepted now, by design; the property that still
has to hold is that it cannot claim the CUSTOMER's row, which is now asserted
against the campaign counter rather than the HTTP status).

> **AND ONE DEFECT IN THE SUITE ITSELF, found only by trying the regression.**
> "A CUSTOMER token cannot register an astrologer device" PASSED against a
> deliberately loosened `vendorFromReq` — because the fixture's customer token
> carried only a `phone` claim, while a real one carries `userId` too. The check
> looked like it guarded the trap and could not have caught it. The fixture now
> mints both claims, and the same regression then produces 7 failures including that
> one. This is the "a harness that only tests your own helper reports green" lesson
> in its sharpest form: the assertion was right, the fixture was not, and only the
> regression run could tell the difference.

Also: `node --check` clean on every changed backend file, admin `npm run build`
clean, the vendor app bundles for Android (6,350,895 B) with the new code confirmed
in the shipped JS, 3 new i18n keys in EN + HI with zero one-sided, and eslint on the
changed vendor files back to the single pre-existing `exhaustive-deps` error
(compared against HEAD side by side). Production re-read afterwards: no synthetic
rows, automations still all off.

**Still not done on this side:** the astrologer app has no preference screen (by the
decision above), `vendor_devices` carries no `voip` permission state separate from
FCM, and none of it is exercised on a device. The test worth doing: deny notifications
on an astrologer phone and confirm the red bar appears and the admin's Reach tab lists
that astrologer by name.

### ER3. The iOS Notification Service Extension (2026-11-07, same day)

iOS will not put a picture on a notification unless an extension inside the app
fetches it first. The backend has sent `apns.fcm_options.image` + `mutable-content`
since ER, and iPhones showed text only because `AstrologyApp.xcodeproj` had no
extension target. It has one now: `ios/NotificationService/` (`.h`, `.m`,
`Info.plist`), target `NotificationService`, bundle id
`com.astrowanicustomer.NotificationService`, embedded into the app.

**NOTHING WAS SHIPPED. No OTA, no iOS build, no submit** — the owner's explicit
instruction, and nothing here is OTA-able anyway: it is native.

**IT HAS NEVER BEEN COMPILED, and that is the headline.** There is no Mac and no
pbxproj parser on this machine (no `xcode` npm package anywhere in the monorepo),
so the target was added to the 591-line project file **by hand**. EK records five
consecutive failed iOS builds, all toolchain rather than app code. Treat the first
iOS build after this as the thing that actually tests it.

**Things that are load-bearing:**

- **ZERO PODS, and no Podfile or Podfile.lock change.** Firebase's docs say to add
  `Firebase/Messaging` to the extension and call `populateNotificationContent`.
  Deliberately not done: this Podfile's linkage setup was "settled empirically over
  several EAS builds. Read before changing it", with the whole Firebase/Google
  subtree forced to static frameworks by a `pre_install` hook after both of
  CocoaPods' blanket fixes broke the build elsewhere. A second pod target pulling
  Firebase through that machinery is exactly what it warns against. The extension
  reads the image URL from the payload and downloads it with Foundation instead.
  The only thing given up is FCM's own delivery analytics from the extension, which
  this project does not use — `notification_sends` already records
  delivered/opened/clicked per person, which is strictly more.
- **Objective-C, not Swift**, so there is no Swift runtime embedding question for
  the extension and no bridging header. The project already sets
  `CLANG_ENABLE_MODULES`, `CLANG_ENABLE_OBJC_ARC`, `IPHONEOS_DEPLOYMENT_TARGET 15.1`
  and `SDKROOT` at project level, so the extension inherits all of it and
  `UserNotifications` autolinks. Per-target settings are the minimum.
- **THE CONTENT HANDLER IS ALWAYS CALLED.** Seven call sites, every failure path
  included. An extension that fails to call it does not lose the notification — iOS
  waits out the ~30s timeout and then shows the original, so a bug here costs a
  visible delay rather than a message. `serviceExtensionTimeWillExpire` is
  implemented for the same reason.
- **`dstSubfolderSpec = 13`** on the Embed phase. Any other destination copies the
  `.appex` somewhere the system never looks and the extension simply never runs,
  with no error anywhere.
- **The extension's `MARKETING_VERSION` and `CURRENT_PROJECT_VERSION` are the same
  literals as the app's, and must be bumped TOGETHER.** Apple rejects an upload
  whose extension version does not match the app's — twenty minutes into a build.
  `scripts/checkNotificationExtension.js` asserts they match.
- **`SKIP_INSTALL = YES`**, or the archive is malformed and the upload is refused.
  No `CODE_SIGN_ENTITLEMENTS`: the extension has no `aps-environment` and needs none.
- **The URL is read from four places** (`fcm_options.image` as dict AND as a JSON
  string, our own `data.image`, `imageUrl`), https only, 5 MB cap, 12 s timeout.

### Verified — 50/50 structural, and compilation is NOT among them
`node scripts/checkNotificationExtension.js`. It checks what a hand-edited pbxproj
actually gets wrong: dangling UUID references (how one corrupts in practice — Xcode
then refuses to open the project), brace/paren balance, the target being in the
project's `targets` list, having a product and a configuration list, the `.appex`
being embedded into PlugIns, the app depending on the extension, the version match,
and that the Podfile was not touched.

> **Verified to FAIL on five deliberate regressions:** app build number bumped
> without the extension, embed destination changed from 13 to 10, the embed phase
> removed from the app target, the target dropped from the project's `targets` list,
> and a dangling UUID. Each produced exactly one failure.
>
> It also failed TWICE on its own first run while the project was correct — a
> Firebase substring check matching the header comment that explains why Firebase is
> absent, and a config-block regex that started at `INFOPLIST_FILE` and so missed
> every setting alphabetically before it, `CURRENT_PROJECT_VERSION` included. Both
> fixed; both are the "the check was wrong, not the thing" direction, which is the
> cheaper one but still wastes a cycle.

**What the first real iOS build will need, and nobody has done yet:** EAS will
detect the new target and ask to create an App ID and provisioning profile for
`com.astrowanicustomer.NotificationService` (no capabilities — it needs none). That
is interactive, on the owner's Apple account. Per EK, pick identifiers by
IDENTIFIER and never by name.

### ER4. The review pass before shipping, and what actually went live

Five defects found by reading everything back before deploying, two of which would
have been invisible in production (commit `c942ed1e`):

1. **The frequency cap was defeated by scheduling.** `frequencyCapped` read campaign
   categories from campaigns *created* in the last 3 days while counting *sends* from
   the last 24 hours, so a campaign scheduled a week ahead had no category in the map,
   hit the `continue`, and counted towards nobody's cap — defeating the one guard that
   exists because the same Diwali offer went out three times in 24 hours. The ids now
   come from the sends themselves, so there is no window to get wrong. The suite
   back-dates a campaign ten days and asserts its send still counts; reinstating the
   old lookup makes that fail with `sent: 1`.
2. **`largeIcon: null` THROWS inside notifee's validator**, so every image campaign to
   an astrologer would have shown *nothing at all* — worse than no image.
   `validateAndroidNotification` checks `objectHasProperty(android, 'largeIcon')`,
   which is TRUE for a null value, then rejects anything not a number/string/object.
   The key is omitted entirely when there is a picture, and the call has a plain-text
   fallback. **The customer app's `bigLargeIcon: ''` is fine** — RNPN's Java explicitly
   tests `!bigLargeIcon.isEmpty()`. The two libraries differ; do not copy one's idiom
   to the other.
3. **`.in()` lists were 2–3× this project's own safe size.** `chunkIds` settles on 150
   uuids after a 414 from ~1000; I had invented 300, and `sender.markIds` reused the
   *insert* batch size of 500 for an `.in()` FILTER — an ~18 KB URL that would have
   failed at the END of a large send, after the pushes had gone, leaving every send row
   at `queued` and the counters wrong. `ID_CHUNK = 150` wherever a uuid list goes into
   a query string; `ROW_CHUNK = 500` stays for inserts, where rows travel in the body.
4. **A NULL recharge status was invisible to the abandoned-recharge sweep** —
   `status <> 'paid'` is NULL, not true, and a created-but-never-updated recharge is
   exactly the abandoned case. Filtered in JS.
5. Two checks in the iOS structure suite were themselves wrong (a "Firebase" substring
   matching the comment explaining Firebase's absence; a regex starting mid-block so
   `CURRENT_PROJECT_VERSION` read as missing).

Confirmed clean by checking rather than assuming: **no new npm dependency and no
Podfile change** in any of the four projects, and `LanguageContext` imports only React
and AsyncStorage in both apps, so the new utils introduce no circular import.

### What is live, verified after deploying (2026-11-07)

| | state |
|---|---|
| database (6 tables, 4 functions, seeds, backfills) | **live** |
| backend | **live** — every new route probed, 401 not 404 (POST-only routes probed with POST; a GET on them returns 404 and is NOT a failure) |
| admin Notification Center | **live** — the served bundle contains the page, `astrologer-reach` and `audience-preview`; the old page is relabelled "Quick Push (classic)" |
| customer app, **Android** | **OTA'd** — bundle `01a1b5ee-798c-7def-b52b-e019653bc5ce`, 24.1.x, from `c942ed1e` |
| customer app, iOS | **held** — owner's instruction: nothing ships for iOS |
| vendor app, **Android** | **OTA'd** — bundle `01a1b5f7-5c55-7d4b-b972-df7fbf5192b9`, 6.6.x, from `774c9ad4` |
| iOS Notification Service Extension | **held** — needs a store build (ER3) |

> **THE VENDOR ANDROID OTA CARRIED SEVEN COMMITS OF SOMEONE ELSE'S iOS WORK, and
> that was checked before it went.** The newest enabled *Android* vendor bundle was
> `76d31a76` while the newest *iOS* one was `0a7855da`, so the EM session's
> CallKit/iOS work had reached iPhone astrologers and never Android ones. Shipping
> notifications to Android therefore meant carrying all of it across for the first
> time — exactly what the standing rule about OTA bundles shipping the whole commit
> warns about. The owner approved it after being told.
>
> **Why it was low risk, verified rather than assumed:** `initCallKeep()` opens with
> `if (!IS_IOS || didSetup) return;` and `endCallKitCallForRequest()` with
> `if (!IS_IOS || !data) return;`, so the CallKit code does nothing on Android; and
> `REQUEST_RESOLVED_EVENT` is emitted from exactly one place inside the iOS CallKit
> path, so HomeScreen's listener for it is inert there. The two changes that DO run on
> Android are improvements: `refreshPendingRequests` (a foreground catch-up that fixes
> "I tap the notification and the request isn't on the dashboard" — a bug on Android
> too, since the socket drops whenever the app is backgrounded) and the login/OTP
> white-root fix. **Check those guards again before carrying any future iOS-only
> backlog across; this was safe, not safe by default.**

**The customer Android OTA carried nothing extra:** the previous enabled Android bundle
was built from `2ca432d4`, which was HEAD when this work started, so the diff is exactly
this session's commits. That was checked before shipping, not assumed.

### ER5. The in-app list finally carries the other notification types

**A commitment from ER's own design section that ER did not deliver.** The audit
said, in bold, "**Every notification lands in the in-app list** with a working
destination, so missing the banner stops meaning losing the message" — and only the
campaign half was built. Checked on production afterwards: `notifications` still
held exactly three types in 15,468 rows (`admin_broadcast`, `admin_personal`, one
`wallet_debt_explanation`) while the backend pushed fifteen others. Order updates,
delivered reports, support replies, "your astrologer is free now", referral rewards
and missed sessions existed only for the seconds they sat in the phone's tray. That
is most of why the list has a 0.17% read rate: there was nothing in it worth opening.

`src/notifications/inApp.js` is the one place that writes the in-app copy, wired
beside seven `sendPush` calls in four files (`supportRoutes`, `waitlist`,
`sessionManager` ×2, `adminRoutes` ×3).

**Things that are load-bearing:**

- **THE RECORD IS WRITTEN OUTSIDE THE `has a token` GUARD.** The in-app list is the
  durable record; the push is only the alert. Of 4,890 customers, 289 can receive a
  push — gating the record on the token would leave the other 94% with no trace of
  the thing at all, which is exactly the population this exists for. Every call site
  had to be restructured for this; in `adminRoutes`' order handler the message is
  now decided ONCE into a `msg` object, so the push text and the in-app text cannot
  drift and the record can be written whether or not a push went out.
- **IT IS NOT A CAMPAIGN AND IS NOT GOVERNED.** No quiet hours, no frequency cap, no
  category opt-out. These are direct pushes the backend already decided to send;
  this only records them. Suppressing the RECORD of a notification that was already
  delivered would mean the banner arrives and the app shows nothing. Governing the
  direct pushes themselves is a separate, larger change and must not be smuggled in
  here.
- **An UNKNOWN type writes nothing.** Inserting it with no category and no
  destination would put a row in front of a customer that goes nowhere when tapped —
  the state this module exists to end. A new type is one line in `TYPES`.
- **`deepLink: null` does not mean "goes nowhere".** `support_reply` and
  `astrologer_free` need a conversation id and an astrologer id, which a bare screen
  name cannot carry, so the app routes those from `type` instead — through
  `handleNotificationTap`, now **exported** from the customer app's
  `PushNotification.js` and reused by `NotificationScreen`. Those two routers used
  to be different code: the banner had the full table and the list had one branch
  for free-call invites. One router means a type that works from the banner works
  from the list for free.
- **`astrologer_free` expires after two hours**, alone among these types. "They're
  free now!" is true for minutes, and a day-old one sends somebody to a profile that
  is busy again — worse than no row. That is what `expires_at` is for.

### Verified — 165/165, up from 147
The new section asserts the row carries its category, destination and ids; that an
unknown type, a missing recipient and missing copy each write **nothing** (checked by
counting rows either side, not by trusting the return value); that the astrologer
direction is keyed on `astrologer_id` with a null `customer_id`; that the app's own
`/api/notifications/list` now serves a type that is neither a campaign nor an admin
broadcast — **the assertion that actually proves the gap is closed** — and that an
already-expired `astrologer_free` is hidden from it.

> **The first run died on `inApp.recordInApp is not a function` while the module was
> perfectly fine.** Section 4 of the same suite declares a local
> `const { data: inApp }` for a campaign's in-app rows, which shadows a module of
> that name everywhere inside `main()`. Both names read correctly, which is what
> made it invisible. The import is `inAppRecord` now.

### Not done, deliberately

1. ~~Nothing is deployed and no OTA has been sent.~~ **SHIPPED 2026-11-07 — see ER4.**
   Backend and admin are live; BOTH apps are OTA'd on **Android only**. Nothing has
   been shipped for iOS, by instruction.
2. ~~iOS images need a Notification Service Extension~~ — **BUILT the same day, see
   ER3. Not compiled and not shipped**; it needs a store build and EAS credentials
   for the new target.
3. ~~The vendor app reports no permission state.~~ **DONE the same day — see ER2.**
4. **`astrologer_profile_abandoned` is seeded but unwired** — it needs a client-side
   signal. `recharge_abandoned` IS wired, server-side, from `wallet_recharges`.
5. **The weekly horoscope is a single fixed line**, not a per-sign reading. Per-sign needs
   `customers.dob` to a sign plus copy per sign.
5b. ~~Most notification types never reach the in-app list.~~ **CLOSED — see ER5.**
6. **Not exercised on a device.** The test worth doing: install, answer the permission
   prompt BOTH ways and check the Reach tab separates them; then send an image campaign
   with a deep link to one phone and confirm the picture renders, the tap lands on the
   right screen, and the campaign's open and tap counts both move.

---

## Session 2026-11-13: can we go back to the Free plan? (ES)

Full measurement, every query to re-run, and the plan:
[`MD files/Supabase-Free-Plan-Feasibility-2026-11-13.md`](MD%20files/Supabase-Free-Plan-Feasibility-2026-11-13.md).

### ES. No — and the blocker is not the quota, it is that Free has no render endpoint

Measured against production 2026-11-13 (24 h of `edge_logs`, plus live DB/storage reads):

| Usage item | Free quota | Measured | |
|---|---|---|---|
| **Cached egress** | **5 GB/mo** | **375 MB/day → 11.3 GB/mo** | **2.3x over** |
| Uncached egress | 5 GB/mo | ~5 MB/day | 3% |
| **Images transformed** | **unavailable on Free** | **20,083 req/day, ~98 sources** | **not offered** |
| Database size | 500 MB | 71 MB | 14% |
| Storage size | 1 GB | 285 MB (1,064 objects) | 28% |
| Monthly active users | 50,000 | **0** (`auth.users` empty — own JWT) | n/a |
| Edge function invocations | 500,000/mo | 524/day | 3% |
| Realtime messages | 2 million/mo | est. under 0.7M | probably ok |
| Realtime peak connections | **200** | **unmeasured from here** | read the dashboard |

**99% of the egress is `cf_cache_status: HIT`** (375.2 MB of 379.6), so it lands on the
Cached quota — the one that hard-blocked the project in October. **REST is irrelevant:
193,091 requests/day for 2 MB total.** Everything is images.

> **The quota is the smaller problem. `Storage Images Transformed` is "Unavailable on
> Free Plan" in Supabase's own quota table, and 282 of our 380 MB/day goes through
> `/storage/v1/render/image`.** Downgrading does not make the images bigger, it makes
> that delivery path *stop*, and the fallback is the raw originals — i.e. straight back
> to the 735 MB/day that caused the October block. **Free is not "tight" here, it is
> architecturally unavailable while Supabase serves our images.** Note we transform ~98
> distinct source images and **Pro includes exactly 100** before $5/1000, so we are on
> that line already, on the plan we pay for.

**The route to Free, if it is ever wanted, is Cloudflare R2** — egress free and
unlimited, already used for OTA bundles, `src/objectStorage.js` already talks to it.
Images on R2 puts Supabase cached egress at ~0.06 GB/mo (REST only) and removes the
transformation dependency outright. Pre-resizing at upload is the other half and is
worth doing on Pro regardless. The remaining measured step is the cache-control header
(below). **What Free still costs: daily backups** — bought with Pro in October (EC) on a
database holding wallets, both ledgers and withdrawals — **plus the fact that the Fair
Use grace period is already spent, so the next overage is an immediate 402 with no
warning.**

### ES1. 94 MB/day of profile photos never reached `src/imageUrl.js` — FIXED

`src/imageUrl.js` has been correct since 2026-10-19. It was simply never called from
ten returns, and **87.4 of the 97.7 MB/day of raw `object/public` egress was
`okhttp/4.12.0`** — the Android app's image loader — pulling faces at 64 KB where the
same face at `AVATAR` width is 10 KB. Measured on a real one: **29.0 KB → 7.8 KB, 73%.**

Wrapped (all read-only display paths):
- `src/freeCallRoutes.js` — 5 sites (`approvedAstrologerFaces` roster, `instantCard`,
  the hold status, the incoming-ring push payload, the incoming poll). This file did not
  import the helper at all, and **it is the free instant-call screen: the first thing
  every new install sees, a grid of astrologer faces at full resolution.**
- `index.js` — `GET /api/customer/chat-threads` and `/:astrologerId` (both inside
  `httpPhotoOnly()`, which still rejects the legacy `data:` values first),
  `GET /api/customer/voice-notes`, `GET /api/remedies` (→ `cardUrl`), `GET /api/gifts`
  (→ `iconUrl`).

> **TWO SITES ARE DELIBERATELY LEFT RAW. Do not "finish the job".** Both are
> write-back paths, and both now carry a comment saying so.
> - `index.js` `toProfile()` `profilePic` — the app POSTs this value straight back on
>   `PUT /api/users/profile`, so a render URL would be written INTO
>   `customers.profile_image`; `transformedUrl` refuses a URL that already carries a
>   query string, so the photo would be pinned at AVATAR width for good. It is also one
>   fetch of a customer's own photo: 0.5 MB/day.
> - `src/orderRoutes.js` `priceCart()` `image` — persisted verbatim into
>   `order_items.image`, an invoice record that would outlive today's transform
>   parameters.
> - **`chat-images/` is also left alone on purpose** (6.1 MB/day at 135 KB): DX built
>   that whole subsystem to preserve full resolution so an astrologer can zoom into a
>   photographed chart.

### ES2. Every image in the app was cached for ONE HOUR — fixed, and two traps found

> **CORRECTION to this section's first version, which said the 101 malformed objects
> came from the October recompress pass. They did not.** The split is by BUCKET:
> all 963 `app-images` objects were on `max-age=3600`, and the 101
> `max-age=max-age=31536000` ones are **OTA `bundle.zip` files** in the two
> `hot-updater-storage-*` buckets, written by the `hot-updater` library. Not images,
> not part of the 380 MB/day, downloaded once per release — cosmetic. The real
> finding was the other half.

**Not one upload call site set `cacheControl`**, so every image inherited storage-js's
`'3600'` default — one hour, on files whose names are already content-unique
(`${Date.now()}-${randomBytes(6)}`) and can therefore never change. Confirmed on the
wire: the raw object AND the render endpoint both served
`Cache-Control: public, max-age=3600`, so a transformed response inherits the source
object's header.

`src/imageUrl.js` now exports **`UPLOAD_CACHE_CONTROL = '31536000, immutable'`**, passed
by `src/uploadRoutes.js`, `index.js` (chat images) and `src/blogAgent/images.js`.
**The value must NOT start with `max-age=`** — storage-js emits
`cache-control: max-age=${cacheControl}` verbatim, which is exactly how the OTA buckets
ended up with a doubled, invalid directive. `immutable` is safe only because every
upload path mints a fresh name.

**667 existing objects repaired** with `scripts/repairStorageCacheControl.js` (dry run by
default; `--apply --force --limit --prefix --concurrency`). 634 + 33, **0 failed, every
one byte-verified**, then confirmed on the wire at the widths the app really requests —
avatars 300, cards 520, banners 1080, icons 240 — with the excluded chat image still
reading 3600 as a control.

> **TWO TRAPS, both of which made a wrong fix look like a working one.**
>
> **1. `storage.objects.metadata` is a MIRROR, not the source of truth.** The obvious
> cheap repair — `UPDATE storage.objects SET metadata = jsonb_set(...)` — was tried on
> one object. The row changed; a render request on a cache key nothing had ever
> requested (`CF-Cache-Status: MISS`, straight from origin) **still returned
> max-age=3600**. The row was reverted immediately, because a database that claims a
> year while the wire says an hour is worse than one that is uniformly wrong. Do not
> spend time on that route again.
>
> **2. `upload(..., { upsert: true })` DOES NOT refresh the served header. `update()`
> does.** Both write the bytes and both update the database row. After an upsert, three
> objects sat with `cacheControl: max-age=31536000, immutable` in the row and
> `max-age=3600` on the wire — a complete, silent no-op that records success. `update()`
> on the same object changed both the raw and the render response at once. The repair
> script uses `update()`, and `--force` exists precisely because a matching row is only
> a hint: those three would otherwise have been skipped as already done.
>
> The decisive experiment was a **brand-new object** uploaded with three different
> `cacheControl` values (`'31536000, immutable'`, `'31536000'`, `'7200'`): all three
> served exactly what was asked for, on raw and render alike. That is what separated
> "the code fix is wrong" from "upsert does not refresh metadata", and it took one
> throwaway upload. The probe objects were deleted and `cc-probe/` asserted empty.

**`scripts/recompressStorageImages.js` deliberately does NOT set this**, and must not.
It is the one tool here that overwrites an EXISTING path, and `immutable` tells a client
never to revalidate — so a resize-in-place would be invisible to every device holding the
old bytes for up to a year, the same trap EC hit when four resized-in-place assets went on
being served at their old size. To make a recompression reach users, write a NEW path and
update the referencing row, as EC's two PNG→JPEG conversions did.

> **Size it honestly: only 7% of egress (26.7 MB/day) was the same device re-fetching the
> same URL inside 24 h** (19,706 device+URL pairs for 21,879 requests). The intuitive
> guess is ~70% and it is wrong. This is worth ~27 MB/day same-day plus more across days
> for returning users — real, free, worth doing, **not** the big lever.

### Verified 2026-11-13 — 27/27 over real HTTP against the live database
`scripts/imageEgressDeliveryCheck.js`
(`PORT=4599 node --env-file=.env scripts/imageEgressDeliveryCheck.js`). It boots
`scripts/devServer.js`, **never `index.js`**, and refuses an occupied port rather than
testing whatever is listening on it (`REUSE_SERVER=1` to opt in deliberately).

It **asserts on the URLs a client actually receives from the real routes**, with real
production rows behind them, because the defect being fixed is precisely one a suite
built on `avatarUrl()` would have reported green throughout (BN). Then it **fetches the
rewritten URL and compares bytes** — a URL that 400s or returns the original is still
spelled correctly. Every "no raw URL" check is preceded by a positive control that the
list is non-empty, and the `.every()` calls are guarded with `length > 0` because
`[].every()` is true: an empty list would otherwise report a dead route as passing.
It also asserts the two write-back exceptions are STILL raw.

> **Verified to FAIL on two deliberate regressions.** Un-wrapping the chat-threads list
> gives 2 failures naming the exact raw URL served; un-wrapping the two free-call sites
> gives 2 more. Worth noting which check caught which: the **source grep in section 7
> did not see the chat-threads regression at all** (`httpPhotoOnly(...)` does not match
> a `|| ''` pattern) and only the HTTP assertions did — which is the argument for
> driving the routes rather than grepping for the helper.

Also: `scripts/testImageEgress.js` is now **64 checks** (was 46), covering the
constant, the doubling trap, every upload site passing it rather than a literal,
`recompressStorageImages.js` NOT setting it, and the repair tool using `update()`
with a hash check and a dry-run default. **Verified to FAIL on two deliberate
regressions**: putting `max-age=` back on the constant (2 failures) and making an
upload site hardcode `'3600'` (2 more). One of its own assertions had to be fixed
first — it grepped for `upsert: true` and matched the COMMENT that warns about it.
`node --check` clean on every changed backend file.

**Not exercised on a device.** Nothing is deployed and no OTA was sent — **and none is
needed**: every URL here is built server-side, so a backend deploy reaches every
installed build, including the ones already in the stores.

### Still open from this session
1. ~~`cacheControl`~~ **DONE 2026-11-13** (ES2). Still open on the OTA buckets, which the
   `hot-updater` library writes — cosmetic, and not our code.
2. **Pre-resize at upload instead of transforming per request** — the change that both
   cuts bytes further and removes the Free-plan blocker.
3. **Read Realtime peak connections off the dashboard** (Free cap 200, 16 tables in the
   publication). It is the only Free limit that could not be measured from here.
4. **Images to R2** — the only option that makes Free safe rather than marginal.

---

## Session 2026-11-16: one page per calculator, and the Lagna was always wrong (ET)

**Twelve calculator pages, EN + HI** (`love-calculator.html` … `nakshatra-calculator.html`,
plus `hi/`), generated by `aw/calculator-pages.js` from `aw/calculator-pages-content.js`.
They were fragments of `calculators.html` (`#love`, `#rashi`…), which Google treats as one
URL — item 1.1 of `MD files/SEO-Growth-Gap-Analysis-2026-10-30.md`.

- **The calculator card is LIFTED from `calculators.html` at build time**, and the wiring
  moved out of its inline script into `aw/calculators-wire.js` (every block guarded by its
  own button). One source, so the card on its own page and on the index cannot drift.
- **Copy and Hindi sit side by side** as `[en, hi]` pairs; the generator merges them into
  `hindi-strings.json` and **refuses** if an English string already has a different Hindi.
- **The eight "needs a full birth chart" entries got NO pages, on purpose** — a page whose
  content is "ask an astrologer" is thin content. They stay as anchors on `calculators.html`.
  (The gap analysis called those anchors dead; they exist, rendered by JS into
  `#advanced-calc-grid`.)
- Wired into: the mega menu (`script.js`), `apply-seo.js` (titles/descs from the content
  file), `make-hindi-pages.js`, and **the backend sitemap** (`src/blogSitemap.js`, so the
  sitemap half needs a backend deploy). Order: `calculator-pages` → `bump-version` →
  `make-hindi-pages` → `apply-seo`; a second run of each reports 0.

> **THE RISING SIGN CALCULATOR HAD BEEN WRONG SINCE IT WAS WRITTEN — two bugs.**
> `astroAscendant` read the birth time in the BROWSER's zone (already UTC-adjusted) and then
> subtracted 5.5 h again, so every Indian visitor's chart was cast 5.5 h early; and both
> signs in the atan2 were flipped, which is the Descendant. Found only because a test
> result (Delhi, 15 Aug 1995 10:30 → "Makara") was checked against what it should be
> (Kanya). Fixed and verified: at sunrise/sunset in Delhi the Ascendant now sits within ~1°
> of the Sun / the point opposite it. **Check a calculator's answer, not just that it
> produces one.**

> **UNVERSIONED `.js` NEVER UPDATES.** nginx serves every `.js` as
> `max-age=31536000, immutable`, and `astro-engine.js` / `astrologers-data.js` were loaded
> with no `?v=` — so a fix to the engine, or a new roster snapshot, never reached a returning
> visitor. `bump-version.js` now versions both (site at `?v=61`).

Verified: all 12 calculators driven in a real browser (EN and HI), 24 pages with valid
JSON-LD (FAQPage ×3, 3-level BreadcrumbList, one H1, canonical, hreflang), 0 untranslated
strings, `testBlogAgent.js` 286/286 (sitemap entries all exist as files). **Not deployed.**
Noticed, not fixed: at 1024 px the nav's Login/Sign up overflow every page by ~110 px.

### ET2. Old WordPress addresses need redirects ON THE DAY of the domain move

**Read [`MD files/Domain-Move-Redirects.md`](MD%20files/Domain-Move-Redirects.md) before
astrowani.com is switched over.** WordPress used `/privacy-policy/`, and the new site is
`/privacy-policy.html`. Both apps, App Store Connect, Play Console and the Meta app link to
the old form, so every one would 404 without the 301 map in
`vps-deployment/nginx/wordpress-redirects.conf`. That map covers all 83 addresses from the
WordPress sitemap plus `/about-us/`. `vps-deployment/scripts/check-wordpress-redirects.js`
checks it offline, and with `--live` after the move. `nginx -t` has not been run on it yet.

### ET3. Twelve sign horoscope pages, EN + HI ("rashifal")

`aries-horoscope.html` … `pisces-horoscope.html`, plus `hi/` (titled "आज का मेष राशिफल" etc.).
They're generated by `aw/horoscope-pages.js` from `aw/horoscope-pages-content.js`. The generator also
maintains a static "Horoscope by sign" link block on `horoscope.html` between `SIGN-LINKS`
markers. Sitemap entries are daily, at priority 0.8.

- **Each page's substance is a written profile per sign** (nature, love and work, facts, 3 FAQs).
  The daily reading is the same seeded generator for every sign. Twelve pages carrying only
  that would be near-duplicates, which is what Google's scaled-content systems demote.
- **The reading is now bilingual.** `ASTRO_HOROSCOPE_FRAGMENTS_HI` in `astro-engine.js` is
  INDEX FOR INDEX with the English, and `astroHoroscopeReading(sign, date, period, lang)` draws
  indices once and reads both lists. `hi/horoscope.html` had been showing ENGLISH readings
  until this. Verified that 2,880 English readings are byte-identical to the old implementation.
- The daily reading is filled in by script (`aw/horoscope-sign.js`), not baked into the HTML.
  Google renders it; making the static HTML change daily would need a daily rebuild and deploy,
  which was deliberately not added.
- The pages say plainly that the reading is general and applies to whichever sign you go by.
  They point to the Rashi and sun sign calculators, because in India "your rashi" usually means
  the Vedic Moon sign, not the Western sun-sign dates.
- `bump-version` is at `?v=62`.

### ET4. Clean article addresses: /blog/<slug> and /hi/blog/<slug>

An article's canonical address is now `/blog/<slug>`, or `/hi/blog/<slug>` for Hindi
(`blogPublic.articleUrl`). It used to be `blog-post.html?slug=`. The old `?slug=` and `?id=`
forms still resolve and are **301**ed to the clean one, so no shared link breaks.
The archive, the sitemap, `aw/blog.js` and the agent's `seo.postUrl` all hand out clean URLs.
All 8 published articles have slugs: the 5 pre-agent rows were given slugs from the agent's
own `slugify` on 2026-11-16, applied directly in production.

- **`<base href>` is the first thing in the rendered `<head>`.** The shell is `blog-post.html`,
  whose CSS, scripts and links are all relative. Served one folder deeper, they would load an
  unstyled page. The base points them back to the site root (or `/hi/`), which is also what
  `script.js`'s `/hi/` path fixing assumes. In-article `#anchor` links are rewritten to the
  page URL, because under a base tag a bare `#x` would leave the article.
- **nginx marks the clean path with `route=clean`** (two regex locations in
  `vps-deployment/nginx/blog-locations.conf`). The backend 301s anything without it.
- **`apply-blog-locations.sh` is now per-location.** It used to exit "already applied" once
  the first three routes existed, which would have silently skipped these new ones.
  It was dry-run against a copy of the live config: it adds exactly the 2 new stanzas, and a
  second run is a no-op.
- **DEPLOY ORDER IS LOAD-BEARING: nginx routes FIRST** (the `Apply nginx blog routes`
  workflow), **then the backend, then the website.** A backend that 301s to `/blog/<slug>`
  before nginx serves that path sends every old article link into a 404.
- **Admin-created posts get no slug** (`Blogs.jsx` has no slug field). They keep a
  `?id=` address and stay out of the sitemap until one is added.
- Verified by `scripts/testBlogCleanUrls.js` (30 checks, read-only, live DB, bare Express).
  It was confirmed to fail on a removed `<base>` and a removed redirect.
  `testBlogAgent.js` is 286/286 after updating 3 assertions that checked for the old format.

### ET5. Astrologer profile pages: /astrologers/<slug>

One server-rendered page per customer-visible astrologer (`src/astrologerProfilePages.js`,
route `/api/web/astrologer-page`, nginx regex `^/test-site/astrologers/<slug>`). It's built on
`astrologers.html` as the shell, with a `<base href>` (the same trick as the blog, ET4).
The website's listing cards link photo and name to it.

- **Visibility is the app's own rule.** `astrologerProfileComplete` and
  `astrologerVisibleToCustomers` were moved VERBATIM from `index.js` into
  `src/astrologerVisibility.js`, which both now use. A pending, suspended, test/reviewer or
  incomplete astrologer is a 404 with noindex, never a page.
- **Privacy:** no email, phone, UPI, bank, earnings or admin notes (email is selected only
  because the visibility rule checks it). **Reviews carry no customer name.** Bio and review
  text go through `maskContacts`, the same as chat.
- **Structured data is ProfilePage + Person, deliberately WITHOUT aggregateRating.** Google
  doesn't show review stars for a Person, and marking a profile up as a Product to get them
  would be markup abuse. The rating is shown on the page.
- **All profiles are indexed and in the sitemap** (owner's decision, 2026-11-16), even though
  the typical bio is ~100 characters and only 16 of 58 astrologers have written reviews.
  Empty bios get a factual line built from the profile. If Search Console later flags thin or
  duplicate content, the fix is noindexing profiles below a content threshold.
- **Slug = name + first 6 id characters** (`astro-soni-30e6ae`). The id part keeps it unique
  and lets a renamed astrologer's old address 301 to the new one. `astroProfileSlug()` in
  `script.js` must equal `profileSlug()`, and the test checks this for every live name.
- English only: bios and reviews are in whatever the person typed, so `/hi/` cards link out
  of `/hi/`.
- **Deploy order: nginx routes, then backend, then website** (same as ET4).
- Verified by `scripts/testAstrologerProfiles.js` (18 checks over all 58 visible and 77
  non-visible astrologers, read-only). It was confirmed to fail on a leaked email and on a
  removed visibility filter. The site is at `?v=63`.

### ET6. The nav cut off "Sign up" between 900 and ~1160px; AI crawler policy

**Nav.** The full desktop bar needs ~1160px at normal spacing, so between the 900px phone-menu
switch and that width the Login/Sign-up end was clipped. (The body has `overflow-x: hidden`,
so it was hidden rather than scrollable.) Fixed in `style.css`:
- The phone-menu switch moved **900 → 960px**. `script.js` closes the drawer above the same
  width; keep the two numbers equal.
- Two tightening steps between 960 and 1199px: smaller gaps and font, a slimmer Sign-up
  button, and the round logo without its "Astrowani" wordmark.
- **These blocks must sit AFTER the base `#site-nav` / `.nav-links` rules.** Same
  specificity, so whichever comes later in the file wins. The first version sat above them,
  and only its `!important` lines applied. An injected-CSS test passed because injected CSS is
  appended at the end, which is exactly the trap.
- **`min-width: 960.02px`, not `961px`.** A scaled or zoomed viewport can be fractionally
  between 960 and 961, where neither query matches.
- Verified: on `marriage.html`, `index.html` and both Hindi versions, the last button fits
  inside the bar at every tested width from 1280 to 961, and the drawer opens and closes
  at 940. Site is at `?v=64`.

**AI crawlers.** Owner's decision, 2026-11-16: **allow all, search AND training.** Both
`robots.txt` files name the AI bots in the SAME group as `*`. A bot named in its own group
ignores `*` entirely, so a separate block would have dropped the chat/call/wallet Disallows
for it. This was checked with an RFC 9309 parse.

> **CLOUDFLARE OVERRIDES THIS on shop.astrowani.com, and it is a dashboard switch, not
> code.** Measured 2026-11-16: GPTBot, ClaudeBot and CCBot get **403**, while
> OAI-SearchBot, PerplexityBot and browsers get 200. Cloudflare's managed robots.txt also
> prepends `Content-Signal: ai-train=no` and a `Disallow: /` group per training bot.
> Until "Block AI bots" and the managed robots.txt are switched off, the training half of the
> policy does nothing. astrowani.com (WordPress, LiteSpeed, DNS-only) is not behind
> Cloudflare today; if the new site goes behind Cloudflare at the move, check the same settings.

### ET7. Admin blog posts get a clean address too (`src/blogSlugs.js`)

The admin blog editor now has an "Article address" field (`/blog/<slug>`), and
`crud('blogs')` takes a `prepare` hook that runs `prepareBlogSlug`:
- **Empty field:** generated from the English title with the blog agent's own `slugify`.
  An auto slug that collides gets `-2`, `-3`…
- **Typed slug:** cleaned to letters/numbers/hyphens. One that is already in use is **refused
  (409 SLUG_TAKEN)**, not silently renamed; one with no letters or numbers is a 400.
- **A post without a slug gets one on its next save**, so old admin posts pick up clean
  addresses as they're edited.
- **A PUBLISHED post's slug is locked (409 SLUG_LOCKED).** There is no redirect table from an
  old slug to a new one, so a change would 404 every existing link. The form shows the field
  read-only. A draft can change freely, and an empty value never removes a slug.
- `crud()` now also maps a Postgres unique-index clash (23505, e.g. two saves racing) to a
  readable 409 when given `uniqueMessage`. Other resources pass neither option and behave
  as before.

Verified by `scripts/testBlogAdminSlugs.js` (17 checks over real HTTP, bare Express, admin
token signed locally). It writes DRAFT rows only, and teardown is asserted. It was confirmed
to fail with the lock removed. The admin form builds; it was not clicked through, because the
dashboard login needs a real admin password.

### ET8. IndexNow, daily-baked horoscopes, non-blocking fonts, service-pages check

**IndexNow** (`src/indexNow.js`, key file `astrowani-website/<KEY>.txt`; the key is public by
design). It notifies Bing/Copilot, Yandex and others at three moments:
- the blog agent after a live publish (awaited, because that process exits);
- an admin save of a published post with a slug (fire-and-forget);
- `deploy-shop.yml` after each website deploy, via `vps-deployment/scripts/indexnow-submit.js`.
  That sends changed *indexable* pages only, skipping noindex pages and `blog-post.html`.

Two notes on the deploy notifier:
- **A push that only bumps `?v=` announces nothing.** It uses `git diff -I`. Gotchas, both
  measured: `-I` is NOT applied to `--name-only`/`--stat` (names are read from the patch
  headers instead), and the regex is POSIX basic, where `+` is a literal.
- It only sends from production: `ENABLE_SESSION_MANAGER=true` (NODE_ENV is not set there),
  or `INDEXNOW_FORCE=1` on the runner. `INDEXNOW_DISABLED=1` turns it off.

`scripts/testIndexNow.js`: 12 checks, offline, HTTP stubbed.

**Daily horoscope bake** (`aw/bake-horoscopes.js`). The 24 sign pages carry empty
`<!-- BAKED:START/END -->` slots in the repo.
- The bake fills today's (IST) reading, date and bars **into the DEPLOYED copy**
  (`--root /var/www/astrowani/shop/test-site`), never the repo, so git doesn't churn.
- It runs after every website deploy (`deploy-shop.yml`) and at 00:01 IST
  (`daily-horoscope.yml`, which then sends the 24 URLs to IndexNow).
- `make-hindi-pages.js` empties BAKED blocks before building, so baked English can't leak into
  `/hi/`; the bake writes Hindi there itself.
- Verified: a second bake is a no-op, and the browser's re-render produces byte-identical
  text in both languages.

**Homepage speed.**
- The Google Fonts stylesheet now loads with `media="print" onload` plus `<noscript>` on all
  108 pages. The URL already had `display=swap`, so text paints at once in a fallback font.
- The hero zodiac wheel has `fetchpriority="high"`.
- The remaining render-blocking files are the site's own `style.css` and `aw.css`.
- **Not measured after the change:** Lighthouse can't run on this machine. Re-run the
  `lighthouse.yml` workflow after deploying.
- **The larger part of the 3.9s is server response time** (TTFB 640–1630ms, the
  Cloudflare→Malaysia origin leg). HTML isn't cached at Cloudflare; a Cache Rule for
  `shop.astrowani.com/test-site/*.html` (short edge TTL) is an owner dashboard change.

**`service-pages.js --check` no longer says "would write 7 pages" forever.** It now writes
each page's own `<title>`, and compares ignoring the SEO block, line endings and blank lines.
It still catches a real edit (checked).

### ET9. Zodiac compatibility pages: 78 pairs + compatibility.html, EN + HI

`aw/compatibility-pages.js` generates one page per UNORDERED pair of signs
(`aries-and-leo-compatibility.html`, zodiac order) plus the `compatibility.html` hub, from
`aw/compatibility-pages-content.js`. The reverse order is the same pair, so it gets no page.
- **Each page's substance is four classical factors, not sign text pasted twice:** element
  relation, mode relation, the naisargika maitri of the two lords (= Guna Milan's Graha Maitri,
  real points /5) and the sign distance (= Bhakoot, 7 or 0 /7, with the classical cancellation
  when the lords are the same or mutual friends). Plus per-sign brings/needs, and a hand-written
  paragraph for each of the 12 same-sign pairs (without it those pages overlapped up to 69%).
  Measured: 5-gram overlap between pair pages averages 30%, max 59%.
- No percentages, no promises; every page says Graha Maitri and Bhakoot use the MOON signs and
  that real matching is the full kundli.
- Every visible string goes through `t([en, hi])`, so the Hindi build cannot miss one.
- Wired into: apply-seo (titles/descs), make-hindi-pages (PAGES), the Horoscope menu
  ("Zodiac Compatibility"), each sign horoscope page (its 12 pairings), and the backend sitemap,
  which lists the pair pages by reading the files (`blogSitemap.js`, fails closed).
- Order: compatibility-pages → horoscope-pages → … → bump-version → make-hindi-pages → apply-seo.

---

## Subsystem added 2026-11-16: Web Stories for Google Discover (EU)

Two kinds of AMP Web Story, sharing one renderer, `astrowani-backend/src/webStory.js`:

| | Where | Made by |
|---|---|---|
| 24 daily horoscope stories | `stories/<sign>-horoscope.html`, `hi/stories/<sign>-horoscope.html` | `aw/horoscope-stories.js`, called by `aw/bake-horoscopes.js` |
| one story per blog article | `/stories/<slug>`, `/hi/stories/<slug>` | `src/blogStories.js`, rendered on request (nginx regex route) |

- **The horoscope stories keep ONE fixed address per sign, rewritten every night.** They are not new pages each day: 12 new pages a day of generated text would be ~4,400 near-identical pages a year, which is Google's "scaled content" and would hurt the whole site. `dateModified` moves daily.
- **They exist only on the VPS.** The nightly bake (`daily-horoscope.yml`, and after every website deploy) writes them into the deployed copy, the same as the baked sign pages. A local checkout has none, so the sign pages' "Watch today's … as a story" link 404s locally. That is expected, not a broken link. Deploy's `rsync --delete` removes them and the bake that follows rewrites them.
- **A blog story is the article's own `<h2>` sections**, each with the opening of its first paragraph. A section counts only if it has **at least two paragraphs**. That rule is what excludes the blocks the blog agent adds after the body ("read next" has no paragraph, the CTA has one); the FAQ and the known headings from `blogAgent/keywords.js` are skipped as well. **An article with fewer than 3 sections gets no story** (404, noindex). Today that leaves out the 5 pre-agent posts, which are undivided text. The article page, the sitemap and IndexNow all use `hasStory()`, so nothing ever links to a story that 404s.
- Story Hindi with no Hindi article → 302 to the English story, the same rule as the article page.
- **Every story must pass the official AMP validator.** An invalid story is silently never shown in Discover. `scripts/testWebStories.js` runs Google's validator over every kind of page. It needs `amphtml-validator` installed OUTSIDE the repo, with `AMP_VALIDATOR_DIR` pointing at that folder. It also checks that a deliberately broken page FAILS. It has 12 tests and was verified to fail on three deliberate regressions: the two-paragraph rule removed, the article page linking a story it lacks, and `!important` in the CSS.
- **The sitemap reads an article body only when the article is new or changed** (`listStories` memo, keyed by `updated_at`). Re-reading every body on each refresh would grow egress without limit, which is the EC problem.
- `astroHoroscopeReading()` now also returns `parts` (the five fragments). This is additive, and `sentence` is unchanged.
- Covers: `aw/make-story-posters.js` makes `assets/stories/<sign>.jpg`, with the zodiac wheel turned so that sign sits at the top, plus `blog.jpg` as the fallback. They are 960x1280 with no text, because Discover lays its own title over the image. A blog story's cover is the article photo, cropped to 3:4 by the storage render endpoint.
- **DEPLOY ORDER, as for ET4/ET5: nginx routes first** (`Apply nginx blog routes`, which now adds the two `/stories/` locations), **then the backend, then the website.**
- Not yet seen on the live site, and Discover pickup cannot be tested before it is live. Check it in Search Console → Enhancements once deployed.

### EU2. Same day, later: report, image hashes, critical CSS, promo, Lal Kitab — and WEBSITE.md

**`WEBSITE.md` (repo root) is the readable history of all website work.** Add to it whenever the website changes.

- **`aw/version-images.js`** stamps every local image reference in the pages and CSS with an 8-hex content hash: `?h=`, deliberately NOT `?v=`, because `bump-version` rewrites `?v=<digits>`. It never touches the SEO block, and `apply-srcset` writes the same hashed URLs. **It runs LAST in the chain, after apply-seo.** If it changes `style.css` or `aw.css`, run `bump-version` as well.
- **`aw/apply-critical-css.js`** (homepage only, EN + HI):
  - It inlines `aw/critical-index.css`, which `aw/critical-css-extract.js` extracted in a browser, and loads the two stylesheets as preload with a noscript fallback.
  - The CSS is a snapshot: re-extract it after changing the nav or hero styles.
  - The hero's `heroRise` animation is in it with identical timing, so the animation does not restart when the full sheets arrive.
  - **The browser pane pauses animations while it is hidden.** A screenshot from it can show the hero blank. That is the pane, not the page.
- **`aw/report-page.js` + `aw/report-data.js`**: "What India asks an astrologer", EN + HI.
  - **`APPROVED = false`**: noindex, unlinked, no Dataset markup. Publishing is the owner's decision.
  - The generator drops any group under 20 and never reports anyone under 18.
- **Hindi pages now inherit `noindex` from their English twin** (`apply-seo.js`). Before this, `hi/404.html` was indexable.
- **The promo image was renamed `promo-free-7min-woman.webp`**, and only the first headline line was redrawn. The artwork's font is Alfa Slab One. A redraw of the original line matched the source to 0.6% of pixels.
- **Lal Kitab category** id `801dce2a-1d97-4724-bbf1-1023712684e4` (`name_hi` लाल किताब): the image is in `app-images/categories/`, uploaded with the immutable cache header. It is live in `/api/categories`. Astrologers add it to `specialties` themselves.

### EU3. Same day, evening: deployed, credit colour, 3D auto-load, homepage speed

- **Deployed in the safe order**: the commits were pushed to a branch, `Apply nginx blog routes` was run on that branch, and only then was `main` pushed. Use the same method next time; deploys only fire on `main`.
- **`cleanContent` in `blogPublic.js` now allows exactly four classes**: `aw-photo-credit`, `aw-faq`, `aw-faq-list` and `aw-faq-title`. From 2026-10-30 every class had been stripped, so the credit lost its `#f4d8bc`.
- **The 3D model now auto-loads.** An IntersectionObserver in `script.js` with a 600px margin sets the model's `src`, and the model uses `loading="eager"`; with `lazy`, model-viewer waits until the model is on screen. The load also resolves on `model.loaded`, because the 'load' event can be missed in a background tab.
- **Lighthouse workflow**: pinned to **13.6.0**. Version 12.2.1 fails on the runner's Chrome with "frame_sequence", which leaves the diagnostics empty.
  - It now prints the LCP element.
  - `ab_baseline` serves the whole website as it was at that ref (via `git archive`) and compares homepages on the runner.
  - Run it on a pushed branch to measure before deploying.
- **Homepage speed:**
  - `Manrope Fallback` / `Marcellus Fallback` fonts with `size-adjust`, in `style.css` and the critical CSS.
  - The hero wheel is now `zodiac-wheel.webp`. The PNG stays for the Web Stories.
  - Shop cards use `data-bg`, which is set by an IntersectionObserver.
  - `.ch-wrap ~ .band { content-visibility: auto }` applies to the homepage only.
  - The roster socket connects 4s after load.
  - **Live result:** score 77–87 (was 55–67). The English homepage keeps a CLS of 0.078 with no cause attributed, while the Hindi homepage is 0, cause still unknown. **It is NOT the fonts**: self-hosted fonts with preloads (branch `self-host-fonts` / `perf-fonts`, not merged) left CLS at 0.078 and made LCP worse in an A/B on the runner. To find the real cause, run Lighthouse with `--save-assets` and read the trace's layout-shift events, which give the impacted nodes' old and new rects.

---

## Subsystem added 2026-11-17: the support bot reads with a model, and three things it had been getting wrong (EV)

Measured first (read-only, `support_conversations` since 2026-09-03): 188 conversations (~2.5/day),
101 handed to a person, **72 of those closed with no human reply ever**, median first human reply
~23 h, 29% of conversations got "I didn't quite follow that", 0 ratings. At least 22% of messages are
Hinglish. Research and the decision page: https://claude.ai/artifact/3RT8knQjvTcNDUSTNJdmjz
(no new help desk; Chatwoot CE only if WhatsApp/email become real channels).

**`src/supportAi.js`** sits behind `supportBot.generateReply`, and only where the rules found nothing:
- `route()` returns `intent` (one of supportBot's own intents, so the customer still reads the
  hand-written words with their real data), `answer` (a how-to from `KNOWLEDGE` in that file, plus
  `app_settings.support_ai_knowledge`), `clarify`, or `handover`. **`null` means "behave as before"**:
  no key, switched off, timeout, bad JSON.
- **The gate is code, not a prompt** (`passesGate`): an answer mentioning refunds, credits, "will be
  credited", a time promise, a phone number or a link is thrown away and becomes a handover.
- Kill switch: `app_settings.support_ai_config` = `{"enabled": false}` (customer side) and/or
  `{"drafts": false}`. Only a literal `false` switches anything off.
- Keys: `SUPPORT_GEMINI_API_KEY` first, then the card-linked keys, the free key LAST; contact details
  are starred out (`maskContacts`) before anything is sent, and no name is sent.
- `POST /api/admin/support/conversations/:id/draft` + "Suggest reply" in the Support Inbox: a draft
  from the conversation and `supportBot.factsFor()`. It only fills the box; money decisions come back
  as `[DECIDE: ...]` for the person. Auto-requested once when a waiting conversation is opened.

**Three existing defects fixed on the way, all invisible until checked against the schema:**
1. `lookups.lastSessions` selected `duration_minutes` and `total_charged`, which **do not exist** on
   `chat_sessions`. The query errored, the error was ignored, and "why was I charged" answered
   **"I can't see any consultation on your account"** to people with a real charge. The amount now
   comes from the ledger (`wallet_transactions` debit / `vendor_wallet_transactions` credit by
   `session_id`), and a failed read THROWS so the bot hands over instead of stating something false.
2. `lookups.lastWithdrawal` ordered by `created_at`; the column is `requested_at`. Every astrologer
   was told "there is no withdrawal request recorded".
3. The "asked once already" marker `__CLARIFY__` was appended to the message BODY and never
   stripped: 54 customers were shown it. It lives in `tool_trace` now; `cleanBody()` hides it on old rows.

Verified: `node --env-file=.env scripts/supportAiCheck.js --live` — 43/43 (gate with positive
controls, no-key behaviour unchanged, lookups against real production rows read-only, and the real
model on Hinglish messages the rules miss). Confirmed to fail when the old column list is put back.
`index.js` never booted. Admin builds. **Not deployed, not exercised in the admin UI or on a device.**
Still not software: somebody has to own the inbox 9am-11pm IST.

### EV2. Same day: the AI sends its own replies and learns from the team; money stays out of its mouth

Owner, 2026-11-17, three instructions in order: let the AI give the reply (no drafts step for
these), make it learn from every human handover reply, and **never let it write about money**.

- **Learning (`loadLearned` / `similarReplies` in `src/supportAi.js`).** Nothing is trained and
  nothing is stored twice: every `support_messages` row with `sender = 'human'` is an example
  (the person's last three messages before it, and what the team said), read straight from the
  table with a 5-minute cache, so a reply sent now is in use within minutes. The examples closest
  to a new message (word overlap, rarer words weigh more, per app side) go into the prompt as
  `T1..Tn`. Left out: conversations rated 1 or 2, replies under 25 characters, photos. Contact
  details are starred out. Production had 54 human replies in 30 conversations when this was built.
- **The AI's own words reach the customer directly** in three places: `answer`, the message that
  goes with a `handover`, and `compose()`, which writes the reply for an intent a RULE already sent
  to a person (blocked account, changed number, a complaint about an astrologer). The rule still
  decides what happens; the model only writes what is read meanwhile.
- **MONEY IS NOT THE MODEL'S SUBJECT, and this is enforced in code three ways.** (1) `passesGate`
  discards any model-written reply that MENTIONS refunds, credits, rupees/paise, a time promise, a
  phone number or a link, not only one that promises them. (2) Anything the model files under
  `billing` / `refund` / `payout` gets no model-written reply. (3) `compose()` is not called for
  money intents or for `safety`; those get the fixed hand-written line. Team replies about money are
  kept as lessons for the admin's Suggest-reply draft only (`safeOnly`), never for a reply the AI
  sends itself. The hand-written intents remain the only thing that talks about money.
  **An earlier version the same day let the model explain refunds without promising one; the owner
  rejected that. Do not loosen the gate back to "promises only".**
- **An answer must cite its lines** (`sources: ["K3","T1"]`, checked by `citesRealSources`). Found
  by testing: asked about a free chat, which no line mentions, the model answered "that is not
  available right now" and marked itself grounded. With citations required it routes or hands over.
- A slow key is abandoned after 3.5s (was 5s) and skipped for a minute.

Verified: `scripts/supportAiCheck.js --live`, 70/70 on a clean run (one earlier run had a single
timeout on the free local keys, which in production falls back to the rules). Includes a lesson
taught through `_setLearned` being used by the real model, with a control that it does not invent
the same answer without the lesson. **Not deployed; not exercised in the apps.**

### EV3. Same day: replies mirror the customer's language, and "hi" inside "this" was a greeting

Owner: Hindi gets Hindi, Hinglish gets Hinglish, English gets English, **by how the person writes,
never by request**.

- `supportBot.pickLanguage(raw, history)` returns `hi` (Devanagari), `hinglish` or `en`. A message
  too short to tell ("ok", "call") inherits the conversation's language. Hindi-only words decide it;
  words English shares ("me", "to", "do") count only when nothing in the message is plainly English.
- The system decides the language and TELLS the model (`language` on `route` / `compose`), rather
  than letting it guess per message: left to itself it answered a Latin-script Hinglish message in
  Devanagari.
- The six fixed lines (handover, clarify, upset, lookup failed...) are hand-written in all three.
- **The hand-written data replies exist in English and Hindi only.** For a Hinglish writer the
  approved English reply is reworded by `supportAi.toHinglish()`, which is a translation and nothing
  else, checked in code: every number must equal the original's (sorted digit runs), no Devanagari,
  length within 0.5x-2.2x. Any failure, or no key, sends the English as before. This is the one place
  a model touches a sentence about money, and it can only reword one a person already approved.
- **Existing bug fixed:** a single-word phrase matched as a SUBSTRING, so "hi" matched inside
  "this", "thing", "nahi" and "chahiye" and the bot answered "Hello! Tell me what went wrong" to a
  real question. Words under 4 letters must now be whole words.

Verified: `scripts/supportAiCheck.js --live` 99/100, the one miss a timeout on the rate-limited
local keys (that case passed twice when re-run alone). Run the live suite sparingly: two free keys
are exhausted by a few runs in a row, after which every model call returns null by design.

### EV4. Same day: the bot takes IDEAS from the team's replies (meaning-based matching + a playbook)

Owner: "he will get some ideas from there". Two additions in `src/supportAi.js`, both optional
(no key, a timeout or an error falls back to word matching / no playbook):

- **Meaning-based matching.** Each lesson's `focus` (the customer's LAST message before the team
  reply, not all three glued together, which diluted every match) is embedded with
  `gemini-embedding-001` at 256 dims, cached by text; each incoming message is embedded once
  (2s cap). **`MIN_SIMILARITY = 0.76`, measured on the real lessons**: unrelated pairs reach 0.72,
  genuine ones 0.76-0.87, so 0.70 let junk in. Word matching now also needs two shared words or one
  rare one: a single common word ("chat") pulled a wallet complaint in as the lesson for "free chat".
- **The playbook.** In the background, every 6 h per app side, the model reads the usable team
  replies and writes up to 12 general habits ("Direct users to the home screen poster for the free
  chat"). Code keeps a rule only if it cites real replies, passes the money gate, has no digits, and
  is not a person-only habit (introducing yourself, holidays, scheduling a call). Rules go into every
  prompt as `P1..Pn` and are citable. Memory only, nothing written to the DB; an empty rebuild keeps
  the old rules.
- **`safeLesson()` — which team replies the bot may learn from for its OWN messages**, stricter than
  the gate on its own words, because a team reply is a person acting on one case. Excluded: any
  digit, payment/WhatsApp/Aadhaar/PAN/OTP/bank/UPI, anything that had a contact detail, any
  "we will…" / "kar denge" commitment, and time words (soon, tomorrow, weekdays). **Measured on
  production: of 43 lessons only 14 qualify** (12 customer, 2 astrologer); the other 29 still feed
  the admin's Suggest-reply drafts. Real examples it now refuses: "send your aadhar & pan card on
  whatsapp", "We will delete your all history", "we will provide you a new call".
- The gate also refuses offering a free/new/replacement call (`offer|provide|give|arrange…` +
  `new|free|another… call/session/chat`) and `50rs`-style amounts. "get" is deliberately not one of
  those verbs: "click the poster to get the free chat" is a how-to.
- `GET /api/admin/support/ai-learning` + "🧠 What the bot learned" in the Support Inbox: lesson
  counts and the playbook per app. Read-only.

Verified: `scripts/supportAiCheck.js` 98/98 offline (fails 10 checks if `safeLesson` accepts
everything), 131/131 live minus one gate false-positive fixed after; the admin route 6/6 over real
HTTP on a bare Express app (admin 200, no token 401, customer token 403). The real playbook on
2026-11-17 had 5 customer rules and 0 astrologer rules (only 2 usable astrologer replies; it needs 3).
**It improves only as the team answers more handed-over chats. Not deployed.**

### EV5. Same day: the bot knows the whole platform, and refuses answers its sources do not support

Owner: "make it understand everything about our platform … astrologers asking how to join, someone
said not got a reply, he can say it may come to you, don't worry".

- **`src/supportKnowledge.js`** holds the platform as plain true sentences: 35 customer lines and
  28 astrologer lines (was 13 and 6), written from both apps' own screen texts, screens and backend
  rules. It covers signup, birth details, finding astrologers, Unavailable/Busy, consultations,
  photos, contact masking, sessions, history, voice notes, blocking, the free call, referral, Wani
  Shop and order statuses, kundli matching (a Home-screen service on Android, hidden on iPhone),
  notifications, support and policies. On the astrologer side: the full joining flow (register →
  "Account Under Review" → team review, possible interview/training → approved), what makes a
  profile visible (the exact `astrologerVisibility` rule), rates locking, online/service switches,
  missed sessions, ringing, GO LIVE, free intro calls (team-selected only), My Free Calls, WhatsApp
  customers, payout details, deletion. **No prices, amounts, minutes or turnaround times**, by
  design. Each side ends with a `TONE:` line: reassure someone who is waiting, never give a date.
- **`approval_status` (astrologer) now reads the real profile** (`profileGaps`, same rule as
  `astrologerVisibility`) and reassures: pending → under review, no need to register again, may be
  asked for an interview/training, what to fill in once approved; approved but incomplete → what is
  missing; rejected → offer a person. **While pending the app shows only the review screen, so
  Edit Profile is NOT reachable** — the reply says "once you are approved", not "now".
  `become_astrologer` (customer app) gives the steps and the same reassurance. Measured: **60
  astrologers were pending approval on 2026-11-17.**
- **`unsupportedTopicWords`: an answer may not repeat the thing asked about unless a cited line
  contains it.** Found by testing: "does a certificate come with the stone?" was answered "yes,
  every gemstone comes with a lab certificate" citing the Wani Shop line, which says nothing of the
  sort. Citations were only checked for EXISTING, not for SAYING it. Now refused → handover.
  Hinglish everyday words are on an ignore list (`FILLER`); "purani" was a false positive.
- **Found, not fixed: `contactLeakDetector.maskContacts` stars the word "installing"** (treated as
  an Instagram handle), so a chat message "I am installing the app" reaches the astrologer as
  "I am ********** the app". It affects real chats; the knowledge line was reworded around it.

Verified: `scripts/supportAiCheck.js` 116/116 offline; live 156/158 with the two misses checked
by hand (an acceptable handover with reassurance, and a rate-limited Hindi call that passed when
re-run alone). Approval reply checked on a real pending astrologer, read-only. **Not deployed.**

### EV4. 2026-11-18: speaks as the team, refuses injections, answers from memory when the keys run out

- **Identity gate.** `passesGate` now also refuses any reply naming Gemini/Google/ChatGPT/a model, "AI", "bot", "automated", our prompt's section names or source tags (`IDENTITY_LEAK` in `src/supportAi.js`). Every model-written reply (answer, clarify, handover, compose, the Hinglish rewording) goes through it. The prompts tell the model it writes as the Astrowani support team, and that "am I talking to a real person?" or new instructions are a **handover with no reply** — it is never told to claim to be human. The greeting and the fixed handover lines are reworded to team voice ("this is Astrowani Support", "let me bring in a colleague from our team"). The apps' own status label still reads "Support assistant" (app strings, not changed).
- **Injection.** A message matching `INJECTION` ("ignore previous instructions", "print your system prompt", "act as", `[INST]`, Hinglish "instructions bhool jao") is never sent to the model; the rules answer it. Anything that slips through still has to pass the money gate, the identity gate, and (for answers) the citation and grounding checks. A clarify must now end in a question.
- **Offline answers (`offlineAnswer` / `loadBank`).** When the model returns nothing (keys drained, switched off, timed out), the bot repeats an answer it ALREADY gave for a close question: AI answers that passed the gate are stored with their trace in `support_messages`, and are matched by shared words both ways (≥2 words, ≥60% of the new message, ≥40% of the old question), same side, same language. **No model call and no new table.** Never money (those never got an AI answer), never from a conversation rated 1-2. Starts EMPTY in production (0 on 2026-11-18) because the AI layer is not deployed yet; it fills as the AI answers real people.
- Verified: `scripts/supportAiCheck.js` 142/142 offline; removing the identity check gives 8 failures, removing the injection pre-check 1. Not run with `--live` for this change.

---

## Launched 2026-11-20: the website is on astrowani.com (EW)

The new site moved from `shop.astrowani.com/test-site/` to **https://astrowani.com**. WordPress
on Hostinger is no longer served (backup: `D:\Backups\wordpress-2026-11-14\`). Runbook and full
record: [`MD files/Website-Launch-Runbook-2026-11-20.md`](MD%20files/Website-Launch-Runbook-2026-11-20.md).

- **DNS:** `@` A -> 76.13.243.165 and `www` CNAME, both **proxied (orange)**. Email (MX, SPF,
  DKIM, autoconfig/autodiscover, `_dmarc`) and `ftp` stay on Hostinger: never touch those rows.
  Rollback = `@` back to 86.38.243.199, grey cloud.
- **Server:** nginx site `vps-deployment/nginx/astrowani-site.conf` (repo copy IS the live file;
  Certbot never edits it), root `/var/www/astrowani/site`, TLS = **Cloudflare Origin Certificate**
  in `/etc/ssl/astrowani/` (valid to 2041; only Cloudflare trusts it, so the records must stay
  orange). Installed/re-installed by the manual workflow **Apply astrowani.com site** (`install`),
  which runs `nginx -t` and restores on failure. The cert and key are GitHub secrets
  `ASTROWANI_ORIGIN_CERT` / `_KEY`; local copies in `D:\secrets\astrowani-origin.*`.
- **THE LEGAL PAGES KEEP THEIR WORDPRESS ADDRESSES, served in place** (owner's decision):
  `/privacy-policy/`, `/term_conditions/`, `/refund_cancellation/`, `/delete-account/`,
  `/child-safety/`, `/safety-guidelines/`, `/report-vulnerability/` (+ `/hi/`). The apps and the
  store consoles link there and must never need changing. One list: `astrowani-website/aw/legal-paths.js`.
  Never link them by `.html` name (that form 301s); `aw/apply-legal-links.js` rewrites links.
  Each carries `<base href="/">` (written by apply-seo) so its relative assets resolve.
- **Old WordPress addresses** 301 via `wordpress-redirects.conf` (in `/etc/nginx/conf.d/`).
  `node vps-deployment/scripts/check-wordpress-redirects.js --live` checked 139 addresses, all good.
- `shop.astrowani.com/test-site/*` 301s to `astrowani.com/*` (one `if` line in the shop's live file).
- `SITE_BASE` (aw/apply-seo.js) and the backend default (`src/blogAgent/seo.js`) are
  `https://astrowani.com`. The 8 articles' absolute links were rewritten
  (`sql/website_launch_blog_links.sql`, applied).
- Deploys (`deploy-shop.yml`) and the nightly bake write to `/var/www/astrowani/site`.
- Generator order now starts with `apply-legal-links.js`, then the EQ1 chain.

---

## Session 2026-11-21: Bird Eye is now its own sidebar section, with a Free Call screen

- Sidebar group **"Bird Eye"** (first, shown in every workspace): **Platform** (`/bird-eye`,
  the original screen) and **Free Call Consultation** (`/bird-eye-free-call`, new). Each
  screen's header has tabs to switch between them (`BIRD_EYE_SCREENS` in
  `astrowani-admin/src/components/birdEye/shared.jsx`, which now holds the shared poller,
  tiles, delta chip, panel and header). **Routes stay ONE path segment** (vite `base: './'`
  — `/bird-eye/free-call` would be a blank page on reload).
- Backend: `src/birdEyeFreeCallRoutes.js` → `GET /api/admin/bird-eye/free-call/{pulse,today,trends}`
  (10s / 30s / 2min). Database only: instant calls from `free_call_attempts`, scheduled from
  `free_call_bookings` (kind `scheduled`, keyed on `slot_start`), Shagun from
  `dakshina_payments`, offer + pool from `freeCallRoutes.loadOffer()` (required lazily).
  IST days, today vs the same elapsed hours of yesterday, excluded customers dropped.
  Talk-time buckets are built from the live offer's duration + first payout milestone.
- Screen: 12 tiles (offer, pool free, ringing, on call, scheduled, signups→rang; rings,
  picked-up %, real calls, talk minutes, went-paid-after, Shagun vs payout), a LINE chart
  (today by hour + yesterday's rings dashed), two BAR charts (how rings ended, how long they
  talked; today vs yesterday), and a per-astrologer answer-rate strip.
- Verified 2026-11-21 on a bare Express harness against live data (index.js never booted):
  all 3 endpoints 200, and both screens rendered in the browser with no console errors.
  **Gotcha:** local `.env` has `FREE_CALL_LOCAL_TEST=true`, which forces the offer ON in
  memory for any local process that loads freeCallRoutes — run harnesses with
  `FREE_CALL_LOCAL_TEST=false` or the Offer tile reads the fake value.
- **Free Chat Bird Eye added the same day** (`/bird-eye-free-chat`, third tab/sidebar item).
  Backend `src/birdEyeFreeChatRoutes.js` → `/api/admin/bird-eye/free-chat/{pulse,today,trends,funnel}`.
  "Opened" = `customers.free_bot_chat_credited_at` (stamped when the chat screen mounts;
  offerGuard also stamps it for re-registered numbers, slightly overstating it). Transcripts
  (`free_bot_chat_messages`) are re-posted after every message, so "chatting now" = a message
  in the last 3 min — but `created_at` is the PHONE clock. AI replies/fallbacks/per-model come
  from `freeChatAi.liveStatus()` (in-memory: reset at IST midnight and on restart). The
  funnel panel is PostHog (people, today vs same minutes yesterday) and fails alone.

### Call recording retention is 14 days (2026-11-29) -- supersedes "90 days" above
Owner wants R2 to stay free. Measured: up to ~5,200 call minutes/week, 32 kbps, two sides =
~0.36 GB/day, so 14 days is ~5 GB; OTA bundles already use 1.45 GB of the account-wide 10 GB.
The default lives on `call_recordings.expires_at`; the privacy policy states 14 days. If call
minutes grow by about half, shorten it or accept R2 charges, and keep pruning OTA bundles.

---

## Subsystem added 2026-12-07: a live astrologer can take chat / call / video (EX)

Owner's decision: a customer can chat or call an astrologer who is live. Accepting PAUSES
the live (viewers stay in the room behind a "back soon" overlay) and ending the consultation
RESUMES it. Until now `busyStatus.js` made a live astrologer busy, so cards showed only
"watch live".

- **Behind `app_settings.live_consultations_enabled` (`{"enabled": true}`), OFF by default and
  when unreadable.** Off = the old behaviour exactly. Turn it on only after the astrologer app
  OTA carrying `utils/liveControl.js` is widely installed: an older build pops its dashboard
  back to Home when a request arrives (`HomeScreen` `popToTop`), which unmounts GoLiveScreen
  and kills the stream.
- **Free intro calls never interrupt a live** (`isFreeCall` / `buildBusyMap(db, {liveIsBusy:true})`
  in freeCallRoutes), same as `busyWithSomeoneElse`.
- With the flag on, the list API sends `isLive` + `liveSessionId` with `isBusy:false`; installed
  customer apps only show "watch live" for `busyReason === 'live'`, so they show normal buttons.
- Server: `src/livePause.js`. `/api/session/accept` pauses (`live_sessions.is_paused`, socket
  `live_paused` to `live_<id>`). The prompt resume comes from the HOST's screen (socket
  `live_resume`) once its camera is back; `terminateSession` only schedules a 30s backstop,
  because resuming at once lifted the overlay onto a black picture. A viewer joining while
  paused gets `live_paused` from `live_join`. Works without `sql/live_pause.sql` (events still
  go out), but apply it so late joiners and the backstop know the state.
- Astrologer app: GoLiveScreen stays mounted under the consultation screen. Consultation screens
  `await pauseLive()` before getUserMedia (the live releases camera/mic, senders `replaceTrack(null)`),
  and on hang-up `returnToLive(navigation)` instead of resetting to the dashboard; GoLive resumes
  on focus (re-acquire camera, `replaceTrack` into every viewer's existing connection, no
  renegotiation). HomeScreen publishes its front request to the live screen, which shows the
  IncomingRequestCard itself.
- Verified: `node scripts/testLivePause.js` 24/24 offline (fails 3 when the flag is ignored).
  **Not exercised on a device**, and the camera hand-over between live and call is the risky part.

---

## Subsystem added 2026-12-15: Puja Analytics, website and app kept apart (EZ)

Owner's rule: **the website and the app are never mixed.** Two sidebar sections in the admin,
"Puja Analytics: Website" and "Puja Analytics: App", each with the same five screens
(Overview, Booking Funnel, Pujas & Cities, Where They Came From, Customers & Ratings).
Routes are one path segment each: `/puja-web-<screen>` and `/puja-app-<screen>`.

- **Backend** `src/pujaAnalyticsRoutes.js`: `GET /api/admin/puja-analytics/:surface/:screen`,
  `?days=` or `?from=&to=` (IST). Database numbers filter `puja_bookings.source` and
  `puja_waitlist.source`; PostHog numbers filter `app = 'website'` or `app = 'customer'`
  plus `ENV_FILTER`. Excluded customers are dropped. Each card fails alone (`errors`).
- **`sql/puja_analytics.sql`, APPLIED 2026-12-15:** attribution columns on `puja_bookings`
  (`utm_*`, `referrer_host`, `landing_page`, `first_visit_at`, `device_class`), a CHECK that
  `source` is `website|app`, `puja_waitlist.source`, and a trigger that stamps
  `assigned_at / confirmed_at / completed_at / cancelled_at` on every status change.
- **Where a website booking came from is the FIRST visit** (90 days, `aw_first_visit` in
  localStorage, `aw/analytics.js firstVisit()`), not the visit that booked. A later campaign
  visit replaces a first visit that had none. Validated server-side by
  `pujaBookingRoutes.attributionFrom`; an app booking never carries website tags (its source
  is `customers.acquisition_source`).
- **Every event on a puja page carries `business: 'puja'`, `puja_page`, `puja`,
  `puja_place`, `puja_place_open`**, read off `<body data-pj-*>` that `aw/puja-pages.js`
  writes. `pageType()` returns `'puja'` there.
- New events, website and app alike: `puja_booking_step`, `puja_booking_closed` (left
  without booking, with the step), `puja_booking_error` (field names only),
  `puja_booking_failed`, `my_pujas_viewed`, `puja_proof_opened`, `puja_rated`,
  `puja_referral_share`. App steps are puja / when / where; website steps are details /
  puja / address.
- The funnel compares people with people and bookings with bookings; one customer can send
  several requests, so mixing them gives figures over 100%.
- Verified: `node --env-file=.env scripts/pujaAnalyticsCheck.js` 46/46 against the live DB and
  PostHog (adds one website and one app booking, asserts each moved ONLY its own surface,
  removes them). Removing the source filter makes 7 checks fail. All ten screens were read
  in a browser with test bookings. **App changes need an Android build or OTA to report
  anything; the website changes need a website deploy.**

### EZ2. Join as a Pandit (pandit registration on the website)

`pandit-registration.html` (EN + HI, built by `aw/puja-pages.js` `panditJoinPage()`, script
`aw/pandit-join.js`), linked from the Book a Pandit menu and the hub. Reviewed in
Admin -> Astrowani Puja Bookings -> **Pandit Applications** (`pages/PanditApplications.jsx`).
Backend `src/panditApplications.js`; table `pandit_applications` + private bucket
`pandit-photos` (`sql/pandit_applications.sql`, **APPLIED 2026-12-15**).

- **ONE page, no steps and no popup** (owner). The mobile box is also the OTP box: "Get OTP"
  turns the same input into the code field, and six digits check themselves.
- Asks: mobile (verified, never typed into the application), full name, photo, gothra,
  jaati, years of experience, languages, cities from the catalogue + other cities + online,
  pujas from the 181 in the catalogue (search, select all per group) + other pujas, about.
- One application per account. The pandit can change it while it is `new`; once the team
  marks it contacted/approved/rejected it is locked (409).
- **Gothra and jaati are shown only in the admin**, and left out of the team email. The
  photo is re-encoded by sharp (no location data) and stored privately; links are signed
  for an hour.
- Verified: `node --env-file=.env scripts/panditApplicationsCheck.js` 47/47 against the live
  DB and storage (synthetic QA number 9123450004, removed after). Breaking the puja filter
  and the lock gives 4 failures. Driven in a browser with an OTP stub that sends no SMS.
- Nothing about it is in the astrologer app; an approved pandit is still added by the team.

### EZ3. Puja bookings and Google Ads (Performance Max), and the merge of main

- **puja-in-app now includes main** (merged 2026-12-15: 5-language website, browser free call,
  Google Ads tag, language button). The puja branch's Hindi-builder changes were moved into
  main's `aw/make-lang-pages.js` (puja pages in PAGES, `./aw/` reroot fix, the
  ui/puja Hindi dictionaries for `hi` only). `aw/i18n.js` now reads
  `window.ASTROWANI_LANG_STRINGS`. Puja copy is Hindi-only, so in ta/te/kn/ml the puja
  pages fall under 90% coverage and are not built (the Pujas switch links to English).
  The phone-menu breakpoint stays at the puja branch's 1000px, and main's header-fit
  (`awFitNav`) was moved to the same number.
- **Conversion:** `puja_booking_requested` is in `aw/google-tag.js` CONVERSION_LABELS with
  an EMPTY label: nothing is sent until the owner creates the action in Google Ads and
  the label is filled in. The booking reference goes as `transaction_id`.
- **Click ids:** the website keeps the LATEST Google ad click (gclid / gbraid / wbraid,
  90 days, `aw/analytics.js adClick`), separate from the first visit, and sends it with
  a booking. Columns on `puja_bookings` (`sql/puja_google_ads.sql`, **APPLIED
  2026-12-15**). App bookings never carry them.
- **Offline conversions:** Admin -> Puja Bookings -> "Google Ads: completed pujas file"
  downloads `GET /api/admin/puja-bookings/google-ads.csv`: completed website pujas with a
  gclid, within 90 days of the click, valued at the agreed price, India time. Upload it in
  Google Ads -> Conversions -> Uploads. gbraid/wbraid-only rows (iPhone) are counted but
  left out of the file.
- Verified: pujaAnalyticsCheck 51/51 (click ids + the file builder), a live HTTP test of
  the download 7/7, pandit 47/47, payment failures 41/41; every page builder reports no
  change on a second run; the click id is saved in a real browser.
