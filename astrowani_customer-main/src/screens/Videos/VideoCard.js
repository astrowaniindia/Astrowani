import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Image } from 'react-native';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import { moderateScale, scale } from '../../utils/Scaling';
import { COLORS } from '../../Theme/Colors';
import { videoUrl } from './videosApi';

/** A tall cover with a play button and the title under it. */
const VideoCard = ({ video, width, onPress, style }) => (
  <TouchableOpacity activeOpacity={0.85} onPress={() => onPress(video)} style={[styles.card, { width }, style]}>
    <View>
      <Image source={{ uri: videoUrl(video.cover) }} style={[styles.cover, { height: (width * 16) / 9 }]} />
      <View style={styles.playWrap} pointerEvents="none">
        <View style={styles.play}>
          <MaterialIcons name="play-arrow" size={moderateScale(24)} color={COLORS.white} />
        </View>
      </View>
    </View>
    <Text style={styles.title} numberOfLines={2}>{video.title}</Text>
  </TouchableOpacity>
);

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.white,
    borderRadius: moderateScale(14),
    borderWidth: 1.5,
    borderColor: COLORS.AstroMaroon,
    overflow: 'hidden',
    elevation: 3,
  },
  cover: { width: '100%', backgroundColor: '#3a1c10' },
  playWrap: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  play: {
    width: scale(38),
    height: scale(38),
    borderRadius: scale(19),
    backgroundColor: 'rgba(0,0,0,0.5)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    padding: scale(7),
    minHeight: moderateScale(48),
    color: '#1A1A1A',
    fontFamily: 'Lato-Bold',
    fontSize: moderateScale(12),
    lineHeight: moderateScale(17),
    textAlign: 'center',
  },
});

export default VideoCard;
