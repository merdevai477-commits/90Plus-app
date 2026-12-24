import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { useUser } from '@clerk/clerk-expo';
import { Ionicons } from '@expo/vector-icons';

import {
  fetchAuctionLeaderboard,
  type AuctionLeaderboardEntry,
} from '../../services/playerAuction.service';
import type { KingLeaderboardEntry } from '../../services/predictions.service';
import { KingPodium } from '../KingOfPredictions/KingPodium';
import { getKingPlayTheme } from '../KingOfPredictions/playTheme';
import { AuctionTopBar } from './AuctionTopBar';

interface AuctionRankingTabProps {
  topInset: number;
  bottomInset: number;
  isDark: boolean;
  isAr: boolean;
  boldFont: string;
  semiBoldFont: string;
  mediumFont: string;
  regularFont: string;
  onBackToAuction: () => void;
}

export function AuctionRankingTab({
  topInset,
  bottomInset,
  isDark,
  isAr,
  boldFont,
  semiBoldFont,
  mediumFont,
  regularFont,
  onBackToAuction,
}: AuctionRankingTabProps) {
  const { user } = useUser();

  const theme = useMemo(() => getKingPlayTheme(isDark), [isDark]);
  const [entriesRaw, setEntriesRaw] = useState<AuctionLeaderboardEntry[]>([]);
  const [meRaw, setMeRaw] = useState<AuctionLeaderboardEntry | null>(null);
  const [loading, setLoading] = useState(true);
  const [showAll, setShowAll] = useState(false);

  const loadBoard = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchAuctionLeaderboard(user?.id);
      setEntriesRaw(data?.entries ?? []);
      setMeRaw(data?.me ?? null);
    } finally {
      setLoading(false);
    }
  }, [user?.id]);

  useEffect(() => {
    void loadBoard();
  }, [loadBoard]);

  const toKingEntry = useCallback(
    (e: AuctionLeaderboardEntry): KingLeaderboardEntry => ({
      rank: e.rank,
      userId: e.userId,
      username: e.displayName,
      displayName: `${e.displayName} (${e.wins}W-${e.draws}D-${e.losses}L)`,
      avatar: e.avatar,
      xp: e.points,
    }),
    [],
  );

  const entries = useMemo(() => entriesRaw.map(toKingEntry), [entriesRaw, toKingEntry]);
  const top3 = useMemo(
    () => entries.filter((e) => e.rank >= 1 && e.rank <= 3).slice(0, 3),
    [entries],
  );
  const rest = useMemo(() => {
    const others = entries.filter((e) => e.rank > 3);
    return showAll ? others : others.slice(0, 8);
  }, [entries, showAll]);

  const meEntry = useMemo<KingLeaderboardEntry | null>(() => {
    if (!meRaw) return null;
    return toKingEntry(meRaw);
  }, [meRaw, toKingEntry]);

  const pointsLabel = isAr ? 'نقطة' : 'pts';
  const youLabel = isAr ? 'أنت' : 'You';
  const floatingNavOffset = Math.max(bottomInset, 10) + 64;
  const listBottom = floatingNavOffset + (meEntry ? 78 : 16);

  return (
    <View style={[styles.root, { backgroundColor: isDark ? '#08060F' : '#F7F5FC' }]}>
      <AuctionTopBar
        title={isAr ? 'الترتيب' : 'Ranking'}
        topInset={topInset}
        isDark={isDark}
        boldFont={boldFont}
        onBack={onBackToAuction}
      />

      {loading && entries.length === 0 ? (
        <View style={styles.centerState}>
          <ActivityIndicator color="#6A2BD9" size="small" />
        </View>
      ) : entries.length === 0 ? (
        <View style={styles.centerState}>
          <View
            style={[
              styles.emptyCard,
              { backgroundColor: isDark ? '#140F24' : '#FFFFFF' },
            ]}
          >
            <Ionicons name="trophy-outline" size={42} color="#6A2BD9" />
            <Text style={[styles.emptyTitle, { color: theme.ink, fontFamily: boldFont }]}>
              {isAr ? 'لا يوجد متصدرون بعد' : 'No rankings yet'}
            </Text>
            <Text style={[styles.emptySub, { color: theme.muted, fontFamily: mediumFont }]}>
              {isAr
                ? 'ابدأ أول مزاد لك الآن لتتصدر جدول ترتيب المسابقة!'
                : 'Start your first auction now to climb the leaderboard!'}
            </Text>
            <Pressable onPress={onBackToAuction} style={styles.emptyCta}>
              <Text style={[styles.emptyCtaText, { fontFamily: boldFont }]}>
                {isAr ? 'ابدأ المزاد الآن' : 'Start Auction'}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={[styles.scroll, { paddingBottom: listBottom }]}
          showsVerticalScrollIndicator={false}
        >
          {/* Info Banner */}
          <View style={[styles.infoBox, { backgroundColor: theme.infoBg }]}>
            <Text
              style={[
                styles.infoText,
                {
                  color: theme.infoText,
                  fontFamily: semiBoldFont,
                  textAlign: isAr ? 'right' : 'left',
                },
              ]}
            >
              {isAr
                ? 'نظام النقاط: الفوز = 3 نقاط • التعادل = 1 نقطة • الخسارة = 0 نقطة'
                : 'Scoring: Win = 3 pts • Draw = 1 pt • Loss = 0 pts'}
            </Text>
            <Ionicons name="information-circle-outline" size={20} color={theme.infoIcon} />
          </View>

          {/* Top 3 Podium */}
          <Text
            style={[
              styles.sectionTitle,
              {
                color: theme.ink,
                fontFamily: boldFont,
                textAlign: isAr ? 'right' : 'left',
              },
            ]}
          >
            {isAr ? 'متصدرو المزاد الذكي' : 'AI Auction Champions'}
          </Text>
          <KingPodium top={top3} theme={theme} pointsLabel={pointsLabel} />

          {/* Other Participants */}
          {rest.length > 0 ? (
            <>
              <View style={styles.restHead}>
                <Pressable onPress={() => setShowAll((v) => !v)} hitSlop={8}>
                  <Text style={[styles.viewAll, { color: theme.primary, fontFamily: semiBoldFont }]}>
                    {showAll
                      ? isAr
                        ? 'عرض أقل'
                        : 'Show Less'
                      : isAr
                        ? 'عرض الكل'
                        : 'View All'}
                  </Text>
                </Pressable>
                <Text style={[styles.sectionTitle, { color: theme.ink, fontFamily: boldFont, marginTop: 0 }]}>
                  {isAr ? 'باقي المتنافسين' : 'Other Competitors'}
                </Text>
              </View>

              <View style={styles.list}>
                {rest.map((entry) => (
                  <CompetitorRow
                    key={entry.userId}
                    entry={entry}
                    isDark={isDark}
                    theme={theme}
                    boldFont={boldFont}
                    semiBoldFont={semiBoldFont}
                    regularFont={regularFont}
                    pointsLabel={pointsLabel}
                    mine={false}
                    youLabel={youLabel}
                  />
                ))}
              </View>
            </>
          ) : null}
        </ScrollView>
      )}

      {/* Pinned "You" Row */}
      {meEntry ? (
        <View
          pointerEvents="box-none"
          style={[styles.meWrap, { bottom: floatingNavOffset + 6 }]}
        >
          <CompetitorRow
            entry={meEntry}
            isDark={isDark}
            theme={theme}
            boldFont={boldFont}
            semiBoldFont={semiBoldFont}
            regularFont={regularFont}
            pointsLabel={pointsLabel}
            mine
            youLabel={youLabel}
          />
        </View>
      ) : null}
    </View>
  );
}

