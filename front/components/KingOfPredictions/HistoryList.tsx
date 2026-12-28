import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '@clerk/clerk-expo';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { useResolvedAppScheme } from '../../hooks/useResolvedAppScheme';
import {
  PredictionsService,
  type KingHistoryItem,
  type KingHistoryStatus,
} from '../../services/predictions.service';
import { useTranslation } from '../../src/i18n';
import { useAppFont } from '../../utils/fontSetup';
import { getTeamDisplayName } from '../../utils/i18nHelpers';
import { GlassSurface, type GlassTone } from './GlassSurface';
import { KingEmptyState } from './KingBoardList';
import { isExactPick, kingPickKey, localHistoryItems, useKingPicksStore } from './kingPicksStore';
import { getKingPlayTheme } from './playTheme';
import { KING_PURPLE, toApiMode, type KingRouteMode } from './shared';

const SIDE = 22;
const DARK_CARD_BG = ['#15092B', '#090414'] as const;
const LIGHT_CARD_BG = ['#FFFFFF', '#FAF8FF'] as const;
const VS_COLOR = '#7C3AED';
const FILTERS: KingHistoryStatus[] = ['all', 'correct', 'wrong', 'pending'];

type Verdict = 'correct' | 'wrong' | 'pending' | 'void';

const VERDICT_DARK: Record<
  Verdict,
  { tone: GlassTone; icon: React.ComponentProps<typeof Ionicons>['name']; text: string }
> = {
  pending: { tone: 'yellow', icon: 'time', text: '#FEF3C7' },
  correct: { tone: 'green', icon: 'checkmark-circle', text: '#DCFCE7' },
  wrong: { tone: 'red', icon: 'close-circle', text: '#FEE2E2' },
  void: { tone: 'muted', icon: 'ban', text: '#D4D4D8' },
};

const VERDICT_LIGHT: Record<
  Verdict,
  { bg: string; border: string; icon: React.ComponentProps<typeof Ionicons>['name']; text: string }
> = {
  pending: { bg: '#FEF3C7', border: '#FDE68A', icon: 'time', text: '#B45309' },
  correct: { bg: '#DCFCE7', border: '#BBF7D0', icon: 'checkmark-circle', text: '#15803D' },
  wrong: { bg: '#FEE2E2', border: '#FECACA', icon: 'close-circle', text: '#B91C1C' },
  void: { bg: '#F3F4F6', border: '#E5E7EB', icon: 'ban', text: '#6B7280' },
};

function verdictOf(item: KingHistoryItem): Verdict {
  if (item.isCorrect === true) return 'correct';
  if (item.isCorrect === false) return 'wrong';
  return item.voided ? 'void' : 'pending';
}

function shortDate(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  return date.getFullYear() === new Date().getFullYear()
    ? `${dd}/${mm}`
    : `${dd}/${mm}/${date.getFullYear()}`;
}

