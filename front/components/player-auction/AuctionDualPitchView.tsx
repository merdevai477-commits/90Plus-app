import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';

import {
  scores365AthleteCutoutCandidates,
  scores365AthleteImageVersionFromUrl,
  toScores365CutoutUrl,
} from '../../utils/scores365AthletePhoto';
import type {
  AuctionPlayer,
  AuctionPositionGroup,
  AuctionPositionSlot,
} from './auctionTypes';

const PITCH_BG = require('../../assets/images/auction/pitch-stadium-bg.png');

export type SlotHighlightKind = 'won' | 'backup';

interface SlotCell {
  key: string;
  pos: AuctionPositionSlot;
  group: AuctionPositionGroup;
  player: AuctionPlayer | null;
}

const FORMATION_ROWS: Array<
  Array<{ key: string; pos: AuctionPositionSlot; group: AuctionPositionGroup }>
> = [
  [
    { key: 'fwd-0', pos: 'LW', group: 'FWD' },
    { key: 'fwd-1', pos: 'ST', group: 'FWD' },
    { key: 'fwd-2', pos: 'RW', group: 'FWD' },
  ],
  [
    { key: 'mid-0', pos: 'CM', group: 'MID' },
    { key: 'mid-1', pos: 'CM', group: 'MID' },
    { key: 'mid-2', pos: 'CM', group: 'MID' },
  ],
  [
    { key: 'def-0', pos: 'LB', group: 'DEF' },
    { key: 'def-1', pos: 'CB', group: 'DEF' },
    { key: 'def-2', pos: 'CB', group: 'DEF' },
    { key: 'def-3', pos: 'RB', group: 'DEF' },
  ],
  [{ key: 'gk-0', pos: 'GK', group: 'GK' }],
];

function mapSquadToFixed433(squad: AuctionPlayer[]): SlotCell[][] {
  const flatSlots: SlotCell[] = FORMATION_ROWS.flat().map((s) => ({
    ...s,
    player: null,
  }));

  const remaining = [...squad].slice(0, 11);

  for (let i = remaining.length - 1; i >= 0; i -= 1) {
    const p = remaining[i];
    const slot = flatSlots.find((s) => !s.player && s.pos === p.position);
    if (slot) {
      slot.player = p;
      remaining.splice(i, 1);
    }
  }

  for (let i = remaining.length - 1; i >= 0; i -= 1) {
    const p = remaining[i];
    const slot = flatSlots.find((s) => !s.player && s.group === p.group);
    if (slot) {
      slot.player = p;
      remaining.splice(i, 1);
    }
  }

  for (const p of remaining) {
    const slot = flatSlots.find((s) => !s.player);
    if (slot) slot.player = p;
  }

  let cursor = 0;
  return FORMATION_ROWS.map((row) => {
    const slice = flatSlots.slice(cursor, cursor + row.length);
    cursor += row.length;
    return slice;
  });
}

export function getAuctionSlotCutoutUrl(player: AuctionPlayer): string | null {
  if (player.photoCutout?.trim()) return player.photoCutout.trim();
  const fromId = /^365-(\d+)$/.exec(player.id);
  const fromPhoto = player.photo
    ? /\/Athletes\/(?:NationalTeam\/)?(\d+)/.exec(player.photo)
    : null;
  const athleteId = fromId
    ? Number(fromId[1])
    : fromPhoto
      ? Number(fromPhoto[1])
      : null;
  const version = scores365AthleteImageVersionFromUrl(player.photo);

  if (athleteId && Number.isFinite(athleteId) && athleteId > 0) {
    const list = scores365AthleteCutoutCandidates(athleteId, player.photo, 250, version);
    return list[0] ?? player.photo ?? null;
  }
  return toScores365CutoutUrl(null, player.photo, 250, version) ?? player.photo ?? null;
}

