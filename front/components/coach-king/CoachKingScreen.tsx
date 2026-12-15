import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StatusBar, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useRouter } from 'expo-router';
import { useFocusEffect } from '@react-navigation/native';
import { useAuth } from '@clerk/clerk-expo';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  CK_LEAGUE_KEYS,
  CkApiError,
  coachKingService,
  type CkBoardPeriod,
  type CkBoardRow,
  type CkCoach,
  type CkFixture,
  type CkFormation,
  type CkHistoryRound,
  type CkHome,
  type CkLeagueKey,
  type CkLine,
  type CkPlayer,
  type CkPoolKind,
} from '../../services/coachKing.service';
import { useResolvedAppScheme } from '../../hooks/useResolvedAppScheme';
import { useTranslation } from '../../src/i18n';
import { useAppFont } from '../../utils/fontSetup';
import { pushPlayerCareer } from '../../utils/openPlayerProfile';
import { KingEmptyState } from '../KingOfPredictions/KingBoardList';
import { CoachKingBoard } from './CoachKingBoard';
import { CoachKingCardGrid, type CkPick } from './CoachKingCardGrid';
import { CoachKingDeadline } from './CoachKingDeadline';
import { CoachKingInfo } from './CoachKingInfo';
import { CoachKingLeagueChips } from './CoachKingLeagueChips';
import { CoachKingMatches } from './CoachKingMatches';
import { CoachKingMoney } from './CoachKingCoin';
import { CoachKingLockedSheet, type CkLockedNotice } from './CoachKingLockedSheet';
import { CoachKingNav, ckNavBottom, type CkTab } from './CoachKingNav';
import { CoachKingPitch } from './CoachKingPitch';
import { getCoachKingTheme } from './theme';

const PLACEHOLDER = require('../../assets/images/plear 90Plus.jpg');
const CLUB_LIMIT = 3;
const EMPTY_HOME: CkHome = {
  user: { displayName: '—', avatar: null, level: 1, rank: null },
  wallet: { balanceMilli: 10000, remainingMilli: 10000, balanceLabel: '100M', remainingLabel: '100M' },
  gameweek: { id: '', status: 'OPEN', locked: false },
  squad: { confirmed: false, spentMilli: 0, points: 0, coach: null, slots: [] },
};

const LINE_OF: Record<string, CkLine> = {
  lw: 'FWD', st: 'FWD', st1: 'FWD', st2: 'FWD', rw: 'FWD',
  am: 'MID', lm: 'MID', cm1: 'MID', cm2: 'MID', cm3: 'MID', rm: 'MID', dm1: 'MID', dm2: 'MID',
  lb: 'DEF', cb1: 'DEF', cb2: 'DEF', cb3: 'DEF', rb: 'DEF',
  gk: 'GK',
};

type ErrorKey = 'budget' | 'clubLimit' | 'started' | 'slotLocked' | 'duplicate' | 'weekClosed' | 'generic';

function errorKey(reason: string | null): ErrorKey {
  if (reason === 'BUDGET') return 'budget';
  if (reason === 'CLUB_LIMIT') return 'clubLimit';
  if (reason === 'MATCH_STARTED') return 'started';
  if (reason === 'SLOT_LOCKED') return 'slotLocked';
  if (reason === 'DUPLICATE_PLAYER') return 'duplicate';
  if (reason === 'SQUAD_LOCKED') return 'weekClosed';
  return 'generic';
}

function withPick(home: CkHome, pick: CkPick, slotKey: string | null): CkHome {
  const price = pick.priceMilli;
  if (pick.kind === 'COACH') {
    const refund = home.squad.coach?.pricePaidMilli ?? 0;
    const delta = price - refund;
    return {
      ...home,
      wallet: { ...home.wallet, remainingMilli: home.wallet.remainingMilli - delta },
      squad: {
        ...home.squad,
        confirmed: true,
        spentMilli: home.squad.spentMilli + delta,
        coach: { ...(pick as CkCoach), locked: true, pricePaidMilli: price, points: 0 },
      },
    };
  }
  const current = home.squad.slots.find((slot) => slot.slotKey === slotKey);
  const delta = price - (current?.pricePaidMilli ?? 0);
  const others = home.squad.slots.filter((slot) => slot.slotKey !== slotKey);
  return {
    ...home,
    wallet: { ...home.wallet, remainingMilli: home.wallet.remainingMilli - delta },
    squad: {
      ...home.squad,
      confirmed: true,
      spentMilli: home.squad.spentMilli + delta,
      slots: [
        ...others,
        { slotKey: slotKey!, label: slotKey!, locked: true, pricePaidMilli: price, points: 0, player: pick as CkPlayer },
      ],
    },
  };
}