export function KingHistoryList({
  mode,
  bottomPadding,
  onPredict,
}: {
  mode: KingRouteMode;
  bottomPadding: number;
  onPredict: () => void;
}) {
  const { getToken, isSignedIn } = useAuth();
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  const signedInRef = useRef(isSignedIn);
  signedInRef.current = isSignedIn;
  const { t, language } = useTranslation();
  const copy = t.kingPredictions;
  const teamName = (name: string) => getTeamDisplayName(name, language);
  const fontBold = useAppFont(700);
  const fontSemi = useAppFont(600);
  const fontMedium = useAppFont(500);
  const { isDark } = useResolvedAppScheme();
  const theme = useMemo(() => getKingPlayTheme(isDark), [isDark]);

  const [status, setStatus] = useState<KingHistoryStatus>('all');
  const [items, setItems] = useState<KingHistoryItem[]>([]);
  const [counts, setCounts] = useState<Record<KingHistoryStatus, number> | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(false);
  const requestId = useRef(0);
  const itemsRef = useRef<KingHistoryItem[]>([]);
  const pageRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const tokenRetry = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchPage = useCallback(
    async (nextPage: number) => {
      const hasToken = !!(await getTokenRef.current().catch(() => null));
      if (!hasToken) return null;
      return PredictionsService.getKingHistory(
        getTokenRef.current,
        'all',
        status,
        nextPage,
      );
    },
    [status],
  );

  const reload = useCallback(async (silent = false) => {
    const id = ++requestId.current;
    if (!silent) setLoading(true);
    setError(false);
    try {
      const data = await fetchPage(0);
      if (id !== requestId.current) return;
      if (!data) {
        if (!signedInRef.current) {
          itemsRef.current = [];
          setItems([]);
          setCounts(null);
          setHasMore(false);
          return;
        }
        // A token gap (Clerk refreshing) is not an empty history: keep the rows
        // and try again shortly (D2).
        if (tokenRetry.current) clearTimeout(tokenRetry.current);
        tokenRetry.current = setTimeout(() => { void reload(true); }, 3000);
        return;
      }
      itemsRef.current = data.items;
      setItems(data.items);
      setCounts(data.counts);
      setHasMore(data.hasMore);
      pageRef.current = 0;
    } catch {
      if (id === requestId.current && itemsRef.current.length === 0) setError(true);
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [fetchPage]);

  useEffect(() => {
    void reload();
  }, [reload, isSignedIn]);

  useEffect(() => () => {
    if (tokenRetry.current) clearTimeout(tokenRetry.current);
  }, []);

  const confirmed = useKingPicksStore((state) => state.confirmed);
  const results = useKingPicksStore((state) => state.results);
  const refreshSeen = useRef(`${confirmed}:${results}`);
  useEffect(() => {
    const key = `${confirmed}:${results}`;
    if (key === refreshSeen.current) return;
    refreshSeen.current = key;
    void reload(true);
  }, [confirmed, reload, results]);

  // Saves still on their way to the server show here right away, and an edit
  // replaces the stored pick on its card.
  // A local pick for the *other* King mode must not hide the server row — that
  // used to wipe history cards when the user had fiddled with Game and Results.
  const localPicks = useKingPicksStore((state) => state.local);
  const { shown, shownCounts } = useMemo(() => {
    const pending = status === 'correct' || status === 'wrong'
      ? []
      : [...localHistoryItems(localPicks, 'exact'), ...localHistoryItems(localPicks, 'winner')];
    if (Object.keys(localPicks).length === 0) return { shown: items, shownCounts: counts };
    const byMatch = new Map(pending.map((row) => [row.apiMatchId, row]));
    const merged = items.flatMap((item) => {
      const row = byMatch.get(item.apiMatchId);
      if (!row) return [item];
      byMatch.delete(item.apiMatchId);
      return [{
        ...item,
        predictionType: row.predictionType,
        predictedHomeScore: row.predictedHomeScore,
        predictedAwayScore: row.predictedAwayScore,
      }];
    });
    const added = [...byMatch.values()];
    return {
      shown: [...added, ...merged],
      shownCounts: counts && added.length > 0
        ? { ...counts, all: counts.all + added.length, pending: counts.pending + added.length }
        : counts,
    };
  }, [counts, items, localPicks, mode, status]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await reload(true);
    } finally {
      setRefreshing(false);
    }
  }, [reload]);

  const loadMore = useCallback(async () => {
    // The ref, not state, guards: two onEndReached in one frame both see the old state (D13).
    if (!hasMore || loading || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    const id = requestId.current;
    const next = pageRef.current + 1;
    setLoadingMore(true);
    try {
      const data = await fetchPage(next);
      if (!data || id !== requestId.current) return;
      setItems((prev) => {
        const seen = new Set(prev.map((row) => row.id));
        const next = [...prev, ...data.items.filter((row) => !seen.has(row.id))];
        itemsRef.current = next;
        return next;
      });
      setCounts(data.counts);
      setHasMore(data.hasMore);
      pageRef.current = next;
    } catch {
      // A failed next page leaves the list as it is; scrolling again retries.
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [fetchPage, hasMore, loading]);

  const filterLabel: Record<KingHistoryStatus, string> = {
    all: copy.filterAll,
    correct: copy.filterCorrect,
    wrong: copy.filterWrong,
    pending: copy.filterPending,
  };

  const emptyFilterTitle: Record<Exclude<KingHistoryStatus, 'all'>, string> = {
    correct: copy.historyEmptyCorrect,
    wrong: copy.historyEmptyWrong,
    pending: copy.historyEmptyPending,
  };

  const pickLabel = (item: KingHistoryItem): string => {
    if (item.predictedHomeScore != null && item.predictedAwayScore != null) {
      return `${item.predictedAwayScore} - ${item.predictedHomeScore}`;
    }
    if (item.predictionType === 'home') return item.homeTeam ? teamName(item.homeTeam) : copy.homeWin;
    if (item.predictionType === 'away') return item.awayTeam ? teamName(item.awayTeam) : copy.awayWin;
    return copy.draw;
  };

  const renderItem = ({ item }: { item: KingHistoryItem }) => {
    const verdict = verdictOf(item);
    const darkLook = VERDICT_DARK[verdict];
    const lightLook = VERDICT_LIGHT[verdict];
    const hasScore = item.finalHomeScore != null && item.finalAwayScore != null;
    return (
      <LinearGradient
        colors={isDark ? DARK_CARD_BG : LIGHT_CARD_BG}
        style={[
          styles.card,
          {
            borderColor: isDark ? 'rgba(139,92,246,0.45)' : '#D8CBFA',
            shadowColor: isDark ? '#5A129E' : '#4B1FA3',
            shadowOpacity: isDark ? 0.24 : 0.1,
          },
        ]}
      >
        <HistoryTeam
          name={item.awayTeam ? teamName(item.awayTeam) : ''}
          logo={item.awayTeamLogo}
          font={fontBold}
          color={theme.ink}
        />
        <View style={styles.cardMid}>
          {verdict === 'void' ? (
            <Text maxFontSizeMultiplier={1.15} style={[styles.vsColor, styles.vs, { fontFamily: fontSemi }]}>
              {copy.resultVoid}
            </Text>
          ) : hasScore ? (
            <Text maxFontSizeMultiplier={1.15} style={[styles.score, { color: theme.ink, fontFamily: fontBold }]}>
              {`${item.finalAwayScore} - ${item.finalHomeScore}`}
            </Text>
          ) : (
            <Text maxFontSizeMultiplier={1.15} style={[styles.vsColor, styles.vs, { fontFamily: fontSemi }]}>
              {copy.vs}
            </Text>
          )}
          <Text maxFontSizeMultiplier={1.15} style={[styles.date, { color: theme.muted, fontFamily: fontMedium }]}>
            {shortDate(item.matchDate)}
          </Text>
          <Text maxFontSizeMultiplier={1.15} style={[styles.pickCaption, { color: theme.muted, fontFamily: fontMedium }]}>
            {copy.yourPick}
          </Text>
          {isDark ? (
            <GlassSurface radius={12} tone={darkLook.tone} style={styles.badge}>
              <Ionicons name={darkLook.icon} size={13} color={darkLook.text} />
              <Text
                maxFontSizeMultiplier={1.15}
                style={[styles.badgeText, { color: darkLook.text, fontFamily: fontBold }]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.6}
              >
                {pickLabel(item)}
              </Text>
            </GlassSurface>
          ) : (
            <View
              style={[
                styles.badge,
                styles.lightBadge,
                { backgroundColor: lightLook.bg, borderColor: lightLook.border },
              ]}
            >
              <Ionicons name={lightLook.icon} size={13} color={lightLook.text} />
              <Text
                maxFontSizeMultiplier={1.15}
                style={[styles.badgeText, { color: lightLook.text, fontFamily: fontBold }]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.6}
              >
                {pickLabel(item)}
              </Text>
            </View>
          )}
        </View>
        <HistoryTeam
          name={item.homeTeam ? teamName(item.homeTeam) : ''}
          logo={item.homeTeamLogo}
          font={fontBold}
          color={theme.ink}
        />
      </LinearGradient>
    );
  };

  const empty = loading ? (
    <ActivityIndicator color={KING_PURPLE} style={styles.center} />
  ) : error ? (
    <Pressable onPress={() => { void reload(); }} style={styles.center}>
      <Text maxFontSizeMultiplier={1.15} style={[styles.muted, { fontFamily: fontMedium }]}>{copy.historyError}</Text>
      <Text maxFontSizeMultiplier={1.15} style={[styles.retry, { fontFamily: fontSemi }]}>{copy.retry}</Text>
    </Pressable>
  ) : !isSignedIn ? (
    <KingEmptyState title={copy.historySignIn} scale={0.8} style={styles.emptyState} />
  ) : status === 'all' ? (
    <KingEmptyState
      title={copy.historyEmpty}
      actionLabel={copy.predictNow}
      onAction={onPredict}
      scale={0.8}
      style={styles.emptyState}
    />
  ) : (
    <KingEmptyState
      title={emptyFilterTitle[status]}
      actionLabel={copy.showAll}
      onAction={() => setStatus('all')}
      scale={0.8}
      style={styles.emptyState}
    />
  );

  return (
    <View style={styles.root}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.filters}
        style={styles.filtersBar}
      >
        {FILTERS.map((key) => {
          const active = key === status;
          const count = shownCounts?.[key];
          return (
            <Pressable
              key={key}
              onPress={() => setStatus(key)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
            >
              {active ? (
                <LinearGradient colors={['#8B5CF6', '#513690']} style={[styles.chip, styles.chipOn]}>
                  <Text maxFontSizeMultiplier={1.15} style={[styles.chipText, styles.chipTextOn, { fontFamily: fontSemi }]}>
                    {filterLabel[key]}
                    {count != null ? ` ${count}` : ''}
                  </Text>
                </LinearGradient>
              ) : (
                <View
                  style={[
                    styles.chip,
                    {
                      borderWidth: 1,
                      borderColor: isDark ? 'rgba(139,92,246,0.35)' : '#DFD3FA',
                      backgroundColor: isDark ? 'rgba(22,8,46,0.6)' : '#F5F1FF',
                    },
                  ]}
                >
                  <Text
                    maxFontSizeMultiplier={1.15}
                    style={[
                      styles.chipText,
                      { color: isDark ? '#B9B2CF' : '#4A3F6B', fontFamily: fontMedium },
                    ]}
                  >
                    {filterLabel[key]}
                    {count != null ? ` ${count}` : ''}
                  </Text>
                </View>
              )}
            </Pressable>
          );
        })}
      </ScrollView>

      <FlatList
        data={shown}
        keyExtractor={(item) => item.id}
        renderItem={renderItem}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={KING_PURPLE} />}
        ListEmptyComponent={empty}
        // Rows already on screen stay while a reload runs; the full-list spinner
        // is only for the very first load (D1).
        ListFooterComponent={loadingMore || (loading && shown.length > 0)
          ? <ActivityIndicator color={KING_PURPLE} style={styles.footer} />
          : null}
        onEndReached={() => { void loadMore(); }}
        onEndReachedThreshold={0.4}
        contentContainerStyle={[styles.list, { paddingBottom: bottomPadding }]}
        showsVerticalScrollIndicator={false}
      />
    </View>
  );
}

function HistoryTeam({
  name,
  logo,
  font,
  color,
}: {
  name: string;
  logo: string | null;
  font: string;
  color: string;
}) {
  const single = !/\s/.test(name.trim());
  return (
    <View style={styles.team}>
      {logo ? <Image source={{ uri: logo }} style={styles.logo} contentFit="contain" /> : <View style={styles.logo} />}
      <Text maxFontSizeMultiplier={1.15}
        style={[styles.teamName, { color, fontFamily: font }]}
        numberOfLines={single ? 1 : 2}
        adjustsFontSizeToFit
        minimumFontScale={0.7}
      >
        {name}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  center: { marginTop: 48, alignItems: 'center' },
  muted: { color: '#A1A1AA', fontSize: 15, textAlign: 'center' },
  retry: { color: KING_PURPLE, marginTop: 8, fontSize: 15 },
  emptyState: { marginTop: 36 },
  filtersBar: { flexGrow: 0 },
  filters: { paddingHorizontal: SIDE, paddingVertical: 10, gap: 8 },
  chip: {
    height: 34,
    paddingHorizontal: 16,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipIdle: { borderWidth: 1, borderColor: 'rgba(139,92,246,0.35)', backgroundColor: 'rgba(22,8,46,0.6)' },
  chipOn: { borderWidth: 1, borderColor: '#B79BFF' },
  chipText: { color: '#A1A1AA', fontSize: 13 },
  chipTextOn: { color: '#fff' },
  list: { paddingHorizontal: SIDE, paddingTop: 4, gap: 12 },
  footer: { marginVertical: 16 },
  card: {
    minHeight: 132,
    borderRadius: 22,
    borderWidth: 1.5,
    paddingHorizontal: 16,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 3,
  },
  lightBadge: {
    borderRadius: 12,
    borderWidth: 1,
  },
  team: { flex: 1, minWidth: 0, alignItems: 'center', gap: 9 },
  logo: { width: 43, height: 43 },
  teamName: { color: '#fff', fontSize: 13, textAlign: 'center' },
  cardMid: { width: '34%', maxWidth: 124, minWidth: 96, alignItems: 'stretch' },
  vsColor: { color: VS_COLOR },
  vs: { fontSize: 21, textAlign: 'center', alignSelf: 'center' },
  score: { color: '#fff', fontSize: 22, textAlign: 'center', fontVariant: ['tabular-nums'] },
  date: { color: '#777', fontSize: 12, textAlign: 'center', marginTop: 2 },
  pickCaption: { color: '#9C9AA5', fontSize: 11, textAlign: 'center', marginTop: 6 },
  badge: {
    marginTop: 4,
    height: 32,
    paddingHorizontal: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  badgeText: { flexShrink: 1, fontSize: 13 },
});
