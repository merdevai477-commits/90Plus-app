import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { useAuth, useUser } from '@clerk/clerk-expo';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ApiFootballService, type SearchCompetitor365 } from '../../services/apiFootball';
import { MessagesApi, type DmConversationDTO } from '../../services/messagesApi';
import {
  createAuctionRoomApi,
  getAuctionRoomApi,
  joinAuctionRoomApi,
  readyAuctionRoomApi,
  startAuctionRoomApi,
  type AuctionRoomDTO,
  type AuctionRoomTeam,
} from '../../services/playerAuction.service';
import { toastManager } from '../../services/toastManager';
import { useLanguageStore } from '../../src/i18n/store';
import { useAppFont, useScreenFont } from '../../utils/fontSetup';

import { AuctionTopBar } from './AuctionTopBar';

const PITCH_BG = require('../../assets/images/auction/pitch-stadium-bg.png');
const COIN_STAR_ICON = require('../../assets/images/auction/coin-star.svg');

const BUDGET_STEPS: Array<100 | 200 | 300> = [100, 200, 300];
const DURATION_STEPS: Array<1 | 2 | 3> = [1, 2, 3];

const DEFAULT_HOME: AuctionRoomTeam = {
  id: 132,
  name: 'برشلونة',
  logo: 'https://imagecache.365scores.com/image/upload/f_png,w_82,h_82,c_limit,q_auto:eco,dpr_2,d_Competitors:default1.png/v1/Competitors/132',
};

const DEFAULT_AWAY: AuctionRoomTeam = {
  id: 131,
  name: 'ريال مدريد',
  logo: 'https://imagecache.365scores.com/image/upload/f_png,w_82,h_82,c_limit,q_auto:eco,dpr_2,d_Competitors:default1.png/v1/Competitors/131',
};

interface CreateAuctionRoomScreenProps {
  joinCode?: string;
}

