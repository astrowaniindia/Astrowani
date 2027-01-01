// FreeBotChatScreen.js — the free 5-minute "bot chat" welcome offer.
// Visually mirrors ChatSessionScreen.js (real chat) closely so it feels like a
// genuine session, but there is no real chat_sessions row, no socket, and no
// astrologer on the other end.
//
// Replies come from Gemini via POST /api/free-bot-chat/reply (backend
// src/freeChatAi.js, instructions written in admin). The backend already walks all
// the Gemini keys on one request. When that still fails, this screen shows a short
// holding line and ASKS AGAIN: keys that just failed are skipped for a minute, so the
// second ask reaches the keys not tried yet. Only when both fail does THAT message get
// a scripted reply (utils/freeChatFallback.js); the next message asks Gemini again.
// After GIVE_UP_AFTER failed messages in a row - Gemini really is down - the rest of
// the chat is scripted, so the customer is not left waiting 30s on every message.
// Reasons the server will keep giving all chat (AI off, not in audience, chat window
// over, daily cap) switch to scripted at once, as before. Until 2026-12-04 the FIRST
// failure of any kind made the whole rest of the chat scripted: 1 chat in 3.
// No wallet reward anymore — the moment this screen mounts, POST
// /api/free-bot-chat/mark-used marks the one-time free chat as used (so it
// never offers itself again), regardless of how the customer leaves —
// natural end, manual end, or closing the app mid-chat. In its place, a
// referral nudge (ReferralPromptHost) shows once the chat ends.
import React, { useContext, useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  FlatList,
  Image,
  ImageBackground,
  KeyboardAvoidingView,
  Platform,
  Modal,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { COLORS } from '../../Theme/Colors';
import { moderateScale, scale, verticalScale } from '../../utils/Scaling';
import Ionicons from 'react-native-vector-icons/Ionicons';
import Instance from '../../api/ApiCall';
import useElapsedSeconds from '../../hooks/useElapsedSeconds';
import { FREE_CHAT_PERSONA } from '../../data/freeBotChatPersona';
import { getOpeningMessage, getOfflineFreeChatReply } from '../../utils/freeChatFallback';
import { captureEvent } from '../../utils/Analytics';
import { askWithRetry } from '../../utils/freeChatAsk';
import { sendConversation, persistNewMessages } from '../../utils/freeChatSync';
import { createReplyQueue, conversationHistory, deliverBurst, isUrgentReply, waitForTurn, IDLE_MS } from '../../utils/freeChatQueue';
import { showReferralPrompt } from '../../components/ReferralPromptHost';
import { showStatusPopup } from '../../components/StatusPopup';
import { LanguageContext } from '../../context/LanguageContext';
import {useModalPresence} from '../../utils/modalPresentation';

const CHAT_DURATION_SECONDS = 300;
// Follow-ups to a silent customer per chat (see followUpIfQuiet).
const MAX_FOLLOW_UPS = 1;
// Longer than the backend's own 15s budget across its model list, so normally the
// backend answers "fall back" first; this only catches the backend being slow.
const AI_REQUEST_TIMEOUT_MS = 18000;
// Shown while the second ask is in flight. Not sent to Gemini as history.
function holdingLine(language) {
  return language === 'Hindi' ? 'एक मिनट जी' : 'ek min ji';
}

/**
 * One AI reply, or null when this chat should switch to the scripted engine.
 * Never throws.
 */
async function fetchAiReply({ syncRef, history, opening, secondsLeft, language, retry = false, quietSeconds = 0, signal }) {
  try {
    const token = await AsyncStorage.getItem('token');
    const data = await sendConversation(syncRef, history, async (payload) => (await Instance.post(
      '/api/free-bot-chat/reply',
      {
        ...payload,
        opening,
        secondsLeft,
        language: language === 'Hindi' ? 'hi' : 'en',
        retry,
        ...(quietSeconds > 0 ? { quietSeconds } : {}),
      },
      { headers: token ? { Authorization: `Bearer ${token}` } : {}, timeout: AI_REQUEST_TIMEOUT_MS, signal },
    )).data, signal);
    if (data?.reply && typeof data.reply === 'string' && data.reply.trim()) {
      return { reply: data.reply, typingMs: Number(data.typingMs) || 0, allowIdle: data.allowIdle === true };
    }
    return { reply: null, reason: data?.reason || 'no_reply' };
  } catch (e) {
    return { reply: null, reason: e?.response?.status ? `http_${e.response.status}` : 'network' };
  }
}

// An instant reply reads as a machine, not a pandit typing. The backend says how
// long this reply "takes to type" (admin-set, scaled by length); whatever the AI
// call already took counts toward it, and it never runs past the chat's end.
async function waitForTyping(typingMs, startedAt, secondsLeft, signal) {
  const elapsed = Date.now() - startedAt;
  const ceiling = Math.max(0, (secondsLeft - 2) * 1000 - elapsed);
  const wait = Math.min(typingMs - elapsed, ceiling, 30000);
  if (wait > 0) await waitForTurn(wait, signal);
}

const FreeBotChatScreen = ({ navigation, route }) => {
  const insets = useSafeAreaInsets();
  const { t, language } = useContext(LanguageContext);
  // False once Gemini is given up on for the rest of this chat (see the top of the file).
  const useAiRef = useRef(true);
  // Kept between messages by utils/freeChatAsk.js: failures in a row, given up, any scripted yet.
  const askStateRef = useRef({ streak: 0, gaveUp: false, anyScripted: false });
  const messagesRef = useRef([]);
  const syncRef = useRef(null);
  const savedRef = useRef(0);
  const askStartRef = useRef(0); // when the current reply was first asked for
  const secondsRef = useRef(0);
  // Admin-editable persona passed from Home.js's FreeChatOfferPopup — falls
  // back to the bundled default if navigated to without it.
  const persona = route?.params?.persona;
  const personaName = persona?.name || FREE_CHAT_PERSONA.name;
  const personaImage = persona?.image ? { uri: persona.image } : FREE_CHAT_PERSONA.image;
  // The 5 minutes start when the chat actually starts (the greeting appears, or the
  // customer writes first), not when the screen mounts: the greeting can take several
  // seconds, and those used to come off the customer's free time.
  const [sessionStartMs, setSessionStartMs] = useState(null);
  const sessionStartRef = useRef(null);
  const [chatActive, setChatActive] = useState(true);
  const seconds = useElapsedSeconds(sessionStartMs, chatActive);
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState('');
  const [botTyping, setBotTyping] = useState(false);
  const [completedVisible, setCompletedVisible] = useState(false);
  // Declares this modal to the presentation registry so root-level popups
  // wait for it instead of colliding with it on iOS (utils/modalPresentation).
  useModalPresence(completedVisible);
  const hasEndedRef = useRef(false);
  const flatListRef = useRef(null);
  const msgIdRef = useRef(0);
  const sentCountRef = useRef(0); // customer messages sent, for the admin's free chat funnel
  // The latest replyToPending (it closes over language/persona); the queue is made once.
  const replyFnRef = useRef(null);
  const idleFnRef = useRef(null);
  const canFollowUpRef = useRef(null);
  const queueRef = useRef(null);
  const makeQueue = () => createReplyQueue({
    reply: (signal) => replyFnRef.current?.(signal),
    onIdle: (signal) => idleFnRef.current?.(signal),
    canIdle: () => (canFollowUpRef.current ? canFollowUpRef.current() : false),
    setBusy: (b) => setBotTyping(b),
  });
  // Only a server-approved follow-up to a delivered answer can break silence.
  const followUpsRef = useRef(0);
  const allowIdleRef = useRef(false);
  const draftingRef = useRef(false);
  if (!queueRef.current) queueRef.current = makeQueue();

  const pad = (n) => n.toString().padStart(2, '0');
  const nextId = () => `local-${++msgIdRef.current}`;

  const appendMessage = (sender, message, extra = {}) => {
    if (!sessionStartRef.current) {
      sessionStartRef.current = Date.now();
      setSessionStartMs(sessionStartRef.current);
    }
    const m = { id: nextId(), sender, message, created_at: new Date().toISOString(), ...extra };
    messagesRef.current = [...messagesRef.current, m];
    setMessages((prev) => [...prev, m]);
  };

  /** Gemini's reply (asked up to twice), or null for "scripted reply for this one". */
  const askAi = async ({ history, opening, secondsLeft, onHolding, signal }) => {
    const ai = await askWithRetry({
      state: askStateRef.current,
      // Let an ordinary request settle before asking again, even if superseded.
      // A greeting can be dropped immediately when the customer speaks.
      fetchReply: ({ retry }) => fetchAiReply({ syncRef, history, opening, secondsLeft, language, retry, signal: opening ? signal : undefined }),
      capture: captureEvent,
      onHolding,
      secondsLeftNow: () => secondsLeft - (Date.now() - askStartRef.current) / 1000,
      ended: () => hasEndedRef.current || signal.aborted,
    });
    if (askStateRef.current.gaveUp) useAiRef.current = false;
    return ai;
  };

  // Persist the transcript so Chat History (drawerScreens/ChatHistoryScreen.js) can
  // show it afterwards. Until this existed, these messages lived only in component
  // state and died with the screen — there was nothing to show.
  //
  // Re-send only the unacknowledged tail. Upsert by client ID repairs
  // dropped writes and tolerates overlap while a previous POST is in flight.
  // Fire-and-forget, and deliberately silent on failure: a chat must never stall or
  // show an error because of history bookkeeping.
  const chatIdRef = useRef(`${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
  useEffect(() => {
    if (!messages.length) return;
    (async () => {
      try {
        const token = await AsyncStorage.getItem('token');
        await persistNewMessages(savedRef, messages, async (pending) => (await Instance.post(
          '/api/free-bot-chat/messages',
          {
            chatId: chatIdRef.current,
            messages: pending.map((m) => ({
              clientId: m.id,
              sender: m.sender === 'me' ? 'customer' : 'bot',
              message: m.message,
              created_at: m.created_at,
            })),
          },
          { headers: token ? { Authorization: `Bearer ${token}` } : {} },
        )).data);
      } catch (_) {
        // The next write retries every unacknowledged message.
      }
    })();
  }, [messages]);

  useEffect(() => {
    captureEvent('free_bot_chat_started');
    // A fresh queue per mount: the cleanup below disposes it, and a remount (StrictMode
    // in development) must not inherit a dead one.
    queueRef.current = makeQueue();
    // The greeting is the first reply in the queue: anything the customer types while it
    // loads waits for it and is answered next, so there is never a second greeting.
    const openingTimer = setTimeout(() => {
      queueRef.current.start(async (signal) => {
        // Already typed before the greeting could start: answer that instead.
        if (messagesRef.current.some((m) => m.sender === 'me')) return;
        const startedAt = Date.now();
        askStartRef.current = startedAt;
        // No holding line before a greeting: the typing dots simply stay up while it asks again.
        const ai = await askAi({ history: [], opening: true, secondsLeft: CHAT_DURATION_SECONDS, signal });
        if (ai) await waitForTyping(ai.typingMs, startedAt, CHAT_DURATION_SECONDS, signal);
        await deliverBurst(ai?.reply || getOpeningMessage(), signal, appendBot);
      });
    }, 600);
    // Marks the free chat as used the instant the customer actually enters it —
    // not on completion — so it can't be re-offered no matter how they leave.
    (async () => {
      try {
        const token = await AsyncStorage.getItem('token');
        await Instance.post(
          '/api/free-bot-chat/mark-used',
          {},
          { headers: token ? { Authorization: `Bearer ${token}` } : {} },
        );
      } catch (e) {
        console.warn('free-bot-chat mark-used error:', e.message);
      }
    })();
    return () => {
      clearTimeout(openingTimer);
      queueRef.current.dispose();
    };
    // Mount-only: one greeting per chat, in the language the chat opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const finishNaturally = () => {
    if (hasEndedRef.current) return;
    hasEndedRef.current = true;
    queueRef.current.dispose();
    setChatActive(false);
    captureEvent('free_bot_chat_ended', { completed: true, messages_sent: sentCountRef.current });
    setCompletedVisible(true);
  };

  useEffect(() => {
    secondsRef.current = seconds;
    if (seconds >= CHAT_DURATION_SECONDS && !hasEndedRef.current) {
      finishNaturally();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seconds]);

  const manualEnd = () => {
    if (hasEndedRef.current) return;
    hasEndedRef.current = true;
    queueRef.current.dispose();
    captureEvent('free_bot_chat_ended', { completed: false, messages_sent: sentCountRef.current });
    if (navigation.canGoBack()) navigation.goBack();
    else navigation.replace('Home');
    showReferralPrompt();
  };

  // Ask before ending the free chat early. It is marked used the moment this screen
  // opens, so leaving now loses it for good — worth one confirmation, in the app's own
  // popup style (not the OS Alert). `onConfirm` is what happens on "End chat".
  const askToEnd = (onConfirm) => {
    showStatusPopup({
      variant: 'endCall',
      title: t('freeBotChat.endTitle'),
      message: t('freeBotChat.endMsg'),
      confirmText: t('chatSession.end'),
      cancelText: t('freeBotChat.keepChatting'),
      onConfirm,
    });
  };

  // The phone's back button, the swipe-back gesture and the header arrow all arrive
  // here as a GO_BACK/POP. `beforeRemove` covers all three with one listener (same
  // approach as hooks/useConfirmLeaveReport). Once the chat has ended — naturally, or
  // after the customer confirmed — navigation passes straight through. A reset or
  // replace (logout, session expired, deep link) is never blocked.
  useEffect(() => {
    const unsub = navigation.addListener('beforeRemove', (e) => {
      if (hasEndedRef.current) return;
      const type = e.data?.action?.type;
      if (type !== 'GO_BACK' && type !== 'POP') return;
      e.preventDefault();
      askToEnd(() => {
        if (hasEndedRef.current) return;
        hasEndedRef.current = true;
        queueRef.current.dispose();
        captureEvent('free_bot_chat_ended', { completed: false, messages_sent: sentCountRef.current });
        navigation.dispatch(e.data.action);
        showReferralPrompt();
      });
    });
    return unsub;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigation]);

  const sendMessage = () => {
    if (!text.trim() || hasEndedRef.current) return;
    const msg = text.trim();
    setText('');
    appendMessage('me', msg);
    sentCountRef.current += 1;
    allowIdleRef.current = false;
    draftingRef.current = false;
    // Once per chat: enough for the "Sent a message" funnel stage without an event per message.
    if (sentCountRef.current === 1) captureEvent('free_bot_chat_message_sent');
    // Answered by the queue: once, after the customer pauses, together with anything
    // else they send meanwhile (utils/freeChatQueue.js).
    queueRef.current.nudge();
  };

  const appendBot = (line) => appendMessage('bot', line);

  // An interrupted request cannot append any more bubbles. Thus if no answer
  // appeared, the newly arrived lines stay grouped with the original question.
  const replyToPending = async (signal) => {
    if (hasEndedRef.current) return;
    const history = conversationHistory(messagesRef.current);
    if (history[history.length - 1]?.sender !== 'me') return;
    allowIdleRef.current = false;
    const secondsLeft = Math.max(0, CHAT_DURATION_SECONDS - secondsRef.current);
    let reply = null;
    if (useAiRef.current) {
      const startedAt = Date.now();
      askStartRef.current = startedAt;
      const ai = await askAi({
        history,
        signal,
        opening: false,
        secondsLeft,
        onHolding: () => {
          const latest = messagesRef.current[messagesRef.current.length - 1];
          if (!signal.aborted && !latest?.holding) {
            appendMessage('bot', holdingLine(language), { holding: true });
          }
        },
      });
      if (ai) {
        reply = ai.reply;
        if (!isUrgentReply(reply)) await waitForTyping(ai.typingMs, startedAt, secondsLeft, signal);
        if (!signal.aborted) allowIdleRef.current = ai.allowIdle;
      }
    }
    if (signal.aborted) return;
    const answer = reply || getOfflineFreeChatReply(history);
    // Two pauses can take nine seconds. Near the cutoff show the whole answer.
    if (CHAT_DURATION_SECONDS - secondsRef.current <= 10) appendBot(answer);
    else await deliverBurst(answer, signal, appendBot);
  };
  replyFnRef.current = replyToPending;

  const canFollowUp = () => allowIdleRef.current && !draftingRef.current &&
    !hasEndedRef.current && useAiRef.current && followUpsRef.current < MAX_FOLLOW_UPS &&
    CHAT_DURATION_SECONDS - secondsRef.current > 60;
  canFollowUpRef.current = canFollowUp;
  idleFnRef.current = async (signal) => {
    if (!canFollowUp()) return;
    allowIdleRef.current = false;
    const history = conversationHistory(messagesRef.current);
    const secondsLeft = CHAT_DURATION_SECONDS - secondsRef.current;
    const startedAt = Date.now();
    const ai = await fetchAiReply({ syncRef, history, opening: false, secondsLeft, language, signal, quietSeconds: Math.round(IDLE_MS / 1000) });
    if (!ai?.reply || signal.aborted || draftingRef.current) return;
    await waitForTyping(ai.typingMs, startedAt, secondsLeft, signal);
    if (signal.aborted || draftingRef.current || CHAT_DURATION_SECONDS - secondsRef.current <= 60) return;
    followUpsRef.current += 1;
    appendBot(ai.reply.trim().replace(/\n+/g, ' '));
  };

  const remaining = Math.max(0, CHAT_DURATION_SECONDS - seconds);
  const mm = Math.floor(remaining / 60);
  const ss = remaining % 60;

  const renderMessage = ({ item }) => {
    const isMine = item.sender === 'me';
    const time = new Date(item.created_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
    return (
      <View style={[styles.bubble, isMine ? styles.myBubble : styles.theirBubble]}>
        <Text style={[styles.bubbleText, isMine && styles.myBubbleText]}>{item.message}</Text>
        <View style={styles.timeContainer}>
          <Text style={[styles.timeText, isMine && styles.myTimeText]}>{time}</Text>
          {isMine && <Ionicons name="checkmark-done" size={14} color="#ffd" style={styles.readIcon} />}
        </View>
      </View>
    );
  };

  const finish = () => {
    setCompletedVisible(false);
    if (navigation.canGoBack()) navigation.goBack();
    else navigation.replace('Home');
    showReferralPrompt();
  };

  return (
    <KeyboardAvoidingView
      style={[styles.container, { paddingTop: insets.top }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => askToEnd(manualEnd)} style={styles.backBtn}>
          <Ionicons name="arrow-back" size={24} color="#fff" />
        </TouchableOpacity>

        <Image source={personaImage} style={styles.headerAvatar} />

        <View style={styles.headerCenter}>
          <Text style={styles.astroName} numberOfLines={1}>AI · {personaName}</Text>
          {botTyping ? (
            <Text style={[styles.charge, { color: '#88ffa8', fontStyle: 'italic' }]}>{t('chatSession.typing')}</Text>
          ) : (
            <Text style={styles.charge}>{t('freeBotChat.freeChat')}</Text>
          )}
        </View>

        <View style={styles.headerRight}>
          <Text style={styles.timer}>{pad(mm)}:{pad(ss)}</Text>
          <TouchableOpacity style={styles.endBtn} onPress={() => askToEnd(manualEnd)}>
            <Ionicons name="call" size={16} color="#fff" />
            <Text style={styles.endText}>{t('chatSession.end')}</Text>
          </TouchableOpacity>
        </View>
      </View>

      <View style={styles.freeBanner}>
        <Ionicons name="gift-outline" size={16} color="#7A5B00" />
        <Text style={styles.freeBannerText}>{t('freeBotChat.freeBanner')}</Text>
      </View>

      <ImageBackground
        source={{ uri: 'https://user-images.githubusercontent.com/15075759/28719144-86dc0f70-73b1-11e7-911d-60d70fcded21.png' }}
        style={{ flex: 1 }}
        imageStyle={{ opacity: 0.15 }}>
        <FlatList
          ref={flatListRef}
          data={messages}
          style={{ flex: 1 }}
          keyExtractor={(item) => item.id}
          renderItem={renderMessage}
          contentContainerStyle={styles.messagesList}
          onContentSizeChange={() => flatListRef.current?.scrollToEnd({ animated: true })}
        />
      </ImageBackground>

      <View style={[styles.inputRow, { paddingBottom: insets.bottom + 16 }]}>
        <TextInput
          style={styles.input}
          value={text}
          onChangeText={(value) => {
            draftingRef.current = !!value.trim();
            setText(value);
          }}
          placeholder={t('freeBotChat.messagePlaceholder')}
          placeholderTextColor="#aaa"
          multiline
        />
        <TouchableOpacity style={styles.sendBtn} onPress={sendMessage}>
          <Ionicons name="send" size={22} color="#fff" />
        </TouchableOpacity>
      </View>

      <Modal transparent visible={completedVisible} animationType="fade">
        <View style={styles.overlay}>
          <View style={styles.completedCard}>
            <Ionicons name="checkmark-circle" size={54} color="#1a8f4c" />
            <Text style={styles.completedTitle}>{t('freeBotChat.completeTitle')}</Text>
            <Text style={styles.completedMsg}>
              {t('freeBotChat.completeMsg')}
            </Text>
            <TouchableOpacity style={styles.completedBtn} onPress={finish}>
              <Text style={styles.completedBtnText}>{t('freeBotChat.greatThanks')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
};

export default FreeBotChatScreen;

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.AstroMaroon },
  header: {
    backgroundColor: COLORS.AstroMaroon,
    paddingVertical: 10,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    elevation: 4,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255,255,255,0.1)',
  },
  backBtn: { marginRight: 8, padding: 4 },
  headerAvatar: { width: 40, height: 40, borderRadius: 20, marginRight: 10, borderWidth: 1, borderColor: COLORS.AstroGold },
  headerCenter: { flex: 1, marginRight: 4 },
  astroName: { color: '#fff', fontSize: 16, fontWeight: '700' },
  charge: { color: COLORS.AstroGold, fontSize: 12, marginTop: 2 },
  headerRight: { alignItems: 'center', flexDirection: 'row' },
  timer: { color: '#fff', fontSize: 16, fontWeight: '700', letterSpacing: 1, fontVariant: ['tabular-nums'], marginRight: 12 },
  endBtn: { backgroundColor: '#ff4444', flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 20, elevation: 2 },
  endText: { color: '#fff', marginLeft: 4, fontWeight: '700', fontSize: 13 },
  freeBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#FFF3CD',
    paddingVertical: 8,
    paddingHorizontal: 14,
  },
  freeBannerText: { color: '#7A5B00', fontSize: 12, fontWeight: '600', flexShrink: 1 },
  messagesList: { padding: 12, paddingBottom: 20 },
  bubble: {
    maxWidth: '80%',
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginBottom: 12,
    elevation: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.2,
    shadowRadius: 1.5,
  },
  myBubble: { alignSelf: 'flex-end', backgroundColor: COLORS.AstroMaroon, borderBottomRightRadius: 4 },
  theirBubble: { alignSelf: 'flex-start', backgroundColor: '#fff', borderBottomLeftRadius: 4 },
  bubbleText: { color: '#2c3e50', fontSize: 15.5, lineHeight: 22 },
  myBubbleText: { color: '#fff' },
  timeContainer: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', marginTop: 4 },
  timeText: { fontSize: 11, color: '#888', alignSelf: 'flex-end' },
  myTimeText: { color: 'rgba(255,255,255,0.7)' },
  readIcon: { marginLeft: 4 },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: '#fff',
    borderTopWidth: 1,
    borderTopColor: '#f0f0f0',
  },
  input: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#e0e0e0',
    borderRadius: 24,
    paddingHorizontal: 18,
    paddingVertical: 10,
    fontSize: 16,
    maxHeight: 120,
    color: '#333',
    marginRight: 10,
    backgroundColor: '#f9f9f9',
  },
  sendBtn: {
    backgroundColor: COLORS.AstroMaroon,
    borderRadius: 25,
    width: 46,
    height: 46,
    justifyContent: 'center',
    alignItems: 'center',
    elevation: 2,
  },
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: scale(30),
  },
  completedCard: {
    width: '100%',
    backgroundColor: '#fff',
    borderRadius: moderateScale(20),
    paddingVertical: verticalScale(26),
    paddingHorizontal: scale(22),
    alignItems: 'center',
    elevation: 12,
  },
  completedTitle: {
    fontSize: moderateScale(19),
    fontWeight: 'bold',
    color: COLORS.AstroMaroon,
    marginTop: verticalScale(10),
    marginBottom: verticalScale(8),
  },
  completedMsg: {
    fontSize: moderateScale(14),
    color: '#555',
    textAlign: 'center',
    lineHeight: moderateScale(20),
    marginBottom: verticalScale(22),
  },
  completedBtn: {
    backgroundColor: COLORS.AstroMaroon,
    borderRadius: moderateScale(25),
    paddingVertical: verticalScale(12),
    width: '100%',
    alignItems: 'center',
  },
  completedBtnText: {
    color: '#fff',
    fontWeight: 'bold',
    fontSize: moderateScale(15),
  },
});