function getSlotCutoutCandidates(player: AuctionPlayer): string[] {
  const urls: string[] = [];
  if (player.photoCutout?.trim()) urls.push(player.photoCutout.trim());
  const fromId = /^365-(\d+)$/.exec(player.id);
  const fromPhoto = player.photo
    ? /\/Athletes\/(?:NationalTeam\/)?(\d+)/.exec(player.photo)
    : null;
  const athleteId = fromId
    ? Number(fromId[1])
    : fromPhoto
      ? Number(fromPhoto[1])
      : null;
  const version = scores365AthleteImageVersionFromUrl(player.photo);

  if (athleteId && Number.isFinite(athleteId) && athleteId > 0) {
    urls.push(...scores365AthleteCutoutCandidates(athleteId, player.photo, 250, version));
  } else if (player.photo) {
    const cutout = toScores365CutoutUrl(null, player.photo, 250, version);
    if (cutout) urls.push(cutout);
    urls.push(player.photo);
  }
  return [...new Set(urls.filter(Boolean))];
}

function PitchSlotCard({
  cell,
  isGkAccent,
  highlightKind,
  isAr,
  boldFont,
  semiBoldFont,
}: {
  cell: SlotCell;
  isGkAccent: boolean;
  highlightKind: SlotHighlightKind | null;
  isAr: boolean;
  boldFont: string;
  semiBoldFont: string;
}) {
  const player = cell.player;
  const candidates = useMemo(() => (player ? getSlotCutoutCandidates(player) : []), [player]);
  const [uriIdx, setUriIdx] = useState(0);
  const [photoLoaded, setPhotoLoaded] = useState(false);

  useEffect(() => {
    setUriIdx(0);
    setPhotoLoaded(false);
  }, [player?.id]);

  const entryScale = useRef(new Animated.Value(highlightKind ? 0.55 : 1)).current;
  const entryY = useRef(new Animated.Value(highlightKind ? -34 : 0)).current;
  const entryOpacity = useRef(new Animated.Value(highlightKind ? 0 : 1)).current;
  const glowOpacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!highlightKind || !player) {
      entryScale.setValue(1);
      entryY.setValue(0);
      entryOpacity.setValue(1);
      glowOpacity.setValue(0);
      return;
    }

    const delay = highlightKind === 'backup' ? 240 : 60;
    entryScale.setValue(0.55);
    entryY.setValue(-34);
    entryOpacity.setValue(0);
    glowOpacity.setValue(0);

    const anim = Animated.sequence([
      Animated.delay(delay),
      Animated.parallel([
        Animated.timing(entryOpacity, {
          toValue: 1,
          duration: 240,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.timing(entryY, {
          toValue: 0,
          duration: 380,
          easing: Easing.out(Easing.back(1.25)),
          useNativeDriver: true,
        }),
        Animated.timing(entryScale, {
          toValue: 1,
          duration: 380,
          easing: Easing.out(Easing.back(1.3)),
          useNativeDriver: true,
        }),
        Animated.sequence([
          Animated.timing(glowOpacity, {
            toValue: 1,
            duration: 320,
            easing: Easing.out(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.timing(glowOpacity, {
            toValue: 0.35,
            duration: 380,
            useNativeDriver: true,
          }),
          Animated.timing(glowOpacity, {
            toValue: 0.9,
            duration: 320,
            useNativeDriver: true,
          }),
        ]),
      ]),
    ]);

    anim.start();
    return () => anim.stop();
  }, [highlightKind, player, entryOpacity, entryScale, entryY, glowOpacity]);

  const activeUri = uriIdx < candidates.length ? candidates[uriIdx] : null;
  const shortName = player
    ? (isAr ? player.nameAr : player.name).split(' ').slice(-1)[0] ||
      (isAr ? player.nameAr : player.name)
    : '';

  if (!player) {
    return (
      <View style={[styles.slotCard, isGkAccent && styles.slotCardGkEmpty]}>
        <View style={[styles.plusCircle, isGkAccent && styles.plusCircleGk]}>
          <Ionicons name="add" size={12} color={isGkAccent ? '#A61C1C' : '#6A2BD9'} />
        </View>
        <Text
          style={[
            styles.slotPosBig,
            { fontFamily: boldFont, color: isGkAccent ? '#8B1E1E' : '#24104E' },
          ]}
        >
          {cell.pos}
        </Text>
        <View style={[styles.slotPosPill, isGkAccent && styles.slotPosPillGk]}>
          <Text
            style={[
              styles.slotPosPillText,
              { fontFamily: semiBoldFont, color: isGkAccent ? '#8B1E1E' : '#4B1FA3' },
            ]}
          >
            {cell.pos}
          </Text>
        </View>
      </View>
    );
  }

  const isWon = highlightKind === 'won';
  const isBackup = highlightKind === 'backup';

  return (
    <Animated.View
      style={[
        styles.slotCard,
        styles.slotCardFilled,
        isWon && styles.slotCardWon,
        isBackup && styles.slotCardBackup,
        {
          opacity: entryOpacity,
          transform: [{ translateY: entryY }, { scale: entryScale }],
        },
      ]}
    >
      {/* Subtle royal-lavender inner backdrop so card never flashes plain white */}
      <LinearGradient
        colors={isWon ? ['#FFF9E6', '#F3E8FF'] : ['#F7F3FF', '#E9DDFC']}
        style={styles.filledCardGradient}
      />

      {highlightKind ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.highlightGlowRing,
            isBackup && styles.highlightGlowRingBackup,
            { opacity: glowOpacity },
          ]}
        />
      ) : null}

      {/* Fallback jersey silhouette shown underneath while image loads or if missing */}
      {!photoLoaded ? (
        <View style={styles.filledPlaceholderWrap} pointerEvents="none">
          <View style={styles.filledPlaceholderCircle}>
            <Text style={[styles.filledPlaceholderNum, { fontFamily: boldFont }]}>
              {player.number}
            </Text>
          </View>
        </View>
      ) : null}

      <View style={styles.filledPhotoWrap} pointerEvents="none">
        {activeUri ? (
          <Image
            source={{ uri: activeUri }}
            style={styles.filledPhoto}
            contentFit="contain"
            contentPosition="bottom"
            cachePolicy="memory-disk"
            transition={150}
            onLoad={() => setPhotoLoaded(true)}
            onError={() => {
              if (uriIdx + 1 < candidates.length) setUriIdx((i) => i + 1);
              else setUriIdx(candidates.length);
            }}
          />
        ) : null}
      </View>

      {/* Rating badge */}
      <View style={[styles.ratingMiniPill, isWon && styles.ratingMiniPillWon]}>
        <Text
          style={[
            styles.ratingMiniText,
            { fontFamily: boldFont, color: isWon ? '#24104E' : '#FFFFFF' },
          ]}
        >
          {player.rating}
        </Text>
      </View>

      {/* Optional clear micro-tag so user knows won vs backup */}
      {highlightKind ? (
        <View style={[styles.kindBadge, isBackup && styles.kindBadgeBackup]}>
          <Text
            style={[
              styles.kindBadgeText,
              { fontFamily: boldFont, color: isBackup ? '#FFFFFF' : '#24104E' },
            ]}
          >
            {isWon ? (isAr ? 'جديد' : 'WON') : isAr ? 'بديل' : 'SUB'}
          </Text>
        </View>
      ) : null}

      {/* Sleek dark-purple name bar at bottom */}
      <View style={styles.filledNameBar}>
        <Text numberOfLines={1} style={[styles.filledNameText, { fontFamily: boldFont }]}>
          {shortName}
        </Text>
      </View>
    </Animated.View>
  );
}

