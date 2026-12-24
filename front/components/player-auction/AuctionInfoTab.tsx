import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';

const AI_ROBOT_IMG = require('../../assets/images/auction/matchmaking-ai.png');
const PEOPLE_IMG = require('../../assets/images/auction/matchmaking-people.png');
const TROPHY_IMG = require('../../assets/images/auction/winner-trophy.png');

interface AuctionInfoTabProps {
  topInset: number;
  bottomInset: number;
  isDark?: boolean;
  isAr: boolean;
  boldFont: string;
  semiBoldFont: string;
  mediumFont: string;
  onStartAuction?: () => void;
}

function MiniPitchArt({ large }: { large?: boolean }) {
  const dots: Array<{ top: `${number}%`; left: `${number}%` }> = [
    { top: '16%', left: '22%' }, { top: '16%', left: '47%' }, { top: '16%', left: '72%' },
    { top: '44%', left: '26%' }, { top: '46%', left: '47%' }, { top: '44%', left: '68%' },
    { top: '72%', left: '20%' }, { top: '74%', left: '47%' }, { top: '72%', left: '74%' },
  ];

  return (
    <View style={[styles.pitchArtWrap, large && styles.pitchArtWrapLarge]}>
      <LinearGradient
        colors={['#2EB82E', '#17821B']}
        style={[styles.pitchBoard, large && styles.pitchBoardLarge]}
      >
        <View style={styles.pitchInnerLine} />
        <View style={styles.pitchMidLine} />
        <View style={styles.pitchCenterCircle} />
        {dots.map((d, i) => (
          <View
            key={i}
            style={[
              styles.pitchPiece,
              large && styles.pitchPieceLarge,
              { top: d.top, left: d.left },
            ]}
          />
        ))}
      </LinearGradient>
      {large ? (
        <View style={styles.shieldCheckBadge}>
          <Ionicons name="shield-checkmark" size={38} color="#6A2BD9" />
        </View>
      ) : null}
    </View>
  );
}

