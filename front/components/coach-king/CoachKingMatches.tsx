/**
 * King of Coaches fixtures — reuses the King of Predictions match card,
 * pick store, validation, kickoff lock, and submission flow directly inside
 * King of Coaches so squad matches can be predicted in one unified experience.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useAuth } from '@clerk/clerk-expo';

import type { CkFixture } from '../../services/coachKing.service';
import { PredictionApiError, PredictionsService } from '../../services/predictions.service';
import type { Match, TeamInfo } from '../Matches/matchCardUtils';
import { useResolvedAppScheme } from '../../hooks/useResolvedAppScheme';
import { useTranslation } from '../../src/i18n';
import { useAppFont } from '../../utils/fontSetup';
import { getTeamDisplayName } from '../../utils/i18nHelpers';
import { deviceUses12HourClock } from '../../utils/safeDate';
import { KING_ICON } from '../KingOfPredictions/assets';
import { KING_BUTTON_GRADIENT } from '../KingOfPredictions/KingBoardList';
import { kingCardButton, matchHasStarted } from '../KingOfPredictions/kingMatchButton';
import {
  isDefiniteRejection,
  kingPickKey,
  settleUncertainSave,
  useBindKingPicksUser,
  useKingPicksStore,
  type KingPick,
} from '../KingOfPredictions/kingPicksStore';
import { KingToast, type KingToastState } from '../KingOfPredictions/KingToast';
import { PlayMatchCard, type CardPhase, type CardPick } from '../KingOfPredictions/PlayMatchCard';
import { getKingPlayTheme, type KingPlayTheme } from '../KingOfPredictions/playTheme';

type Props = {
  fixtures: CkFixture[];
  isAr: boolean;
  language: string;
  vsLabel: string;
  statusLabel?: (status: string) => string;
  onPredictionSaved?: () => void;
};

const LIVE_CODES = new Set(['LIVE', '1H', '2H', 'HT', 'ET', 'BT', 'P', 'SUSP', 'INT']);
const FINISHED_CODES = new Set(['FT', 'AET', 'PEN']);
const POSTPONED_CODES = new Set(['PST', 'CANC', 'ABD', 'AWD', 'WO']);

function normalizeStatus(raw: string): Match['status'] {
  const code = raw.trim().toUpperCase();
  if (LIVE_CODES.has(code)) return 'live';
  if (FINISHED_CODES.has(code)) return 'finished';
  if (POSTPONED_CODES.has(code)) return 'PST';
  if (code === 'TBD') return 'TBD';
  return 'upcoming';
}

function isPostponed(match: Match): boolean {
  const short = String(match.statusShort ?? '').toUpperCase();
  return POSTPONED_CODES.has(short) || match.status === 'PST';
}

function hasStarted(match: Match, now = Date.now()): boolean {
  const kickoff = match.fixtureDate ? new Date(match.fixtureDate).getTime() : null;
  return matchHasStarted(match.status, Number.isFinite(kickoff) ? kickoff : null, now);
}

function formatKickoff(iso: string, language: string): string {
  const date = new Date(iso);
  const locale = language === 'ar' ? 'ar' : 'en';
  const day = date.toLocaleDateString(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
  const time = date.toLocaleTimeString(locale, {
    hour: 'numeric',
    minute: '2-digit',
    hour12: deviceUses12HourClock(),
  });
  return `${day} · ${time}`;
}

function toKingMatch(fixture: CkFixture, language: string): Match {
  return {
    id: String(fixture.fixtureId),
    homeTeam: { name: fixture.homeName, logo: fixture.homeLogo },
    awayTeam: { name: fixture.awayName, logo: fixture.awayLogo },
    score: {
      home: fixture.homeScore ?? 0,
      away: fixture.awayScore ?? 0,
    },
    status: normalizeStatus(fixture.status),
    statusShort: fixture.status,
    elapsed: fixture.elapsed ?? null,
    time: formatKickoff(fixture.kickoffAt, language),
    fixtureDate: fixture.kickoffAt,
    league: {
      id: 0,
      name: fixture.leagueName ?? '',
      logo: '',
    },
  };
}

export function CoachKingMatches({ fixtures, language, onPredictionSaved }: Props) {
  const { getToken, isSignedIn } = useAuth();
  useBindKingPicksUser();
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;

  const { t, language: appLanguage } = useTranslation();
  const copy = t.kingPredictions;
  const teamName = useCallback((team: TeamInfo) => getTeamDisplayName(team.name, appLanguage), [appLanguage]);

  const fontBold = useAppFont(700);
  const fontSemi = useAppFont(600);
  const fontMedium = useAppFont(500);
  const fontRegular = useAppFont(400);
  const { isDark } = useResolvedAppScheme();
  const theme = useMemo(() => getKingPlayTheme(isDark), [isDark]);

  const serverPicks = useKingPicksStore((state) => state.server);
  const localPicks = useKingPicksStore((state) => state.local);
  const resultsVersion = useKingPicksStore((state) => state.results);
  const saved = useMemo<Record<string, KingPick>>(
    () => ({ ...serverPicks, ...localPicks }),
    [serverPicks, localPicks],
  );

  const [sheetMatch, setSheetMatch] = useState<Match | null>(null);
  const [sheetPick, setSheetPick] = useState<CardPick | null>(null);
  const [toast, setToast] = useState<KingToastState | null>(null);

  const matches = useMemo(
    () => fixtures.map((fixture) => toKingMatch(fixture, language)),
    [fixtures, language],
  );

  const fixtureIdsKey = useMemo(
    () => fixtures.map((f) => f.fixtureId).join(','),
    [fixtures],
  );

  // Hydrate existing King of Predictions ('winner') picks for these squad matches.
  useEffect(() => {
    if (!fixtureIdsKey || !isSignedIn) return;
    let active = true;
    const ids = fixtureIdsKey.split(',').filter(Boolean);
    void (async () => {
      const token = await getTokenRef.current().catch(() => null);
      if (!active || !token) return;
      const picks = await PredictionsService.getPredictionsForMatches(getTokenRef.current, ids, 'winner').catch(() => null);
      if (active && picks) {
        useKingPicksStore.getState().hydrate(picks, ids, 'winner');
      }
    })();
    return () => {
      active = false;
    };
  }, [fixtureIdsKey, isSignedIn, resultsVersion]);

  const pickFor = useCallback(
    (matchId: string | number) => saved[kingPickKey('winner', matchId)],
    [saved],
  );

  const showError = useCallback((title: string) => setToast({ variant: 'error', title }), []);

  const explain = useCallback((err: unknown) => {
    const api = err instanceof PredictionApiError ? err : null;
    const reason = String(api?.details?.reason ?? '');
    if (api?.code === 'E006' || reason === 'DAILY_LIMIT_REACHED') {
      showError(copy.limit);
      return;
    }
    if (reason === 'MATCH_STARTED' || reason === 'ALREADY_RESOLVED') {
      showError(copy.started);
      return;
    }
    if (api?.code === 'E002') {
      showError(copy.signIn);
      return;
    }
    showError(copy.loadError);
  }, [copy, showError]);

  const openSheet = useCallback((match: Match) => {
    if (isPostponed(match) || hasStarted(match)) return;
    const prev = pickFor(match.id);
    setSheetPick(prev?.type ?? null);
    setSheetMatch(match);
  }, [pickFor]);

  const closeSheet = useCallback(() => setSheetMatch(null), []);

  const confirmSheet = useCallback(() => {
    const match = sheetMatch;
    if (!match || sheetPick == null) return;
    if (!isSignedIn) {
      showError(copy.signIn);
      return;
    }
    const predictionType: CardPick = sheetPick;
    const meta = {
      homeTeam: match.homeTeam.name,
      awayTeam: match.awayTeam.name,
      homeTeamLogo: match.homeTeam.logo,
      awayTeamLogo: match.awayTeam.logo,
      matchDate: match.fixtureDate || new Date().toISOString(),
      leagueName: match.league?.name || undefined,
    };

    const picks = useKingPicksStore.getState();
    const matchId = String(match.id);
    const hadPrev = !!pickFor(matchId);
    const seq = picks.begin(
      matchId,
      { type: predictionType, home: null, away: null, correct: null },
      meta,
      'winner',
    );

    setSheetMatch(null);
    const pickName =
      predictionType === 'home'
        ? teamName(match.homeTeam)
        : predictionType === 'away'
          ? teamName(match.awayTeam)
          : copy.draw;

    setToast({
      variant: 'success',
      title: hadPrev ? copy.updated : copy.saved,
      pick: pickName,
      caption: `${teamName(match.awayTeam)} ${copy.vs} ${teamName(match.homeTeam)}`,
    });

    void (async () => {
      try {
        await PredictionsService.submitPrediction(getTokenRef.current, {
          apiMatchId: match.id,
          predictionType,
          ...meta,
        });
        picks.confirm(matchId, seq, 'winner');
        onPredictionSaved?.();
      } catch (err) {
        if (isDefiniteRejection(err)) {
          picks.revert(matchId, seq, 'winner');
          explain(err);
          return;
        }
        const outcome = await settleUncertainSave(getTokenRef.current, matchId, seq, 'winner');
        if (outcome === 'confirmed') {
          onPredictionSaved?.();
        } else {
          explain(err);
        }
      }
    })();
  }, [copy, explain, isSignedIn, onPredictionSaved, pickFor, sheetMatch, sheetPick, showError, teamName]);

  const phaseOf = useCallback(
    (match: Match): CardPhase => {
      if (isPostponed(match)) return 'postponed';
      const prev = pickFor(match.id);
      const hasPick = !!prev?.type;
      const started = hasStarted(match);
      const live = match.status === 'live';
      const finished = match.status === 'finished';

      if (hasPick && prev) {
        if (prev.correct === true) return 'correct';
        if (prev.correct === false) return 'wrong';
        if (started || live || finished) return 'waiting';
        return 'predicted';
      }
      if (finished) return 'none';
      if (started || live) return 'missed';
      return 'open';
    },
    [pickFor],
  );

  const pickLabelOf = useCallback(
    (match: Match): string | null => {
      const prev = pickFor(match.id);
      if (!prev?.type) return null;
      if (prev.type === 'home') return copy.winOf.replace('{team}', teamName(match.homeTeam));
      if (prev.type === 'away') return copy.winOf.replace('{team}', teamName(match.awayTeam));
      return copy.draw;
    },
    [copy.draw, copy.winOf, pickFor, teamName],
  );

  const completedCount = useMemo(
    () => matches.reduce((count, match) => (pickFor(match.id)?.type ? count + 1 : count), 0),
    [matches, pickFor],
  );

  const cardCopy = useMemo(
    () => ({
      predictNow: copy.predictNow,
      predicted: copy.predicted,
      waitingEnd: copy.waitingEnd,
      predictionEnded: copy.predictionEnded,
      notPredicted: copy.notPredicted,
      postponed: copy.postponed,
      matchStarts: copy.matchStarts,
      matchStarted: copy.matchStarted,
      matchEnded: copy.matchEnded,
      yourPick: copy.yourPick,
      draw: copy.draw,
      winOf: copy.winOf,
      predictedWin: copy.predictedWin,
      predictedDraw: copy.predictedDraw,
      vs: copy.vs,
    }),
    [copy],
  );

  const fonts = useMemo(
    () => ({ bold: fontBold, semi: fontSemi, medium: fontMedium, regular: fontRegular }),
    [fontBold, fontSemi, fontMedium, fontRegular],
  );

  const sheetBg = theme.isDark ? (['#1A1330', '#120D22'] as const) : (['#FFFFFF', '#F7F4FF'] as const);

  return (
    <View style={styles.list}>
      <View style={styles.summaryRow}>
        <View style={[styles.progress, { backgroundColor: theme.progressBg }]}>
          <Text style={[styles.progressText, { color: theme.progressText, fontFamily: fontSemi }]}>
            {copy.progressDone
              .replace('{done}', String(completedCount))
              .replace('{total}', String(matches.length))}
          </Text>
        </View>
      </View>

      {matches.map((match, index) => {
        const phase = phaseOf(match);
        const prev = pickFor(match.id);
        const started = hasStarted(match) || isPostponed(match);
        const button = kingCardButton({
          dayPassed: false,
          started,
          live: match.status === 'live',
          verdict:
            prev?.correct === true
              ? 'correct'
              : prev?.correct === false
                ? 'wrong'
                : prev?.type
                  ? 'pending'
                  : null,
        });

        return (
          <View key={match.id} testID={`ck-match-${match.id}`}>
            <PlayMatchCard
              match={match}
              index={index}
              isGame
              theme={theme}
              phase={phase}
              pick={prev?.type ?? null}
              homeScore=""
              awayScore=""
              homeName={teamName(match.homeTeam)}
              awayName={teamName(match.awayTeam)}
              pickLabel={pickLabelOf(match)}
              fonts={fonts}
              copy={cardCopy}
              locked={button.locked || isPostponed(match)}
              onPress={() => openSheet(match)}
            />
          </View>
        );
      })}

      <Modal visible={sheetMatch != null} transparent animationType="fade" onRequestClose={closeSheet}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.backdrop}
        >
          <Pressable style={StyleSheet.absoluteFill} onPress={closeSheet} />
          <LinearGradient colors={[...sheetBg]} style={[styles.sheet, { borderColor: theme.modeTrackBorder }]}>
            <Pressable onPress={closeSheet} style={styles.close} hitSlop={8}>
              <Ionicons name="close" size={28} color={theme.ink} />
            </Pressable>
            <Text style={[styles.sheetTitle, { color: theme.ink, fontFamily: fontSemi }]}>{copy.sheetTitle}</Text>

            {sheetMatch ? (
              <>
                <Text style={[styles.pickHint, { color: theme.muted, fontFamily: fontMedium }]}>{copy.pickWinner}</Text>
                <View style={styles.pickRow}>
                  <PickTeam
                    name={teamName(sheetMatch.awayTeam)}
                    logo={sheetMatch.awayTeam.logo}
                    selected={sheetPick === 'away'}
                    theme={theme}
                    font={fontSemi}
                    onPress={() => setSheetPick('away')}
                  />
                  <View style={styles.pickMid}>
                    <Pressable onPress={() => setSheetPick('draw')} accessibilityLabel={copy.draw}>
                      <View
                        style={[
                          styles.drawCircle,
                          {
                            backgroundColor: sheetPick === 'draw' ? theme.primary : theme.surface,
                            borderColor: theme.primary,
                          },
                        ]}
                      >
                        <Image
                          source={KING_ICON.drawX}
                          style={styles.drawX}
                          contentFit="contain"
                          tintColor={sheetPick === 'draw' ? '#fff' : theme.primary}
                        />
                      </View>
                    </Pressable>
                    <Text
                      style={[
                        styles.drawLabel,
                        { color: sheetPick === 'draw' ? theme.ink : theme.muted, fontFamily: fontSemi },
                      ]}
                    >
                      {copy.draw}
                    </Text>
                    <Text style={[styles.sheetTime, { color: theme.muted, fontFamily: fontMedium }]} numberOfLines={1}>
                      {sheetMatch.time || ''}
                    </Text>
                  </View>
                  <PickTeam
                    name={teamName(sheetMatch.homeTeam)}
                    logo={sheetMatch.homeTeam.logo}
                    selected={sheetPick === 'home'}
                    theme={theme}
                    font={fontSemi}
                    onPress={() => setSheetPick('home')}
                  />
                </View>
              </>
            ) : null}

            <Pressable
              disabled={sheetPick == null}
              onPress={confirmSheet}
              style={[styles.sheetConfirm, sheetPick == null && styles.dimmed]}
            >
              <LinearGradient colors={KING_BUTTON_GRADIENT} style={styles.footerBtn}>
                <Text style={[styles.footerText, { fontFamily: fontSemi }]} maxFontSizeMultiplier={1.15}>
                  {copy.confirm}
                </Text>
              </LinearGradient>
            </Pressable>
            <Text style={[styles.hint, { color: theme.muted, fontFamily: fontRegular }]}>{copy.editHint}</Text>
          </LinearGradient>
        </KeyboardAvoidingView>
        {sheetMatch ? <KingToast toast={toast} onHide={() => setToast(null)} /> : null}
      </Modal>

      {sheetMatch ? null : <KingToast toast={toast} onHide={() => setToast(null)} />}
    </View>
  );
}

function PickTeam({
  name,
  logo,
  selected,
  theme,
  font,
  onPress,
}: {
  name: string;
  logo?: string;
  selected: boolean;
  theme: KingPlayTheme;
  font: string;
  onPress: () => void;
}) {
  return (
    <Pressable onPress={onPress} style={styles.pickTeam}>
      <View
        style={[
          styles.pickLogoRing,
          {
            backgroundColor: selected ? theme.choiceOnBg : theme.surface,
            borderColor: selected ? theme.primary : theme.choiceIdleBorder,
          },
        ]}
      >
        {logo ? (
          <Image source={{ uri: logo }} style={styles.pickLogo} contentFit="contain" cachePolicy="memory-disk" />
        ) : (
          <View style={styles.pickLogo} />
        )}
      </View>
      <Text
        style={[styles.pickTeamName, { color: selected ? theme.primary : theme.ink, fontFamily: font }]}
        numberOfLines={2}
      >
        {name}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  list: {
    gap: 12,
  },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-start',
    marginBottom: 2,
  },
  progress: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
  },
  progressText: {
    fontSize: 12,
  },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(10,6,22,0.58)',
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  sheet: {
    borderRadius: 24,
    borderWidth: 1,
    paddingHorizontal: 20,
    paddingTop: 18,
    paddingBottom: 22,
  },
  close: {
    alignSelf: 'flex-end',
    marginBottom: 4,
  },
  sheetTitle: {
    fontSize: 18,
    textAlign: 'center',
    marginBottom: 6,
  },
  pickHint: {
    fontSize: 13,
    textAlign: 'center',
    marginBottom: 18,
  },
  pickRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    columnGap: 8,
    marginBottom: 22,
  },
  pickTeam: {
    flex: 1,
    alignItems: 'center',
    rowGap: 8,
  },
  pickLogoRing: {
    width: 68,
    height: 68,
    borderRadius: 34,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pickLogo: {
    width: 44,
    height: 44,
  },
  pickTeamName: {
    fontSize: 12,
    lineHeight: 16,
    textAlign: 'center',
  },
  pickMid: {
    width: 86,
    alignItems: 'center',
    rowGap: 6,
    paddingTop: 6,
  },
  drawCircle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  drawX: {
    width: 22,
    height: 22,
  },
  drawLabel: {
    fontSize: 12,
    textAlign: 'center',
  },
  sheetTime: {
    fontSize: 10,
    textAlign: 'center',
  },
  sheetConfirm: {
    borderRadius: 14,
    overflow: 'hidden',
  },
  dimmed: {
    opacity: 0.45,
  },
  footerBtn: {
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  footerText: {
    color: '#FFFFFF',
    fontSize: 15,
  },
  hint: {
    fontSize: 11,
    textAlign: 'center',
    marginTop: 10,
  },
});
