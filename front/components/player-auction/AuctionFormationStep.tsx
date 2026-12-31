import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { useAuth } from '@clerk/clerk-expo';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';

import { uploadCommunityImage } from '../../services/community.api';
import { MessagesApi, type DmConversationDTO } from '../../services/messagesApi';
import { toastManager } from '../../services/toastManager';

import { arrangeFormation433 } from './auctionEngine';
import {
  buildFormationShareText,
  captureFormationImage,
  downloadFormationImage,
} from './auctionShareUtils';
import type { AuctionPlayer, AuctionPositionSlot } from './auctionTypes';
import { AuctionTopBar } from './AuctionTopBar';

const PITCH_BG = require('../../assets/images/auction/pitch-stadium-bg.jpg');

interface AuctionFormationStepProps {
  squad: AuctionPlayer[];
  matchTitle: string;
  scoreLabel: string;
  budget: number;
  topInset: number;
  bottomInset: number;
  isDark: boolean;
  isAr: boolean;
  boldFont: string;
  semiBoldFont: string;
  mediumFont: string;
  onBack: () => void;
}

function FormationPlayerTile({
  player,
  isAr,
  semiBoldFont,
  compact,
}: {
  player: AuctionPlayer & { displayPos: AuctionPositionSlot };
  isAr: boolean;
  semiBoldFont: string;
  compact?: boolean;
}) {
  return (
    <View style={[styles.tileWrap, compact && styles.tileWrapCompact]}>
      <View style={styles.tileAvatarWrap}>
        {player.photo ? (
          <Image
            source={{ uri: player.photo }}
            style={styles.tileAvatar}
            contentFit="cover"
            cachePolicy="memory-disk"
          />
        ) : (
          <View style={styles.tileAvatarFallback}>
            <Text style={styles.tileAvatarNum}>{player.number}</Text>
          </View>
        )}
      </View>

      <View style={styles.tileNumberBadge}>
        <Text style={styles.tileNumberText}>{player.number}</Text>
      </View>

      <Text
        numberOfLines={1}
        style={[styles.tileName, { fontFamily: semiBoldFont }]}
      >
        {isAr ? player.nameAr : player.name}
      </Text>

      <View style={styles.tilePosPill}>
        <Text style={styles.tilePosText}>{player.displayPos}</Text>
      </View>
    </View>
  );
}