export function CreateAuctionRoomScreen({ joinCode }: CreateAuctionRoomScreenProps) {
  useScreenFont();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { getToken } = useAuth();
  const { user } = useUser();
  const language = useLanguageStore((s) => s.language);
  const isAr = language === 'ar';

  const boldFont = useAppFont(700);
  const semiBoldFont = useAppFont(600);
  const mediumFont = useAppFont(500);

  const myUserId = user?.id || 'local-user';
  const myName = user?.fullName || user?.username || (isAr ? 'أنت' : 'You');
  const myAvatar = user?.imageUrl ?? null;

  // Step 1: Room creation form state
  const [homeTeam, setHomeTeam] = useState<AuctionRoomTeam>(DEFAULT_HOME);
  const [awayTeam, setAwayTeam] = useState<AuctionRoomTeam>(DEFAULT_AWAY);
  const [budgetIdx, setBudgetIdx] = useState(2); // 300M default
  const [durationIdx, setDurationIdx] = useState(1); // 2 min default
  const [creating, setCreating] = useState(false);
  const [joinInput, setJoinInput] = useState('');

  // Fast team search modal state (uses ApiFootballService.searchFootball365)
  const [pickingSlot, setPickingSlot] = useState<'home' | 'away' | null>(null);
  const [searchText, setSearchText] = useState('');
  const [searchResults, setSearchResults] = useState<SearchCompetitor365[]>([]);
  const [searching, setSearching] = useState(false);

  // Step 2: Active room lobby state
  const [room, setRoom] = useState<AuctionRoomDTO | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  // Share invite modal state (4-way share: link, DM, Community, Group)
  const [shareOpen, setShareOpen] = useState(false);
  const [chatPickerMode, setChatPickerMode] = useState<'DIRECT' | 'GROUP' | null>(null);
  const [conversations, setConversations] = useState<DmConversationDTO[]>([]);
  const [loadingChats, setLoadingChats] = useState(false);
  const [sendingChatId, setSendingChatId] = useState<string | null>(null);

  const goBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)/player-auction' as never);
  }, [router]);

  const launchPlayFromRoom = useCallback(
    (activeRoom: AuctionRoomDTO) => {
      router.replace({
        pathname: '/player-auction/play',
        params: {
          matchId: `room-${activeRoom.code}`,
          homeTeamId: String(activeRoom.homeTeam.id || 0),
          awayTeamId: String(activeRoom.awayTeam.id || 0),
          homeName: activeRoom.homeTeam.name,
          awayName: activeRoom.awayTeam.name,
          homeLogo: activeRoom.homeTeam.logo ?? '',
          awayLogo: activeRoom.awayTeam.logo ?? '',
          budgetMillions: String(activeRoom.budgetMillions),
          durationMinutes: String(activeRoom.durationMinutes),
          roomCode: activeRoom.code,
          opponentName:
            activeRoom.host.userId === myUserId
              ? activeRoom.guest?.name || 'AI Bot'
              : activeRoom.host.name,
          mode: 'real',
          skipMatchmaking: '1',
        },
      } as never);
    },
    [myUserId, router],
  );

  // Auto-join when opened via invite code / deep link
  useEffect(() => {
    if (!joinCode) return;
    let active = true;
    joinAuctionRoomApi(joinCode, { userId: myUserId, name: myName, avatar: myAvatar }).then(
      (joined) => {
        if (!active) return;
        if (joined) {
          setRoom(joined);
        } else {
          toastManager.showError(
            isAr ? 'الغرفة غير موجودة' : 'Room Not Found',
            isAr ? 'تأكد من رمز الغرفة وحاول مرة أخرى' : 'Check the room code and try again',
          );
        }
      },
    );
    return () => {
      active = false;
    };
  }, [joinCode, isAr, myAvatar, myName, myUserId]);

  // Poll room state every 2.5s while in lobby waiting for opponent / ready / start
  useEffect(() => {
    if (!room) return;
    if (room.status === 'started') {
      launchPlayFromRoom(room);
      return;
    }

    const timer = setInterval(() => {
      getAuctionRoomApi(room.code).then((latest) => {
        if (!latest) return;
        setRoom(latest);
        if (latest.status === 'started') {
          launchPlayFromRoom(latest);
        }
      });
    }, 2500);

    return () => clearInterval(timer);
  }, [room, launchPlayFromRoom]);

  // Fast debounced team search via ApiFootballService.searchFootball365
  useEffect(() => {
    if (!pickingSlot) return;
    const q = searchText.trim();
    if (q.length < 2) {
      setSearchResults([]);
      setSearching(false);
      return;
    }

    let cancelled = false;
    setSearching(true);
    const id = setTimeout(() => {
      ApiFootballService.searchFootball365(q)
        .then((res) => {
          if (cancelled) return;
          const teams = [...(res?.clubs ?? []), ...(res?.nationalTeams ?? [])];
          setSearchResults(teams);
        })
        .catch(() => {
          if (!cancelled) setSearchResults([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 220);

    return () => {
      cancelled = true;
      clearTimeout(id);
    };
  }, [pickingSlot, searchText]);

  const handleSelectTeam = (team: SearchCompetitor365) => {
    const mapped: AuctionRoomTeam = {
      id: team.competitorId,
      name: team.name,
      logo: team.logo || null,
    };
    if (pickingSlot === 'home') setHomeTeam(mapped);
    else if (pickingSlot === 'away') setAwayTeam(mapped);
    setPickingSlot(null);
    setSearchText('');
    setSearchResults([]);
  };

  const handleCreateRoom = async () => {
    if (creating) return;
    setCreating(true);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    try {
      const created = await createAuctionRoomApi({
        hostUserId: myUserId,
        hostName: myName,
        hostAvatar: myAvatar,
        homeTeam,
        awayTeam,
        budgetMillions: BUDGET_STEPS[budgetIdx],
        durationMinutes: DURATION_STEPS[durationIdx],
      });
      if (created) {
        setRoom(created);
      } else {
        toastManager.showError(
          isAr ? 'تعذر إنشاء الغرفة' : 'Could Not Create Room',
          isAr ? 'تأكد من اتصالك بالإنترنت وحاول مجدداً' : 'Check your connection and retry',
        );
      }
    } finally {
      setCreating(false);
    }
  };

  const handleJoinByCode = async () => {
    const clean = joinInput.replace(/^#/, '').trim().toUpperCase();
    if (clean.length < 4) return;
    setCreating(true);
    try {
      const joined = await joinAuctionRoomApi(clean, {
        userId: myUserId,
        name: myName,
        avatar: myAvatar,
      });
      if (joined) {
        setRoom(joined);
      } else {
        toastManager.showError(
          isAr ? 'الغرفة غير موجودة' : 'Room Not Found',
          isAr ? 'تأكد من صحة الرمز' : 'Please check the code',
        );
      }
    } finally {
      setCreating(false);
    }
  };

  const handleGuestReady = async () => {
    if (!room || actionBusy) return;
    setActionBusy(true);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    try {
      const updated = await readyAuctionRoomApi(room.code, myUserId);
      if (updated) setRoom(updated);
    } finally {
      setActionBusy(false);
    }
  };

  const handleHostStart = async () => {
    if (!room || actionBusy) return;
    setActionBusy(true);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    try {
      const updated = await startAuctionRoomApi(room.code, myUserId);
      if (updated) {
        setRoom(updated);
        launchPlayFromRoom(updated);
      } else {
        toastManager.showInfo(
          isAr ? 'في انتظار المنافس' : 'Waiting for Opponent',
          isAr ? 'يجب أن يضغط المنافس على بدء أولاً' : 'Opponent must tap Ready first',
        );
      }
    } finally {
      setActionBusy(false);
    }
  };

  const inviteLink = room ? `https://90plus.app/player-auction/room/${room.code}` : '';
  const inviteMessage = room
    ? isAr
      ? `انضم معي في غرفة المزاد الذكي (AI Auction)!\nالمباراة: ${room.homeTeam.name} VS ${room.awayTeam.name}\nالميزانية: ${room.budgetMillions}M • المدة: ${room.durationMinutes} دقيقة\nرمز الغرفة: #${room.code}\n${inviteLink}`
      : `Join my AI Auction room!\nMatch: ${room.homeTeam.name} VS ${room.awayTeam.name}\nBudget: ${room.budgetMillions}M • Duration: ${room.durationMinutes} min\nRoom Code: #${room.code}\n${inviteLink}`
    : '';

  const handleCopyCode = async () => {
    if (!room) return;
    await Clipboard.setStringAsync(room.code);
    Haptics.selectionAsync().catch(() => {});
    toastManager.showSuccess(
      isAr ? 'تم النسخ' : 'Copied',
      isAr ? `تم نسخ رمز الغرفة #${room.code}` : `Room code #${room.code} copied`,
    );
  };

  const handleShareExternal = async () => {
    setShareOpen(false);
    await Share.share({ message: inviteMessage }).catch(() => {});
  };

  const handleShareCommunity = () => {
    setShareOpen(false);
    router.push('/community/compose' as never);
  };

  const handleOpenChatPicker = async (kind: 'DIRECT' | 'GROUP') => {
    setShareOpen(false);
    setChatPickerMode(kind);
    setLoadingChats(true);
    try {
      const res = await MessagesApi.listConversations(getToken, { limit: 30 });
      setConversations((res?.conversations ?? []).filter((c) => c.type === kind));
    } catch {
      setConversations([]);
    } finally {
      setLoadingChats(false);
    }
  };

  const handleSendInviteToChat = async (conv: DmConversationDTO) => {
    if (sendingChatId) return;
    setSendingChatId(conv.id);
    try {
      await MessagesApi.sendMessage(getToken, conv.id, {
        clientMessageId: `room-invite-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        text: inviteMessage,
      });
      setChatPickerMode(null);
      toastManager.showSuccess(
        isAr ? 'تم إرسال الدعوة' : 'Invite Sent',
        isAr ? 'تم إرسال رابط ورمز الغرفة بنجاح' : 'Room link & code sent!',
      );
    } catch {
      toastManager.showError(
        isAr ? 'تعذر الإرسال' : 'Failed',
        isAr ? 'حاول مرة أخرى' : 'Please try again',
      );
    } finally {
      setSendingChatId(null);
    }
  };

  // =========================================================================
  // VIEW B: ROOM WAITING LOBBY (Right Figma Screen)
  // =========================================================================
  if (room) {
    const isHost = room.host.userId === myUserId;
    const guestJoined = !!room.guest;
    const guestReady = !!room.guest?.ready;

    return (
      <View style={styles.root}>
        <AuctionTopBar
          title={isAr ? 'إنشاء غرفة' : 'Create Room'}
          topInset={insets.top}
          isDark={false}
          boldFont={boldFont}
          onBack={goBack}
        />

        <View style={styles.lobbyStage}>
          <Image source={PITCH_BG} style={styles.lobbyBg} contentFit="cover" />

          <ScrollView
            contentContainerStyle={[
              styles.lobbyContent,
              { paddingBottom: Math.max(insets.bottom, 20) + 16 },
            ]}
            showsVerticalScrollIndicator={false}
          >
            {/* Room Code Card with Crown */}
            <TouchableOpacity activeOpacity={0.85} onPress={handleCopyCode} style={styles.codeCard}>
              <View style={styles.crownWrap}>
                <MaterialCommunityIcons name="crown" size={28} color="#F5B301" />
              </View>
              <Text style={[styles.codeLabel, { fontFamily: mediumFont }]}>
                {isAr ? 'رمز الغرفة' : 'Room Code'}
              </Text>
              <Text style={[styles.codeValue, { fontFamily: boldFont }]}>
                {`#${room.code}`}
              </Text>
            </TouchableOpacity>

            {/* Waiting / Participants Card */}
            <View style={styles.lobbyCard}>
              <Text style={[styles.lobbyCardHeading, { fontFamily: boldFont }]}>
                {guestReady
                  ? isAr
                    ? 'المنافس جاهز للبدء!'
                    : 'Opponent is Ready!'
                  : guestJoined
                    ? isAr
                      ? 'انضم المنافس.. في انتظار الضغط على بدء'
                      : 'Opponent joined.. waiting for Ready'
                    : isAr
                      ? 'في انتظار اللاعب...'
                      : 'Waiting for Player...'}
              </Text>

              <View style={styles.playersGrid}>
                <View style={styles.playerSlotBox}>
                  <Text numberOfLines={1} style={[styles.slotName, { fontFamily: boldFont }]}>
                    {room.guest ? room.guest.name : '...'}
                  </Text>
                  <View
                    style={[
                      styles.slotAvatar,
                      guestReady && styles.slotAvatarReady,
                    ]}
                  >
                    {room.guest?.avatar ? (
                      <Image
                        source={{ uri: room.guest.avatar }}
                        style={styles.slotAvatarImg}
                        contentFit="cover"
                      />
                    ) : (
                      <Ionicons name="person" size={22} color="#6A2BD9" />
                    )}
                  </View>
                </View>

                <View style={styles.playerSlotBox}>
                  <Text numberOfLines={1} style={[styles.slotName, { fontFamily: boldFont }]}>
                    {isHost ? (isAr ? 'أنت' : 'You') : room.host.name}
                  </Text>
                  <View style={styles.slotAvatarHost}>
                    {room.host.avatar ? (
                      <Image
                        source={{ uri: room.host.avatar }}
                        style={styles.slotAvatarImg}
                        contentFit="cover"
                      />
                    ) : (
                      <Ionicons name="person" size={22} color="#6A2BD9" />
                    )}
                  </View>
                </View>
              </View>
            </View>

            {/* Selected Match Card */}
            <View style={styles.lobbyCard}>
              <Text style={[styles.lobbySubLabel, { fontFamily: mediumFont }]}>
                {isAr ? 'المباراة' : 'Match'}
              </Text>
              <View style={styles.matchPreviewRow}>
                <View style={styles.teamSide}>
                  {room.awayTeam.logo ? (
                    <Image source={{ uri: room.awayTeam.logo }} style={styles.crest} contentFit="contain" />
                  ) : null}
                  <Text numberOfLines={1} style={[styles.teamLabel, { fontFamily: boldFont }]}>
                    {room.awayTeam.name}
                  </Text>
                </View>
                <Text style={[styles.vsBadge, { fontFamily: boldFont }]}>VS</Text>
                <View style={[styles.teamSide, styles.teamSideRight]}>
                  <Text numberOfLines={1} style={[styles.teamLabel, { fontFamily: boldFont }]}>
                    {room.homeTeam.name}
                  </Text>
                  {room.homeTeam.logo ? (
                    <Image source={{ uri: room.homeTeam.logo }} style={styles.crest} contentFit="contain" />
                  ) : null}
                </View>
              </View>
            </View>

            {/* Max Budget Card */}
            <View style={styles.lobbyCard}>
              <Text style={[styles.lobbySubLabel, { fontFamily: mediumFont }]}>
                {isAr ? 'الحد الأقصى للمزايدة' : 'Max Auction Budget'}
              </Text>
              <View style={styles.budgetDisplayRow}>
                <Image source={COIN_STAR_ICON} style={styles.coinIcon} contentFit="contain" />
                <Text style={[styles.budgetDisplayVal, { fontFamily: boldFont }]}>
                  {`${room.budgetMillions}M`}
                </Text>
              </View>
            </View>

            {/* Primary Lobby Action Buttons */}
            <View style={styles.lobbyActions}>
              {isHost && guestReady ? (
                <TouchableOpacity
                  activeOpacity={0.86}
                  disabled={actionBusy}
                  onPress={handleHostStart}
                  style={styles.primaryBtn}
                >
                  <Text style={[styles.primaryBtnText, { fontFamily: boldFont }]}>
                    {isAr ? 'بدء المزاد الآن' : 'Start Auction Now'}
                  </Text>
                  <Ionicons name="play" size={20} color="#FFFFFF" />
                </TouchableOpacity>
              ) : null}

              {!isHost && !guestReady ? (
                <TouchableOpacity
                  activeOpacity={0.86}
                  disabled={actionBusy}
                  onPress={handleGuestReady}
                  style={styles.primaryBtn}
                >
                  <Text style={[styles.primaryBtnText, { fontFamily: boldFont }]}>
                    {isAr ? 'بدء (جاهز للمزاد)' : 'Ready to Start'}
                  </Text>
                  <Ionicons name="checkmark-circle" size={22} color="#FFFFFF" />
                </TouchableOpacity>
              ) : null}

              <TouchableOpacity
                activeOpacity={0.86}
                onPress={() => setShareOpen(true)}
                style={styles.primaryBtn}
              >
                <Text style={[styles.primaryBtnText, { fontFamily: boldFont }]}>
                  {isAr ? 'مشاركة الرابط' : 'Share Link'}
                </Text>
                <Ionicons name="share-outline" size={20} color="#FFFFFF" />
              </TouchableOpacity>
            </View>
          </ScrollView>
        </View>

        {/* 4-Way Share Invite Sheet */}
        <Modal
          visible={shareOpen}
          transparent
          animationType="slide"
          onRequestClose={() => setShareOpen(false)}
        >
          <Pressable style={styles.modalBackdrop} onPress={() => setShareOpen(false)}>
            <View style={[styles.modalSheet, { paddingBottom: Math.max(insets.bottom, 22) }]}>
              <Text style={[styles.modalTitle, { fontFamily: boldFont }]}>
                {isAr ? 'دعوة منافس للغرفة' : 'Invite Opponent'}
              </Text>

              <TouchableOpacity activeOpacity={0.8} style={styles.sheetOption} onPress={handleShareExternal}>
                <Ionicons name="link-outline" size={22} color="#6A2BD9" />
                <Text style={[styles.sheetOptionText, { fontFamily: semiBoldFont }]}>
                  {isAr ? 'مشاركة رابط المزاد' : 'Share Auction Link'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity activeOpacity={0.8} style={styles.sheetOption} onPress={() => handleOpenChatPicker('DIRECT')}>
                <Ionicons name="chatbubble-ellipses-outline" size={22} color="#6A2BD9" />
                <Text style={[styles.sheetOptionText, { fontFamily: semiBoldFont }]}>
                  {isAr ? 'إرسال دعوة في رسالة خاصة' : 'Send Private Message Invite'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity activeOpacity={0.8} style={styles.sheetOption} onPress={() => handleOpenChatPicker('GROUP')}>
                <Ionicons name="people-outline" size={22} color="#6A2BD9" />
                <Text style={[styles.sheetOptionText, { fontFamily: semiBoldFont }]}>
                  {isAr ? 'مشاركة المزاد في جروب' : 'Share in an In-App Group'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity activeOpacity={0.8} style={styles.sheetOption} onPress={handleShareCommunity}>
                <Ionicons name="newspaper-outline" size={22} color="#6A2BD9" />
                <Text style={[styles.sheetOptionText, { fontFamily: semiBoldFont }]}>
                  {isAr ? 'مشاركة المزاد في المجتمع' : 'Share to Community'}
                </Text>
              </TouchableOpacity>
            </View>
          </Pressable>
        </Modal>

        {/* Direct / Group Chat Picker */}
        <Modal
          visible={chatPickerMode !== null}
          transparent
          animationType="slide"
          onRequestClose={() => setChatPickerMode(null)}
        >
          <Pressable style={styles.modalBackdrop} onPress={() => setChatPickerMode(null)}>
            <View style={[styles.modalSheet, { paddingBottom: Math.max(insets.bottom, 22) }]}>
              <Text style={[styles.modalTitle, { fontFamily: boldFont }]}>
                {chatPickerMode === 'GROUP'
                  ? isAr
                    ? 'اختر الجروب'
                    : 'Select Group'
                  : isAr
                    ? 'اختر مستخدم للدعوة'
                    : 'Select Friend'}
              </Text>

              {loadingChats ? (
                <ActivityIndicator size="small" color="#6A2BD9" style={{ paddingVertical: 20 }} />
              ) : conversations.length === 0 ? (
                <Text style={[styles.emptySearchText, { fontFamily: mediumFont }]}>
                  {isAr ? 'لا توجد محادثات متاحة حالياً' : 'No conversations available'}
                </Text>
              ) : (
                <ScrollView style={{ maxHeight: 300 }}>
                  {conversations.map((conv) => {
                    const p = conv.participants?.[0];
                    const label =
                      conv.type === 'GROUP'
                        ? conv.title || (isAr ? 'جروب' : 'Group')
                        : p?.displayName || p?.username || conv.title || (isAr ? 'مستخدم' : 'User');
                    return (
                      <TouchableOpacity
                        key={conv.id}
                        activeOpacity={0.8}
                        onPress={() => handleSendInviteToChat(conv)}
                        style={[styles.sheetOption, { marginBottom: 8 }]}
                      >
                        <Ionicons
                          name={conv.type === 'GROUP' ? 'people-outline' : 'person-circle-outline'}
                          size={22}
                          color="#6A2BD9"
                        />
                        <Text numberOfLines={1} style={[styles.sheetOptionText, { fontFamily: semiBoldFont }]}>
                          {label}
                        </Text>
                        {sendingChatId === conv.id ? (
                          <ActivityIndicator size="small" color="#6A2BD9" />
                        ) : null}
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              )}
            </View>
          </Pressable>
        </Modal>
      </View>
    );
  }

  // =========================================================================
  // VIEW A: CREATE ROOM FORM (Left Figma Screen)
  // =========================================================================
  const budgetMillions = BUDGET_STEPS[budgetIdx];
  const durationMinutes = DURATION_STEPS[durationIdx];

  return (
    <View style={styles.root}>
      <AuctionTopBar
        title={isAr ? 'إنشاء غرفة' : 'Create Room'}
        topInset={insets.top}
        isDark={false}
        boldFont={boldFont}
        onBack={goBack}
      />

      <ScrollView
        contentContainerStyle={[
          styles.formContent,
          { paddingBottom: Math.max(insets.bottom, 24) + 16 },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* اختر المباراة */}
        <View style={styles.fieldGroup}>
          <Text style={[styles.fieldLabel, { fontFamily: boldFont }]}>
            {isAr ? 'اختر المباراة' : 'Choose Match'}
          </Text>
          <View style={styles.matchPickerCard}>
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={() => setPickingSlot('away')}
              style={styles.teamPickerBtn}
            >
              {awayTeam.logo ? (
                <Image source={{ uri: awayTeam.logo }} style={styles.crest} contentFit="contain" />
              ) : (
                <Ionicons name="shield-outline" size={24} color="#6A2BD9" />
              )}
              <Text numberOfLines={1} style={[styles.teamLabel, { fontFamily: boldFont }]}>
                {awayTeam.name}
              </Text>
            </TouchableOpacity>

            <Text style={[styles.vsBadge, { fontFamily: boldFont }]}>VS</Text>

            <TouchableOpacity
              activeOpacity={0.8}
              onPress={() => setPickingSlot('home')}
              style={[styles.teamPickerBtn, styles.teamSideRight]}
            >
              <Text numberOfLines={1} style={[styles.teamLabel, { fontFamily: boldFont }]}>
                {homeTeam.name}
              </Text>
              {homeTeam.logo ? (
                <Image source={{ uri: homeTeam.logo }} style={styles.crest} contentFit="contain" />
              ) : (
                <Ionicons name="shield-outline" size={24} color="#6A2BD9" />
              )}
            </TouchableOpacity>
          </View>
          <Text style={[styles.fieldHint, { fontFamily: mediumFont }]}>
            {isAr
              ? 'اضغط على أي فريق للبحث واختيار النادي أو المنتخب الذي تريده'
              : 'Tap either team to search and select any club or national team'}
          </Text>
        </View>

        {/* الحد الأقصى للمزايدة (100M / 200M / 300M) */}
        <View style={styles.fieldGroup}>
          <Text style={[styles.fieldLabel, { fontFamily: boldFont }]}>
            {isAr ? 'الحد الأقصى للمزايدة' : 'Max Auction Budget'}
          </Text>
          <View style={styles.stepperRow}>
            <TouchableOpacity
              activeOpacity={0.8}
              disabled={budgetIdx <= 0}
              onPress={() => setBudgetIdx((i) => Math.max(0, i - 1))}
              style={[styles.stepBtn, budgetIdx <= 0 && styles.stepBtnDisabled]}
            >
              <Ionicons name="remove" size={22} color="#24104E" />
            </TouchableOpacity>

            <View style={styles.stepValueBox}>
              <Image source={COIN_STAR_ICON} style={styles.coinIcon} contentFit="contain" />
              <Text style={[styles.stepValueText, { fontFamily: boldFont }]}>
                {`${budgetMillions}M`}
              </Text>
            </View>

            <TouchableOpacity
              activeOpacity={0.8}
              disabled={budgetIdx >= BUDGET_STEPS.length - 1}
              onPress={() => setBudgetIdx((i) => Math.min(BUDGET_STEPS.length - 1, i + 1))}
              style={[styles.stepBtn, budgetIdx >= BUDGET_STEPS.length - 1 && styles.stepBtnDisabled]}
            >
              <Ionicons name="add" size={22} color="#24104E" />
            </TouchableOpacity>
          </View>
        </View>

        {/* مدة المزايدة (1 - 3 دقائق) */}
        <View style={styles.fieldGroup}>
          <Text style={[styles.fieldLabel, { fontFamily: boldFont }]}>
            {isAr ? 'مدة المزايدة' : 'Auction Duration'}
          </Text>
          <View style={styles.stepperRow}>
            <TouchableOpacity
              activeOpacity={0.8}
              disabled={durationIdx <= 0}
              onPress={() => setDurationIdx((i) => Math.max(0, i - 1))}
              style={[styles.stepBtn, durationIdx <= 0 && styles.stepBtnDisabled]}
            >
              <Ionicons name="remove" size={22} color="#24104E" />
            </TouchableOpacity>

            <View style={styles.stepValueBox}>
              <Text style={[styles.stepValueText, { fontFamily: boldFont }]}>
                {isAr
                  ? durationMinutes === 1
                    ? '1 دقيقة'
                    : durationMinutes === 2
                      ? '2 دقيقة'
                      : '3 دقائق'
                  : `${durationMinutes} min`}
              </Text>
            </View>

            <TouchableOpacity
              activeOpacity={0.8}
              disabled={durationIdx >= DURATION_STEPS.length - 1}
              onPress={() => setDurationIdx((i) => Math.min(DURATION_STEPS.length - 1, i + 1))}
              style={[styles.stepBtn, durationIdx >= DURATION_STEPS.length - 1 && styles.stepBtnDisabled]}
            >
              <Ionicons name="add" size={22} color="#24104E" />
            </TouchableOpacity>
          </View>
        </View>

        {/* إنشاء الغرفة CTA */}
        <TouchableOpacity
          activeOpacity={0.86}
          disabled={creating}
          onPress={handleCreateRoom}
          style={[styles.primaryBtn, { marginTop: 18 }]}
        >
          {creating ? (
            <ActivityIndicator color="#FFFFFF" size="small" />
          ) : (
            <Text style={[styles.primaryBtnText, { fontFamily: boldFont }]}>
              {isAr ? 'إنشاء الغرفة' : 'Create Room'}
            </Text>
          )}
        </TouchableOpacity>

        {/* Join Existing Room by Code */}
        <View style={styles.joinDividerRow}>
          <View style={styles.joinLine} />
          <Text style={[styles.joinDividerText, { fontFamily: mediumFont }]}>
            {isAr ? 'أو انضم برمز غرفة' : 'Or join with room code'}
          </Text>
          <View style={styles.joinLine} />
        </View>

        <View style={styles.joinRow}>
          <TouchableOpacity
            activeOpacity={0.85}
            onPress={handleJoinByCode}
            style={styles.joinBtn}
          >
            <Text style={[styles.joinBtnText, { fontFamily: boldFont }]}>
              {isAr ? 'دخول' : 'Join'}
            </Text>
          </TouchableOpacity>
          <TextInput
            value={joinInput}
            onChangeText={setJoinInput}
            placeholder={isAr ? 'مثال: W24SS4' : 'e.g. W24SS4'}
            placeholderTextColor="#9CA3AF"
            autoCapitalize="characters"
            style={[styles.joinInput, { fontFamily: boldFont }]}
          />
        </View>
      </ScrollView>

      {/* Fast Team Search Modal (365Scores Search Endpoint) */}
      <Modal
        visible={pickingSlot !== null}
        transparent
        animationType="slide"
        onRequestClose={() => setPickingSlot(null)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setPickingSlot(null)}>
          <View
            style={[
              styles.searchModalSheet,
              { paddingBottom: Math.max(insets.bottom, 20) },
            ]}
          >
            <Text style={[styles.modalTitle, { fontFamily: boldFont }]}>
              {isAr ? 'ابحث عن فريق' : 'Search for a Team'}
            </Text>

            <View style={styles.searchInputWrap}>
              <Ionicons name="search" size={18} color="#6A2BD9" />
              <TextInput
                autoFocus
                value={searchText}
                onChangeText={setSearchText}
                placeholder={isAr ? 'اكتب اسم النادي أو المنتخب (الأهلي، الزمالك...)' : 'Type club or team name...'}
                placeholderTextColor="#9CA3AF"
                style={[styles.searchInput, { fontFamily: mediumFont }]}
              />
            </View>

            {searching ? (
              <ActivityIndicator size="small" color="#6A2BD9" style={{ paddingVertical: 24 }} />
            ) : searchResults.length === 0 ? (
              <Text style={[styles.emptySearchText, { fontFamily: mediumFont }]}>
                {searchText.trim().length < 2
                  ? isAr
                    ? 'اكتب حرفين على الأقل للبحث السريع'
                    : 'Type at least 2 characters to search'
                  : isAr
                    ? 'لم يتم العثور على فرق مطابقة'
                    : 'No matching teams found'}
              </Text>
            ) : (
              <ScrollView style={{ maxHeight: 320 }} keyboardShouldPersistTaps="handled">
                {searchResults.map((team) => (
                  <TouchableOpacity
                    key={team.competitorId}
                    activeOpacity={0.8}
                    onPress={() => handleSelectTeam(team)}
                    style={styles.searchResultRow}
                  >
                    {team.logo ? (
                      <Image source={{ uri: team.logo }} style={styles.resultLogo} contentFit="contain" />
                    ) : (
                      <Ionicons name="shield-outline" size={24} color="#6A2BD9" />
                    )}
                    <Text numberOfLines={1} style={[styles.resultName, { fontFamily: boldFont }]}>
                      {team.name}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            )}
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#F7F5FC',
  },
  formContent: {
    paddingHorizontal: 20,
    paddingTop: 22,
    gap: 22,
  },
  fieldGroup: {
    gap: 10,
  },
  fieldLabel: {
    fontSize: 17,
    fontWeight: '700',
    color: '#24104E',
    textAlign: 'right',
  },
  fieldHint: {
    fontSize: 12,
    color: '#6B7280',
    textAlign: 'right',
  },
  matchPickerCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    paddingVertical: 16,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    shadowColor: '#D6C3F9',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 5,
    elevation: 2,
  },
  teamPickerBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  teamSide: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  teamSideRight: {
    justifyContent: 'flex-end',
  },
  crest: {
    width: 28,
    height: 28,
  },
  teamLabel: {
    fontSize: 15,
    color: '#24104E',
    fontWeight: '700',
    flexShrink: 1,
  },
  vsBadge: {
    fontSize: 16,
    color: '#6A2BD9',
    fontWeight: '700',
    paddingHorizontal: 8,
  },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  stepBtn: {
    width: 64,
    height: 52,
    borderRadius: 14,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#D6C3F9',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 1,
  },
  stepBtnDisabled: {
    opacity: 0.4,
  },
  stepValueBox: {
    flex: 1,
    height: 52,
    borderRadius: 14,
    backgroundColor: '#FFFFFF',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  stepValueText: {
    fontSize: 17,
    fontWeight: '700',
    color: '#24104E',
  },
  coinIcon: {
    width: 22,
    height: 22,
  },
  primaryBtn: {
    width: '100%',
    height: 50,
    backgroundColor: '#6A2BD9',
    borderRadius: 16,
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
  joinDividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 8,
  },
  joinLine: {
    flex: 1,
    height: 1,
    backgroundColor: '#E5E0F5',
  },
  joinDividerText: {
    fontSize: 12,
    color: '#6B7280',
  },
  joinRow: {
    flexDirection: 'row',
    gap: 10,
  },
  joinInput: {
    flex: 1,
    height: 48,
    borderRadius: 14,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E5E0F5',
    paddingHorizontal: 14,
    color: '#24104E',
    textAlign: 'center',
    fontSize: 15,
  },
  joinBtn: {
    width: 96,
    height: 48,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: '#6A2BD9',
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  joinBtnText: {
    color: '#6A2BD9',
    fontSize: 15,
    fontWeight: '700',
  },
  lobbyStage: {
    flex: 1,
    position: 'relative',
  },
  lobbyBg: {
    ...StyleSheet.absoluteFillObject,
  },
  lobbyContent: {
    paddingHorizontal: 20,
    paddingTop: 28,
    gap: 16,
  },
  codeCard: {
    alignSelf: 'center',
    width: '74%',
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    paddingVertical: 18,
    paddingHorizontal: 20,
    alignItems: 'center',
    gap: 4,
    position: 'relative',
  },
  crownWrap: {
    position: 'absolute',
    top: -16,
  },
  codeLabel: {
    fontSize: 13,
    color: '#6B7280',
  },
  codeValue: {
    fontSize: 28,
    fontWeight: '700',
    color: '#6A2BD9',
    letterSpacing: 1.2,
  },
  lobbyCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    paddingVertical: 16,
    paddingHorizontal: 18,
    alignItems: 'center',
    gap: 12,
  },
  lobbyCardHeading: {
    fontSize: 15,
    fontWeight: '700',
    color: '#24104E',
    textAlign: 'center',
  },
  lobbySubLabel: {
    fontSize: 13,
    color: '#6B7280',
  },
  playersGrid: {
    width: '100%',
    flexDirection: 'row',
    gap: 12,
  },
  playerSlotBox: {
    flex: 1,
    backgroundColor: '#F3EDFF',
    borderRadius: 16,
    paddingVertical: 14,
    paddingHorizontal: 10,
    alignItems: 'center',
    gap: 10,
  },
  slotName: {
    fontSize: 14,
    fontWeight: '700',
    color: '#24104E',
  },
  slotAvatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#E9D5FF',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  slotAvatarReady: {
    borderWidth: 2,
    borderColor: '#22C55E',
  },
  slotAvatarHost: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#E9D5FF',
    borderWidth: 2,
    borderColor: '#6A2BD9',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  slotAvatarImg: {
    width: 48,
    height: 48,
  },
  matchPreviewRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  budgetDisplayRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  budgetDisplayVal: {
    fontSize: 20,
    fontWeight: '700',
    color: '#24104E',
  },
  lobbyActions: {
    gap: 10,
    marginTop: 6,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 20,
    paddingTop: 20,
    gap: 10,
  },
  searchModalSheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 20,
    paddingTop: 20,
    gap: 12,
    minHeight: 360,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#24104E',
    textAlign: 'center',
    marginBottom: 4,
  },
  searchInputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#F7F5FC',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#E5E0F5',
    paddingHorizontal: 14,
    height: 46,
  },
  searchInput: {
    flex: 1,
    color: '#24104E',
    fontSize: 14,
    textAlign: 'right',
  },
  emptySearchText: {
    color: '#6B7280',
    fontSize: 13,
    textAlign: 'center',
    paddingVertical: 20,
  },
  searchResultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: '#F7F5FC',
    marginBottom: 8,
  },
  resultLogo: {
    width: 28,
    height: 28,
  },
  resultName: {
    flex: 1,
    fontSize: 15,
    color: '#24104E',
    textAlign: 'right',
  },
  sheetOption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
    paddingHorizontal: 14,
    borderRadius: 14,
    backgroundColor: 'rgba(106,43,217,0.08)',
  },
  sheetOptionText: {
    flex: 1,
    fontSize: 15,
    color: '#24104E',
  },
});
