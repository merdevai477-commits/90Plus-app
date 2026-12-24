import React, { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Circle } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';

import { formatCoins } from './auctionEngine';
import type { AuctionPlayer, AuctionSimulationResult } from './auctionTypes';
import {
  requestAuctionAiAnalysis,
  type AuctionAiAnalysis,
} from '../../services/playerAuction.service';
import { AuctionTopBar } from './AuctionTopBar';

const COIN_STAR_ICON = require('../../assets/images/auction/coin-star.svg');
const HOME_PURPLE = require('../../assets/images/auction/home-purple.svg');

interface AuctionAnalysisStepProps {
  simulation: AuctionSimulationResult;
  userSquad: AuctionPlayer[];
  opponentSquad: AuctionPlayer[];
  opponentName: string;
  userBudget: number;
  opponentBudget: number;
  topInset: number;
  bottomInset: number;
  isDark: boolean;
  isAr: boolean;
  boldFont: string;
  semiBoldFont: string;
  mediumFont: string;
  onBack: () => void;
  onViewFormation: () => void;
  onGoHome: () => void;
}

function StrengthRing({ percent, color }: { percent: number; color: string }) {
  const size = 66;
  const stroke = 6;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (Math.min(100, Math.max(0, percent)) / 100) * circumference;

  return (
    <View style={styles.ringWrap}>
      <Svg width={size} height={size}>
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke="#E9D5FF"
          strokeWidth={stroke}
          fill="none"
        />
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke={color}
          strokeWidth={stroke}
          strokeDasharray={`${circumference} ${circumference}`}
          strokeDashoffset={offset}
          strokeLinecap="round"
          fill="none"
          rotation="-90"
          origin={`${size / 2}, ${size / 2}`}
        />
      </Svg>
      <Text style={[styles.ringLabel, { color }]}>{`${percent}%`}</Text>
    </View>
  );
}

function MiniPitch({ dots }: { dots: Array<{ top: `${number}%`; left: `${number}%` }> }) {
  return (
    <LinearGradient colors={['#1F8A24', '#166E1B']} style={styles.miniPitch}>
      <View style={styles.miniPitchBorder} />
      <View style={styles.miniPitchMidline} />
      <View style={styles.miniPitchCircle} />
      {dots.map((d, i) => (
        <View key={i} style={[styles.miniDot, { top: d.top, left: d.left }]} />
      ))}
    </LinearGradient>
  );
}

const DOTS_433: Array<{ top: `${number}%`; left: `${number}%` }> = [
  { top: '16%', left: '22%' }, { top: '14%', left: '47%' }, { top: '16%', left: '72%' },
  { top: '42%', left: '24%' }, { top: '46%', left: '47%' }, { top: '42%', left: '70%' },
  { top: '68%', left: '16%' }, { top: '70%', left: '37%' }, { top: '70%', left: '57%' }, { top: '68%', left: '78%' },
  { top: '84%', left: '47%' },
];

const DOTS_422: Array<{ top: `${number}%`; left: `${number}%` }> = [
  { top: '18%', left: '34%' }, { top: '18%', left: '60%' },
  { top: '42%', left: '22%' }, { top: '46%', left: '47%' }, { top: '42%', left: '72%' },
  { top: '66%', left: '18%' }, { top: '69%', left: '38%' }, { top: '69%', left: '58%' }, { top: '66%', left: '78%' },
  { top: '84%', left: '47%' },
];