function CompetitorRow({
  entry,
  isDark,
  theme,
  boldFont,
  semiBoldFont,
  regularFont,
  pointsLabel,
  mine,
  youLabel,
}: {
  entry: KingLeaderboardEntry;
  isDark: boolean;
  theme: ReturnType<typeof getKingPlayTheme>;
  boldFont: string;
  semiBoldFont: string;
  regularFont: string;
  pointsLabel: string;
  mine: boolean;
  youLabel: string;
}) {
  const name = mine ? youLabel : entry.displayName || entry.username || '—';
  const handle = entry.username ? `@${entry.username.replace(/^@/, '')}` : '';
  const initial = (entry.displayName || entry.username || 'A').trim().charAt(0).toUpperCase();

  return (
    <View
      style={[
        styles.row,
        mine
          ? { backgroundColor: '#4B1FA3' }
          : {
              backgroundColor: isDark ? '#140F24' : '#FFFFFF',
              borderWidth: 1,
              borderColor: isDark ? 'rgba(168,85,247,0.18)' : '#E5E0F5',
            },
      ]}
    >
      <View style={styles.pointsStack}>
        <Text
          style={[
            styles.pointsVal,
            { color: mine ? '#FFFFFF' : theme.primary, fontFamily: boldFont },
          ]}
        >
          {entry.xp.toLocaleString('en-US')}
        </Text>
        <Text
          style={[
            styles.pointsUnit,
            { color: mine ? 'rgba(255,255,255,0.75)' : theme.muted, fontFamily: regularFont },
          ]}
        >
          {pointsLabel}
        </Text>
      </View>

      <View style={styles.identityWrap}>
        <View style={styles.nameCol}>
          <Text
            numberOfLines={1}
            style={[
              styles.rowName,
              { color: mine ? '#FFFFFF' : theme.ink, fontFamily: boldFont },
            ]}
          >
            {name}
          </Text>
          {handle ? (
            <Text
              numberOfLines={1}
              style={[
                styles.rowHandle,
                { color: mine ? 'rgba(255,255,255,0.72)' : theme.muted, fontFamily: regularFont },
              ]}
            >
              {handle}
            </Text>
          ) : null}
        </View>

        <View
          style={[
            styles.avatarCircle,
            { backgroundColor: mine ? 'rgba(255,255,255,0.2)' : '#E9D5FF' },
          ]}
        >
          {entry.avatar ? (
            <Image source={{ uri: entry.avatar }} style={styles.avatarImg} contentFit="cover" />
          ) : (
            <Text style={[styles.avatarInitial, { color: mine ? '#FFFFFF' : '#4B1FA3', fontFamily: boldFont }]}>
              {initial}
            </Text>
          )}
        </View>

        <Text
          style={[
            styles.rankNum,
            { color: mine ? '#FFFFFF' : theme.ink, fontFamily: semiBoldFont },
          ]}
        >
          {entry.rank > 0 ? `#${entry.rank}` : '—'}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  centerState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  emptyCard: {
    width: '100%',
    borderRadius: 20,
    padding: 24,
    alignItems: 'center',
    gap: 10,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: '700',
  },
  emptySub: {
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 21,
  },
  emptyCta: {
    marginTop: 6,
    backgroundColor: '#6A2BD9',
    borderRadius: 14,
    paddingHorizontal: 24,
    paddingVertical: 10,
  },
  emptyCtaText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  scroll: {
    paddingHorizontal: 20,
    paddingTop: 16,
    gap: 14,
  },
  infoBox: {
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 11,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 10,
  },
  infoText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 18,
  },
  periodRow: {
    flexDirection: 'row',
    gap: 10,
  },
  periodChip: {
    flex: 1,
    height: 40,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '700',
    marginTop: 4,
  },
  restHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 6,
  },
  viewAll: {
    fontSize: 13,
  },
  list: {
    gap: 8,
  },
  row: {
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 11,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  pointsStack: {
    alignItems: 'flex-start',
  },
  pointsVal: {
    fontSize: 16,
    fontWeight: '700',
  },
  pointsUnit: {
    fontSize: 11,
  },
  identityWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 10,
    marginLeft: 12,
  },
  nameCol: {
    flex: 1,
    alignItems: 'flex-end',
  },
  rowName: {
    fontSize: 14,
    fontWeight: '700',
  },
  rowHandle: {
    fontSize: 11,
  },
  avatarCircle: {
    width: 38,
    height: 38,
    borderRadius: 19,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarImg: {
    width: 38,
    height: 38,
  },
  avatarInitial: {
    fontSize: 15,
    fontWeight: '700',
  },
  rankNum: {
    minWidth: 28,
    textAlign: 'center',
    fontSize: 13,
  },
  meWrap: {
    position: 'absolute',
    left: 20,
    right: 20,
    zIndex: 15,
  },
});
