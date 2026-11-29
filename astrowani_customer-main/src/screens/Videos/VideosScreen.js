import React, { useContext, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  FlatList,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  useWindowDimensions,
  Image,
} from 'react-native';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import { moderateScale, scale, verticalScale } from '../../utils/Scaling';
import { COLORS } from '../../Theme/Colors';
import { LanguageContext } from '../../context/LanguageContext';
import { captureEvent } from '../../utils/Analytics';
import VideoCard from './VideoCard';
import { useSavedVideos } from './savedVideos';
import { SECTIONS, categoryName, fetchVideoLibrary, todaysKatha, videoUrl, videoWords } from './videosApi';

/** Every video: Kathas or Astrology Lessons, then a category within it; and the saved ones. */
const VideosScreen = ({ navigation }) => {
  const { language } = useContext(LanguageContext);
  const words = videoWords(language);
  const { width } = useWindowDimensions();
  const [library, setLibrary] = useState(null);
  const [failed, setFailed] = useState(false);
  const [section, setSection] = useState(SECTIONS[0].id);
  const [category, setCategory] = useState('all');
  const saved = useSavedVideos();
  const categories = useMemo(
    () => (library ? library.categories.filter(c => c.set === section) : []),
    [library, section],
  );

  const load = (force) => {
    setFailed(false);
    fetchVideoLibrary(force)
      .then(setLibrary)
      .catch(() => setFailed(true));
  };

  useEffect(() => load(false), []);

  useEffect(() => {
    navigation.setOptions({ title: words.section });
  }, [navigation, words.section]);

  const videos = useMemo(() => {
    if (!library) return [];
    if (section === 'saved') {
      return saved.map(id => library.videos.find(v => v.id === id)).filter(Boolean);
    }
    if (category !== 'all') return library.videos.filter(v => v.category === category);
    // "All" alternates between categories so one subject does not fill the page.
    const groups = categories.map(c => library.videos.filter(v => v.category === c.id));
    const total = groups.reduce((sum, g) => sum + g.length, 0);
    const mixed = [];
    for (let i = 0; mixed.length < total; i++) {
      groups.forEach(g => g[i] && mixed.push(g[i]));
    }
    return mixed;
  }, [library, categories, category, section, saved]);

  if (failed) {
    return (
      <TouchableOpacity style={styles.centre} onPress={() => load(true)}>
        <Text style={styles.message}>{words.failed}</Text>
      </TouchableOpacity>
    );
  }
  if (!library) {
    return (
      <View style={styles.centre}>
        <ActivityIndicator color={COLORS.AstroMaroon} />
      </View>
    );
  }

  const chips = [{ id: 'all', en: words.all, hi: words.all }, ...categories];
  const cardWidth = (width - scale(42)) / 2;
  const tabs = [...SECTIONS, { id: 'saved', en: words.savedTab, hi: words.savedTab }];
  const today = section === 'story' && category === 'all' ? todaysKatha(library) : null;
  const open = v => navigation.navigate('VideoPlayer', { id: v.id });

  const todayCard = today && (
    <TouchableOpacity
      style={styles.today}
      activeOpacity={0.85}
      onPress={() => {
        captureEvent('video_today_opened', { video_id: today.id });
        open(today);
      }}>
      <Image source={{ uri: videoUrl(today.cover) }} style={styles.todayCover} />
      <View style={styles.todayText}>
        <Text style={styles.todayLabel}>{words.today}</Text>
        <Text style={styles.todayTitle} numberOfLines={3}>{today.title}</Text>
      </View>
      <MaterialIcons name="play-circle-filled" size={moderateScale(34)} color={COLORS.AstroGold} />
    </TouchableOpacity>
  );

  return (
    <View style={styles.container}>
      <View style={styles.tabs}>
        {tabs.map(s => {
          const active = s.id === section;
          return (
            <TouchableOpacity
              key={s.id}
              style={[styles.tab, active && styles.tabActive]}
              onPress={() => {
                captureEvent('video_section', { section: s.id });
                setSection(s.id);
                setCategory('all');
              }}>
              <Text style={[styles.tabText, active && styles.tabTextActive]}>{categoryName(s, language)}</Text>
            </TouchableOpacity>
          );
        })}
      </View>
      {section !== 'saved' && (
      <View style={styles.chipBar}>
        <ScrollView
          // Back to the first chip when the tab changes.
          key={section}
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chips}>
          {chips.map(c => {
            const active = c.id === category;
            return (
              <TouchableOpacity
                key={c.id}
                style={[styles.chip, active && styles.chipActive]}
                onPress={() => {
                  captureEvent('video_category', { category: c.id });
                  setCategory(c.id);
                }}>
                <Text style={[styles.chipText, active && styles.chipTextActive]}>{categoryName(c, language)}</Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </View>
      )}
      <FlatList
        // A new list per category, so each one starts at the top.
        key={`${section}-${category}`}
        data={videos}
        numColumns={2}
        keyExtractor={v => v.id}
        contentContainerStyle={styles.grid}
        columnWrapperStyle={styles.gridRow}
        initialNumToRender={6}
        ListHeaderComponent={todayCard}
        ListEmptyComponent={section === 'saved' ? <Text style={styles.empty}>{words.noneSaved}</Text> : null}
        renderItem={({ item }) => <VideoCard video={item} width={cardWidth} onPress={open} />}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F7EBDD' },
  centre: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: scale(24), backgroundColor: '#F7EBDD' },
  message: { color: COLORS.AstroMaroon, fontFamily: 'Lato-Bold', fontSize: moderateScale(14), textAlign: 'center' },
  tabs: { flexDirection: 'row', backgroundColor: COLORS.white },
  tab: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: verticalScale(11),
    borderBottomWidth: 3,
    borderBottomColor: '#eadfd8',
  },
  tabActive: { borderBottomColor: COLORS.AstroMaroon },
  tabText: { color: '#8a7a72', fontFamily: 'Lato-Bold', fontSize: moderateScale(14) },
  tabTextActive: { color: COLORS.AstroMaroon },
  chipBar: { backgroundColor: COLORS.white, elevation: 3 },
  chips: { paddingHorizontal: scale(10), paddingVertical: verticalScale(10) },
  chip: {
    borderWidth: 1.5,
    borderColor: COLORS.AstroMaroon,
    borderRadius: moderateScale(20),
    paddingHorizontal: scale(14),
    paddingVertical: verticalScale(6),
    marginRight: scale(8),
  },
  chipActive: { backgroundColor: COLORS.AstroMaroon },
  chipText: { color: COLORS.AstroMaroon, fontFamily: 'Lato-Bold', fontSize: moderateScale(12) },
  chipTextActive: { color: COLORS.white },
  today: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.AstroMaroon,
    borderRadius: moderateScale(16),
    padding: scale(10),
    marginBottom: verticalScale(14),
  },
  todayCover: { width: scale(54), height: scale(96), borderRadius: moderateScale(10), backgroundColor: '#3a1c10' },
  todayText: { flex: 1, paddingHorizontal: scale(12) },
  todayLabel: { color: COLORS.AstroGold, fontFamily: 'Lato-Bold', fontSize: moderateScale(12) },
  todayTitle: {
    color: COLORS.white,
    fontFamily: 'Lato-Bold',
    fontSize: moderateScale(15),
    lineHeight: moderateScale(22),
    marginTop: verticalScale(3),
  },
  empty: {
    color: COLORS.AstroMaroon,
    fontFamily: 'Lato-Regular',
    fontSize: moderateScale(14),
    textAlign: 'center',
    marginTop: verticalScale(60),
    paddingHorizontal: scale(20),
  },
  // Clears the floating tab bar.
  grid: { padding: scale(14), paddingBottom: verticalScale(95) },
  gridRow: { justifyContent: 'space-between', marginBottom: verticalScale(14) },
});

export default VideosScreen;
