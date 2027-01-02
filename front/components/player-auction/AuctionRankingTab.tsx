import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { useAuth, useUser } from '@clerk/clerk-expo';
import { Ionicons } from '@expo/vector-icons';

import {
  DAILY_AUCTION_LIMIT,
  fetchAuctionLeaderboard,
  getDailyAuctionUsage,
  type AuctionLeaderboardEntry,
} from '../../services/playerAuction.service';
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

function resolveRemaining(entry: AuctionLeaderboardEntry): number {
  if (typeof entry.remainingMatches === 'number' && Number.isFinite(entry.remainingMatches)) {
    return Math.max(0, Math.min(DAILY_AUCTION_LIMIT, entry.remainingMatches));
  }
  const played = Math.max(0, Math.min(DAILY_AUCTION_LIMIT, entry.matchesPlayed ?? 0));
  return Math.max(0, DAILY_AUCTION_LIMIT - played);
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
  const { getToken } = useAuth();

  const [entries, setEntries] = useState<AuctionLeaderboardEntry[]>([]);
  const [meEntry, setMeEntry] = useState<AuctionLeaderboardEntry | null>(null);
  const [myRemainingToday, setMyRemainingToday] = useState<number>(DAILY_AUCTION_LIMIT);
  const [loading, setLoading] = useState(true);

  const loadBoard = useCallback(async () => {
    setLoading(true);
    try {
      const token = await getToken().catch(() => null);
      const [data, usage] = await Promise.all([
        fetchAuctionLeaderboard(user?.id),
        getDailyAuctionUsage(token),
      ]);
      setEntries(data?.entries ?? []);
      setMeEntry(data?.me ?? null);
      setMyRemainingToday(usage.remaining);
    } finally {
      setLoading(false);
    }
  }, [getToken, user?.id]);

  useEffect(() => {
    void loadBoard();
  }, [loadBoard]);

  const champion = entries[0] ?? null;
  const floatingNavOffset = Math.max(bottomInset, 10) + 64;
  const listBottom = floatingNavOffset + 24;

  const screenBg = isDark ? '#08060F' : '#F4F1FA';
  const cardBg = isDark ? '#140F24' : '#FFFFFF';
  const ink = isDark ? '#FFFFFF' : '#1E0E45';
  const muted = isDark ? 'rgba(255,255,255,0.65)' : '#6B7280';

  return (
    <View style={[styles.root, { backgroundColor: screenBg }]}>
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
          <View style={[styles.emptyCard, { backgroundColor: cardBg }]}>
            <Ionicons name="trophy-outline" size={44} color="#6A2BD9" />
            <Text style={[styles.emptyTitle, { color: ink, fontFamily: boldFont }]}>
              {isAr ? 'لا يوجد متصدرون بعد' : 'No rankings yet'}
            </Text>
            <Text style={[styles.emptySub, { color: muted, fontFamily: mediumFont }]}>
              {isAr
                ? `ابدأ أول مزاد لك الآن (حتى ${DAILY_AUCTION_LIMIT} مباراة يومياً) لتتصدر جدول الترتيب!`
                : `Start your first auction (up to ${DAILY_AUCTION_LIMIT} matches daily) to climb the table!`}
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
          {/* #1 Champion Hero Card (Figma 2872:3704) */}
          {champion ? (
            <LinearGradient
              colors={['#4917B8', '#5E24D6']}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={styles.heroCard}
            >
              {/* Left 2x2 Stats Grid */}
              <View style={styles.heroStatsGrid}>
                <View style={styles.heroStatsRow}>
                  <View style={styles.heroStatTile}>
                    <Ionicons name="football-outline" size={16} color="#FFFFFF" />
                    <Text style={[styles.heroStatLabel, { fontFamily: semiBoldFont }]}>
                      {isAr ? 'أهداف' : 'Goals'}
                    </Text>
                    <Text style={[styles.heroStatValue, { fontFamily: boldFont }]}>
                      {champion.goalsFor}
                    </Text>
                  </View>

                  <View style={styles.heroStatTile}>
                    <Ionicons name="game-controller-outline" size={16} color="#FFFFFF" />
                    <Text style={[styles.heroStatLabel, { fontFamily: semiBoldFont }]}>
                      {isAr ? 'لعب' : 'Played'}
                    </Text>
                    <Text style={[styles.heroStatValue, { fontFamily: boldFont }]}>
                      {champion.matchesPlayed}
                    </Text>
                  </View>
                </View>

                <View style={styles.heroStatsRow}>
                  <View style={styles.heroStatTile}>
                    <Ionicons name="flash" size={16} color="#F5C842" />
                    <Text style={[styles.heroStatLabel, { fontFamily: semiBoldFont }]}>
                      {isAr ? 'النقاط' : 'Points'}
                    </Text>
                    <Text style={[styles.heroStatValue, { fontFamily: boldFont }]}>
                      {champion.points}
                    </Text>
                  </View>

                  <View style={styles.heroStatTile}>
                    <Ionicons name="shield-outline" size={16} color="#FFFFFF" />
                    <Text style={[styles.heroStatLabel, { fontFamily: semiBoldFont }]}>
                      {isAr ? 'متبقي' : 'Left'}
                    </Text>
                    <Text style={[styles.heroStatValue, { fontFamily: boldFont }]}>
                      {resolveRemaining(champion)}
                    </Text>
                  </View>
                </View>
              </View>

              {/* Right #1 Champion Spotlight */}
              <LinearGradient
                colors={['rgba(124, 58, 237, 0.55)', 'rgba(67, 20, 165, 0.72)']}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={styles.heroChampionBox}
              >
                <View style={styles.heroAvatarRing}>
                  {champion.avatar ? (
                    <Image
                      source={{ uri: champion.avatar }}
                      style={styles.heroAvatarImg}
                      contentFit="cover"
                    />
                  ) : (
                    <Text style={[styles.heroAvatarInitial, { fontFamily: boldFont }]}>
                      {(champion.displayName || 'A').trim().charAt(0).toUpperCase()}
                    </Text>
                  )}
                </View>

                <Text
                  numberOfLines={1}
                  style={[styles.heroChampionName, { fontFamily: boldFont }]}
                >
                  {champion.displayName}
                </Text>
                <Text style={[styles.heroChampionRank, { fontFamily: semiBoldFont }]}>
                  {isAr ? 'المركز الأول 🏆' : '1st Place 🏆'}
                </Text>
                <Text style={[styles.heroChampionRecord, { fontFamily: mediumFont }]}>
                  {isAr
                    ? `${champion.wins}ف • ${champion.draws}ت • ${champion.losses}خ`
                    : `${champion.wins}W • ${champion.draws}D • ${champion.losses}L`}
                </Text>
              </LinearGradient>
            </LinearGradient>
          ) : null}

          {/* Purple Column Headers Bar */}
          <LinearGradient
            colors={['#4917B8', '#5B21CE']}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={styles.tableHeaderBar}
          >
            <View style={styles.colPoints}>
              <Ionicons name="flash" size={14} color="#FFFFFF" />
              <Text style={[styles.headerColText, { fontFamily: semiBoldFont }]}>
                {isAr ? 'النقاط' : 'Pts'}
              </Text>
            </View>
            <View style={styles.colStat}>
              <Ionicons name="shield-outline" size={14} color="#FFFFFF" />
              <Text style={[styles.headerColText, { fontFamily: semiBoldFont }]}>
                {isAr ? 'متبقي' : 'Left'}
              </Text>
            </View>
            <View style={styles.colStat}>
              <Ionicons name="football-outline" size={14} color="#FFFFFF" />
              <Text style={[styles.headerColText, { fontFamily: semiBoldFont }]}>
                {isAr ? 'أهداف' : 'Goals'}
              </Text>
            </View>
            <View style={styles.colStat}>
              <Ionicons name="game-controller-outline" size={14} color="#FFFFFF" />
              <Text style={[styles.headerColText, { fontFamily: semiBoldFont }]}>
                {isAr ? 'لعب' : 'Play'}
              </Text>
            </View>
            <View style={styles.colUserHeader}>
              <Ionicons name="person" size={14} color="#FFFFFF" />
              <Text style={[styles.headerColText, { fontFamily: semiBoldFont }]}>
                {isAr ? 'المستخدم' : 'User'}
              </Text>
            </View>
            <View style={styles.colRank}>
              <Text style={[styles.headerHash, { fontFamily: boldFont }]}>#</Text>
              <Text style={[styles.headerColText, { fontFamily: semiBoldFont }]}>
                {isAr ? 'المركز' : 'Rank'}
              </Text>
            </View>
          </LinearGradient>

          {/* Main White Table Card */}
          <View style={[styles.tableCard, { backgroundColor: cardBg }]}>
            {entries.map((entry) => {
              const isMe = Boolean(
                (user?.id && entry.userId === user.id) ||
                  (meEntry?.userId && entry.userId === meEntry.userId),
              );
              return (
                <LeaderboardTableRow
                  key={entry.userId}
                  entry={entry}
                  remaining={resolveRemaining(entry)}
                  isMe={isMe}
                  isDark={isDark}
                  isAr={isAr}
                  ink={ink}
                  boldFont={boldFont}
                  semiBoldFont={semiBoldFont}
                  regularFont={regularFont}
                />
              );
            })}

            {/* Pinned "أنت" row at bottom if user is not already inside top entries */}
            {meEntry && !entries.some((e) => e.userId === meEntry.userId) ? (
              <LeaderboardTableRow
                entry={meEntry}
                remaining={resolveRemaining(meEntry)}
                isMe
                isDark={isDark}
                isAr={isAr}
                ink={ink}
                boldFont={boldFont}
                semiBoldFont={semiBoldFont}
                regularFont={regularFont}
              />
            ) : null}
          </View>
        </ScrollView>
      )}
    </View>
  );
}

