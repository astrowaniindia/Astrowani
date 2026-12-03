// src/utils/busyLabel.js
// Shared "Busy · Xm" copy for every card/profile that shows an astrologer's busy state.
// Uses the standalone translate(), which follows the app language, so every caller
// gets the reader's language without passing `t` in.
import { translate } from '../context/LanguageContext';

export function formatBusyLabel(elapsedSeconds) {
  if (!elapsedSeconds || elapsedSeconds < 60) return translate('common.busy');
  const mins = Math.floor(elapsedSeconds / 60);
  return translate('common.busyFor', { mins });
}