export function AuctionFormationStep({
  squad,
  matchTitle,
  scoreLabel,
  budget,
  topInset,
  bottomInset,
  isDark,
  isAr,
  boldFont,
  semiBoldFont,
  mediumFont,
  onBack,
}: AuctionFormationStepProps) {
  const router = useRouter();
  const { getToken } = useAuth();
  const pitchRef = useRef<View | null>(null);

  const [busy, setBusy] = useState(false);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [chatPickerMode, setChatPickerMode] = useState<'DIRECT' | 'GROUP' | null>(null);
  const [conversations, setConversations] = useState<DmConversationDTO[]>([]);
  const [loadingChats, setLoadingChats] = useState(false);
  const [sendingChatId, setSendingChatId] = useState<string | null>(null);

  const arranged = useMemo(() => arrangeFormation433(squad), [squad]);

  const shareText = useMemo(
    () => buildFormationShareText({ squad, matchTitle, scoreLabel, isAr }),
    [squad, matchTitle, scoreLabel, isAr],
  );

  const handleDownloadImage = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    try {
      const outcome = await downloadFormationImage(pitchRef, shareText);
      if (outcome === 'saved') {
        toastManager.showSuccess(
          isAr ? 'تم تنزيل التشكيلة' : 'Formation Saved',
          isAr ? 'تم حفظ صورة تشكيلتك على جهازك بنجاح' : 'Formation image saved to your device',
        );
      } else if (outcome === 'shared') {
        toastManager.showSuccess(
          isAr ? 'تنزيل التشكيلة' : 'Save Formation',
          isAr ? 'اختر حفظ الصورة من القائمة' : 'Select Save Image from the share sheet',
        );
      } else {
        toastManager.showError(
          isAr ? 'تعذر تنزيل الصورة' : 'Download Failed',
          isAr ? 'حاول مرة أخرى' : 'Please try again',
        );
      }
    } finally {
      setBusy(false);
    }
  }, [busy, isAr, shareText]);

  const handleShareAsPost = useCallback(async () => {
    setShareModalOpen(false);
    setBusy(true);
    try {
      const uri = await captureFormationImage(pitchRef);
      const shortCaption = isAr
        ? `تشكيلتي في المزاد الذكي (${matchTitle}) • النتيجة ${scoreLabel} ⚽🏆 #90Plus`
        : `My AI Auction XI (${matchTitle}) • Score ${scoreLabel} ⚽🏆 #90Plus`;
      router.push({
        pathname: '/community/compose',
        params: uri ? { photo: uri, text: shortCaption } : { text: shareText },
      } as never);
    } finally {
      setBusy(false);
    }
  }, [isAr, matchTitle, router, scoreLabel, shareText]);

  const handleOpenChatPicker = useCallback(
    async (kind: 'DIRECT' | 'GROUP') => {
      setShareModalOpen(false);
      setChatPickerMode(kind);
      setLoadingChats(true);
      try {
        const res = await MessagesApi.listConversations(getToken, { limit: 30 });
        const filtered = (res?.conversations ?? []).filter((c) => c.type === kind);
        setConversations(filtered);
      } catch {
        setConversations([]);
      } finally {
        setLoadingChats(false);
      }
    },
    [getToken],
  );

  const handleSendToConversation = useCallback(
    async (conv: DmConversationDTO) => {
      if (sendingChatId) return;
      setSendingChatId(conv.id);
      try {
        let messageText = shareText;
        const capturedUri = await captureFormationImage(pitchRef);
        if (capturedUri) {
          try {
            const { promise } = uploadCommunityImage(getToken, {
              uri: capturedUri,
              mimeType: 'image/png',
              name: `auction-lineup-${Date.now()}.png`,
            });
            const uploaded = await promise;
            if (uploaded?.url) {
              const caption = isAr
                ? `تشكيلتي في المزاد (${matchTitle}) • ${scoreLabel}`
                : `My Auction XI (${matchTitle}) • ${scoreLabel}`;
              messageText = `[img:${uploaded.url}]\n${caption}`;
            }
          } catch {
            // Fall back to text share if upload fails
          }
        }

        await MessagesApi.sendMessage(getToken, conv.id, {
          clientMessageId: `auction-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          text: messageText,
        });
        setChatPickerMode(null);
        toastManager.showSuccess(
          isAr ? 'تمت المشاركة' : 'Shared',
          conv.type === 'GROUP'
            ? isAr
              ? 'تم إرسال صورة تشكيلتك إلى الجروب بنجاح'
              : 'Formation image shared to group!'
            : isAr
              ? 'تم إرسال صورة تشكيلتك في المحادثة بنجاح'
              : 'Formation image sent in chat!',
        );
      } catch {
        toastManager.showError(
          isAr ? 'تعذر الإرسال' : 'Share Failed',
          isAr ? 'حاول مرة أخرى' : 'Please try again',
        );
      } finally {
        setSendingChatId(null);
      }
    },
    [getToken, isAr, matchTitle, scoreLabel, sendingChatId, shareText],
  );

  const handleShareExternal = useCallback(async () => {
    setShareModalOpen(false);
    await handleDownloadImage();
  }, [handleDownloadImage]);

  return (
    <View style={styles.root}>
      <AuctionTopBar
        title={isAr ? 'المباراة' : 'Formation'}
        budget={budget}
        topInset={topInset}
        isDark={isDark}
        boldFont={boldFont}
        onBack={onBack}
      />

      <View style={styles.stage} ref={pitchRef} collapsable={false}>
        <Image source={PITCH_BG} style={styles.pitchBg} contentFit="cover" />

        {/* 4-3-3 Formation Rows (Figma 2803:8174) */}
        <View style={styles.formationStack}>
          <View style={styles.row3}>
            {arranged.forwards.map((p, idx) => (
              <FormationPlayerTile key={`${p.id}-f-${idx}`} player={p} isAr={isAr} semiBoldFont={semiBoldFont} />
            ))}
          </View>

          <View style={styles.row3}>
            {arranged.midfielders.map((p, idx) => (
              <FormationPlayerTile key={`${p.id}-m-${idx}`} player={p} isAr={isAr} semiBoldFont={semiBoldFont} />
            ))}
          </View>

          <View style={styles.row4}>
            {arranged.defenders.map((p, idx) => (
              <FormationPlayerTile
                key={`${p.id}-d-${idx}`}
                player={p}
                isAr={isAr}
                semiBoldFont={semiBoldFont}
                compact
              />
            ))}
          </View>

          <View style={styles.rowGk}>
            {arranged.goalkeeper ? (
              <FormationPlayerTile
                player={arranged.goalkeeper}
                isAr={isAr}
                semiBoldFont={semiBoldFont}
              />
            ) : null}
          </View>
        </View>
      </View>

      {/* Bottom Action Buttons (Figma 2803:8174) */}
      <View
        style={[
          styles.bottomBar,
          { paddingBottom: Math.max(bottomInset, 20) },
        ]}
        pointerEvents="box-none"
      >
        <TouchableOpacity
          activeOpacity={0.85}
          onPress={handleDownloadImage}
          disabled={busy}
          accessibilityRole="button"
          style={styles.downloadBtn}
        >
          <Text style={[styles.downloadBtnText, { fontFamily: boldFont }]}>
            {isAr ? 'تنزيل التشكيلة' : 'Save Lineup'}
          </Text>
          <Ionicons name="download-outline" size={20} color="#6A2BD9" />
        </TouchableOpacity>

        <TouchableOpacity
          activeOpacity={0.85}
          onPress={() => setShareModalOpen(true)}
          disabled={busy}
          accessibilityRole="button"
          style={styles.shareBtn}
        >
          <Text style={[styles.shareBtnText, { fontFamily: boldFont }]}>
            {isAr ? 'مشاركة التشكيلة' : 'Share Lineup'}
          </Text>
          <Ionicons name="share-outline" size={20} color="#FFFFFF" />
        </TouchableOpacity>
      </View>

      {/* 4-Way Share Destination Modal */}
      <Modal
        visible={shareModalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setShareModalOpen(false)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setShareModalOpen(false)}>
          <View
            style={[
              styles.modalSheet,
              {
                backgroundColor: isDark ? '#140F24' : '#FFFFFF',
                paddingBottom: Math.max(bottomInset, 22),
              },
            ]}
          >
            <Text style={[styles.modalTitle, { color: isDark ? '#FFFFFF' : '#24104E', fontFamily: boldFont }]}>
              {isAr ? 'مشاركة التشكيلة' : 'Share Formation'}
            </Text>

            <TouchableOpacity activeOpacity={0.8} style={styles.sheetOption} onPress={handleShareAsPost}>
              <Ionicons name="newspaper-outline" size={22} color="#6A2BD9" />
              <Text style={[styles.sheetOptionText, { color: isDark ? '#FFFFFF' : '#24104E', fontFamily: semiBoldFont }]}>
                {isAr ? 'مشاركة في المجتمع (بوست داخل التطبيق)' : 'Share to Community Feed'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity activeOpacity={0.8} style={styles.sheetOption} onPress={() => handleOpenChatPicker('DIRECT')}>
              <Ionicons name="chatbubble-ellipses-outline" size={22} color="#6A2BD9" />
              <Text style={[styles.sheetOptionText, { color: isDark ? '#FFFFFF' : '#24104E', fontFamily: semiBoldFont }]}>
                {isAr ? 'إرسال إلى مستخدم (شات خاص)' : 'Send to User in Direct Chat'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity activeOpacity={0.8} style={styles.sheetOption} onPress={() => handleOpenChatPicker('GROUP')}>
              <Ionicons name="people-outline" size={22} color="#6A2BD9" />
              <Text style={[styles.sheetOptionText, { color: isDark ? '#FFFFFF' : '#24104E', fontFamily: semiBoldFont }]}>
                {isAr ? 'إرسال إلى جروب داخل التطبيق' : 'Send to an In-App Group'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity activeOpacity={0.8} style={styles.sheetOption} onPress={handleShareExternal}>
              <Ionicons name="share-social-outline" size={22} color="#6A2BD9" />
              <Text style={[styles.sheetOptionText, { color: isDark ? '#FFFFFF' : '#24104E', fontFamily: semiBoldFont }]}>
                {isAr ? 'مشاركة في تطبيق خارجي / حفظ كصورة' : 'Share to External App / Save Image'}
              </Text>
            </TouchableOpacity>
          </View>
        </Pressable>
      </Modal>

      {/* Direct Chat / Group Picker Modal */}
      <Modal
        visible={chatPickerMode !== null}
        transparent
        animationType="slide"
        onRequestClose={() => setChatPickerMode(null)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setChatPickerMode(null)}>
          <View
            style={[
              styles.modalSheet,
              {
                backgroundColor: isDark ? '#140F24' : '#FFFFFF',
                paddingBottom: Math.max(bottomInset, 22),
              },
            ]}
          >
            <Text style={[styles.modalTitle, { color: isDark ? '#FFFFFF' : '#24104E', fontFamily: boldFont }]}>
              {chatPickerMode === 'GROUP'
                ? isAr
                  ? 'اختر الجروب'
                  : 'Select Group'
                : isAr
                  ? 'اختر مستخدم للمحادثة'
                  : 'Select User Chat'}
            </Text>

            {loadingChats ? (
              <ActivityIndicator size="small" color="#6A2BD9" style={{ paddingVertical: 20 }} />
            ) : conversations.length === 0 ? (
              <Text style={[styles.emptyGroupsText, { color: isDark ? 'rgba(255,255,255,0.65)' : '#6B7280', fontFamily: mediumFont }]}>
                {chatPickerMode === 'GROUP'
                  ? isAr
                    ? 'لا توجد جروبات متاحة حالياً'
                    : 'No groups available yet'
                  : isAr
                    ? 'لا توجد محادثات خاصة حالياً'
                    : 'No direct chats available yet'}
              </Text>
            ) : (
              <ScrollView style={{ maxHeight: 300 }}>
                {conversations.map((conv) => {
                  const firstParticipant = conv.participants?.[0];
                  const displayTitle =
                    conv.type === 'GROUP'
                      ? conv.title || (isAr ? 'جروب' : 'Group')
                      : firstParticipant?.displayName ||
                        firstParticipant?.username ||
                        conv.title ||
                        (isAr ? 'مستخدم' : 'User');
                  return (
                    <TouchableOpacity
                      key={conv.id}
                      activeOpacity={0.8}
                      onPress={() => handleSendToConversation(conv)}
                      style={[styles.sheetOption, { marginBottom: 8 }]}
                    >
                      <Ionicons
                        name={conv.type === 'GROUP' ? 'people-outline' : 'person-circle-outline'}
                        size={22}
                        color="#6A2BD9"
                      />
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.sheetOptionText,
                          { color: isDark ? '#FFFFFF' : '#24104E', fontFamily: semiBoldFont },
                        ]}
                      >
                        {displayTitle}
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

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#F7F5FC',
  },
  stage: {
    flex: 1,
    position: 'relative',
    overflow: 'hidden',
  },
  pitchBg: {
    ...StyleSheet.absoluteFillObject,
  },
  formationStack: {
    flex: 1,
    justifyContent: 'space-evenly',
    paddingTop: 34,
    paddingBottom: 92,
    paddingHorizontal: 10,
  },
  row3: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 12,
  },
  row4: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 6,
  },
  rowGk: {
    flexDirection: 'row',
    justifyContent: 'center',
  },
  tileWrap: {
    width: 96,
    height: 78,
    backgroundColor: '#F3EDFF',
    borderWidth: 2,
    borderColor: '#6A2BD9',
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'flex-end',
    paddingBottom: 5,
    paddingHorizontal: 4,
    gap: 4,
    position: 'relative',
  },
  tileWrapCompact: {
    flex: 1,
    width: undefined,
    maxWidth: 92,
  },
  tileAvatarWrap: {
    position: 'absolute',
    top: -28,
    width: 52,
    height: 52,
    borderRadius: 26,
    overflow: 'hidden',
    backgroundColor: '#E9D5FF',
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileAvatar: {
    width: 52,
    height: 52,
  },
  tileAvatarFallback: {
    width: 52,
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileAvatarNum: {
    color: '#4B1FA3',
    fontWeight: '700',
    fontSize: 16,
  },
  tileNumberBadge: {
    position: 'absolute',
    left: 10,
    top: 8,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: '#E9D5FF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileNumberText: {
    color: '#24104E',
    fontSize: 11,
    fontWeight: '700',
  },
  tileName: {
    color: '#24104E',
    fontSize: 11,
    fontWeight: '600',
    textAlign: 'center',
  },
  tilePosPill: {
    backgroundColor: '#F5B301',
    borderRadius: 64,
    width: 36,
    height: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tilePosText: {
    color: '#24104E',
    fontSize: 9,
    fontWeight: '700',
  },
  bottomBar: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 0,
    flexDirection: 'row',
    gap: 12,
  },
  downloadBtn: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    borderWidth: 1.5,
    borderColor: '#6A2BD9',
    borderRadius: 16,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  downloadBtnText: {
    color: '#6A2BD9',
    fontSize: 15,
    fontWeight: '700',
  },
  shareBtn: {
    flex: 1,
    backgroundColor: '#6A2BD9',
    borderRadius: 16,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  shareBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  btnIcon: {
    width: 20,
    height: 20,
  },
  pressed: {
    opacity: 0.88,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 20,
    paddingTop: 20,
    gap: 10,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '700',
    textAlign: 'center',
    marginBottom: 8,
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
    fontWeight: '600',
  },
  emptyGroupsText: {
    textAlign: 'center',
    paddingVertical: 20,
    fontSize: 14,
  },
});