export default function CoachKingScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { getToken, isSignedIn } = useAuth();
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  const { t, language } = useTranslation();
  const copy = t.coachKingGame;
  const isAr = language === 'ar';
  const fontSemi = useAppFont(600);
  const fontMed = useAppFont(500);
  const fontBold = useAppFont(700);
  const { isDark } = useResolvedAppScheme();
  const theme = useMemo(() => getCoachKingTheme(isDark), [isDark]);

  const [tab, setTab] = useState<CkTab>('pitch');
  const [home, setHome] = useState<CkHome | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [picker, setPicker] = useState<CkPoolKind | null>(null);
  const [slotKey, setSlotKey] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [locked, setLocked] = useState<(CkLockedNotice & { player: CkPlayer | null }) | null>(null);
  const [period, setPeriod] = useState<CkBoardPeriod>('day');
  const [board, setBoard] = useState<CkBoardRow[]>([]);
  const [history, setHistory] = useState<CkHistoryRound[]>([]);
  const [fixtures, setFixtures] = useState<CkFixture[]>([]);
  const [matchLeague, setMatchLeague] = useState<CkLeagueKey | null>(null);
  const prefetched = useRef<string | null>(null);

  const tokenOf = useCallback(async () => {
    if (!isSignedIn) return null;
    return getTokenRef.current().catch(() => null);
  }, [isSignedIn]);

  const loadHome = useCallback(async () => {
    const token = await tokenOf();
    if (!token) {
      setLoading(false);
      return;
    }
    if (prefetched.current !== language) {
      prefetched.current = language;
      coachKingService.prefetchPools(token, language);
    }
    try {
      setHome(await coachKingService.getHome(token, language));
      setError(null);
    } catch (err) {
      const detail = err instanceof CkApiError ? `${err.code} ${err.reason ?? ''} ${err.message}` : String(err);
      console.warn('[CoachKing] home failed', detail);
      setError(copy.generic);
    } finally {
      setLoading(false);
    }
  }, [tokenOf, language, copy.generic]);

  useFocusEffect(useCallback(() => {
    void loadHome();
  }, [loadHome]));

  const loadSide = useCallback(async (next: CkTab, nextPeriod = period) => {
    const token = await tokenOf();
    if (!token) return;
    if (next === 'ranking') {
      const [rows, past] = await Promise.all([
        coachKingService.getLeaderboard(token, nextPeriod).catch(() => []),
        coachKingService.getHistory(token, language, 14).catch(() => []),
      ]);
      setBoard(rows);
      setHistory(past);
    }
    if (next === 'matches') {
      setFixtures(await coachKingService.getFixtures(token, language).catch(() => []));
    }
  }, [tokenOf, period, language]);

  const onTab = (next: CkTab) => {
    setTab(next);
    void loadSide(next);
  };

  const shown = home ?? (!loading ? EMPTY_HOME : null);
  const squadComplete = (shown?.squad.slots.length ?? 0) >= 11;
  const squadLeagues = useMemo(() => {
    const present = new Set<string>();
    for (const slot of shown?.squad.slots ?? []) {
      if (slot.player.leagueKey) present.add(slot.player.leagueKey);
    }
    return CK_LEAGUE_KEYS.filter((key) => present.has(key));
  }, [shown]);
  const activeMatchLeague = matchLeague && squadLeagues.includes(matchLeague) ? matchLeague : null;
  const visibleFixtures = useMemo(() => {
    if (!activeMatchLeague) return fixtures;
    return fixtures.filter((fixture) => fixture.leagueKey === activeMatchLeague);
  }, [fixtures, activeMatchLeague]);
  const closed = shown?.gameweek.locked === true;
  const lockedUntil = shown?.squad.lockedUntil ?? shown?.gameweek.endAt ?? null;

  const takenIds = useMemo(() => {
    const ids = new Set<string>();
    for (const slot of shown?.squad.slots ?? []) if (slot.slotKey !== slotKey) ids.add(slot.player.id);
    if (picker === 'COACH' && shown?.squad.coach) ids.add(shown.squad.coach.id);
    return ids;
  }, [shown, slotKey, picker]);

  const refundMilli = useMemo(() => {
    if (!shown) return 0;
    if (picker === 'COACH') return shown.squad.coach?.pricePaidMilli ?? 0;
    return shown.squad.slots.find((slot) => slot.slotKey === slotKey)?.pricePaidMilli ?? 0;
  }, [shown, picker, slotKey]);

  const onSlot = (key: string) => {
    if (!shown) return;
    const slot = shown.squad.slots.find((row) => row.slotKey === key);
    if (slot?.locked) {
      setLocked({
        name: slot.player.name,
        club: slot.player.club,
        photo: slot.player.photo,
        teamLogo: slot.player.teamLogo,
        pricePaidMilli: slot.pricePaidMilli,
        points: slot.points,
        lockedUntil,
        canViewProfile: slot.player.externalPlayerId != null,
        player: slot.player,
      });
      return;
    }
    if (closed) {
      setError(copy.errors.weekClosed);
      return;
    }
    setError(null);
    setSheetError(null);
    setSlotKey(key);
    setPicker(LINE_OF[key] ?? 'FWD');
  };

  const onCoach = () => {
    const coach = shown?.squad.coach;
    if (coach?.locked) {
      setLocked({
        name: coach.name,
        club: coach.club,
        photo: coach.photo,
        teamLogo: coach.teamLogo ?? null,
        pricePaidMilli: coach.pricePaidMilli,
        points: coach.points,
        lockedUntil,
        canViewProfile: false,
        player: null,
      });
      return;
    }
    if (closed) {
      setError(copy.errors.weekClosed);
      return;
    }
    setError(null);
    setSheetError(null);
    setSlotKey(null);
    setPicker('COACH');
  };

  const onConfirm = async (pick: CkPick) => {
    if (!home || confirming) return;
    if (pick.kind !== 'COACH') {
      if (takenIds.has(pick.id)) {
        setSheetError(copy.errors.duplicate);
        return;
      }
      const sameClub = home.squad.slots.filter((slot) => slot.slotKey !== slotKey && slot.player.teamId === pick.teamId).length;
      if (sameClub >= CLUB_LIMIT) {
        setSheetError(copy.errors.clubLimit);
        return;
      }
    }
    const token = await tokenOf();
    if (!token) return;
    const before = home;
    const key = slotKey;
    setConfirming(true);
    setHome(withPick(home, pick, key));
    setPicker(null);
    setSheetError(null);
    try {
      const next = pick.kind === 'COACH'
        ? await coachKingService.pickCoach(token, language, pick.id)
        : await coachKingService.pickSlot(token, language, key!, pick.id);
      setHome(next);
      setError(null);
    } catch (err) {
      setHome(before);
      setError(copy.errors[errorKey(err instanceof CkApiError ? err.reason : null)]);
    } finally {
      setConfirming(false);
    }
  };

  const onFormationChange = async (nextFormation: CkFormation) => {
    if (!home || confirming || home.squad.formation === nextFormation) return;
    const token = await tokenOf();
    if (!token) return;
    setConfirming(true);
    try {
      setHome(await coachKingService.setFormation(token, language, nextFormation));
      setError(null);
    } catch (err) {
      setError(copy.errors[errorKey(err instanceof CkApiError ? err.reason : null)]);
    } finally {
      setConfirming(false);
    }
  };

  const viewPlayer = (player: CkPlayer) => {
    if (player.externalPlayerId == null) return;
    setPicker(null);
    setLocked(null);
    pushPlayerCareer(router, {
      athleteId: player.externalPlayerId,
      name: player.name,
      photo: player.photo,
      teamName: player.club,
      teamLogo: player.teamLogo,
      teamId: player.teamId,
    });
  };

  const openOpponent = (row: CkBoardRow) => {
    router.push({
      pathname: '/coach-king/opponent/[userId]',
      params: { userId: row.userId, name: row.name, avatar: row.avatar ?? '', username: row.username },
    } as never);
  };

  const bottomPad = ckNavBottom(insets.bottom) + 92;
  const chromeTop = insets.top + 6;
  const contentTop = chromeTop + 48;
  const row = isAr ? 'row-reverse' : 'row';

  return (
    <View style={[styles.root, { backgroundColor: theme.screen }]} testID="coach-king-screen">
      <StatusBar barStyle={theme.statusBar === 'dark' ? 'dark-content' : 'light-content'} />

      <View style={[styles.floatingChrome, { paddingTop: chromeTop }]} pointerEvents="box-none">
        <Pressable
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel={t.common.back}
          hitSlop={8}
          testID="ck-back"
          style={({ pressed }) => [
            styles.backIsland,
            theme.isDark ? styles.backIslandDark : null,
            pressed && styles.backPressed,
          ]}
        >
          <Ionicons name="chevron-back" size={22} color={theme.isDark ? '#FFFFFF' : '#24104E'} />
        </Pressable>
      </View>

      {loading && !home ? <ActivityIndicator color={theme.refresh} style={{ marginTop: contentTop + 24 }} /> : null}
      {error && !home ? (
        <Text style={[styles.error, { fontFamily: fontMed, color: theme.danger, marginTop: contentTop }]}>
          {error}
        </Text>
      ) : null}

      {tab === 'pitch' && shown ? (
        <ScrollView
          contentContainerStyle={{ paddingBottom: bottomPad, paddingTop: contentTop }}
          showsVerticalScrollIndicator={false}
        >
          <LinearGradient
            colors={[...theme.profileGradient]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={[styles.profile, { flexDirection: row, borderColor: theme.profileBorder }]}
          >
            <View style={[styles.identity, { flexDirection: row }]}>
              <Image source={shown.user.avatar ? { uri: shown.user.avatar } : PLACEHOLDER} style={[styles.avatar, { borderColor: theme.secondary }]} cachePolicy="memory-disk" />
              <View style={{ flex: 1, alignItems: isAr ? 'flex-end' : 'flex-start' }}>
                <Text style={[styles.userName, { fontFamily: fontSemi, color: theme.ink }]} numberOfLines={1}>{shown.user.displayName}</Text>
                <View style={[styles.metaRow, { flexDirection: row }]}>
                  <Text style={[styles.meta, { fontFamily: fontMed, color: theme.muted }]}>{`${copy.level} ${shown.user.level}`}</Text>
                  <View style={[styles.metaDot, { backgroundColor: theme.metaDot }]} />
                  <Ionicons name="trophy" size={12} color={theme.accent} />
                  <Text style={[styles.meta, { fontFamily: fontMed, color: theme.muted }]}>{shown.user.rank ? `#${shown.user.rank}` : '—'}</Text>
                  <View style={[styles.metaDot, { backgroundColor: theme.metaDot }]} />
                  <Ionicons name="flash" size={12} color={theme.flash} />
                  <Text style={[styles.meta, { fontFamily: fontMed, color: theme.muted }]}>{shown.squad.points}</Text>
                </View>
              </View>
            </View>
            <View style={[styles.budget, { alignItems: isAr ? 'flex-start' : 'flex-end' }]}>
              <Text style={[styles.budgetHint, { fontFamily: fontMed, color: theme.subtle }]}>{copy.budgetLabel}</Text>
              <CoachKingMoney
                milli={shown.wallet.remainingMilli}
                lang={language}
                size="lg"
                color={shown.wallet.remainingMilli < 0 ? theme.danger : theme.budgetValue}
                testID="ck-remaining"
              />
              <View style={[styles.ofRow, { flexDirection: row }]}>
                <Text style={[styles.budgetHint, { fontFamily: fontMed, color: theme.subtle }]}>{copy.budgetOf.replace('{bank}', '')}</Text>
                <CoachKingMoney milli={shown.wallet.balanceMilli} lang={language} size="sm" color={theme.budgetOf} />
              </View>
            </View>
          </LinearGradient>

          <CoachKingDeadline
            startAt={shown.gameweek.startAt}
            endAt={shown.gameweek.endAt}
            locked={closed}
          />

          {error && home ? <Text style={[styles.error, { fontFamily: fontMed, color: theme.danger }]} testID="ck-error">{error}</Text> : null}

          <CoachKingPitch
            slots={shown.squad.slots}
            coach={shown.squad.coach}
            coachLabel={copy.coach}
            pickCoach={copy.pickCoach}
            pickFormation={copy.pickFormation}
            formation={shown.squad.formation ?? copy.formation}
            isAr={isAr}
            closed={closed}
            onSlot={onSlot}
            onCoach={onCoach}
            onFormationChange={(next) => void onFormationChange(next)}
          />
        </ScrollView>
      ) : null}

      {tab === 'ranking' ? (
        <ScrollView
          contentContainerStyle={{ paddingBottom: bottomPad, paddingHorizontal: 16, paddingTop: contentTop }}
          showsVerticalScrollIndicator={false}
        >
          <Text style={[styles.sectionTitle, { fontFamily: fontBold, color: theme.ink, textAlign: isAr ? 'right' : 'left' }]}>
            {copy.rankingTitle}
          </Text>
          <CoachKingBoard
            entries={board}
            isAr={isAr}
            youLabel={copy.you}
            xpLabel={copy.xp}
            periodTabs={(
              <View style={[styles.periodRow, { flexDirection: row, borderColor: theme.profileBorder, backgroundColor: theme.chipBg }]}>
                {([
                  ['day', copy.today],
                  ['week', copy.week],
                  ['all', copy.all],
                ] as const).map(([key, label]) => {
                  const active = period === key;
                  return (
                    <Pressable
                      key={key}
                      onPress={() => {
                        setPeriod(key);
                        void loadSide('ranking', key);
                      }}
                      style={[styles.periodPill, active && { backgroundColor: theme.secondary }]}
                    >
                      <Text style={[styles.periodTxt, { fontFamily: fontSemi, color: active ? '#FFFFFF' : theme.muted }]}>
                        {label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            )}
            empty={(
              <KingEmptyState title={copy.noRanking} actionLabel={copy.tabs.pitch} onAction={() => onTab('pitch')} />
            )}
            onOpen={openOpponent}
          />

          {history.length > 0 ? (
            <View style={{ marginTop: 22 }}>
              <Text style={[styles.sectionTitle, { fontFamily: fontBold, color: theme.ink, textAlign: isAr ? 'right' : 'left' }]}>
                {copy.pastDaysTitle}
              </Text>
              <View style={{ rowGap: 10 }}>
                {history.map((item) => (
                  <View
                    key={item.roundId}
                    style={[
                      styles.historyCard,
                      { flexDirection: row, backgroundColor: theme.matchCardBg, borderColor: theme.matchCardBorder },
                    ]}
                  >
                    <View style={{ flex: 1, alignItems: isAr ? 'flex-end' : 'flex-start', rowGap: 3 }}>
                      <Text style={[styles.historyDate, { fontFamily: fontBold, color: theme.ink }]}>
                        {item.isToday ? `${copy.today} (${item.dayKey})` : item.dayKey}
                      </Text>
                      <Text style={[styles.historyMeta, { fontFamily: fontMed, color: theme.muted }]}>
                        {`${item.formation} · ${copy.playersPts}: ${item.playerPoints + item.coachPoints} · ${copy.predictionsPts}: ${item.predictionPoints}`}
                      </Text>
                    </View>
                    <View style={[styles.historyPtsPill, { backgroundColor: theme.secondary }]}>
                      <Text style={[styles.historyPtsTxt, { fontFamily: fontBold }]}>{`${item.totalPoints} ${copy.xp}`}</Text>
                    </View>
                  </View>
                ))}
              </View>
            </View>
          ) : null}
        </ScrollView>
      ) : null}

      {tab === 'matches' ? (
        <View style={{ flex: 1, paddingTop: contentTop }}>
          {squadComplete && squadLeagues.length > 0 ? (
            <View style={{ paddingTop: 4, paddingBottom: 6 }}>
              <CoachKingLeagueChips
                options={['all', ...squadLeagues]}
                active={activeMatchLeague ?? 'all'}
                isAr={isAr}
                label={(key) => copy.leagues[key as keyof typeof copy.leagues]}
                onChange={(key) => setMatchLeague(key === 'all' ? null : (key as CkLeagueKey))}
              />
            </View>
          ) : null}
          <ScrollView
            contentContainerStyle={{
              paddingBottom: bottomPad,
              paddingHorizontal: 16,
              paddingTop: squadComplete && squadLeagues.length > 0 ? 8 : 12,
              flexGrow: 1,
            }}
            showsVerticalScrollIndicator={false}
          >
            {!squadComplete ? (
              <KingEmptyState
                title={copy.completeSquadForMatches}
                actionLabel={copy.tabs.pitch}
                onAction={() => onTab('pitch')}
                scale={0.72}
                style={{ alignSelf: 'center', marginTop: 20 }}
              />
            ) : visibleFixtures.length === 0 ? (
              <KingEmptyState
                title={copy.noMatches}
                actionLabel={copy.tabs.pitch}
                onAction={() => onTab('pitch')}
                scale={0.72}
                style={{ alignSelf: 'center', marginTop: 20 }}
              />
            ) : (
              <CoachKingMatches
                fixtures={visibleFixtures}
                isAr={isAr}
                language={language}
                vsLabel={copy.vs}
                onPredictionSaved={() => void loadHome()}
              />
            )}
          </ScrollView>
        </View>
      ) : null}

      {tab === 'info' ? <CoachKingInfo bottomPad={bottomPad} topPad={contentTop} /> : null}

      <CoachKingCardGrid
        kind={picker}
        slotKey={picker === 'COACH' ? null : slotKey}
        resolveToken={tokenOf}
        remainingMilli={shown?.wallet.remainingMilli ?? 0}
        refundMilli={refundMilli}
        takenIds={takenIds}
        confirming={confirming}
        error={sheetError}
        onClose={() => setPicker(null)}
        onConfirm={(pick) => void onConfirm(pick)}
        onClearError={() => setSheetError(null)}
        onViewProfile={viewPlayer}
      />
      <CoachKingNav active={tab} onChange={onTab} />
      <CoachKingLockedSheet
        notice={locked}
        onClose={() => setLocked(null)}
        onViewProfile={() => {
          if (locked?.player) viewPlayer(locked.player);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  floatingChrome: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 20,
    paddingHorizontal: 12,
  },
  backIsland: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(75,31,163,0.16)',
    shadowColor: '#2A1060',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.12,
    shadowRadius: 8,
    elevation: 3,
    flexShrink: 0,
  },
  backIslandDark: {
    backgroundColor: 'rgba(8,6,16,0.72)',
    borderColor: 'rgba(255,255,255,0.28)',
  },
  backPressed: {
    transform: [{ scale: 0.92 }],
    opacity: 0.9,
  },
  error: { textAlign: 'center', marginHorizontal: 20, marginTop: 8 },
  profile: {
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 12,
    marginHorizontal: 16,
    marginTop: 10,
    padding: 14,
    borderRadius: 18,
    borderWidth: 0.5,
  },
  identity: { alignItems: 'center', columnGap: 10, flex: 1 },
  avatar: { width: 54, height: 54, borderRadius: 27, borderWidth: 1 },
  userName: { fontSize: 16 },
  metaRow: { alignItems: 'center', columnGap: 5, marginTop: 4 },
  meta: { fontSize: 12 },
  metaDot: { width: 3, height: 3, borderRadius: 2 },
  tipAction: {
    fontSize: 13,
    lineHeight: 18,
    marginHorizontal: 16,
    marginTop: -2,
    marginBottom: 10,
  },
  budget: { rowGap: 4 },
  budgetHint: { fontSize: 10 },
  ofRow: { alignItems: 'center', columnGap: 4 },
  sectionTitle: {
    fontSize: 18,
    marginTop: 8,
    marginBottom: 14,
  },
  periodRow: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 4,
    marginBottom: 12,
    columnGap: 4,
  },
  periodPill: {
    flex: 1,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  periodTxt: {
    fontSize: 13,
  },
  historyCard: {
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 12,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  historyDate: {
    fontSize: 14,
  },
  historyMeta: {
    fontSize: 12,
  },
  historyPtsPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  historyPtsTxt: {
    color: '#FFFFFF',
    fontSize: 12,
  },
});