const LeaderboardTableRow = React.memo(function LeaderboardTableRow({
  entry,
  remaining,
  isMe,
  isDark,
  isAr,
  ink,
  boldFont,
  semiBoldFont,
}: {
  entry: AuctionLeaderboardEntry;
  remaining: number;
  isMe: boolean;
  isDark: boolean;
  isAr: boolean;
  ink: string;
  boldFont: string;
  semiBoldFont: string;
  regularFont: string;
}) {
  const isFirst = entry.rank === 1;
  const isSecond = entry.rank === 2;
  const isThird = entry.rank === 3;

  const rowBg = isMe
    ? '#4B1FA3'
    : isFirst
      ? isDark
        ? 'rgba(106, 43, 217, 0.28)'
        : '#EAE0FD'
      : 'transparent';

  const textColor = isMe ? '#FFFFFF' : ink;
  const statColor = isMe ? 'rgba(255,255,255,0.92)' : ink;

  const rankBadgeBg = isMe
    ? 'rgba(255,255,255,0.18)'
    : isFirst
      ? '#F5B301'
      : isSecond
        ? '#CBD5E1'
        : isThird
          ? '#B87333'
          : isDark
            ? 'rgba(168,85,247,0.18)'
            : '#F1EAFF';

  const rankTextColor = isMe
    ? '#FFFFFF'
    : isFirst || isSecond
      ? '#1E0E45'
      : isThird
        ? '#FFFFFF'
        : isDark
          ? '#DDD6FE'
          : '#4B1FA3';

  const pointsPillBg = isMe
    ? '#7C3AED'
    : isFirst
      ? '#CBB6FA'
      : isDark
        ? 'rgba(168,85,247,0.22)'
        : '#EFE7FF';

  const pointsTextColor = isMe ? '#FFFFFF' : isDark ? '#EDE9FE' : '#2E1065';
  const displayName = isMe ? (isAr ? 'أنت' : 'You') : entry.displayName;
  const initial = (entry.displayName || 'A').trim().charAt(0).toUpperCase();

  return (
    <View style={[styles.tableRow, { backgroundColor: rowBg }]}>
      {/* Points Pill */}
      <View style={styles.colPoints}>
        <View style={[styles.pointsPill, { backgroundColor: pointsPillBg }]}>
          <Text style={[styles.pointsPillText, { color: pointsTextColor, fontFamily: boldFont }]}>
            {entry.points}
          </Text>
        </View>
      </View>

      {/* Remaining Today */}
      <View style={styles.colStat}>
        <Text style={[styles.statNum, { color: statColor, fontFamily: semiBoldFont }]}>
          {remaining}
        </Text>
      </View>

      {/* Goals */}
      <View style={styles.colStat}>
        <Text style={[styles.statNum, { color: statColor, fontFamily: semiBoldFont }]}>
          {entry.goalsFor}
        </Text>
      </View>

      {/* Played */}
      <View style={styles.colStat}>
        <Text style={[styles.statNum, { color: statColor, fontFamily: semiBoldFont }]}>
          {entry.matchesPlayed}
        </Text>
      </View>

      {/* User Name + League W-D-L Record + Avatar */}
      <View style={styles.colUser}>
        <View style={styles.userTextStack}>
          <Text
            numberOfLines={1}
            style={[styles.userName, { color: textColor, fontFamily: boldFont }]}
          >
            {displayName}
          </Text>
          <Text
            numberOfLines={1}
            style={[
              styles.userRecordSub,
              {
                color: isMe
                  ? 'rgba(255,255,255,0.78)'
                  : isDark
                    ? 'rgba(226,217,245,0.62)'
                    : '#6B5B95',
                fontFamily: semiBoldFont,
              },
            ]}
          >
            {isAr
              ? `${entry.wins}ف • ${entry.draws}ت • ${entry.losses}خ`
              : `${entry.wins}W • ${entry.draws}D • ${entry.losses}L`}
          </Text>
        </View>
        <View
          style={[
            styles.avatarCircle,
            { backgroundColor: isMe ? 'rgba(255,255,255,0.22)' : '#E9D5FF' },
          ]}
        >
          {entry.avatar ? (
            <Image source={{ uri: entry.avatar }} style={styles.avatarImg} contentFit="cover" />
          ) : (
            <Ionicons name="person" size={16} color={isMe ? '#FFFFFF' : '#6A2BD9'} />
          )}
        </View>
      </View>

      {/* Rank Square Badge */}
      <View style={styles.colRank}>
        <View style={[styles.rankSquare, { backgroundColor: rankBadgeBg }]}>
          <Text style={[styles.rankSquareText, { color: rankTextColor, fontFamily: boldFont }]}>
            {entry.rank > 0 ? entry.rank : '—'}
          </Text>
        </View>
      </View>
    </View>
  );
});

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
    paddingHorizontal: 16,
    paddingTop: 14,
    gap: 12,
  },
  heroCard: {
    borderRadius: 20,
    padding: 12,
    flexDirection: 'row',
    direction: 'ltr',
    gap: 10,
    shadowColor: '#4917B8',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.28,
    shadowRadius: 12,
    elevation: 5,
  },
  heroStatsGrid: {
    flex: 1,
    gap: 8,
  },
  heroStatsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  heroStatTile: {
    flex: 1,
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderRadius: 14,
    paddingVertical: 9,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
  },
  heroStatLabel: {
    color: 'rgba(255,255,255,0.82)',
    fontSize: 10,
  },
  heroStatValue: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
  },
  heroChampionBox: {
    width: '46%',
    borderRadius: 16,
    paddingVertical: 12,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
    gap: 5,
  },
  heroAvatarRing: {
    width: 54,
    height: 54,
    borderRadius: 27,
    borderWidth: 2.5,
    borderColor: '#F5C842',
    backgroundColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  heroAvatarImg: {
    width: '100%',
    height: '100%',
  },
  heroAvatarInitial: {
    color: '#FFFFFF',
    fontSize: 22,
    fontWeight: '800',
  },
  heroChampionName: {
    color: '#F5C842',
    fontSize: 15,
    fontWeight: '800',
    textAlign: 'center',
  },
  heroChampionRank: {
    color: 'rgba(255,255,255,0.85)',
    fontSize: 11,
  },
  heroChampionRecord: {
    color: 'rgba(254, 240, 138, 0.9)',
    fontSize: 10,
    marginTop: 1,
  },
  tableHeaderBar: {
    borderRadius: 16,
    paddingVertical: 10,
    paddingHorizontal: 10,
    flexDirection: 'row',
    direction: 'ltr',
    alignItems: 'center',
  },
  headerColText: {
    color: '#FFFFFF',
    fontSize: 10,
    marginTop: 2,
  },
  headerHash: {
    color: '#FFFFFF',
    fontSize: 13,
    lineHeight: 15,
  },
  tableCard: {
    borderRadius: 20,
    padding: 8,
    gap: 5,
    shadowColor: '#2E1065',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.08,
    shadowRadius: 8,
    elevation: 2,
  },
  tableRow: {
    flexDirection: 'row',
    direction: 'ltr',
    alignItems: 'center',
    paddingVertical: 7,
    paddingHorizontal: 6,
    borderRadius: 12,
  },
  colPoints: {
    width: 50,
    alignItems: 'center',
    justifyContent: 'center',
  },
  colStat: {
    width: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  colUserHeader: {
    flex: 1,
    alignItems: 'flex-end',
    justifyContent: 'center',
    paddingRight: 8,
  },
  colUser: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 7,
    paddingRight: 6,
  },
  colRank: {
    width: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pointsPill: {
    minWidth: 42,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pointsPillText: {
    fontSize: 13,
    fontWeight: '800',
  },
  statNum: {
    fontSize: 13,
    fontWeight: '700',
  },
  userTextStack: {
    flexShrink: 1,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  userName: {
    flexShrink: 1,
    fontSize: 13,
    fontWeight: '700',
    textAlign: 'right',
  },
  userRecordSub: {
    fontSize: 10,
    textAlign: 'right',
    marginTop: 1,
  },
  avatarCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarImg: {
    width: 32,
    height: 32,
  },
  rankSquare: {
    width: 26,
    height: 26,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rankSquareText: {
    fontSize: 12,
    fontWeight: '800',
  },
});
