// Links a running live broadcast (GoLiveScreen) to the rest of the app.
//
// A live astrologer can now take a chat / call / video. The broadcast is paused, not
// ended: GoLiveScreen stays mounted underneath the consultation screen with its viewers
// still connected, releases the camera and mic, and picks them up again when the
// astrologer comes back to it. Three things need to know a live is running:
//   * HomeScreen, which must NOT pop the stack to the dashboard when a request arrives
//     (that unmounts GoLiveScreen and kills the stream), and which hands its incoming
//     request to the live screen so it can be answered from there.
//   * the consultation screens, which pause the live before opening the camera/mic, and
//     on hang-up return to it instead of resetting the stack to the dashboard.
import { DeviceEventEmitter } from 'react-native';

const INCOMING_EVENT = 'liveControl.incoming';

let live = null; // { pause(kind): Promise<void> }
let incoming = null; // { data, queueCount, onAccept(), onCancel() } | null

export function registerLive(handle) {
  live = handle;
  return () => { if (live === handle) live = null; };
}

export function isLiveMounted() {
  return !!live;
}

// Await before getUserMedia: the live must let go of the camera and mic first.
export async function pauseLive(kind) {
  if (!live) return;
  try { await live.pause(kind); } catch (_) {}
}

// Leaving a consultation. Returns true when it went back to the paused live, which
// resumes itself on focus; false means the caller should go to the dashboard as before.
export function returnToLive(navigation) {
  if (!live) return false;
  try {
    navigation.navigate('GoLiveScreen');
    return true;
  } catch (_) {
    return false;
  }
}

export function publishIncoming(next) {
  incoming = next || null;
  DeviceEventEmitter.emit(INCOMING_EVENT, incoming);
}

export function currentIncoming() {
  return incoming;
}

export function subscribeIncoming(fn) {
  const sub = DeviceEventEmitter.addListener(INCOMING_EVENT, fn);
  return () => sub.remove();
}