export function AuctionAnalysisStep({
  simulation,
  userSquad,
  opponentSquad,
  opponentName,
  userBudget,
  opponentBudget,
  topInset,
  bottomInset,
  isDark,
  isAr,
  boldFont,
  semiBoldFont,
  mediumFont,
  onBack,
  onViewFormation,
  onGoHome,
}: AuctionAnalysisStepProps) {
  const [progress, setProgress] = useState(10);
  const [ready, setReady] = useState(false);
  const [aiReport, setAiReport] = useState<AuctionAiAnalysis | null>(null);

  // Real AI analysis request running alongside the Figma loading progress (2803:8603)
  useEffect(() => {
    let active = true;
    const t1 = setTimeout(() => active && setProgress(42), 450);
    const t2 = setTimeout(() => active && setProgress(78), 1100);

    const minDelay = new Promise<void>((resolve) => setTimeout(resolve, 1850));
    const aiCall = requestAuctionAiAnalysis({
      userPlayers: userSquad,
      opponentPlayers: opponentSquad,
      userScore: simulation.userScore,
      opponentScore: simulation.opponentScore,
      userBudget,
      opponentBudget,
      opponentName,
      lang: isAr ? 'ar' : 'en',
    });

    Promise.all([minDelay, aiCall]).then(([, report]) => {
      if (!active) return;
      if (report) setAiReport(report);
      setProgress(100);
      setTimeout(() => {
        if (active) setReady(true);
      }, 280);
    });

    return () => {
      active = false;
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [
    isAr,
    opponentBudget,
    opponentName,
    opponentSquad,
    simulation.opponentScore,
    simulation.userScore,
    userBudget,
    userSquad,
  ]);

  const screenBg = isDark ? '#08060F' : '#F7F5FC';
  const cardBg = isDark ? '#140F24' : '#FFFFFF';
  const ink = isDark ? '#FFFFFF' : '#24104E';
  const muted = isDark ? 'rgba(255,255,255,0.65)' : '#6B7280';

  if (!ready) {
    const steps = [
      { label: isAr ? 'تحليل قوة الفريق' : 'Analyzing squad strength', done: progress >= 10 },
      { label: isAr ? 'فحص توازن التشكيلة...' : 'Checking formation balance...', done: progress >= 55 },
      { label: isAr ? 'حساب النتيجة النهائية...' : 'Computing final score...', done: progress >= 95 },
    ];

    return (
      <View style={[styles.root, { backgroundColor: screenBg }]}>
        <AuctionTopBar
          title="AI Analysis"
          topInset={topInset}
          isDark={isDark}
          boldFont={boldFont}
          onBack={onBack}
        />

        <View style={styles.loadingBody}>
          {/* 3D AI Chip Graphic (Figma 2803:8603) */}
          <View style={styles.chipStage}>
            <View style={styles.chipRingOuter} />
            <View style={styles.chipRingInner} />
            <LinearGradient
              colors={['#B06CFF', '#6A2BD9', '#3D138A']}
              style={styles.chipCore}
            >
              <Text style={[styles.chipAiText, { fontFamily: boldFont }]}>AI</Text>
            </LinearGradient>
          </View>

          <Text style={[styles.loadingTitle, { color: ink, fontFamily: boldFont }]}>
            {isAr ? 'جارٍ تحليل التشكيلات...' : 'Analyzing Lineups...'}
          </Text>
          <Text style={[styles.loadingDesc, { color: muted, fontFamily: mediumFont }]}>
            {isAr
              ? 'يقوم الذكاء الاصطناعي بمقارنة اللاعبين والتشكيلات ومدى توازن الفريقين والخطط التكتيكية.'
              : 'AI is comparing players, formations, tactical balance, and squad chemistry.'}
          </Text>

          <View style={styles.progressRow}>
            <Text style={[styles.progressPct, { color: ink, fontFamily: boldFont }]}>
              {`%${progress}`}
            </Text>
            <View style={styles.progressTrack}>
              <LinearGradient
                colors={['#9F5BFF', '#6A2BD9']}
                start={{ x: 0, y: 0.5 }}
                end={{ x: 1, y: 0.5 }}
                style={[styles.progressFill, { width: `${progress}%` }]}
              />
            </View>
          </View>

          <View style={styles.stepsList}>
            {steps.map((st, idx) => (
              <View key={idx} style={styles.stepRow}>
                <Text style={[styles.stepText, { color: ink, fontFamily: semiBoldFont }]}>
                  {st.label}
                </Text>
                <View
                  style={[
                    styles.stepCircle,
                    st.done ? styles.stepCircleDone : styles.stepCirclePending,
                  ]}
                >
                  {st.done ? <Ionicons name="checkmark" size={14} color="#FFFFFF" /> : null}
                </View>
              </View>
            ))}
          </View>
        </View>
      </View>
    );
  }

  const u = simulation.userBreakdown;
  const o = simulation.opponentBreakdown;

  return (
    <View style={[styles.root, { backgroundColor: screenBg }]}>
      <AuctionTopBar
        title="AI Analysis"
        budget={userBudget}
        topInset={topInset}
        isDark={isDark}
        boldFont={boldFont}
        onBack={onBack}
      />

      <ScrollView
        contentContainerStyle={[
          styles.reportContent,
          { paddingBottom: Math.max(bottomInset, 22) + 12 },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Teams Header Card */}
        <View style={[styles.card, styles.headerSplitCard, { backgroundColor: cardBg }]}>
          <Text style={[styles.splitTitle, { color: ink, fontFamily: boldFont }]}>
            {opponentName}
          </Text>
          <View style={styles.splitDivider} />
          <Text style={[styles.splitTitle, { color: ink, fontFamily: boldFont }]}>
            {isAr ? 'فريقك' : 'Your Squad'}
          </Text>
        </View>

        {/* Top Players Card */}
        <View style={[styles.card, { backgroundColor: cardBg }]}>
          <View style={styles.cardHeader}>
            <Text style={[styles.cardTitle, { color: ink, fontFamily: boldFont }]}>
              {isAr ? 'أهم اللاعبين' : 'Key Players'}
            </Text>
            <Ionicons name="star" size={18} color="#F5B301" />
          </View>

          <View style={styles.topPlayersGrid}>
            <View style={styles.topThreeRow}>
              {o.topPlayers.map((p, idx) => (
                <View key={`${p.id}-o-${idx}`} style={styles.miniPlayerCol}>
                  <View style={[styles.miniAvatarRing, { borderColor: '#EC4899' }]}>
                    {p.photo ? (
                      <Image source={{ uri: p.photo }} style={styles.miniAvatar} contentFit="cover" />
                    ) : null}
                    <View style={[styles.miniRatingPill, { backgroundColor: '#EC4899' }]}>
                      <Text style={styles.miniRatingText}>{(p.rating / 10).toFixed(1)}</Text>
                    </View>
                  </View>
                  <Text numberOfLines={1} style={[styles.miniPlayerName, { color: ink, fontFamily: semiBoldFont }]}>
                    {isAr ? p.nameAr : p.name}
                  </Text>
                </View>
              ))}
            </View>

            <View style={styles.topThreeRow}>
              {u.topPlayers.map((p, idx) => (
                <View key={`${p.id}-u-${idx}`} style={styles.miniPlayerCol}>
                  <View style={[styles.miniAvatarRing, { borderColor: '#6A2BD9' }]}>
                    {p.photo ? (
                      <Image source={{ uri: p.photo }} style={styles.miniAvatar} contentFit="cover" />
                    ) : null}
                    <View style={[styles.miniRatingPill, { backgroundColor: '#6A2BD9' }]}>
                      <Text style={styles.miniRatingText}>{(p.rating / 10).toFixed(1)}</Text>
                    </View>
                  </View>
                  <Text numberOfLines={1} style={[styles.miniPlayerName, { color: ink, fontFamily: semiBoldFont }]}>
                    {isAr ? p.nameAr : p.name}
                  </Text>
                </View>
              ))}
            </View>
          </View>
        </View>

        {/* Positions & Mini Pitches Card */}
        <View style={[styles.card, { backgroundColor: cardBg }]}>
          <View style={styles.cardHeader}>
            <Text style={[styles.cardTitle, { color: ink, fontFamily: boldFont }]}>
              {isAr ? 'مراكز اللاعبين' : 'Player Positions'}
            </Text>
            <Ionicons name="location" size={18} color="#6A2BD9" />
          </View>

          <View style={styles.pitchesRow}>
            <View style={styles.pitchCol}>
              <MiniPitch dots={DOTS_422} />
              <Text style={[styles.formationNum, { color: ink, fontFamily: boldFont }]}>
                {o.formation}
              </Text>
              <Text style={[styles.posLines, { color: muted, fontFamily: mediumFont }]}>
                {isAr
                  ? 'هجوم: ST - ST\nوسط: CM - CM - LM\nدفاع: RB - CB - CB - LB'
                  : 'FWD: ST - ST\nMID: CM - CM - LM\nDEF: RB - CB - CB - LB'}
              </Text>
              <View style={styles.tacticalBadge}>
                <Text style={[styles.tacticalBadgeText, { fontFamily: semiBoldFont }]}>
                  {aiReport?.opponentTacticalTag || (isAr ? o.tacticalTagAr : o.tacticalTagEn)}
                </Text>
              </View>
            </View>

            <View style={styles.pitchCol}>
              <MiniPitch dots={DOTS_433} />
              <Text style={[styles.formationNum, { color: ink, fontFamily: boldFont }]}>
                {u.formation}
              </Text>
              <Text style={[styles.posLines, { color: muted, fontFamily: mediumFont }]}>
                {isAr
                  ? 'هجوم: LW - ST - RW\nوسط: CM - CDM - CAM\nدفاع: LB - CB - RB - GK'
                  : 'FWD: LW - ST - RW\nMID: CM - CDM - CAM\nDEF: LB - CB - RB - GK'}
              </Text>
              <View style={styles.tacticalBadge}>
                <Text style={[styles.tacticalBadgeText, { fontFamily: semiBoldFont }]}>
                  {aiReport?.userTacticalTag || (isAr ? u.tacticalTagAr : u.tacticalTagEn)}
                </Text>
              </View>
            </View>
          </View>
        </View>

        {/* Squad Strength Card */}
        <View style={[styles.card, { backgroundColor: cardBg }]}>
          <View style={styles.cardHeader}>
            <Text style={[styles.cardTitle, { color: ink, fontFamily: boldFont }]}>
              {isAr ? 'قوة التشكيلة' : 'Squad Strength'}
            </Text>
            <Ionicons name="flash" size={18} color="#6A2BD9" />
          </View>

          <View style={styles.strengthRow}>
            <View style={styles.strengthSide}>
              <View style={styles.strengthTop}>
                <StrengthRing percent={o.overall} color="#A855F7" />
                <View>
                  <Text style={[styles.strengthBig, { color: ink, fontFamily: boldFont }]}>
                    {`${o.overall}/100`}
                  </Text>
                  <Text style={[styles.strengthTag, { color: muted, fontFamily: mediumFont }]}>
                    {isAr ? 'قوة جيدة' : 'Good'}
                  </Text>
                </View>
              </View>
              <Text style={[styles.strengthSub, { color: muted, fontFamily: mediumFont }]}>
                {isAr
                  ? `هجوم: ${o.attack} | وسط: ${o.midfield} | دفاع: ${o.defense}`
                  : `ATT: ${o.attack} | MID: ${o.midfield} | DEF: ${o.defense}`}
              </Text>
            </View>

            <View style={styles.strengthSide}>
              <View style={styles.strengthTop}>
                <View style={styles.strengthTextRight}>
                  <Text style={[styles.strengthBig, { color: ink, fontFamily: boldFont }]}>
                    {`${u.overall}/100`}
                  </Text>
                  <Text style={[styles.strengthTag, { color: muted, fontFamily: mediumFont }]}>
                    {isAr ? 'قوة ممتازة' : 'Excellent'}
                  </Text>
                </View>
                <StrengthRing percent={u.overall} color="#6A2BD9" />
              </View>
              <Text style={[styles.strengthSub, { color: muted, fontFamily: mediumFont }]}>
                {isAr
                  ? `هجوم: ${u.attack} | وسط: ${u.midfield} | دفاع: ${u.defense}`
                  : `ATT: ${u.attack} | MID: ${u.midfield} | DEF: ${u.defense}`}
              </Text>
            </View>
          </View>
        </View>

        {/* Remaining Budget Card */}
        <View style={[styles.card, { backgroundColor: cardBg }]}>
          <View style={styles.cardHeader}>
            <Text style={[styles.cardTitle, { color: ink, fontFamily: boldFont }]}>
              {isAr ? 'الميزانية المتبقية' : 'Remaining Budget'}
            </Text>
            <Ionicons name="flash" size={18} color="#6A2BD9" />
          </View>

          <View style={styles.budgetRow}>
            <View style={styles.budgetCol}>
              <View style={styles.budgetBoxLight}>
                <Text style={[styles.budgetValDark, { fontFamily: boldFont }]}>
                  {isAr ? `${formatCoins(opponentBudget)} عملة` : formatCoins(opponentBudget)}
                </Text>
                <Image source={COIN_STAR_ICON} style={styles.coinSmall} contentFit="contain" />
              </View>
              <Text style={[styles.budgetNote, { color: muted, fontFamily: mediumFont }]}>
                {isAr ? 'ميزانية محدودة' : 'Limited budget'}
              </Text>
            </View>

            <View style={styles.budgetCol}>
              <View style={styles.budgetBoxPrimary}>
                <Text style={[styles.budgetValWhite, { fontFamily: boldFont }]}>
                  {isAr ? `${formatCoins(userBudget)} عملة` : formatCoins(userBudget)}
                </Text>
                <Image source={COIN_STAR_ICON} style={styles.coinSmall} contentFit="contain" />
              </View>
              <Text style={[styles.budgetNote, { color: muted, fontFamily: mediumFont }]}>
                {isAr ? 'متبقي للشراء والتطوير' : 'Left for upgrades'}
              </Text>
            </View>
          </View>
        </View>

        {/* Real AI Tactical Breakdown Card */}
        {aiReport ? (
          <View style={[styles.card, { backgroundColor: cardBg }]}>
            <View style={styles.cardHeader}>
              <Text style={[styles.cardTitle, { color: ink, fontFamily: boldFont }]}>
                {isAr ? 'التحليل التكتيكي بالذكاء الاصطناعي' : 'AI Tactical Breakdown'}
              </Text>
              <Ionicons name="sparkles" size={18} color="#6A2BD9" />
            </View>

            <Text
              style={[
                styles.aiSummaryText,
                { color: ink, fontFamily: mediumFont, textAlign: isAr ? 'right' : 'left' },
              ]}
            >
              {aiReport.summary}
            </Text>

            <View style={styles.aiInsightBox}>
              <Text
                style={[
                  styles.aiInsightLabel,
                  { fontFamily: boldFont, textAlign: isAr ? 'right' : 'left' },
                ]}
              >
                {isAr ? 'نقطة القوة' : 'Key Strength'}
              </Text>
              <Text
                style={[
                  styles.aiInsightValue,
                  { color: muted, fontFamily: mediumFont, textAlign: isAr ? 'right' : 'left' },
                ]}
              >
                {aiReport.userStrength}
              </Text>
            </View>

            <View style={styles.aiInsightBox}>
              <Text
                style={[
                  styles.aiInsightLabel,
                  { fontFamily: boldFont, textAlign: isAr ? 'right' : 'left' },
                ]}
              >
                {isAr ? 'نقطة للتطوير' : 'Area to Improve'}
              </Text>
              <Text
                style={[
                  styles.aiInsightValue,
                  { color: muted, fontFamily: mediumFont, textAlign: isAr ? 'right' : 'left' },
                ]}
              >
                {aiReport.userWeakness}
              </Text>
            </View>

            <View style={styles.aiInsightBox}>
              <Text
                style={[
                  styles.aiInsightLabel,
                  { fontFamily: boldFont, textAlign: isAr ? 'right' : 'left' },
                ]}
              >
                {isAr ? 'نجم التشكيلة' : 'MVP Spotlight'}
              </Text>
              <Text
                style={[
                  styles.aiInsightValue,
                  { color: muted, fontFamily: mediumFont, textAlign: isAr ? 'right' : 'left' },
                ]}
              >
                {aiReport.mvpReason}
              </Text>
            </View>
          </View>
        ) : null}

        {/* Action Buttons */}
        <View style={styles.actionsWrap}>
          <TouchableOpacity
            activeOpacity={0.85}
            onPress={onViewFormation}
            accessibilityRole="button"
            style={styles.primaryBtn}
          >
            <Text style={[styles.primaryBtnText, { fontFamily: boldFont }]}>
              {isAr ? 'مشاهدة تشكيلتي' : 'View My Formation'}
            </Text>
            <Ionicons name="football-outline" size={22} color="#FFFFFF" />
          </TouchableOpacity>

          <TouchableOpacity
            activeOpacity={0.85}
            onPress={onGoHome}
            accessibilityRole="button"
            style={[
              styles.secondaryBtn,
              { backgroundColor: isDark ? '#140F24' : '#FFFFFF' },
            ]}
          >
            <Text style={[styles.secondaryBtnText, { fontFamily: boldFont }]}>
              {isAr ? 'الصفحة الرئيسية' : 'Home Page'}
            </Text>
            <Image source={HOME_PURPLE} style={styles.btnIcon} contentFit="contain" />
          </TouchableOpacity>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  loadingBody: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 26,
    gap: 16,
  },
  chipStage: {
    width: 190,
    height: 190,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  chipRingOuter: {
    position: 'absolute',
    width: 184,
    height: 184,
    borderRadius: 92,
    backgroundColor: 'rgba(106,43,217,0.08)',
  },
  chipRingInner: {
    position: 'absolute',
    width: 136,
    height: 136,
    borderRadius: 68,
    backgroundColor: 'rgba(106,43,217,0.16)',
  },
  chipCore: {
    width: 96,
    height: 96,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#6A2BD9',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.45,
    shadowRadius: 16,
    elevation: 10,
  },
  chipAiText: {
    color: '#FFFFFF',
    fontSize: 34,
    fontWeight: '700',
  },
  loadingTitle: {
    fontSize: 24,
    fontWeight: '700',
    textAlign: 'center',
  },
  loadingDesc: {
    fontSize: 14,
    lineHeight: 22,
    textAlign: 'center',
  },
  progressRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 12,
  },
  progressPct: {
    fontSize: 14,
    fontWeight: '700',
    width: 44,
  },
  progressTrack: {
    flex: 1,
    height: 14,
    borderRadius: 999,
    backgroundColor: '#E9D5FF',
    overflow: 'hidden',
    alignItems: 'flex-end',
  },
  progressFill: {
    height: '100%',
    borderRadius: 999,
  },
  stepsList: {
    width: '100%',
    marginTop: 14,
    gap: 14,
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 12,
  },
  stepText: {
    fontSize: 15,
    fontWeight: '600',
  },
  stepCircle: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepCircleDone: {
    backgroundColor: '#6A2BD9',
  },
  stepCirclePending: {
    borderWidth: 2,
    borderColor: '#C4B5FD',
  },
  reportContent: {
    paddingHorizontal: 16,
    paddingTop: 14,
    gap: 14,
  },
  card: {
    borderRadius: 18,
    padding: 16,
    gap: 14,
    shadowColor: '#D6C3F9',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
    elevation: 2,
  },
  headerSplitCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingVertical: 14,
  },
  splitTitle: {
    flex: 1,
    fontSize: 16,
    fontWeight: '700',
    textAlign: 'center',
  },
  splitDivider: {
    width: 1,
    height: 24,
    backgroundColor: '#E5E7EB',
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  topPlayersGrid: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 10,
  },
  topThreeRow: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'space-around',
    gap: 4,
  },
  miniPlayerCol: {
    alignItems: 'center',
    width: 56,
    gap: 6,
  },
  miniAvatarRing: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: 2,
    backgroundColor: '#F3EDFF',
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  miniAvatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
  },
  miniRatingPill: {
    position: 'absolute',
    bottom: -6,
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  miniRatingText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '700',
  },
  miniPlayerName: {
    fontSize: 11,
    textAlign: 'center',
  },
  pitchesRow: {
    flexDirection: 'row',
    gap: 12,
  },
  pitchCol: {
    flex: 1,
    alignItems: 'center',
    gap: 8,
  },
  miniPitch: {
    width: '100%',
    height: 82,
    borderRadius: 10,
    position: 'relative',
    overflow: 'hidden',
  },
  miniPitchBorder: {
    position: 'absolute',
    inset: 4,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.45)',
    borderRadius: 6,
  },
  miniPitchMidline: {
    position: 'absolute',
    left: 4,
    right: 4,
    top: '50%',
    height: 1,
    backgroundColor: 'rgba(255,255,255,0.45)',
  },
  miniPitchCircle: {
    position: 'absolute',
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.45)',
    top: '50%',
    left: '50%',
    marginTop: -10,
    marginLeft: -10,
  },
  miniDot: {
    position: 'absolute',
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: '#A855F7',
    borderWidth: 1,
    borderColor: '#FFFFFF',
  },
  formationNum: {
    fontSize: 16,
    fontWeight: '700',
  },
  posLines: {
    fontSize: 11,
    lineHeight: 17,
    textAlign: 'center',
  },
  tacticalBadge: {
    backgroundColor: '#F3EDFF',
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  tacticalBadgeText: {
    color: '#6A2BD9',
    fontSize: 11,
    fontWeight: '600',
  },
  strengthRow: {
    flexDirection: 'row',
    gap: 10,
  },
  strengthSide: {
    flex: 1,
    alignItems: 'center',
    gap: 8,
  },
  strengthTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  strengthTextRight: {
    alignItems: 'flex-end',
  },
  ringWrap: {
    width: 66,
    height: 66,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ringLabel: {
    position: 'absolute',
    fontSize: 14,
    fontWeight: '700',
  },
  strengthBig: {
    fontSize: 16,
    fontWeight: '700',
  },
  strengthTag: {
    fontSize: 11,
  },
  strengthSub: {
    fontSize: 10,
    textAlign: 'center',
  },
  budgetRow: {
    flexDirection: 'row',
    gap: 10,
  },
  budgetCol: {
    flex: 1,
    alignItems: 'center',
    gap: 6,
  },
  budgetBoxLight: {
    width: '100%',
    backgroundColor: '#EFE9FB',
    borderRadius: 14,
    paddingVertical: 11,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  budgetBoxPrimary: {
    width: '100%',
    backgroundColor: '#6A2BD9',
    borderRadius: 14,
    paddingVertical: 11,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  budgetValDark: {
    color: '#24104E',
    fontSize: 14,
    fontWeight: '700',
  },
  budgetValWhite: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  coinSmall: {
    width: 18,
    height: 18,
  },
  budgetNote: {
    fontSize: 11,
  },
  aiSummaryText: {
    fontSize: 13.5,
    lineHeight: 21,
  },
  aiInsightBox: {
    backgroundColor: 'rgba(106,43,217,0.06)',
    borderRadius: 12,
    padding: 12,
    gap: 4,
  },
  aiInsightLabel: {
    color: '#6A2BD9',
    fontSize: 13,
    fontWeight: '700',
  },
  aiInsightValue: {
    fontSize: 12.5,
    lineHeight: 19,
  },
  actionsWrap: {
    gap: 12,
    marginTop: 4,
  },
  primaryBtn: {
    width: '100%',
    backgroundColor: '#6A2BD9',
    borderRadius: 16,
    paddingVertical: 13,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
  },
  secondaryBtn: {
    width: '100%',
    borderWidth: 1.5,
    borderColor: '#6A2BD9',
    borderRadius: 16,
    paddingVertical: 13,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  secondaryBtnText: {
    color: '#6A2BD9',
    fontSize: 16,
    fontWeight: '700',
  },
  btnIcon: {
    width: 22,
    height: 22,
  },
  pressed: {
    opacity: 0.88,
  },
});
