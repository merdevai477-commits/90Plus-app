import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';

import {
  scores365AthleteCutoutCandidates,
  scores365AthleteImageVersionFromUrl,
  toScores365CutoutUrl,
} from '../../utils/scores365AthletePhoto';
import type { AuctionMatchContext, AuctionPlayer } from './auctionTypes';

const PLAYER_CARD_FRAME = require('../../assets/images/auction/player-card-frame.png');

/** Natural aspect ratio of player-card-frame.png (680 x 988) */
const CARD_ASPECT_RATIO = 680 / 988;

interface AuctionPlayerCardProps {
  player: AuctionPlayer;
  match?: AuctionMatchContext | null;
  isAr: boolean;
  boldFont: string;
  width?: number;
  mystery?: boolean;
  isHotBid?: boolean;
}

function extract365AthleteId(player: AuctionPlayer): number | null {
  const fromId = /^365-(\d+)$/.exec(player.id);
  if (fromId) {
    const n = Number(fromId[1]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  const fromPhoto = player.photo ? /\/Athletes\/(?:NationalTeam\/)?(\d+)/.exec(player.photo) : null;
  if (fromPhoto) {
    const n = Number(fromPhoto[1]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

function buildPlayerPhotoCandidates(player: AuctionPlayer): string[] {
  const urls: string[] = [];

  if (player.photoCutout?.trim()) {
    urls.push(player.photoCutout.trim());
  }

  const athleteId = extract365AthleteId(player);
  const version = scores365AthleteImageVersionFromUrl(player.photo);

  if (athleteId) {
    urls.push(...scores365AthleteCutoutCandidates(athleteId, player.photo, 500, version));
  } else if (player.photo) {
    const cutout = toScores365CutoutUrl(null, player.photo, 500, version);
    if (cutout) urls.push(cutout);
    urls.push(player.photo);
  }

  return [...new Set(urls.filter(Boolean))];
}

function resolvePlayerTeamLogo(
  player: AuctionPlayer,
  match?: AuctionMatchContext | null,
): string | null {
  if (player.teamLogo) return player.teamLogo;

  if (match) {
    if (player.teamId && match.homeTeamId && player.teamId === match.homeTeamId && match.homeLogo) {
      return match.homeLogo;
    }
    if (player.teamId && match.awayTeamId && player.teamId === match.awayTeamId && match.awayLogo) {
      return match.awayLogo;
    }
    const pTeam = (player.teamName ?? '').trim().toLowerCase();
    if (pTeam) {
      const hName = (match.homeName ?? '').trim().toLowerCase();
      const aName = (match.awayName ?? '').trim().toLowerCase();
      if (hName && (pTeam === hName || hName.includes(pTeam) || pTeam.includes(hName)) && match.homeLogo) {
        return match.homeLogo;
      }
      if (aName && (pTeam === aName || aName.includes(pTeam) || pTeam.includes(aName)) && match.awayLogo) {
        return match.awayLogo;
      }
    }
  }

  if (player.teamId && Number.isFinite(player.teamId) && player.teamId > 0) {
    return `https://imagecache.365scores.com/image/upload/f_png,w_82,h_82,c_limit,q_auto:eco,dpr_2,d_Competitors:default1.png/v1/Competitors/${player.teamId}`;
  }

  return null;
}

export const AuctionPlayerCard = React.memo(function AuctionPlayerCard({
  player,
  match,
  isAr,
  boldFont,
  width = 240,
  mystery = false,
  isHotBid = false,
}: AuctionPlayerCardProps) {
  const height = Math.round(width / CARD_ASPECT_RATIO);
  const teamLogo = useMemo(() => resolvePlayerTeamLogo(player, match), [player, match]);
  const photoCandidates = useMemo(() => buildPlayerPhotoCandidates(player), [player]);
  const [photoIdx, setPhotoIdx] = useState(0);

  useEffect(() => {
    setPhotoIdx(0);
  }, [player.id, player.photo, player.photoCutout]);

  const activePhotoUri = photoIdx < photoCandidates.length ? photoCandidates[photoIdx] : null;
  const isTransparentCutout = Boolean(activePhotoUri && activePhotoUri.includes('e_background_removal'));

  const handlePhotoError = () => {
    if (photoIdx + 1 < photoCandidates.length) {
      setPhotoIdx((i) => i + 1);
    } else {
      setPhotoIdx(photoCandidates.length);
    }
  };

  const ratingFontSize = Math.round(width * 0.138);
  const ratingLineHeight = Math.round(width * 0.145);
  const posFontSize = Math.round(width * 0.072);
  const posLineHeight = Math.round(width * 0.084);
  const crestSize = Math.round(width * 0.168);
  const nameFontSize = Math.round(width * 0.094);
  const fallbackCircleSize = Math.round(width * 0.44);

  const displayName = mystery
    ? isAr
      ? player.mysteryLabelAr || 'أسطورة غامضة ✨'
      : player.mysteryLabelEn || 'Mystery Legend ✨'
    : isAr
      ? player.nameAr
      : player.name;

  return (
    <View style={[styles.cardRoot, { width, height }]} accessibilityLabel={displayName}>
      {/* Ornate gold & purple crystal frame with violet sunburst interior and cream name plaque */}
      <Image
        source={PLAYER_CARD_FRAME}
        style={StyleSheet.absoluteFill}
        contentFit="contain"
        cachePolicy="memory-disk"
      />

      {isHotBid ? (
        <View style={styles.hotBadge} pointerEvents="none">
          <Text style={[styles.hotBadgeText, { fontFamily: boldFont }]}>
            {isAr ? '🔥 مزايدة نارية' : '🔥 HOT BID'}
          </Text>
        </View>
      ) : mystery ? (
        <View style={styles.mysteryBadge} pointerEvents="none">
          <Text style={[styles.mysteryBadgeText, { fontFamily: boldFont }]}>
            {isAr ? '✨ كارت أسطورة مخفي' : '✨ MYSTERY LEGEND'}
          </Text>
        </View>
      ) : null}

      {/* Inner portrait window — aligned flush with top of cream name banner (73.5%) */}
      <View style={styles.portraitWindow} pointerEvents="none">
        {mystery ? (
          <View
            style={[
              styles.mysteryEmblem,
              {
                width: fallbackCircleSize,
                height: fallbackCircleSize,
                borderRadius: fallbackCircleSize / 2,
                marginBottom: Math.round(height * 0.045),
              },
            ]}
          >
            <Text
              style={[
                styles.mysteryQuestion,
                {
                  fontFamily: boldFont,
                  fontSize: Math.round(width * 0.24),
                },
              ]}
            >
              ?
            </Text>
          </View>
        ) : activePhotoUri ? (
          isTransparentCutout ? (
            <Image
              source={{ uri: activePhotoUri }}
              style={styles.cutoutPhoto}
              contentFit="contain"
              contentPosition="bottom"
              cachePolicy="memory-disk"
              recyclingKey={`auction-cutout-${player.id}-${photoIdx}`}
              priority="high"
              onError={handlePhotoError}
            />
          ) : (
            <View style={styles.borderlessPortraitWrap}>
              <Image
                source={{ uri: activePhotoUri }}
                style={styles.borderlessPortraitPhoto}
                contentFit="cover"
                contentPosition="top"
                cachePolicy="memory-disk"
                recyclingKey={`auction-headshot-${player.id}-${photoIdx}`}
                priority="high"
                onError={handlePhotoError}
              />
              {/* Soft edge vignette blending portrait smoothly into the card interior with zero hard borders */}
              <LinearGradient
                colors={['rgba(52, 14, 118, 0.72)', 'rgba(52, 14, 118, 0)']}
                start={{ x: 0.5, y: 0 }}
                end={{ x: 0.5, y: 0.24 }}
                style={StyleSheet.absoluteFill}
                pointerEvents="none"
              />
              <LinearGradient
                colors={['rgba(52, 14, 118, 0)', 'rgba(52, 14, 118, 0.65)']}
                start={{ x: 0.5, y: 0.76 }}
                end={{ x: 0.5, y: 1 }}
                style={StyleSheet.absoluteFill}
                pointerEvents="none"
              />
              <LinearGradient
                colors={['rgba(52, 14, 118, 0.75)', 'rgba(52, 14, 118, 0)', 'rgba(52, 14, 118, 0)', 'rgba(52, 14, 118, 0.75)']}
                locations={[0, 0.18, 0.82, 1]}
                start={{ x: 0, y: 0.5 }}
                end={{ x: 1, y: 0.5 }}
                style={StyleSheet.absoluteFill}
                pointerEvents="none"
              />
            </View>
          )
        ) : (
          <View
            style={[
              styles.fallbackEmblem,
              {
                width: fallbackCircleSize,
                height: fallbackCircleSize,
                borderRadius: fallbackCircleSize / 2,
                marginBottom: Math.round(height * 0.04),
              },
            ]}
          >
            <Text
              style={[
                styles.fallbackNumber,
                {
                  fontFamily: boldFont,
                  fontSize: Math.round(width * 0.18),
                },
              ]}
            >
              {player.number}
            </Text>
          </View>
        )}
      </View>

      {/* Top-left: Rating stacked above Position (matches Figma "83 / ST") */}
      <View style={styles.ratingColumn} pointerEvents="none">
        <Text
          style={[
            styles.ratingText,
            {
              fontFamily: boldFont,
              fontSize: ratingFontSize,
              lineHeight: ratingLineHeight,
              color: mystery ? '#FDE047' : '#FFFFFF',
            },
          ]}
        >
          {mystery ? '??' : player.rating}
        </Text>
        <Text
          style={[
            styles.positionText,
            {
              fontFamily: boldFont,
              fontSize: posFontSize,
              lineHeight: posLineHeight,
            },
          ]}
        >
          {player.position}
        </Text>
      </View>

      {/* Top-right: Club crest (matches Figma Real Madrid crest slot) */}
      <View style={styles.crestSlot} pointerEvents="none">
        {!mystery && teamLogo ? (
          <View
            style={[
              styles.crestShadowWrap,
              {
                width: crestSize,
                height: crestSize,
              },
            ]}
          >
            <Image
              source={{ uri: teamLogo }}
              style={styles.crestImage}
              contentFit="contain"
              cachePolicy="memory-disk"
            />
          </View>
        ) : (
          <View style={styles.jerseyFallbackPill}>
            <Text
              style={[
                styles.jerseyFallbackText,
                {
                  fontFamily: boldFont,
                  fontSize: Math.round(width * 0.056),
                },
              ]}
            >
              {`#${player.number}`}
            </Text>
          </View>
        )}
      </View>

      {/* Bottom cream plaque: Player name in deep royal purple (matches Figma "Caselias") */}
      <View style={styles.nameBanner} pointerEvents="none">
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.58}
          style={[
            styles.nameText,
            {
              fontFamily: boldFont,
              fontSize: nameFontSize,
            },
          ]}
        >
          {displayName}
        </Text>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  cardRoot: {
    position: 'relative',
    direction: 'ltr',
    alignSelf: 'center',
  },
  portraitWindow: {
    position: 'absolute',
    top: '14.5%',
    bottom: '26.4%',
    left: '14%',
    right: '14%',
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'flex-end',
    zIndex: 1,
  },
  cutoutPhoto: {
    width: '116%',
    height: '94%',
  },
  borderlessPortraitWrap: {
    width: '92%',
    height: '95%',
    overflow: 'hidden',
    position: 'relative',
  },
  borderlessPortraitPhoto: {
    width: '100%',
    height: '100%',
  },
  fallbackEmblem: {
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    borderWidth: 2,
    borderColor: 'rgba(245, 200, 90, 0.75)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  fallbackNumber: {
    color: '#FFFFFF',
    fontWeight: '800',
    textShadowColor: 'rgba(20, 4, 56, 0.65)',
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 4,
  },
  ratingColumn: {
    position: 'absolute',
    top: '17.8%',
    left: '16.8%',
    alignItems: 'center',
    zIndex: 2,
  },
  ratingText: {
    color: '#FFFFFF',
    fontWeight: '800',
    textShadowColor: 'rgba(20, 4, 56, 0.75)',
    textShadowOffset: { width: 0, height: 1.5 },
    textShadowRadius: 4,
  },
  positionText: {
    color: '#FFFFFF',
    fontWeight: '800',
    letterSpacing: 0.4,
    marginTop: 1,
    textShadowColor: 'rgba(20, 4, 56, 0.75)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  crestSlot: {
    position: 'absolute',
    top: '17.5%',
    right: '16.5%',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 2,
  },
  crestShadowWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.4,
    shadowRadius: 4,
  },
  crestImage: {
    width: '100%',
    height: '100%',
  },
  jerseyFallbackPill: {
    backgroundColor: 'rgba(36, 16, 78, 0.78)',
    borderWidth: 1.2,
    borderColor: '#F5C85A',
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  jerseyFallbackText: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  nameBanner: {
    position: 'absolute',
    top: '72.8%',
    height: '11.8%',
    left: '17%',
    right: '17%',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
    zIndex: 3,
  },
  nameText: {
    color: '#2A0E6B',
    fontWeight: '800',
    textAlign: 'center',
  },
  hotBadge: {
    position: 'absolute',
    top: -10,
    alignSelf: 'center',
    zIndex: 10,
    backgroundColor: '#EA580C',
    borderWidth: 1.5,
    borderColor: '#FDE047',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 4,
    shadowColor: '#EA580C',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.55,
    shadowRadius: 8,
    elevation: 6,
  },
  hotBadgeText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '800',
  },
  mysteryBadge: {
    position: 'absolute',
    top: -10,
    alignSelf: 'center',
    zIndex: 10,
    backgroundColor: '#4C1D95',
    borderWidth: 1.5,
    borderColor: '#FDE047',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 4,
    shadowColor: '#F59E0B',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.5,
    shadowRadius: 8,
    elevation: 6,
  },
  mysteryBadgeText: {
    color: '#FDE047',
    fontSize: 11,
    fontWeight: '800',
  },
  mysteryEmblem: {
    backgroundColor: 'rgba(250, 204, 21, 0.16)',
    borderWidth: 2.5,
    borderColor: '#FDE047',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#F59E0B',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.65,
    shadowRadius: 12,
    elevation: 5,
  },
  mysteryQuestion: {
    color: '#FDE047',
    fontWeight: '900',
    textShadowColor: 'rgba(20, 4, 56, 0.75)',
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 6,
  },
});