export function AuctionInfoTab({
  topInset,
  bottomInset,
  isAr,
  boldFont,
  semiBoldFont,
  mediumFont,
}: AuctionInfoTabProps) {
  return (
    <View style={styles.root}>
      <ScrollView
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: Math.max(topInset, 14) + 12,
            paddingBottom: Math.max(bottomInset, 12) + 84,
          },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Card 1: العب مع أصدقاء حقيقيين */}
        <View style={styles.whiteCard}>
          <View style={styles.friendsArtRow}>
            <Image source={AI_ROBOT_IMG} style={styles.robotIllustration} contentFit="contain" />
            <Image source={PEOPLE_IMG} style={styles.peopleIllustration} contentFit="contain" />
          </View>
          <Text style={[styles.cardPurpleTitle, { fontFamily: boldFont }]}>
            {isAr ? 'العب مع أصدقاء حقيقيين' : 'Play with Real Friends'}
          </Text>
          <Text style={[styles.cardMutedSub, { fontFamily: mediumFont }]}>
            {isAr
              ? 'أدخل مزاد خاص بك مع أصدقائك أو نافس نموذج الـ AI'
              : 'Join a private auction with friends or compete against AI'}
          </Text>
        </View>

        {/* Card 2: كل يوم 10 مباريات */}
        <View style={styles.whiteCard}>
          <View style={styles.calendarArtWrap}>
            <LinearGradient colors={['#8B5CF6', '#6A2BD9']} style={styles.calendarTopBar}>
              <View style={styles.calendarRing} />
              <View style={styles.calendarRing} />
            </LinearGradient>
            <View style={styles.calendarBody}>
              <Text style={[styles.calendarNum, { fontFamily: boldFont }]}>10</Text>
            </View>
            <View style={styles.calendarBallBadge}>
              <Ionicons name="football" size={30} color="#24104E" />
            </View>
          </View>
          <Text style={[styles.cardPurpleTitle, { fontFamily: boldFont }]}>
            {isAr ? 'كل يوم 10 مباريات' : '10 Matches Every Day'}
          </Text>
          <Text style={[styles.cardMutedSub, { fontFamily: mediumFont }]}>
            {isAr
              ? 'مباريات مختلفة من أقوى البطولات يمكنك المزايدة على لاعبيها'
              : 'Top matches from the biggest leagues ready for player bidding'}
          </Text>
        </View>

        {/* Section Heading: كيف يعمل المزاد؟ */}
        <Text style={[styles.sectionHeading, { fontFamily: boldFont }]}>
          {isAr ? 'كيف يعمل المزاد؟' : 'How Does the Auction Work?'}
        </Text>

        {/* 2x2 Steps Grid */}
        <View style={styles.gridRow}>
          {/* Step 2 (Left in RTL visual) */}
          <View style={styles.gridCard}>
            <View style={styles.stepArtBox}>
              <MaterialCommunityIcons name="gavel" size={44} color="#6A2BD9" />
            </View>
            <View style={styles.stepTitleRow}>
              <Text style={[styles.stepPurpleTitle, { fontFamily: boldFont }]}>
                {isAr ? 'زايد على اللاعب' : 'Bid on Player'}
              </Text>
              <View style={styles.numBadge}>
                <Text style={[styles.numBadgeText, { fontFamily: boldFont }]}>2</Text>
              </View>
            </View>
            <Text style={[styles.gridCardSub, { fontFamily: mediumFont }]}>
              {isAr
                ? 'قم بالمزايدة على اللاعب الذي تريده قبل انتهاء الوقت'
                : 'Place your bid on the player you want before time runs out'}
            </Text>
          </View>

          {/* Step 1 (Right in RTL visual) */}
          <View style={styles.gridCard}>
            <View style={styles.stepArtBox}>
              <MaterialCommunityIcons name="door-open" size={44} color="#6A2BD9" />
            </View>
            <View style={styles.stepTitleRow}>
              <Text style={[styles.stepPurpleTitle, { fontFamily: boldFont }]}>
                {isAr ? 'أدخل المزاد' : 'Enter Auction'}
              </Text>
              <View style={styles.numBadge}>
                <Text style={[styles.numBadgeText, { fontFamily: boldFont }]}>1</Text>
              </View>
            </View>
            <Text style={[styles.gridCardSub, { fontFamily: mediumFont }]}>
              {isAr
                ? 'اختر المباراة التي تريدها وتأكد من دخولك'
                : 'Pick the match you want and confirm your entry'}
            </Text>
          </View>
        </View>

        <View style={styles.gridRow}>
          {/* Step 4 (Left) */}
          <View style={styles.gridCard}>
            <View style={styles.stepArtBox}>
              <MiniPitchArt />
            </View>
            <View style={styles.stepTitleRow}>
              <Text style={[styles.stepPurpleTitle, { fontFamily: boldFont }]}>
                {isAr ? 'كون تشكيلتك' : 'Build Lineup'}
              </Text>
              <View style={styles.numBadge}>
                <Text style={[styles.numBadgeText, { fontFamily: boldFont }]}>4</Text>
              </View>
            </View>
            <Text style={[styles.gridCardSub, { fontFamily: mediumFont }]}>
              {isAr
                ? 'اجمع اللاعبين لتكوين تشكيلة متوازنة وقوية'
                : 'Combine players to build a balanced, powerful XI'}
            </Text>
          </View>

          {/* Step 3 (Right) */}
          <View style={styles.gridCard}>
            <View style={styles.stepArtBox}>
              <LinearGradient colors={['#8B5CF6', '#5B21B6']} style={styles.mysteryCard}>
                <Ionicons name="person" size={24} color="#E9D5FF" />
                <Text style={[styles.mysteryQ, { fontFamily: boldFont }]}>?</Text>
              </LinearGradient>
            </View>
            <View style={styles.stepTitleRow}>
              <Text style={[styles.stepPurpleTitle, { fontFamily: boldFont }]}>
                {isAr ? 'احصل على لاعب' : 'Win a Player'}
              </Text>
              <View style={styles.numBadge}>
                <Text style={[styles.numBadgeText, { fontFamily: boldFont }]}>3</Text>
              </View>
            </View>
            <Text style={[styles.gridCardSub, { fontFamily: mediumFont }]}>
              {isAr
                ? 'أعلى مزايدة تفوز باللاعب وتضيفه لتشكيلتك'
                : 'Highest bid wins the player and adds them to your squad'}
            </Text>
          </View>
        </View>

        {/* Step 5 Full Width Card */}
        <View style={styles.whiteCard}>
          <Image source={AI_ROBOT_IMG} style={styles.step5Robot} contentFit="contain" />
          <View style={styles.stepTitleRow}>
            <Text style={[styles.cardPurpleTitle, { fontFamily: boldFont }]}>
              {isAr ? 'تحليل المباراة' : 'Match Analysis'}
            </Text>
            <View style={styles.numBadge}>
              <Text style={[styles.numBadgeText, { fontFamily: boldFont }]}>5</Text>
            </View>
          </View>
          <Text style={[styles.cardMutedSub, { fontFamily: mediumFont }]}>
            {isAr
              ? 'بعد محاكاة المباراة بينك وبين الخصم، يقوم نموذج الذكاء الاصطناعي بتحليل المباراة وتحديد الفائز'
              : 'After simulating the match, AI analyzes both squads and crowns the winner'}
          </Text>
        </View>

        {/* Tips Card: كيف تبني تشكيلة قوية؟ */}
        <View style={styles.whiteCard}>
          <MiniPitchArt large />
          <Text style={[styles.cardPurpleTitle, { fontFamily: boldFont }]}>
            {isAr ? 'كيف تبني تشكيلة قوية؟' : 'How to Build a Strong Squad?'}
          </Text>

          <View style={styles.tipsGrid}>
            <View style={styles.tipBox}>
              <Text style={[styles.tipText, { fontFamily: semiBoldFont }]}>
                {isAr
                  ? 'اختر لاعبين أصحاب أداء قوي ونقاط عالية'
                  : 'Pick high-performing players with strong ratings'}
              </Text>
            </View>
            <View style={styles.tipBox}>
              <Text style={[styles.tipText, { fontFamily: semiBoldFont }]}>
                {isAr
                  ? 'احرص على التوازن بين المراكز ( هجوم - وسط - دفاع )'
                  : 'Balance your lines (Attack - Midfield - Defense)'}
              </Text>
            </View>
            <View style={styles.tipBox}>
              <Text style={[styles.tipText, { fontFamily: semiBoldFont }]}>
                {isAr
                  ? 'استخدم إنفاقك بذكاء لبناء فريق قوي بأقل تكلفة'
                  : 'Spend smartly to maximize squad value'}
              </Text>
            </View>
            <View style={styles.tipBox}>
              <Text style={[styles.tipText, { fontFamily: semiBoldFont }]}>
                {isAr
                  ? 'احصل على اللاعبين الأساطير لزيادة نقاطك'
                  : 'Win star players to boost your total points'}
              </Text>
            </View>
          </View>
        </View>

        {/* Final Trophy Card: مستوى المحاكاة يضيف نقاط إضافية */}
        <View style={styles.whiteCard}>
          <Image source={TROPHY_IMG} style={styles.trophyIllustration} contentFit="contain" />
          <Text style={[styles.cardPurpleTitle, { fontFamily: boldFont }]}>
            {isAr ? 'مستوى المحاكاة يضيف نقاط إضافية' : 'Simulation Bonus Points'}
          </Text>
          <Text style={[styles.cardMutedSub, { fontFamily: mediumFont }]}>
            {isAr
              ? 'كلما كان فريقك أقوى وتشكيلتك متوازنة، زاد أداؤك في المباراة وحصلت على نقاط أكبر'
              : 'The stronger and more balanced your squad, the higher your match bonus points'}
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#F7F5FC',
  },
  content: {
    paddingHorizontal: 18,
    gap: 14,
  },
  whiteCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    paddingVertical: 20,
    paddingHorizontal: 18,
    alignItems: 'center',
    gap: 10,
    shadowColor: '#D6C3F9',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.3,
    shadowRadius: 6,
    elevation: 2,
  },
  friendsArtRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'center',
    height: 112,
  },
  robotIllustration: {
    width: 108,
    height: 108,
    marginRight: -16,
    zIndex: 2,
  },
  peopleIllustration: {
    width: 104,
    height: 92,
  },
  calendarArtWrap: {
    width: 106,
    height: 96,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  calendarTopBar: {
    width: 82,
    height: 22,
    borderTopLeftRadius: 12,
    borderTopRightRadius: 12,
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'center',
  },
  calendarRing: {
    width: 8,
    height: 14,
    borderRadius: 4,
    backgroundColor: '#E9D5FF',
    marginTop: -10,
  },
  calendarBody: {
    width: 82,
    height: 60,
    backgroundColor: '#F3EDFF',
    borderBottomLeftRadius: 14,
    borderBottomRightRadius: 14,
    borderWidth: 2,
    borderColor: '#6A2BD9',
    borderTopWidth: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  calendarNum: {
    fontSize: 30,
    fontWeight: '700',
    color: '#4B1FA3',
  },
  calendarBallBadge: {
    position: 'absolute',
    right: 2,
    bottom: 2,
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 4,
    elevation: 3,
  },
  cardPurpleTitle: {
    color: '#6A2BD9',
    fontSize: 18,
    fontWeight: '700',
    textAlign: 'center',
  },
  cardMutedSub: {
    color: '#6B7280',
    fontSize: 13,
    lineHeight: 20,
    textAlign: 'center',
  },
  sectionHeading: {
    color: '#24104E',
    fontSize: 20,
    fontWeight: '700',
    textAlign: 'center',
    marginVertical: 4,
  },
  gridRow: {
    flexDirection: 'row',
    gap: 12,
  },
  gridCard: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    paddingVertical: 16,
    paddingHorizontal: 12,
    alignItems: 'center',
    gap: 8,
    shadowColor: '#D6C3F9',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.28,
    shadowRadius: 5,
    elevation: 2,
  },
  stepArtBox: {
    height: 60,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  stepPurpleTitle: {
    color: '#6A2BD9',
    fontSize: 14,
    fontWeight: '700',
    textAlign: 'center',
  },
  numBadge: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: '#6A2BD9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  numBadgeText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  gridCardSub: {
    color: '#6B7280',
    fontSize: 11.5,
    lineHeight: 17,
    textAlign: 'center',
  },
  mysteryCard: {
    width: 48,
    height: 56,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: '#C4B5FD',
    alignItems: 'center',
    justifyContent: 'center',
  },
  mysteryQ: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
    marginTop: -4,
  },
  step5Robot: {
    width: 72,
    height: 72,
  },
  pitchArtWrap: {
    width: 108,
    height: 54,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  pitchArtWrapLarge: {
    width: 230,
    height: 118,
    marginBottom: 4,
  },
  pitchBoard: {
    width: '100%',
    height: '100%',
    borderRadius: 10,
    borderWidth: 2,
    borderColor: '#14532D',
    position: 'relative',
    overflow: 'hidden',
  },
  pitchBoardLarge: {
    borderRadius: 16,
    borderWidth: 3,
  },
  pitchInnerLine: {
    position: 'absolute',
    inset: 4,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.55)',
    borderRadius: 6,
  },
  pitchMidLine: {
    position: 'absolute',
    left: 4,
    right: 4,
    top: '50%',
    height: 1,
    backgroundColor: 'rgba(255,255,255,0.55)',
  },
  pitchCenterCircle: {
    position: 'absolute',
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.55)',
    top: '50%',
    left: '50%',
    marginTop: -9,
    marginLeft: -9,
  },
  pitchPiece: {
    position: 'absolute',
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: '#7C3AED',
    borderWidth: 1,
    borderColor: '#FFFFFF',
  },
  pitchPieceLarge: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
  },
  shieldCheckBadge: {
    position: 'absolute',
    right: -10,
    bottom: -8,
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#6A2BD9',
    shadowOpacity: 0.25,
    shadowRadius: 6,
    elevation: 4,
  },
  tipsGrid: {
    width: '100%',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 4,
  },
  tipBox: {
    width: '48%',
    backgroundColor: '#F6F2FD',
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tipText: {
    color: '#4B1FA3',
    fontSize: 12,
    lineHeight: 18,
    textAlign: 'center',
  },
  trophyIllustration: {
    width: 124,
    height: 124,
  },
});
