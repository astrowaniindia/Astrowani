import React, { useContext, useEffect, useState } from 'react';
import { View, Text, FlatList, StyleSheet, TouchableOpacity, Platform } from 'react-native';
import { moderateScale, scale, verticalScale } from '../../utils/Scaling';
import { COLORS } from '../../Theme/Colors';
import { LanguageContext } from '../../context/LanguageContext';
import { captureEvent } from '../../utils/Analytics';
import VideoCard from './VideoCard';
import { fetchVideoLibrary, pickForHome, videoWords } from './videosApi';

// An over-the-air update can reach an install built without the web view, and
// there the player would be blank. Android only: the videos end with a Google
// Play badge, which Apple does not accept.
let canPlay = false;
try {
  canPlay = Platform.OS === 'android' && !!require('react-native-webview').WebView;
} catch (_) {}

/** Home screen row. Renders nothing until there are videos to show. */
const HomeVideosSection = ({ navigation, divider = null }) => {
  const { language, t } = useContext(LanguageContext);
  const [videos, setVideos] = useState([]);
  const words = videoWords(language);

  useEffect(() => {
    let alive = true;
    if (!canPlay) {
      return undefined;
    }
    fetchVideoLibrary()
      .then(library => alive && setVideos(pickForHome(library)))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  if (!videos.length) return null;

  const open = video => {
    captureEvent('home_screen_click', { section: 'video_card', label: video.id });
    navigation.navigate('VideoPlayer', { id: video.id });
  };

  return (
    <View style={styles.wrap}>
      {divider}
      <View style={styles.header}>
        <Text style={styles.heading}>{words.section}</Text>
        <TouchableOpacity
          style={styles.viewAllBtn}
          onPress={() => {
            captureEvent('home_screen_click', { section: 'video_view_all' });
            navigation.navigate('Videos');
          }}>
          <Text style={styles.viewAll}>{t('home.viewAll')}</Text>
        </TouchableOpacity>
      </View>
      <FlatList
        horizontal
        data={videos}
        keyExtractor={v => v.id}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.row}
        renderItem={({ item }) => <VideoCard video={item} width={scale(130)} onPress={open} style={styles.card} />}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: {},
  // Same boxed heading as the blog section below it.
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginHorizontal: scale(15),
    marginTop: verticalScale(25),
    marginBottom: verticalScale(4),
    borderWidth: 1.5,
    borderColor: COLORS.AstroMaroon,
    borderRadius: moderateScale(16),
    paddingHorizontal: scale(15),
    paddingVertical: verticalScale(12),
    backgroundColor: '#fff',
    elevation: 3,
  },
  heading: { flex: 1, color: 'black', fontFamily: 'Lato-Bold', fontSize: moderateScale(16) },
  viewAllBtn: {
    flexShrink: 0,
    maxWidth: '48%',
    marginLeft: scale(10),
    backgroundColor: COLORS.AstroGold,
    borderRadius: moderateScale(25),
    paddingHorizontal: scale(18),
    paddingVertical: verticalScale(6),
    elevation: 2,
  },
  viewAll: { color: COLORS.AstroMaroon, fontFamily: 'Lato-Bold', fontSize: moderateScale(13) },
  row: { paddingHorizontal: scale(10), paddingVertical: verticalScale(12) },
  card: { marginHorizontal: scale(6) },
});

export default HomeVideosSection;
