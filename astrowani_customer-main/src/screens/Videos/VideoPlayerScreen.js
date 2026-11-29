import React, { useContext, useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  ScrollView,
  FlatList,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  useWindowDimensions,
  BackHandler,
} from 'react-native';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import FontAwesome from 'react-native-vector-icons/FontAwesome';
import { moderateScale, scale, verticalScale } from '../../utils/Scaling';
import { COLORS } from '../../Theme/Colors';
import { LanguageContext } from '../../context/LanguageContext';
import { PLAY_STORE_URL } from '../../config/api';
import { captureEvent } from '../../utils/Analytics';
import VideoCard from './VideoCard';
import { toggleSaved, useSavedVideos } from './savedVideos';
import { EXIT_FULLSCREEN_SCRIPT, PAUSE_SCRIPT, loadScript, playerHtml } from './playerHtml';
import { categoryName, fetchVideoLibrary, todaysKatha, videoUrl, videoWords } from './videosApi';

// Guarded requires: both are native modules, and an over-the-air update can reach
// an install built without them.
let WebView = null;
let RNShare = null;
try {
  WebView = require('react-native-webview').WebView;
} catch (_) {}
try {
  RNShare = require('react-native-share').default;
} catch (_) {}

const asDataUrl = blob =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });

/**
 * Downloads the file to share, counting 1 to 100. Until the first bytes arrive
 * there is nothing to measure, so the count creeps towards 30 to show it is alive;
 * from there it follows the real download.
 */
const downloadWithProgress = (url, onPercent) =>
  new Promise((resolve, reject) => {
    let shown = 1;
    let base = null;
    onPercent(shown);
    const creep = setInterval(() => {
      shown = Math.min(30, shown + Math.max(0.3, (30 - shown) * 0.04));
      onPercent(Math.floor(shown));
    }, 300);
    const finish = (settle, value) => {
      clearInterval(creep);
      settle(value);
    };
    const request = new XMLHttpRequest();
    request.open('GET', url);
    request.responseType = 'blob';
    request.onprogress = event => {
      if (!(event.total > 0)) {
        return;
      }
      if (base === null) {
        clearInterval(creep);
        base = shown;
      }
      // 99 at most: turning the download into a shareable file is the last step.
      onPercent(Math.floor(base + (99 - base) * Math.min(1, event.loaded / event.total)));
    };
    request.onload = () =>
      request.status >= 200 && request.status < 300
        ? finish(resolve, request.response)
        : finish(reject, new Error(`share ${request.status}`));
    request.onerror = () => finish(reject, new Error('share network'));
    request.send();
  });

/**
 * Which WhatsApp to open directly, or null to use the phone's share menu.
 * Android only lets the app see WhatsApp if its manifest names it, so builds made
 * before that line was added always get null.
 */
const installedWhatsApp = async () => {
  const choices = [
    ['com.whatsapp', RNShare.Social?.WHATSAPP],
    ['com.whatsapp.w4b', RNShare.Social?.WHATSAPPBUSINESS],
  ];
  for (const [packageName, social] of choices) {
    try {
      const result = await RNShare.isPackageInstalled(packageName);
      if (result?.isInstalled && social) {
        return social;
      }
    } catch (_) {
      return null;
    }
  }
  return null;
};