function PitchHalfPanel({
  variant,
  label,
  displayName,
  avatar,
  squad,
  highlightMap,
  isAr,
  boldFont,
  semiBoldFont,
}: {
  variant: 'user' | 'opponent';
  label: string;
  displayName: string;
  avatar: string | null;
  squad: AuctionPlayer[];
  highlightMap: Record<string, SlotHighlightKind>;
  isAr: boolean;
  boldFont: string;
  semiBoldFont: string;
}) {
  const rows = useMemo(() => mapSquadToFixed433(squad), [squad]);
  const isUser = variant === 'user';

  return (
    <View style={styles.pitchHalf}>
      <Image
        source={PITCH_BG}
        style={StyleSheet.absoluteFill}
        contentFit="cover"
        cachePolicy="memory-disk"
      />
      <LinearGradient
        colors={['rgba(58, 18, 138, 0.36)', 'rgba(18, 8, 42, 0.08)', 'rgba(18, 8, 42, 0.28)']}
        style={StyleSheet.absoluteFill}
      />

      {/* Pill Header matching Figma 2855:2641 */}
      {isUser ? (
        <LinearGradient
          colors={['#3A147A', '#6A2BD9']}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={[styles.headerPill, styles.headerPillUser]}
        >
          <View style={styles.headerCountBadgeUser}>
            <Text style={[styles.headerCountTextUser, { fontFamily: boldFont }]}>
              {`${squad.length}/11`}
            </Text>
          </View>
          <View style={styles.headerTextCol}>
            <Text style={[styles.headerRoleUser, { fontFamily: semiBoldFont }]}>
              {label}
            </Text>
            <Text numberOfLines={1} style={[styles.headerNameUser, { fontFamily: boldFont }]}>
              {displayName}
            </Text>
          </View>
          <View style={styles.headerAvatarWrapUser}>
            {avatar ? (
              <Image source={{ uri: avatar }} style={styles.headerAvatarImg} contentFit="cover" />
            ) : (
              <Ionicons name="person" size={18} color="#6A2BD9" />
            )}
          </View>
        </LinearGradient>
      ) : (
        <View style={[styles.headerPill, styles.headerPillOpponent]}>
          <View style={styles.headerCountBadgeOpp}>
            <Text style={[styles.headerCountTextOpp, { fontFamily: boldFont }]}>
              {`${squad.length}/11`}
            </Text>
          </View>
          <View style={styles.headerTextCol}>
            <Text style={[styles.headerRoleOpp, { fontFamily: semiBoldFont }]}>
              {label}
            </Text>
            <Text numberOfLines={1} style={[styles.headerNameOpp, { fontFamily: boldFont }]}>
              {displayName}
            </Text>
          </View>
          <View style={styles.headerAvatarWrapOpp}>
            {avatar ? (
              <Image source={{ uri: avatar }} style={styles.headerAvatarImg} contentFit="cover" />
            ) : (
              <Ionicons name="person" size={18} color="#6A2BD9" />
            )}
          </View>
        </View>
      )}

      {/* 4-3-3 Formation Grid */}
      <View style={styles.rowsContainer}>
        {rows.map((row, rowIdx) => (
          <View
            key={`${variant}-row-${rowIdx}`}
            style={[styles.formationRow, row.length === 4 && styles.formationRowDef]}
          >
            {row.map((cell) => (
              <PitchSlotCard
                key={cell.key}
                cell={cell}
                isGkAccent={isUser && cell.pos === 'GK'}
                highlightKind={cell.player ? (highlightMap[cell.player.id] ?? null) : null}
                isAr={isAr}
                boldFont={boldFont}
                semiBoldFont={semiBoldFont}
              />
            ))}
          </View>
        ))}
      </View>
    </View>
  );
}

