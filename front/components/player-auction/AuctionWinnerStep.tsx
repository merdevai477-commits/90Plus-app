import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';

import type { AuctionSimulationResult, AuctionWonPlayer } from './auctionTypes';
import { computeAuctionDealAwards, formatCoins } from './auctionEngine';

const WINNER_BG = require('../../assets/images/auction/winner-stadium-bg.png');
const WINNER_TROPHY = require('../../assets/images/auction/winner-trophy.png');

interface AuctionWinnerStepProps {
  simulation: AuctionSimulationResult;
  userSquad?: AuctionWonPlayer[];
  opponentSquad?: AuctionWonPlayer[];
  opponentName: string;
  userAvatar?: string | null;
  topInset: number;
  bottomInset: number;
  isAr: boolean;
  boldFont: string;
  onViewAnalysis: () => void;
  onGoHome: () => void;
}

export function AuctionWinnerStep({
  simulation,
  userSquad = [],
  opponentSquad = [],
  opponentName,
  userAvatar,
  topInset,
  bottomInset,
  isAr,
  boldFont,
  onViewAnalysis,
  onGoHome,
}: AuctionWinnerStepProps) {
  const userWon = simulation.winner === 'user';
  const isDraw = simulation.winner === 'draw';
  const oppWon = simulation.winner === 'opponent';
  const pointsEarned = userWon ? 3 : isDraw ? 1 : 0;
  const { smartestDeal, mostExpensiveDeal } = computeAuctionDealAwards(userSquad, opponentSquad);

  return (
    <View style={styles.root}>
      <Image source={WINNER_BG} style={styles.bgImage} contentFit="cover" />

      <View
        style={[
          styles.content,
          {
            paddingTop: Math.max(topInset, 24) + 32,
            paddingBottom: Math.max(bottomInset, 24) + 12,
          },
        ]}
      >
        {/* 3D Golden Trophy (Figma 2803:8544) */}
        <View style={styles.trophyWrap}>
          <Image source={WINNER_TROPHY} style={styles.trophyImg} contentFit="contain" />
          <View
            style={{
              marginTop: 8,
              backgroundColor: 'rgba(255,255,255,0.16)',
              paddingHorizontal: 14,
              paddingVertical: 6,
              borderRadius: 999,
            }}
          >
            <Text style={{ color: '#FDE047', fontSize: 13, fontFamily: boldFont }}>
              {isAr
                ? isDraw
                  ? `تعادل • +${pointsEarned} نقطة`
                  : userWon
                    ? `فوز مستحق • +${pointsEarned} نقاط`
                    : 'خسارة • 0 نقطة'
                : isDraw
                  ? `Draw • +${pointsEarned} pt`
                  : userWon
                    ? `Victory • +${pointsEarned} pts`
                    : 'Defeat • 0 pts'}
            </Text>
          </View>
        </View>

        {/* Purple Result Card */}
        <LinearGradient
          colors={['#6A2BD9', '#4D1F9D']}
          style={styles.scoreCard}
        >
          <View style={styles.playerCol}>
            <View style={styles.oppAvatarCircle}>
              <Ionicons name="person" size={28} color="#4B1FA3" />
            </View>
            <Text numberOfLines={1} style={[styles.oppName, { fontFamily: boldFont }]}>
              {opponentName}
            </Text>
            {oppWon ? (
              <Text style={[styles.winnerTag, { fontFamily: boldFont }]}>WINNER</Text>
            ) : isDraw ? (
              <Text style={[styles.winnerTag, { fontFamily: boldFont }]}>DRAW</Text>
            ) : null}
          </View>

          <Text style={[styles.scoreBig, { fontFamily: boldFont }]}>
            {`${simulation.opponentScore} - ${simulation.userScore}`}
          </Text>

          <View style={styles.playerCol}>
            <View style={styles.userAvatarCircle}>
              {userAvatar ? (
                <Image source={{ uri: userAvatar }} style={styles.userAvatarImg} contentFit="cover" />
              ) : (
                <Ionicons name="person" size={28} color="#4B1FA3" />
              )}
            </View>
            <Text numberOfLines={1} style={[styles.userName, { fontFamily: boldFont }]}>
              {isAr ? 'أنت' : 'You'}
            </Text>
            {userWon ? (
              <Text style={[styles.winnerTag, { fontFamily: boldFont }]}>WINNER</Text>
            ) : isDraw ? (
              <Text style={[styles.winnerTag, { fontFamily: boldFont }]}>DRAW</Text>
            ) : null}
          </View>
        </LinearGradient>

        {/* Smartest Deal & Most Expensive Deal Badges */}
        {smartestDeal || mostExpensiveDeal ? (
          <View style={styles.dealsRow}>
            {smartestDeal ? (
              <View style={[styles.dealCard, styles.dealCardSmart]}>
                <Text style={[styles.dealTag, { color: '#6EE7B7', fontFamily: boldFont }]}>
                  {isAr ? '💎 أذكى صفقة' : '💎 Smartest Deal'}
                </Text>
                <Text numberOfLines={1} style={[styles.dealPlayer, { fontFamily: boldFont }]}>
                  {isAr ? smartestDeal.nameAr : smartestDeal.name}
                </Text>
                <Text style={[styles.dealMeta, { fontFamily: boldFont }]}>
                  {`${smartestDeal.rating} OVR • ${formatCoins(smartestDeal.paidPrice)}`}
                </Text>
              </View>
            ) : null}

            {mostExpensiveDeal ? (
              <View style={[styles.dealCard, styles.dealCardExpensive]}>
                <Text style={[styles.dealTag, { color: '#FDE047', fontFamily: boldFont }]}>
                  {isAr ? '💸 أغلى صفقة' : '💸 Top Transfer'}
                </Text>
                <Text numberOfLines={1} style={[styles.dealPlayer, { fontFamily: boldFont }]}>
                  {isAr ? mostExpensiveDeal.nameAr : mostExpensiveDeal.name}
                </Text>
                <Text style={[styles.dealMeta, { fontFamily: boldFont }]}>
                  {`${mostExpensiveDeal.rating} OVR • ${formatCoins(mostExpensiveDeal.paidPrice)}`}
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}

        {/* Bottom Buttons */}
        <View style={styles.actionsWrap}>
          <TouchableOpacity
            activeOpacity={0.85}
            onPress={onViewAnalysis}
            accessibilityRole="button"
            style={styles.primaryBtn}
          >
            <Text style={[styles.primaryBtnText, { fontFamily: boldFont }]}>
              {isAr ? 'عرض التحليل' : 'View Analysis'}
            </Text>
            <MaterialCommunityIcons name="robot-outline" size={22} color="#FFFFFF" />
          </TouchableOpacity>

          <TouchableOpacity
            activeOpacity={0.85}
            onPress={onGoHome}
            accessibilityRole="button"
            style={styles.secondaryBtn}
          >
            <Text style={[styles.secondaryBtnText, { fontFamily: boldFont }]}>
              {isAr ? 'الصفحة الرئيسية' : 'Home Page'}
            </Text>
            <Ionicons name="home" size={20} color="#6A2BD9" />
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#120829',
  },
  bgImage: {
    ...StyleSheet.absoluteFillObject,
  },
  content: {
    flex: 1,
    paddingHorizontal: 18,
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  trophyWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 12,
  },
  trophyImg: {
    width: 240,
    height: 248,
  },
  scoreCard: {
    width: '100%',
    borderRadius: 24,
    paddingVertical: 26,
    paddingHorizontal: 22,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    shadowColor: '#36068B',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.75,
    shadowRadius: 14,
    elevation: 10,
  },
  playerCol: {
    width: 90,
    alignItems: 'center',
    gap: 8,
  },
  oppAvatarCircle: {
    width: 59,
    height: 59,
    borderRadius: 30,
    backgroundColor: '#A180C6',
    alignItems: 'center',
    justifyContent: 'center',
  },
  oppIcon: {
    width: 26,
    height: 26,
  },
  userAvatarCircle: {
    width: 59,
    height: 59,
    borderRadius: 30,
    backgroundColor: '#E9D5FF',
    borderWidth: 2,
    borderColor: '#FFFFFF',
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  userAvatarImg: {
    width: 59,
    height: 59,
  },
  oppName: {
    color: '#D8C7EE',
    fontSize: 15,
    fontWeight: '700',
    textAlign: 'center',
  },
  userName: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
    textAlign: 'center',
  },
  winnerTag: {
    color: '#F5B301',
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  scoreBig: {
    color: '#FFFFFF',
    fontSize: 56,
    fontWeight: '700',
    textAlign: 'center',
  },
  actionsWrap: {
    width: '100%',
    gap: 14,
  },
  primaryBtn: {
    width: '100%',
    backgroundColor: '#6A2BD9',
    borderRadius: 16,
    paddingVertical: 13,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
  },
  secondaryBtn: {
    width: '100%',
    backgroundColor: '#FFFFFF',
    borderWidth: 1.5,
    borderColor: '#6A2BD9',
    borderRadius: 16,
    paddingVertical: 13,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  secondaryBtnText: {
    color: '#6A2BD9',
    fontSize: 16,
    fontWeight: '700',
  },
  btnIcon: {
    width: 24,
    height: 24,
  },
  pressed: {
    opacity: 0.88,
  },
  dealsRow: {
    width: '100%',
    flexDirection: 'row',
    gap: 10,
  },
  dealCard: {
    flex: 1,
    borderRadius: 16,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderWidth: 1,
    alignItems: 'center',
    gap: 3,
  },
  dealCardSmart: {
    backgroundColor: 'rgba(16, 185, 129, 0.16)',
    borderColor: 'rgba(110, 231, 183, 0.4)',
  },
  dealCardExpensive: {
    backgroundColor: 'rgba(245, 158, 11, 0.16)',
    borderColor: 'rgba(253, 224, 71, 0.4)',
  },
  dealTag: {
    fontSize: 11,
    fontWeight: '800',
  },
  dealPlayer: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '800',
    textAlign: 'center',
  },
  dealMeta: {
    color: 'rgba(255,255,255,0.78)',
    fontSize: 11,
    fontWeight: '700',
  },
});