const VideoPlayerScreen = ({ navigation, route }) => {
  const { language } = useContext(LanguageContext);
  const words = videoWords(language);
  const { height } = useWindowDimensions();
  const [library, setLibrary] = useState(null);
  // Which button is preparing the file: 'whatsapp', 'other' or null.
  const [sharing, setSharing] = useState(null);
  const [percent, setPercent] = useState(0);
  const id = route.params?.id;
  // route.params is absent when the screen is opened by the notification.
  const player = useRef(null);
  const page = useRef(null);
  const fullScreen = useRef(false);
  const saved = useSavedVideos();

  // In full screen, back returns to the normal player rather than leaving the page.
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!fullScreen.current) {
        return false;
      }
      player.current?.injectJavaScript(EXIT_FULLSCREEN_SCRIPT);
      return true;
    });
    return () => back.remove();
  }, []);

  // A WebView keeps playing behind the next screen unless it is told to stop.
  useEffect(
    () => navigation.addListener('blur', () => player.current?.injectJavaScript(PAUSE_SCRIPT)),
    [navigation],
  );

  useEffect(() => {
    fetchVideoLibrary()
      .then(setLibrary)
      .catch(() => {});
  }, []);

  // Opened with no video, as the daily notification does: play today's katha.
  useEffect(() => {
    if (library && !id) {
      navigation.setParams({ id: todaysKatha(library)?.id });
    }
  }, [library, id, navigation]);

  const video = library?.videos.find(v => v.id === id);
  const category = library?.categories.find(c => c.id === video?.category);
  // The videos of this category, in order: what swiping and auto-play move through.
  const siblings = video ? library.videos.filter(v => v.category === video.category) : [];

  // The rest of this category, starting with the one after this.
  const upNext = () => {
    const at = siblings.findIndex(v => v.id === video.id);
    return [...siblings.slice(at + 1), ...siblings.slice(0, at)];
  };

  // What swiping up shows: this category first, then others from the same tab.
  const moreVideos = () => {
    const sameTab = library.categories.filter(c => c.set === category?.set && c.id !== video.category);
    const others = sameTab.flatMap(c => library.videos.filter(v => v.category === c.id).slice(0, 4));
    return [...upNext(), ...others]
      .slice(0, 30)
      .map(v => ({ id: v.id, title: v.title, poster: videoUrl(v.cover) }));
  };

  const playerItem = () => {
    const next = upNext()[0];
    return {
      src: videoUrl(video.video),
      poster: videoUrl(video.cover),
      nextTitle: next?.title || '',
      nextPoster: next ? videoUrl(next.cover) : '',
      astro: category?.set === 'astro',
      more: moreVideos(),
    };
  };

  // The page is built once, on the first video. Later videos are handed to it.
  if (video && !page.current) {
    page.current = { shown: video.id, source: { html: playerHtml(playerItem(), words.player), baseUrl: videoUrl('/') } };
  }

  useEffect(() => {
    if (video && page.current && page.current.shown !== video.id) {
      page.current.shown = video.id;
      player.current?.injectJavaScript(loadScript(playerItem()));
    }
    // playerItem only reads values that change together with `video`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video]);

  useEffect(() => {
    navigation.setOptions({ title: categoryName(category, language) || words.section });
    if (video) {
      captureEvent('video_opened', { video_id: video.id, category: video.category });
    }
  }, [navigation, video, category, language, words.section]);

  if (!video) {
    return (
      <View style={styles.loading}>
        <ActivityIndicator color={COLORS.white} />
      </View>
    );
  }

  const onMessage = event => {
    const message = event.nativeEvent.data;
    if (message === 'next') {
      const next = upNext()[0];
      if (next) {
        navigation.setParams({ id: next.id });
      }
    } else if (message.startsWith('play:')) {
      navigation.setParams({ id: message.slice(5) });
    } else if (message === 'ask') {
      captureEvent('video_ask_astrologer', { video_id: video.id, category: video.category });
      player.current?.injectJavaScript(EXIT_FULLSCREEN_SCRIPT);
      navigation.navigate('Chat');
    } else if (message.startsWith('fullscreen:')) {
      fullScreen.current = message === 'fullscreen:on';
    }
  };

  // The video file itself is shared, not a link.
  const share = async target => {
    if (!RNShare || sharing) {
      return;
    }
    setSharing(target);
    player.current?.injectJavaScript(PAUSE_SCRIPT);
    try {
      const blob = await downloadWithProgress(videoUrl(video.share), setPercent);
      // The blob comes back typed as a generic binary, which names the shared file
      // ".bin" and makes WhatsApp send it as a document. Say it is a video.
      const encoded = await asDataUrl(blob);
      setPercent(100);
      const options = {
        url: encoded.replace(/^data:[^;,]*/, 'data:video/mp4'),
        type: 'video/mp4',
        filename: `astrowani-${video.id}`,
        message: `${video.title}\n\n${words.shareText}: ${PLAY_STORE_URL}`,
        failOnCancel: false,
        useInternalStorage: true,
      };
      const whatsapp = target === 'whatsapp' ? await installedWhatsApp() : null;
      captureEvent('video_shared', { video_id: video.id, category: video.category, via: whatsapp ? 'whatsapp' : 'menu' });
      if (whatsapp) {
        await RNShare.shareSingle({ ...options, social: whatsapp });
      } else {
        await RNShare.open(options);
      }
    } catch (error) {
      console.log('video share failed', error?.message);
      Alert.alert(words.shareFailed);
    } finally {
      setSharing(null);
    }
  };

  const shareButton = (target, label, icon, style) => (
    <TouchableOpacity style={[styles.shareBtn, style]} onPress={() => share(target)} disabled={!!sharing}>
      {sharing === target ? (
        <>
          {/* The button fills from the left as the number climbs. */}
          <View style={[styles.fill, { width: `${percent}%` }]} />
          <Text style={styles.percent}>{percent}%</Text>
        </>
      ) : (
        <>
          {icon}
          <Text style={styles.shareText} numberOfLines={1}>
            {label}
          </Text>
        </>
      )}
    </TouchableOpacity>
  );

  const related = siblings.filter(v => v.id !== video.id);
  const isSaved = saved.includes(video.id);

  const onSave = async () => {
    const now = await toggleSaved(video.id);
    captureEvent(now ? 'video_saved' : 'video_unsaved', { video_id: video.id, category: video.category });
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={{ height: height * 0.6, backgroundColor: '#000' }}>
        {WebView ? (
          <WebView
            ref={player}
            source={page.current.source}
            originWhitelist={['*']}
            mediaPlaybackRequiresUserAction={false}
            allowsInlineMediaPlayback
            allowsFullscreenVideo
            onMessage={onMessage}
            mixedContentMode="always"
            // Keeps the page around it from scrolling when the video is swiped.
            nestedScrollEnabled
            scrollEnabled={false}
            overScrollMode="never"
            style={styles.player}
          />
        ) : null}
      </View>

      <View style={styles.info}>
        <View style={styles.titleRow}>
          <Text style={styles.title}>{video.title}</Text>
          <TouchableOpacity style={styles.save} onPress={onSave} accessibilityLabel={words.save}>
            <MaterialIcons
              name={isSaved ? 'favorite' : 'favorite-border'}
              size={moderateScale(24)}
              color={isSaved ? '#E0245E' : COLORS.AstroMaroon}
            />
            <Text style={styles.saveText}>{isSaved ? words.savedTab : words.save}</Text>
          </TouchableOpacity>
        </View>
        <View style={styles.shareRow}>
          {shareButton(
            'whatsapp',
            words.whatsapp,
            <FontAwesome name="whatsapp" size={moderateScale(19)} color={COLORS.white} />,
            styles.whatsappBtn,
          )}
          {shareButton(
            'other',
            words.share,
            <MaterialIcons name="share" size={moderateScale(18)} color={COLORS.white} />,
          )}
        </View>
      </View>

      <Text style={styles.more}>{words.more}</Text>
      <FlatList
        horizontal
        data={related}
        keyExtractor={v => v.id}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.row}
        renderItem={({ item }) => (
          <VideoCard
            video={item}
            width={scale(110)}
            style={styles.card}
            onPress={v => navigation.setParams({ id: v.id })}
          />
        )}
      />
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#000' },
  container: { flex: 1, backgroundColor: '#F7EBDD' },
  // Clears the floating tab bar.
  content: { paddingBottom: verticalScale(95) },
  player: { flex: 1, backgroundColor: '#000' },
  info: { padding: scale(14), backgroundColor: COLORS.white },
  titleRow: { flexDirection: 'row', alignItems: 'flex-start' },
  save: { alignItems: 'center', paddingLeft: scale(12), minWidth: scale(52) },
  saveText: { color: COLORS.AstroMaroon, fontFamily: 'Lato-Regular', fontSize: moderateScale(10) },
  title: {
    flex: 1,
    color: '#1A1A1A',
    fontFamily: 'Lato-Bold',
    fontSize: moderateScale(16),
    lineHeight: moderateScale(24),
    marginBottom: verticalScale(10),
  },
  shareRow: { flexDirection: 'row', gap: scale(10) },
  shareBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.AstroMaroon,
    borderRadius: moderateScale(24),
    paddingVertical: verticalScale(10),
    paddingHorizontal: scale(8),
    // Keeps the progress fill inside the rounded ends.
    overflow: 'hidden',
    minHeight: verticalScale(40),
  },
  fill: { position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: 'rgba(255,255,255,0.28)' },
  percent: { color: COLORS.white, fontFamily: 'Lato-Bold', fontSize: moderateScale(15) },
  whatsappBtn: { backgroundColor: '#1FAF54' },
  shareText: { flexShrink: 1, color: COLORS.white, fontFamily: 'Lato-Bold', fontSize: moderateScale(13), marginLeft: scale(8) },
  more: {
    color: '#000',
    fontFamily: 'Lato-Bold',
    fontSize: moderateScale(14),
    paddingHorizontal: scale(14),
    paddingTop: verticalScale(14),
  },
  row: { paddingHorizontal: scale(10), paddingVertical: verticalScale(10) },
  card: { marginHorizontal: scale(5) },
});

export default VideoPlayerScreen;