interface AuctionDualPitchViewProps {
  userName: string;
  userAvatar?: string | null;
  opponentName: string;
  opponentAvatar?: string | null;
  userSquad: AuctionPlayer[];
  opponentSquad: AuctionPlayer[];
  highlightMap?: Record<string, SlotHighlightKind>;
  bannerText?: string | null;
  bannerTone?: 'gold' | 'purple' | 'emerald';
  actionLabel?: string | null;
  onActionPress?: () => void;
  topInset: number;
  bottomInset: number;
  isAr: boolean;
  boldFont: string;
  semiBoldFont: string;
}

export function AuctionDualPitchView({
  userName,
  userAvatar = null,
  opponentName,
  opponentAvatar = null,
  userSquad,
  opponentSquad,
  highlightMap = {},
  bannerText = null,
  bannerTone = 'gold',
  actionLabel = null,
  onActionPress,
  topInset,
  bottomInset,
  isAr,
  boldFont,
  semiBoldFont,
}: AuctionDualPitchViewProps) {
  const screenFade = useRef(new Animated.Value(0)).current;
  const screenScale = useRef(new Animated.Value(0.975)).current;

  useEffect(() => {
    screenFade.setValue(0);
    screenScale.setValue(0.975);
    Animated.parallel([
      Animated.timing(screenFade, {
        toValue: 1,
        duration: 240,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(screenScale, {
        toValue: 1,
        duration: 260,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start();
  }, [screenFade, screenScale]);

  const bannerBg =
    bannerTone === 'emerald'
      ? '#10B981'
      : bannerTone === 'purple'
        ? '#6A2BD9'
        : '#F5B301';
  const bannerFg = bannerTone === 'gold' ? '#24104E' : '#FFFFFF';

  return (
    <Animated.View
      style={[
        styles.root,
        { opacity: screenFade, transform: [{ scale: screenScale }] },
      ]}
    >
      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingTop: Math.max(topInset, 8),
            paddingBottom: Math.max(bottomInset, 14) + (actionLabel ? 62 : 8),
          },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <PitchHalfPanel
          variant="user"
          label={isAr ? 'أنت' : 'You'}
          displayName={userName}
          avatar={userAvatar}
          squad={userSquad}
          highlightMap={highlightMap}
          isAr={isAr}
          boldFont={boldFont}
          semiBoldFont={semiBoldFont}
        />

        <LinearGradient
          colors={['#250C59', '#3D1585', '#250C59']}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={styles.seamDivider}
        >
          {bannerText ? (
            <View style={[styles.seamBanner, { backgroundColor: bannerBg }]}>
              <Text style={[styles.seamBannerText, { color: bannerFg, fontFamily: boldFont }]}>
                {bannerText}
              </Text>
            </View>
          ) : null}
        </LinearGradient>

        <PitchHalfPanel
          variant="opponent"
          label={isAr ? 'الخصم' : 'Opponent'}
          displayName={opponentName}
          avatar={opponentAvatar}
          squad={opponentSquad}
          highlightMap={highlightMap}
          isAr={isAr}
          boldFont={boldFont}
          semiBoldFont={semiBoldFont}
        />
      </ScrollView>

      {actionLabel && onActionPress ? (
        <View style={[styles.floatingActionWrap, { bottom: Math.max(bottomInset, 12) + 8 }]}>
          <Pressable onPress={onActionPress} style={styles.floatingActionBtn}>
            <Text style={[styles.floatingActionText, { fontFamily: boldFont }]}>
              {actionLabel}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#250C59',
  },
  scrollContent: {
    flexGrow: 1,
  },
  pitchHalf: {
    position: 'relative',
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 14,
    overflow: 'hidden',
  },
  headerPill: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 999,
    paddingVertical: 6,
    paddingHorizontal: 10,
    marginBottom: 14,
    gap: 10,
  },
  headerPillUser: {
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.28)',
  },
  headerPillOpponent: {
    backgroundColor: 'rgba(255,255,255,0.96)',
    borderWidth: 1,
    borderColor: 'rgba(106,43,217,0.18)',
  },
  headerCountBadgeUser: {
    backgroundColor: 'rgba(255,255,255,0.2)',
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  headerCountTextUser: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  headerCountBadgeOpp: {
    backgroundColor: '#F3EDFF',
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  headerCountTextOpp: {
    color: '#6A2BD9',
    fontSize: 12,
    fontWeight: '700',
  },
  headerTextCol: {
    flex: 1,
    alignItems: 'flex-end',
  },
  headerRoleUser: {
    color: 'rgba(255,255,255,0.78)',
    fontSize: 10,
  },
  headerNameUser: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  headerRoleOpp: {
    color: '#6B7280',
    fontSize: 10,
  },
  headerNameOpp: {
    color: '#24104E',
    fontSize: 14,
    fontWeight: '700',
  },
  headerAvatarWrapUser: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#EDE9FE',
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.85)',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  headerAvatarWrapOpp: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#EDE9FE',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  headerAvatarImg: {
    width: '100%',
    height: '100%',
  },
  rowsContainer: {
    gap: 11,
    alignItems: 'center',
  },
  formationRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 14,
    width: '100%',
  },
  formationRowDef: {
    gap: 8,
  },
  slotCard: {
    width: 72,
    height: 70,
    borderRadius: 12,
    backgroundColor: 'rgba(247, 243, 255, 0.92)',
    borderWidth: 1.5,
    borderColor: 'rgba(214, 195, 249, 0.9)',
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
    paddingTop: 6,
    paddingBottom: 4,
    shadowColor: '#1E084B',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.22,
    shadowRadius: 4,
    elevation: 3,
  },
  slotCardGkEmpty: {
    borderColor: '#991B1B',
    backgroundColor: 'rgba(255, 247, 247, 0.95)',
  },
  plusCircle: {
    position: 'absolute',
    top: -9,
    width: 19,
    height: 19,
    borderRadius: 10,
    backgroundColor: '#E9D5FF',
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  plusCircleGk: {
    backgroundColor: '#FEE2E2',
    borderColor: '#991B1B',
  },
  slotPosBig: {
    fontSize: 13,
    fontWeight: '800',
    marginTop: 2,
  },
  slotPosPill: {
    marginTop: 3,
    backgroundColor: '#FFFFFF',
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 1,
    borderWidth: 1,
    borderColor: '#E9D5FF',
  },
  slotPosPillGk: {
    borderColor: '#991B1B',
  },
  slotPosPillText: {
    fontSize: 9,
    fontWeight: '700',
  },
  slotCardFilled: {
    backgroundColor: '#F3EDFF',
    borderColor: '#A855F7',
    paddingTop: 0,
    paddingBottom: 0,
    overflow: 'visible',
  },
  slotCardWon: {
    borderColor: '#F5B301',
    borderWidth: 2.5,
    shadowColor: '#F5B301',
    shadowOpacity: 0.8,
    shadowRadius: 10,
    elevation: 8,
  },
  slotCardBackup: {
    borderColor: '#9333EA',
    borderWidth: 2,
  },
  filledCardGradient: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: 10,
  },
  highlightGlowRing: {
    position: 'absolute',
    top: -5,
    bottom: -5,
    left: -5,
    right: -5,
    borderRadius: 16,
    borderWidth: 3,
    borderColor: '#F5B301',
  },
  highlightGlowRingBackup: {
    borderWidth: 2,
    borderColor: '#C084FC',
  },
  filledPlaceholderWrap: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    paddingBottom: 12,
  },
  filledPlaceholderCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(106, 43, 217, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(106, 43, 217, 0.28)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  filledPlaceholderNum: {
    color: '#4B1FA3',
    fontSize: 13,
    fontWeight: '800',
  },
  filledPhotoWrap: {
    position: 'absolute',
    top: -12,
    bottom: 16,
    left: 2,
    right: 2,
    alignItems: 'center',
    justifyContent: 'flex-end',
    overflow: 'hidden',
  },
  filledPhoto: {
    width: '110%',
    height: '100%',
  },
  ratingMiniPill: {
    position: 'absolute',
    top: 3,
    left: 3,
    backgroundColor: '#4B1FA3',
    borderRadius: 6,
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  ratingMiniPillWon: {
    backgroundColor: '#F5B301',
  },
  ratingMiniText: {
    fontSize: 9,
    fontWeight: '800',
  },
  kindBadge: {
    position: 'absolute',
    top: -8,
    right: -4,
    backgroundColor: '#F5B301',
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderWidth: 1,
    borderColor: '#FFFFFF',
  },
  kindBadgeBackup: {
    backgroundColor: '#7C3AED',
  },
  kindBadgeText: {
    fontSize: 8,
    fontWeight: '800',
  },
  filledNameBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: 'rgba(36, 16, 78, 0.92)',
    borderBottomLeftRadius: 10,
    borderBottomRightRadius: 10,
    paddingHorizontal: 4,
    paddingVertical: 2,
    alignItems: 'center',
  },
  filledNameText: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: '700',
  },
  seamDivider: {
    minHeight: 6,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 4,
    paddingHorizontal: 14,
  },
  seamBanner: {
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 5,
    marginVertical: 3,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 4,
  },
  seamBannerText: {
    fontSize: 12,
    fontWeight: '800',
    textAlign: 'center',
  },
  floatingActionWrap: {
    position: 'absolute',
    left: 20,
    right: 20,
    alignItems: 'center',
  },
  floatingActionBtn: {
    backgroundColor: '#6A2BD9',
    borderRadius: 999,
    paddingHorizontal: 24,
    paddingVertical: 11,
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.35)',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 6,
  },
  floatingActionText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
});
