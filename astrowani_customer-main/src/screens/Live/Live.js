import React, { useEffect, useState, useCallback } from 'react';
import { View, Text, ImageBackground, TouchableOpacity, FlatList, StyleSheet, TextInput, RefreshControl } from 'react-native';
import FastImage from 'react-native-fast-image';
import { useFocusEffect } from '@react-navigation/native';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import { moderateScale, scale, verticalScale } from '../../utils/Scaling';
import { COLORS } from '../../Theme/Colors';
import Instance from '../../api/ApiCall';
import { ensureProfileComplete } from '../../utils/profileGate';
import { LanguageContext } from '../../context/LanguageContext';
import { specialtyLabel } from '../../utils/catalogLabels';
import useLiveListSync from '../../hooks/useLiveListSync';
import { captureEvent } from '../../utils/Analytics';
import AsyncStorage from '@react-native-async-storage/async-storage';

// "Sun, 7 Dec, 7:30 pm" in India time, whatever the phone's zone.
const whenText = (iso, lang) => {
  try {
    return new Date(iso).toLocaleString((lang === 'hi' || lang === 'Hindi') ? 'hi-IN' : 'en-IN', {
      timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
    });
  } catch (_) {
    return new Date(iso).toLocaleString();
  }
};

const Live = ({ navigation }) => {
  const { t, language } = React.useContext(LanguageContext);
  const [liveAstro, setLiveAstro] = useState([]);
  // Scheduled lives in the next week; following an astrologer is how you get reminded.
  const [upcoming, setUpcoming] = useState([]);
  const [followed, setFollowed] = useState(new Set());
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const filteredData = React.useMemo(() => {
    if (!searchQuery || !liveAstro) return liveAstro;
    const query = searchQuery.toLowerCase();
    return liveAstro.filter(item => {
      const nameMatch = item.name?.toLowerCase().includes(query);
      const specMatch = item.specialties?.[0]?.name?.toLowerCase().includes(query);
      return nameMatch || specMatch;
    });
  }, [liveAstro, searchQuery]);

  // Only astrologers actually broadcasting right now.
  const getLiveAstro = useCallback(async () => {
    try {
      const response = await Instance.get(`/api/live/active`);
      setLiveAstro(response.data.data || []);
    } catch (error) {
      console.log('getLiveAstro error:', error?.message);
    } finally {
      setLoading(false);
    }
  }, []);

  const getUpcoming = useCallback(async () => {
    try {
      const res = await Instance.get('/api/live/upcoming');
      setUpcoming(res?.data?.data || []);
      const token = await AsyncStorage.getItem('token');
      if (token) {
        const fav = await Instance.get('/api/favoriteAstrologer', { headers: { Authorization: `Bearer ${token}` } });
        setFollowed(new Set((fav?.data?.favoriteAstrologer || []).map(a => String(a._id))));
      }
    } catch (_) {}
  }, []);

  const toggleFollow = async (astrologerId) => {
    const was = followed.has(String(astrologerId));
    setFollowed(prev => {
      const next = new Set(prev);
      if (was) next.delete(String(astrologerId)); else next.add(String(astrologerId));
      return next;
    });
    captureEvent('live_follow_toggled', { astrologer_id: astrologerId, following: !was, source: 'upcoming' });
    try {
      const token = await AsyncStorage.getItem('token');
      await Instance.post(
        was ? '/api/favoriteAstrologer/remove' : '/api/favoriteAstrologer/add',
        { astrologerId },
        { headers: { Authorization: `Bearer ${token}` } },
      );
    } catch (_) {
      setFollowed(prev => {
        const next = new Set(prev);
        if (was) next.add(String(astrologerId)); else next.delete(String(astrologerId));
        return next;
      });
    }
  };

  useFocusEffect(useCallback(() => {
    captureEvent('live_screen_viewed');
    getLiveAstro();
    getUpcoming();
  }, [getLiveAstro, getUpcoming]));

  // Was an unfiltered per-mount Supabase Realtime subscription on the whole
  // `live_sessions` table — replaced with the shared backend fanout (see
  // hooks/useLiveListSync.js).
  useLiveListSync(() => { getLiveAstro(); });

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([getLiveAstro(), getUpcoming()]);
    setRefreshing(false);
  };

  const handlePress = async (item) => {
    captureEvent('live_join_tapped', { astrologer_id: item?.userId, session_id: item?.sessionId });
    // profile_gate_blocked is fired inside ensureProfileComplete itself, for all 14
    // gated call sites at once — see utils/profileGate.js.
    if (!(await ensureProfileComplete(navigation, 'live'))) return;
    navigation.navigate('LiveViewerScreen', { sessionId: item.sessionId, astrologer: item });
  };

  const renderItem = ({ item }) => (
    <TouchableOpacity style={styles.card} activeOpacity={0.9} onPress={() => handlePress(item)}>
      <ImageBackground
        source={{ uri: 'https://th.bing.com/th?q=Astrology+Wallpaper+4K&w=120&h=120&c=1&rs=1&qlt=90&cb=1&pid=InlineBlock&mkt=en-IN&cc=IN&setlang=en&adlt=moderate&t=1&mw=247' }}
        style={styles.imageBackground}
        imageStyle={styles.imageBackgroundImage}
      >
        {/* Decorative dark tint. Without pointerEvents="none" it sits on top of
            the card's TouchableOpacity and eats every tap on iOS. */}
        <View style={styles.overlay} pointerEvents="none" />

        <View style={styles.liveIndicator}>
          <View style={styles.liveDot} />
          <Text style={styles.liveText}>{t('common.live').toUpperCase()}</Text>
        </View>

        <View style={styles.content}>
          <FastImage source={{ uri: item.profileImage, priority: FastImage.priority.normal }} style={styles.profileImage} />
          <View style={styles.details}>
            <Text style={styles.name} numberOfLines={1}>{item.name || 'Astrologer'}</Text>
            <Text style={styles.title} numberOfLines={1}>{specialtyLabel(item, language, t)}</Text>

            <Text style={styles.time}>
              <MaterialIcons name="visibility" size={moderateScale(12)} color={COLORS.AstroGold} /> {item.viewerCount || 0} {t('live.watching')}
            </Text>

            <TouchableOpacity style={styles.joinButton} onPress={() => handlePress(item)}>
              <MaterialIcons name="play-circle-outline" size={moderateScale(16)} color="#fff" style={{marginRight: 4}} />
              <Text style={styles.joinButtonText}>{t('live.joinNow')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </ImageBackground>
    </TouchableOpacity>
  );

  const upcomingHeader = upcoming.length ? (
    <View style={styles.upcomingWrap}>
      <Text style={styles.upcomingTitle}>{t('live.upcoming')}</Text>
      {upcoming.map(u => {
        const isFollowing = followed.has(String(u.astrologerId));
        return (
          <View key={u.id} style={styles.upcomingCard}>
            <FastImage source={{ uri: u.profileImage || 'https://cdn-icons-png.flaticon.com/128/3135/3135715.png' }} style={styles.upcomingAvatar} />
            <View style={{ flex: 1, marginLeft: scale(10) }}>
              <Text style={styles.upcomingName} numberOfLines={1}>{u.name}</Text>
              <Text style={styles.upcomingWhen}>{whenText(u.startsAt, language)}</Text>
              {!!u.title && <Text style={styles.upcomingTopic} numberOfLines={1}>{u.title}</Text>}
            </View>
            <TouchableOpacity
              style={[styles.followPill, isFollowing && styles.followPillOn]}
              onPress={() => toggleFollow(u.astrologerId)}>
              <MaterialIcons name={isFollowing ? 'notifications-active' : 'notifications-none'} size={moderateScale(14)} color={isFollowing ? COLORS.AstroMaroon : '#fff'} />
              <Text style={[styles.followPillText, isFollowing && { color: COLORS.AstroMaroon }]}>
                {isFollowing ? t('live.following') : t('live.follow')}
              </Text>
            </TouchableOpacity>
          </View>
        );
      })}
      {!upcoming.every(u => followed.has(String(u.astrologerId))) && (
        <Text style={styles.upcomingHint}>{t('live.followToBeReminded')}</Text>
      )}
    </View>
  ) : null;

  return (
    <View style={styles.container}>
      <View style={styles.searchContainer}>
        <MaterialIcons name="search" size={moderateScale(24)} color={COLORS.AstroMaroon} />
        <TextInput
           style={styles.searchInput}
           placeholder={t('live.searchPlaceholder')}
           value={searchQuery}
           onChangeText={setSearchQuery}
           placeholderTextColor={COLORS.gray}
        />
      </View>
      <FlatList
        data={filteredData}
        renderItem={renderItem}
        keyExtractor={item => String(item.sessionId || item._id)}
        showsVerticalScrollIndicator={false}
        ListHeaderComponent={upcomingHeader}
        contentContainerStyle={{paddingBottom: verticalScale(85), paddingTop: verticalScale(5)}}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[COLORS.AstroMaroon]} />
        }
        ListEmptyComponent={
          !loading && (
            <View style={styles.emptyBox}>
              <MaterialIcons name="live-tv" size={moderateScale(40)} color={COLORS.AstroMaroon} />
              <Text style={styles.emptyText}>{t('live.noneLive')}</Text>
            </View>
          )
        }
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.AstroSoftOrange,
    paddingHorizontal: scale(15),
    paddingTop: verticalScale(15),
  },
  searchContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#fff',
    marginBottom: verticalScale(15),
    borderRadius: moderateScale(25),
    paddingHorizontal: scale(15),
    elevation: 4,
    shadowColor: COLORS.AstroMaroon,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    borderWidth: 1,
    borderColor: 'rgba(89, 42, 25, 0.1)',
  },
  searchInput: {
    flex: 1,
    height: verticalScale(45),
    marginLeft: scale(10),
    color: COLORS.AstroMaroon,
    fontFamily: 'Lato-Regular',
    fontSize: moderateScale(15),
  },
  card: {
    marginBottom: verticalScale(15),
    borderRadius: moderateScale(16),
    elevation: 6,
    shadowColor: COLORS.AstroMaroon,
    shadowOffset: { width: 0, height: 5 },
    shadowOpacity: 0.2,
    shadowRadius: 10,
    backgroundColor: COLORS.AstroMaroon,
  },
  imageBackground: {
    width: '100%',
    justifyContent: 'center',
  },
  imageBackgroundImage: {
    borderRadius: moderateScale(16),
    opacity: 0.8,
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0, 0, 0, 0.65)',
    borderRadius: moderateScale(16),
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: scale(10),
  },
  profileImage: {
    width: scale(90),
    height: verticalScale(110),
    borderRadius: moderateScale(12),
    borderWidth: 1.5,
    borderColor: COLORS.AstroGold,
  },
  details: {
    flex: 1,
    marginLeft: scale(15),
    justifyContent: 'center',
  },
  name: {
    fontSize: moderateScale(18),
    fontFamily: 'Lato-Bold',
    color: '#fff',
    marginBottom: verticalScale(4),
    fontWeight: 'bold',
  },
  title: {
    fontSize: moderateScale(14),
    fontFamily: 'Lato-Regular',
    color: '#E0E0E0',
  },
  time: {
    fontSize: moderateScale(13),
    fontFamily: 'Lato-Bold',
    color: COLORS.AstroGold,
    marginVertical: verticalScale(8),
  },
  joinButton: {
    backgroundColor: '#28A745',
    borderRadius: moderateScale(25),
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: scale(15),
    paddingVertical: verticalScale(6),
    alignSelf: 'flex-start',
    elevation: 3,
    shadowColor: '#28A745',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.4,
    shadowRadius: 4,
  },
  joinButtonText: {
    color: '#fff',
    fontSize: moderateScale(13),
    fontFamily: 'Lato-Bold',
    fontWeight: 'bold',
  },
  liveIndicator: {
    position: 'absolute',
    top: scale(12),
    right: scale(12),
    backgroundColor: '#FF0000',
    borderRadius: moderateScale(20),
    paddingVertical: verticalScale(4),
    paddingHorizontal: scale(10),
    flexDirection: 'row',
    alignItems: 'center',
    zIndex: 10,
    elevation: 4,
    shadowColor: '#FF0000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.5,
    shadowRadius: 4,
  },
  liveDot: {
    width: scale(6),
    height: scale(6),
    borderRadius: scale(3),
    backgroundColor: '#fff',
    marginRight: scale(4),
  },
  liveText: {
    color: '#fff',
    fontFamily: 'Lato-Bold',
    fontSize: moderateScale(11),
    fontWeight: 'bold',
  },
  emptyBox: {
    alignItems: 'center',
    marginTop: verticalScale(80),
  },
  upcomingWrap: { marginBottom: verticalScale(12) },
  upcomingTitle: { fontSize: moderateScale(16), fontFamily: 'Lato-Bold', fontWeight: 'bold', color: COLORS.AstroMaroon, marginBottom: verticalScale(8) },
  upcomingCard: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#fff', borderRadius: moderateScale(14), padding: scale(10), marginBottom: verticalScale(8), borderWidth: 1, borderColor: 'rgba(89, 42, 25, 0.1)' },
  upcomingAvatar: { width: scale(46), height: scale(46), borderRadius: scale(23), borderWidth: 1, borderColor: COLORS.AstroGold },
  upcomingName: { fontSize: moderateScale(15), fontFamily: 'Lato-Bold', fontWeight: 'bold', color: COLORS.AstroMaroon },
  upcomingWhen: { fontSize: moderateScale(12), color: '#C0392B', fontFamily: 'Lato-Bold', marginTop: 2 },
  upcomingTopic: { fontSize: moderateScale(12), color: '#555', marginTop: 2 },
  followPill: { flexDirection: 'row', alignItems: 'center', backgroundColor: COLORS.AstroMaroon, borderRadius: moderateScale(16), paddingHorizontal: scale(10), paddingVertical: verticalScale(5) },
  followPillOn: { backgroundColor: COLORS.AstroGold },
  followPillText: { color: '#fff', fontSize: moderateScale(12), fontWeight: 'bold', marginLeft: 4 },
  upcomingHint: { fontSize: moderateScale(12), color: '#555', textAlign: 'center' },
  emptyText: {
    color: COLORS.AstroMaroon,
    fontSize: moderateScale(15),
    marginTop: verticalScale(12),
    fontFamily: 'Lato-Regular',
  },
});

export default Live;
