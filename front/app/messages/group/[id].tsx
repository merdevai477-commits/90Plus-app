import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  Share,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useAuth } from '@clerk/clerk-expo';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Crown,
  Link2,
  Lock,
  LogOut,
  Pencil,
  RefreshCw,
  Search,
  Share2,
  Shield,
  ShieldOff,
  UserMinus,
  UserPlus,
  Users,
  X,
} from 'lucide-react-native';

import { ChatAvatar } from '../../../components/messages/ChatAvatar';
import { useMessagesTheme } from '../../../components/messages/messagesTheme';
import {
  MessagesApi,
  type ClerkSearchUserDTO,
  type DmParticipantDTO,
} from '../../../services/messagesApi';
import { toastManager } from '../../../services/toastManager';
import { useTranslation } from '../../../src/i18n';
import { getInitials, useMessagesStore } from '../../../stores/useMessagesStore';

const INVITE_URL_PREFIX = 'https://90plus.pro/messages/join/';

function ProToggle({
  value,
  disabled,
  activeColor,
  inactiveColor,
  onValueChange,
}: {
  value: boolean;
  disabled?: boolean;
  activeColor: string;
  inactiveColor: string;
  onValueChange: (next: boolean) => void;
}) {
  return (
    <Pressable
      onPress={() => {
        if (disabled) return;
        void Haptics.selectionAsync();
        onValueChange(!value);
      }}
      disabled={disabled}
      hitSlop={8}
      style={[
        styles.toggleTrack,
        {
          backgroundColor: value ? activeColor : inactiveColor,
          opacity: disabled ? 0.55 : 1,
          justifyContent: value ? 'flex-end' : 'flex-start',
        },
      ]}
    >
      <View style={styles.toggleThumb} />
    </Pressable>
  );
}

export default function GroupInfoScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const conversationId = Array.isArray(id) ? id[0] : id;
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { getToken } = useAuth();
  const { language } = useTranslation();
  const isAr = language === 'ar';
  const { colors, isDark } = useMessagesTheme();

  const currentUserId = useMessagesStore((s) => s.currentUserId);
  const conversation = useMessagesStore((s) =>
    s.conversations.find((c) => c.id === conversationId),
  );
  const ensureConversationLoaded = useMessagesStore((s) => s.ensureConversationLoaded);
  const updateGroupSettings = useMessagesStore((s) => s.updateGroupSettings);
  const uploadGroupAvatar = useMessagesStore((s) => s.uploadGroupAvatar);
  const addGroupParticipants = useMessagesStore((s) => s.addGroupParticipants);
  const removeOrLeaveGroup = useMessagesStore((s) => s.removeOrLeaveGroup);
  const updateGroupRole = useMessagesStore((s) => s.updateGroupRole);
  const generateGroupInviteLink = useMessagesStore((s) => s.generateGroupInviteLink);
  const disableGroupInviteLink = useMessagesStore((s) => s.disableGroupInviteLink);
  const suggestedUsers = useMessagesStore((s) => s.suggestedUsers);
  const loadSuggestions = useMessagesStore((s) => s.loadSuggestions);

  const [editingInfo, setEditingInfo] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [descDraft, setDescDraft] = useState('');
  const [savingInfo, setSavingInfo] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [selectedMember, setSelectedMember] = useState<DmParticipantDTO | null>(null);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [memberFilter, setMemberFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [remoteUsers, setRemoteUsers] = useState<ClerkSearchUserDTO[]>([]);
  const [pickedIds, setPickedIds] = useState<Record<string, boolean>>({});
  const [addingMembers, setAddingMembers] = useState(false);
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;

  const rowDir = isAr ? ('row-reverse' as const) : ('row' as const);
  const BackIcon = isAr ? ChevronRight : ChevronLeft;
  const fonts = {
    regular: isAr ? 'Cairo_400Regular' : 'Inter_400Regular',
    medium: isAr ? 'Cairo_500Medium' : 'Inter_500Medium',
    semibold: isAr ? 'Cairo_600SemiBold' : 'Inter_600SemiBold',
    bold: isAr ? 'Cairo_700Bold' : 'Inter_700Bold',
  };

  useEffect(() => {
    if (conversationId) {
      void ensureConversationLoaded(conversationId);
    }
  }, [conversationId, ensureConversationLoaded]);

  useEffect(() => {
    if (conversation) {
      setTitleDraft(conversation.title ?? '');
      setDescDraft(conversation.description ?? '');
    }
  }, [conversation?.title, conversation?.description]);

  useEffect(() => {
    if (!addModalOpen) return;
    if (suggestedUsers.length === 0) void loadSuggestions();
    const q = searchQuery.trim();
    if (q.length < 2) {
      setRemoteUsers([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void MessagesApi.searchUsers((opts) => getTokenRef.current(opts), q, 20)
        .then((res) => {
          if (!cancelled) setRemoteUsers(res);
        })
        .catch(() => {
          if (!cancelled) setRemoteUsers([]);
        });
    }, 280);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [addModalOpen, loadSuggestions, searchQuery, suggestedUsers.length]);

  const myRole = conversation?.myState.role ?? 'MEMBER';
  const isOwner = myRole === 'OWNER';
  const isAdmin = myRole === 'OWNER' || myRole === 'ADMIN';
  const settings = conversation?.groupSettings;
  const canEditInfo = isAdmin || settings?.editInfoMode === 'EVERYONE';
  const canAddMembers = isAdmin || settings?.addMembersMode === 'EVERYONE';

  const adminCount = useMemo(
    () =>
      (conversation?.participants ?? []).filter(
        (p) => p.role === 'OWNER' || p.role === 'ADMIN',
      ).length,
    [conversation?.participants],
  );

  const sortedParticipants = useMemo(() => {
    const rank = { OWNER: 0, ADMIN: 1, MEMBER: 2 };
    const q = memberFilter.trim().toLowerCase();
    return [...(conversation?.participants ?? [])]
      .filter(
        (p) =>
          !q ||
          p.displayName.toLowerCase().includes(q) ||
          p.username.toLowerCase().includes(q),
      )
      .sort((a, b) => (rank[a.role] ?? 2) - (rank[b.role] ?? 2));
  }, [conversation?.participants, memberFilter]);

  const addCandidates = useMemo(() => {
    const existingIds = new Set((conversation?.participants ?? []).map((p) => p.userId));
    const q = searchQuery.trim().toLowerCase();
    const map = new Map<
      string,
      { id: string; username: string; displayName: string; avatar: string | null }
    >();
    for (const u of suggestedUsers) {
      if (existingIds.has(u.id)) continue;
      if (!q || u.displayName.toLowerCase().includes(q) || u.username.toLowerCase().includes(q)) {
        map.set(u.id, {
          id: u.id,
          username: u.username,
          displayName: u.displayName,
          avatar: u.avatar,
        });
      }
    }
    for (const u of remoteUsers) {
      if (existingIds.has(u.id) || map.has(u.id)) continue;
      map.set(u.id, {
        id: u.id,
        username: u.username,
        displayName: u.displayName || u.username,
        avatar: u.avatar,
      });
    }
    return Array.from(map.values());
  }, [conversation?.participants, remoteUsers, searchQuery, suggestedUsers]);

  if (!conversation || conversation.type !== 'GROUP') {
    return (
      <View style={[styles.root, styles.centered, { backgroundColor: colors.bg }]}>
        <StatusBar barStyle={colors.statusBar} />
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  const inviteUrl = conversation.inviteCode ? `${INVITE_URL_PREFIX}${conversation.inviteCode}` : '';
  const inactiveTrack = isDark ? '#374151' : '#D1D5DB';

  const handlePickAvatar = async () => {
    if (!canEditInfo || uploadingAvatar) return;
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      toastManager.showError(
        isAr ? 'الصلاحية مطلوبة' : 'Permission required',
        isAr ? 'يرجى السماح بالوصول للصور' : 'Please allow photo library access',
      );
      return;
    }
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.8,
    });
    if (res.canceled || !res.assets?.[0]) return;
    const asset = res.assets[0];
    setUploadingAvatar(true);
    try {
      await uploadGroupAvatar(conversation.id, {
        uri: asset.uri,
        name: asset.fileName || 'group-avatar.jpg',
        type: asset.mimeType || 'image/jpeg',
      });
      toastManager.showSuccess('', isAr ? 'تم تحديث صورة المجموعة' : 'Group avatar updated');
    } catch (err: any) {
      toastManager.showError(isAr ? 'خطأ' : 'Error', err?.message || 'Upload failed');
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleSaveInfo = async () => {
    const trimmedTitle = titleDraft.trim();
    if (!trimmedTitle || savingInfo) return;
    setSavingInfo(true);
    try {
      await updateGroupSettings(conversation.id, {
        title: trimmedTitle,
        description: descDraft.trim() || null,
      });
      setEditingInfo(false);
      toastManager.showSuccess('', isAr ? 'تم حفظ معلومات المجموعة' : 'Group info updated');
    } catch (err: any) {
      toastManager.showError(isAr ? 'خطأ' : 'Error', err?.message || 'Update failed');
    } finally {
      setSavingInfo(false);
    }
  };

  const handleTogglePermission = async (
    key: 'addMembersMode' | 'editInfoMode' | 'sendMode',
    adminsOnly: boolean,
  ) => {
    try {
      await updateGroupSettings(conversation.id, {
        [key]: adminsOnly ? 'ADMINS_ONLY' : 'EVERYONE',
      });
    } catch (err: any) {
      toastManager.showError(isAr ? 'خطأ' : 'Error', err?.message || 'Update failed');
    }
  };

  const handleCopyInvite = async () => {
    let url = inviteUrl;
    if (!url) {
      setInviteBusy(true);
      try {
        const res = await generateGroupInviteLink(conversation.id, false);
        url = res.inviteUrl;
      } catch (err: any) {
        toastManager.showError(isAr ? 'خطأ' : 'Error', err?.message || 'Failed');
        setInviteBusy(false);
        return;
      }
      setInviteBusy(false);
    }
    await Clipboard.setStringAsync(url);
    toastManager.showSuccess('', isAr ? 'تم نسخ رابط الدعوة' : 'Invite link copied');
  };

  const handleShareInvite = async () => {
    let url = inviteUrl;
    if (!url) {
      const res = await generateGroupInviteLink(conversation.id, false);
      url = res.inviteUrl;
    }
    await Share.share({
      message: isAr
        ? `انضم إلى مجموعة "${conversation.title}" على 90Plus:\n${url}`
        : `Join "${conversation.title}" on 90Plus:\n${url}`,
    });
  };

  const handleResetInvite = async () => {
    setInviteBusy(true);
    try {
      await generateGroupInviteLink(conversation.id, true);
      toastManager.showSuccess('', isAr ? 'تم تجديد رابط الدعوة' : 'Invite link reset');
    } catch (err: any) {
      toastManager.showError(isAr ? 'خطأ' : 'Error', err?.message || 'Failed');
    } finally {
      setInviteBusy(false);
    }
  };

  const handleToggleInviteEnabled = async (enabled: boolean) => {
    setInviteBusy(true);
    try {
      if (enabled) {
        await generateGroupInviteLink(conversation.id, false);
      } else {
        await disableGroupInviteLink(conversation.id);
      }
    } catch (err: any) {
      toastManager.showError(isAr ? 'خطأ' : 'Error', err?.message || 'Failed');
    } finally {
      setInviteBusy(false);
    }
  };

  const handleConfirmAddMembers = async () => {
    const ids = Object.keys(pickedIds).filter((k) => pickedIds[k]);
    if (ids.length === 0 || addingMembers) return;
    setAddingMembers(true);
    try {
      await addGroupParticipants(conversation.id, ids);
      setPickedIds({});
      setSearchQuery('');
      setAddModalOpen(false);
      toastManager.showSuccess('', isAr ? 'تمت إضافة الأعضاء' : 'Members added');
    } catch (err: any) {
      toastManager.showError(isAr ? 'خطأ' : 'Error', err?.message || 'Failed to add');
    } finally {
      setAddingMembers(false);
    }
  };

  const handleLeaveGroup = () => {
    if (!currentUserId) return;
    Alert.alert(
      isAr ? 'مغادرة المجموعة' : 'Leave Group',
      isAr ? 'هل أنت متأكد من مغادرة هذه المجموعة؟' : 'Are you sure you want to leave this group?',
      [
        { text: isAr ? 'إلغاء' : 'Cancel', style: 'cancel' },
        {
          text: isAr ? 'مغادرة' : 'Leave',
          style: 'destructive',
          onPress: () => {
            void removeOrLeaveGroup(conversation.id, currentUserId)
              .then(() => router.replace('/(tabs)/messages'))
              .catch((err: any) =>
                toastManager.showError(isAr ? 'خطأ' : 'Error', err?.message || 'Failed'),
              );
          },
        },
      ],
    );
  };

  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <StatusBar barStyle={colors.statusBar} />

      <View
        style={[
          styles.header,
          {
            paddingTop: insets.top + 10,
            flexDirection: rowDir,
            backgroundColor: colors.headerBg,
            borderBottomColor: colors.headerBorder,
          },
        ]}
      >
        <Pressable
          onPress={() => router.back()}
          hitSlop={10}
          style={[styles.backCircle, { backgroundColor: colors.primarySoftBg }]}
        >
          <BackIcon size={20} color={colors.ink} />
        </Pressable>
        <Text style={[styles.headerTitle, { fontFamily: fonts.bold, color: colors.ink }]}>
          {isAr ? 'معلومات المجموعة' : 'Group Info'}
        </Text>
        <View style={{ width: 36 }} />
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 40, gap: 14 }}
      >
        {/* Group Header Card */}
        <View
          style={[
            styles.card,
            !isDark && styles.cardShadow,
            { backgroundColor: colors.card, borderColor: colors.cardBorder, alignItems: 'center' },
          ]}
        >
          <Pressable
            onPress={() => void handlePickAvatar()}
            disabled={!canEditInfo || uploadingAvatar}
            style={styles.avatarWrap}
          >
            {conversation.avatar ? (
              <ChatAvatar
                uri={conversation.avatar}
                initials={getInitials(conversation.title || 'G')}
                size={92}
                fontFamily={fonts.bold}
              />
            ) : (
              <View
                style={[
                  styles.avatarPlaceholder,
                  {
                    backgroundColor: isDark ? 'rgba(139, 92, 246, 0.2)' : '#F3EDFF',
                    borderColor: isDark ? 'rgba(139, 92, 246, 0.35)' : '#E4D8FF',
                  },
                ]}
              >
                <Users size={38} color={colors.primary} />
              </View>
            )}
            {canEditInfo ? (
              <View
                style={[
                  styles.cameraBadge,
                  { backgroundColor: colors.primary, borderColor: colors.card },
                ]}
              >
                {uploadingAvatar ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Camera size={14} color="#FFFFFF" />
                )}
              </View>
            ) : null}
          </Pressable>

          {editingInfo ? (
            <View style={{ width: '100%', gap: 10, marginTop: 14 }}>
              <TextInput
                value={titleDraft}
                onChangeText={setTitleDraft}
                maxLength={80}
                placeholder={isAr ? 'اسم المجموعة...' : 'Group name...'}
                placeholderTextColor={colors.subtle}
                style={[
                  styles.editInput,
                  {
                    fontFamily: fonts.bold,
                    color: colors.ink,
                    borderColor: colors.cardBorder,
                    backgroundColor: colors.bg,
                    textAlign: isAr ? 'right' : 'left',
                  },
                ]}
              />
              <TextInput
                value={descDraft}
                onChangeText={setDescDraft}
                maxLength={300}
                multiline
                placeholder={isAr ? 'وصف المجموعة (اختياري)...' : 'Group description (optional)...'}
                placeholderTextColor={colors.subtle}
                style={[
                  styles.editInput,
                  {
                    fontFamily: fonts.regular,
                    color: colors.ink,
                    borderColor: colors.cardBorder,
                    backgroundColor: colors.bg,
                    textAlign: isAr ? 'right' : 'left',
                    minHeight: 68,
                  },
                ]}
              />
              <View style={[styles.editActions, { flexDirection: rowDir }]}>
                <Pressable
                  onPress={() => setEditingInfo(false)}
                  style={[styles.smallBtn, { backgroundColor: colors.primarySoftBg }]}
                >
                  <Text style={[styles.smallBtnText, { fontFamily: fonts.semibold, color: colors.ink }]}>
                    {isAr ? 'إلغاء' : 'Cancel'}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => void handleSaveInfo()}
                  disabled={!titleDraft.trim() || savingInfo}
                  style={[styles.smallBtn, { backgroundColor: colors.primary }]}
                >
                  <Text style={[styles.smallBtnText, { fontFamily: fonts.bold, color: '#FFFFFF' }]}>
                    {savingInfo ? '...' : isAr ? 'حفظ التغييرات' : 'Save Changes'}
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <View style={{ alignItems: 'center', marginTop: 12, gap: 6 }}>
              <Text style={[styles.groupTitle, { fontFamily: fonts.bold, color: colors.ink }]}>
                {conversation.title}
              </Text>

              <View style={[styles.statsPillsRow, { flexDirection: rowDir }]}>
                <View style={[styles.statPill, { backgroundColor: colors.primarySoftBg }]}>
                  <Text style={[styles.statPillText, { fontFamily: fonts.semibold, color: colors.primary }]}>
                    {`${conversation.memberCount ?? conversation.participants.length} / ${conversation.maxMembers ?? 200} ${isAr ? 'عضو' : 'members'}`}
                  </Text>
                </View>
                <View style={[styles.statPill, { backgroundColor: isDark ? 'rgba(255,255,255,0.06)' : '#F3F4F6' }]}>
                  <Text style={[styles.statPillText, { fontFamily: fonts.semibold, color: colors.muted }]}>
                    {`${adminCount} / 3 ${isAr ? 'مشرفين' : 'admins'}`}
                  </Text>
                </View>
              </View>

              {conversation.description ? (
                <Text style={[styles.groupDesc, { fontFamily: fonts.regular, color: colors.muted }]}>
                  {conversation.description}
                </Text>
              ) : null}

              {canEditInfo ? (
                <Pressable
                  onPress={() => setEditingInfo(true)}
                  style={[
                    styles.editPill,
                    { flexDirection: rowDir, backgroundColor: colors.primarySoftBg },
                  ]}
                >
                  <Pencil size={13} color={colors.primary} />
                  <Text style={[styles.editPillText, { fontFamily: fonts.bold, color: colors.primary }]}>
                    {isAr ? 'تعديل الاسم والوصف' : 'Edit Name & Description'}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          )}
        </View>

        {/* Admin Permissions */}
        {isAdmin && settings ? (
          <View
            style={[
              styles.card,
              !isDark && styles.cardShadow,
              { backgroundColor: colors.card, borderColor: colors.cardBorder, gap: 14 },
            ]}
          >
            <Text
              style={[
                styles.sectionTitle,
                { fontFamily: fonts.bold, color: colors.ink, textAlign: isAr ? 'right' : 'left' },
              ]}
            >
              {isAr ? 'إعدادات وصلاحيات المجموعة' : 'Group Permissions'}
            </Text>

            <View style={[styles.settingRow, { flexDirection: rowDir }]}>
              <View style={[styles.settingIconBox, { backgroundColor: colors.primarySoftBg }]}>
                <Lock size={16} color={colors.primary} />
              </View>
              <View style={{ flex: 1, alignItems: isAr ? 'flex-end' : 'flex-start' }}>
                <Text style={[styles.settingLabel, { fontFamily: fonts.semibold, color: colors.ink }]}>
                  {isAr ? 'الإرسال للمشرفين فقط' : 'Only admins can send'}
                </Text>
                <Text style={[styles.settingHint, { fontFamily: fonts.regular, color: colors.muted }]}>
                  {isAr ? 'منع الأعضاء من إرسال الرسائل' : 'Restrict messaging to admins only'}
                </Text>
              </View>
              <ProToggle
                value={settings.sendMode === 'ADMINS_ONLY'}
                activeColor={colors.primary}
                inactiveColor={inactiveTrack}
                onValueChange={(v) => void handleTogglePermission('sendMode', v)}
              />
            </View>

            <View style={[styles.divider, { backgroundColor: colors.headerBorder }]} />

            <View style={[styles.settingRow, { flexDirection: rowDir }]}>
              <View style={[styles.settingIconBox, { backgroundColor: colors.primarySoftBg }]}>
                <UserPlus size={16} color={colors.primary} />
              </View>
              <View style={{ flex: 1, alignItems: isAr ? 'flex-end' : 'flex-start' }}>
                <Text style={[styles.settingLabel, { fontFamily: fonts.semibold, color: colors.ink }]}>
                  {isAr ? 'إضافة الأعضاء للمشرفين فقط' : 'Only admins can add members'}
                </Text>
                <Text style={[styles.settingHint, { fontFamily: fonts.regular, color: colors.muted }]}>
                  {isAr ? 'تحديد من يمكنه دعوة أو إضافة أعضاء' : 'Control who can add new participants'}
                </Text>
              </View>
              <ProToggle
                value={settings.addMembersMode === 'ADMINS_ONLY'}
                activeColor={colors.primary}
                inactiveColor={inactiveTrack}
                onValueChange={(v) => void handleTogglePermission('addMembersMode', v)}
              />
            </View>

            <View style={[styles.divider, { backgroundColor: colors.headerBorder }]} />

            <View style={[styles.settingRow, { flexDirection: rowDir }]}>
              <View style={[styles.settingIconBox, { backgroundColor: colors.primarySoftBg }]}>
                <Pencil size={16} color={colors.primary} />
              </View>
              <View style={{ flex: 1, alignItems: isAr ? 'flex-end' : 'flex-start' }}>
                <Text style={[styles.settingLabel, { fontFamily: fonts.semibold, color: colors.ink }]}>
                  {isAr ? 'تعديل المعلومات للمشرفين فقط' : 'Only admins can edit info'}
                </Text>
                <Text style={[styles.settingHint, { fontFamily: fonts.regular, color: colors.muted }]}>
                  {isAr ? 'تغيير الاسم والصورة والوصف' : 'Change group name, photo, and description'}
                </Text>
              </View>
              <ProToggle
                value={settings.editInfoMode === 'ADMINS_ONLY'}
                activeColor={colors.primary}
                inactiveColor={inactiveTrack}
                onValueChange={(v) => void handleTogglePermission('editInfoMode', v)}
              />
            </View>
          </View>
        ) : null}

        {/* Invite Link Section (Admins) */}
        {isAdmin ? (
          <View
            style={[
              styles.card,
              !isDark && styles.cardShadow,
              { backgroundColor: colors.card, borderColor: colors.cardBorder, gap: 12 },
            ]}
          >
            <View style={[styles.settingRow, { flexDirection: rowDir }]}>
              <View style={[styles.settingIconBox, { backgroundColor: colors.primarySoftBg }]}>
                <Link2 size={16} color={colors.primary} />
              </View>
              <View style={{ flex: 1, alignItems: isAr ? 'flex-end' : 'flex-start' }}>
                <Text style={[styles.sectionTitle, { fontFamily: fonts.bold, color: colors.ink }]}>
                  {isAr ? 'رابط الدعوة للمجموعة' : 'Group Invite Link'}
                </Text>
                <Text style={[styles.settingHint, { fontFamily: fonts.regular, color: colors.muted }]}>
                  {settings?.inviteEnabled
                    ? isAr
                      ? 'أي شخص لديه الرابط يمكنه الانضمام'
                      : 'Anyone with this link can join'
                    : isAr
                      ? 'رابط الدعوة معطل حالياً'
                      : 'Invite link is currently disabled'}
                </Text>
              </View>
              <ProToggle
                value={Boolean(settings?.inviteEnabled)}
                disabled={inviteBusy}
                activeColor={colors.primary}
                inactiveColor={inactiveTrack}
                onValueChange={(v) => void handleToggleInviteEnabled(v)}
              />
            </View>

            {settings?.inviteEnabled ? (
              <>
                <View
                  style={[
                    styles.inviteUrlBox,
                    { backgroundColor: colors.bg, borderColor: colors.cardBorder },
                  ]}
                >
                  <Text
                    style={[styles.inviteUrlText, { fontFamily: fonts.medium, color: colors.ink }]}
                    numberOfLines={1}
                    ellipsizeMode="middle"
                  >
                    {inviteUrl || (isAr ? 'اضغط نسخ لإنشاء الرابط' : 'Tap Copy to generate link')}
                  </Text>
                </View>
                <View style={[styles.inviteActions, { flexDirection: rowDir }]}>
                  <Pressable
                    onPress={() => void handleCopyInvite()}
                    style={[styles.inviteBtn, { backgroundColor: colors.primarySoftBg }]}
                  >
                    <Copy size={15} color={colors.primary} />
                    <Text style={[styles.inviteBtnText, { fontFamily: fonts.bold, color: colors.primary }]}>
                      {isAr ? 'نسخ' : 'Copy'}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void handleShareInvite()}
                    style={[styles.inviteBtn, { backgroundColor: colors.primarySoftBg }]}
                  >
                    <Share2 size={15} color={colors.primary} />
                    <Text style={[styles.inviteBtnText, { fontFamily: fonts.bold, color: colors.primary }]}>
                      {isAr ? 'مشاركة' : 'Share'}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void handleResetInvite()}
                    style={[styles.inviteBtn, { backgroundColor: colors.dangerSoftBg }]}
                  >
                    <RefreshCw size={15} color={colors.danger} />
                    <Text style={[styles.inviteBtnText, { fontFamily: fonts.bold, color: colors.danger }]}>
                      {isAr ? 'تجديد' : 'Reset'}
                    </Text>
                  </Pressable>
                </View>
              </>
            ) : null}
          </View>
        ) : null}

        {/* Members List */}
        <View
          style={[
            styles.card,
            !isDark && styles.cardShadow,
            { backgroundColor: colors.card, borderColor: colors.cardBorder, gap: 10 },
          ]}
        >
          <View style={[styles.settingRow, { flexDirection: rowDir }]}>
            <Text style={[styles.sectionTitle, { fontFamily: fonts.bold, color: colors.ink }]}>
              {isAr
                ? `الأعضاء (${conversation.participants.length})`
                : `Members (${conversation.participants.length})`}
            </Text>
            {canAddMembers ? (
              <Pressable
                onPress={() => setAddModalOpen(true)}
                style={[styles.addMemberBtn, { flexDirection: rowDir, backgroundColor: colors.primary }]}
              >
                <UserPlus size={14} color="#FFFFFF" />
                <Text style={[styles.addMemberText, { fontFamily: fonts.bold, color: '#FFFFFF' }]}>
                  {isAr ? 'إضافة عضو' : 'Add'}
                </Text>
              </Pressable>
            ) : null}
          </View>

          {conversation.participants.length > 6 ? (
            <View
              style={[
                styles.searchBox,
                {
                  flexDirection: rowDir,
                  backgroundColor: colors.bg,
                  borderColor: colors.cardBorder,
                  marginTop: 2,
                },
              ]}
            >
              <Search size={15} color={colors.muted} />
              <TextInput
                value={memberFilter}
                onChangeText={setMemberFilter}
                placeholder={isAr ? 'بحث في الأعضاء...' : 'Search members...'}
                placeholderTextColor={colors.subtle}
                style={{
                  flex: 1,
                  fontFamily: fonts.regular,
                  color: colors.ink,
                  fontSize: 13,
                  textAlign: isAr ? 'right' : 'left',
                  paddingVertical: 0,
                }}
              />
            </View>
          ) : null}

          {sortedParticipants.map((member, idx) => {
            const isSelf = member.userId === currentUserId;
            const canManage =
              !isSelf &&
              Boolean(member.userId) &&
              (isOwner || (isAdmin && member.role === 'MEMBER'));
            return (
              <View key={member.userId ?? member.username}>
                {idx > 0 ? (
                  <View style={[styles.memberDivider, { backgroundColor: colors.headerBorder }]} />
                ) : null}
                <Pressable
                  disabled={!canManage}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setSelectedMember(member);
                  }}
                  style={[styles.memberRow, { flexDirection: rowDir }]}
                >
                  <ChatAvatar
                    uri={member.avatar}
                    initials={getInitials(member.displayName)}
                    size={42}
                    fontFamily={fonts.bold}
                  />
                  <View style={{ flex: 1, alignItems: isAr ? 'flex-end' : 'flex-start' }}>
                    <Text
                      style={[styles.memberName, { fontFamily: fonts.bold, color: colors.ink }]}
                      numberOfLines={1}
                    >
                      {isSelf
                        ? isAr
                          ? `${member.displayName} (أنت)`
                          : `${member.displayName} (You)`
                        : member.displayName}
                    </Text>
                    <Text
                      style={[styles.memberSub, { fontFamily: fonts.regular, color: colors.muted }]}
                      numberOfLines={1}
                    >
                      @{member.username}
                    </Text>
                  </View>
                  {member.role === 'OWNER' ? (
                    <View
                      style={[
                        styles.rolePill,
                        {
                          backgroundColor: isDark ? 'rgba(245, 158, 11, 0.16)' : '#FEF3C7',
                          flexDirection: rowDir,
                        },
                      ]}
                    >
                      <Crown size={12} color="#D97706" />
                      <Text style={[styles.roleText, { fontFamily: fonts.bold, color: '#D97706' }]}>
                        {isAr ? 'المالك' : 'Owner'}
                      </Text>
                    </View>
                  ) : member.role === 'ADMIN' ? (
                    <View
                      style={[
                        styles.rolePill,
                        { backgroundColor: colors.primarySoftBg, flexDirection: rowDir },
                      ]}
                    >
                      <Shield size={12} color={colors.primary} />
                      <Text style={[styles.roleText, { fontFamily: fonts.bold, color: colors.primary }]}>
                        {isAr ? 'مشرف' : 'Admin'}
                      </Text>
                    </View>
                  ) : null}
                </Pressable>
              </View>
            );
          })}
        </View>

        {/* Leave Group */}
        <Pressable
          onPress={handleLeaveGroup}
          style={[
            styles.leaveBtn,
            {
              flexDirection: rowDir,
              backgroundColor: colors.dangerSoftBg,
              borderColor: isDark ? 'rgba(239, 68, 68, 0.25)' : 'rgba(239, 68, 68, 0.18)',
              borderWidth: 1,
            },
          ]}
        >
          <LogOut size={18} color={colors.danger} />
          <Text style={[styles.leaveText, { fontFamily: fonts.bold, color: colors.danger }]}>
            {isAr ? 'مغادرة المجموعة' : 'Leave Group'}
          </Text>
        </Pressable>
      </ScrollView>

      {/* Member Action Sheet Modal */}
      <Modal
        visible={Boolean(selectedMember)}
        transparent
        animationType="fade"
        onRequestClose={() => setSelectedMember(null)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setSelectedMember(null)}>
          <Pressable style={[styles.sheetCard, { backgroundColor: colors.card, paddingBottom: insets.bottom + 16 }]}>
            {selectedMember?.userId ? (
              <>
                <View style={styles.sheetHandle} />
                <Text style={[styles.sheetTitle, { fontFamily: fonts.bold, color: colors.ink }]}>
                  {selectedMember.displayName}
                </Text>

                {isOwner ? (
                  <Pressable
                    onPress={() => {
                      const nextRole = selectedMember.role === 'ADMIN' ? 'MEMBER' : 'ADMIN';
                      const targetId = selectedMember.userId!;
                      setSelectedMember(null);
                      void updateGroupRole(conversation.id, targetId, nextRole).catch((err: any) =>
                        toastManager.showError(isAr ? 'خطأ' : 'Error', err?.message || 'Failed'),
                      );
                    }}
                    style={[styles.sheetAction, { flexDirection: rowDir, backgroundColor: colors.primarySoftBg }]}
                  >
                    {selectedMember.role === 'ADMIN' ? (
                      <ShieldOff size={18} color={colors.primary} />
                    ) : (
                      <Shield size={18} color={colors.primary} />
                    )}
                    <Text style={[styles.sheetActionText, { fontFamily: fonts.bold, color: colors.primary }]}>
                      {selectedMember.role === 'ADMIN'
                        ? isAr
                          ? 'إزالة من الإشراف'
                          : 'Dismiss as Admin'
                        : isAr
                          ? 'ترقية إلى مشرف (بحد أقصى 3)'
                          : 'Make Group Admin (max 3)'}
                    </Text>
                  </Pressable>
                ) : null}

                <Pressable
                  onPress={() => {
                    const targetId = selectedMember.userId!;
                    setSelectedMember(null);
                    void removeOrLeaveGroup(conversation.id, targetId).catch((err: any) =>
                      toastManager.showError(isAr ? 'خطأ' : 'Error', err?.message || 'Failed'),
                    );
                  }}
                  style={[styles.sheetAction, { flexDirection: rowDir, backgroundColor: colors.dangerSoftBg }]}
                >
                  <UserMinus size={18} color={colors.danger} />
                  <Text style={[styles.sheetActionText, { fontFamily: fonts.bold, color: colors.danger }]}>
                    {isAr ? 'إزالة من المجموعة' : 'Remove from Group'}
                  </Text>
                </Pressable>
              </>
            ) : null}
          </Pressable>
        </Pressable>
      </Modal>

      {/* Add Members Modal */}
      <Modal
        visible={addModalOpen}
        animationType="slide"
        onRequestClose={() => setAddModalOpen(false)}
      >
        <View style={[styles.root, { backgroundColor: colors.bg, paddingTop: insets.top + 8 }]}>
          <View style={[styles.header, { flexDirection: rowDir, borderBottomColor: colors.headerBorder }]}>
            <Pressable onPress={() => setAddModalOpen(false)} style={{ padding: 4 }}>
              <X size={22} color={colors.ink} />
            </Pressable>
            <Text style={[styles.headerTitle, { fontFamily: fonts.bold, color: colors.ink }]}>
              {isAr ? 'إضافة أعضاء' : 'Add Members'}
            </Text>
            <Pressable
              onPress={() => void handleConfirmAddMembers()}
              disabled={addingMembers || Object.values(pickedIds).filter(Boolean).length === 0}
              style={[
                styles.smallBtn,
                {
                  backgroundColor:
                    Object.values(pickedIds).filter(Boolean).length > 0
                      ? colors.primary
                      : colors.primarySoftBg,
                },
              ]}
            >
              <Text
                style={[
                  styles.smallBtnText,
                  {
                    fontFamily: fonts.bold,
                    color:
                      Object.values(pickedIds).filter(Boolean).length > 0
                        ? '#FFFFFF'
                        : colors.muted,
                  },
                ]}
              >
                {addingMembers ? '...' : isAr ? 'إضافة' : 'Add'}
              </Text>
            </Pressable>
          </View>

          <View style={{ padding: 16 }}>
            <View
              style={[
                styles.searchBox,
                { flexDirection: rowDir, backgroundColor: colors.searchBg, borderColor: colors.cardBorder },
              ]}
            >
              <Search size={17} color={colors.muted} />
              <TextInput
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholder={isAr ? 'ابحث بالاسم أو اليوزر...' : 'Search by name or username...'}
                placeholderTextColor={colors.subtle}
                style={{
                  flex: 1,
                  fontFamily: fonts.regular,
                  color: colors.ink,
                  textAlign: isAr ? 'right' : 'left',
                }}
              />
            </View>
          </View>

          <ScrollView contentContainerStyle={{ paddingHorizontal: 16, gap: 8, paddingBottom: insets.bottom + 24 }}>
            {addCandidates.map((u) => {
              const picked = Boolean(pickedIds[u.id]);
              return (
                <Pressable
                  key={u.id}
                  onPress={() => setPickedIds((p) => ({ ...p, [u.id]: !p[u.id] }))}
                  style={[
                    styles.memberRow,
                    {
                      flexDirection: rowDir,
                      padding: 10,
                      borderRadius: 16,
                      borderWidth: 1,
                      backgroundColor: picked ? colors.primarySoftBg : colors.card,
                      borderColor: picked ? colors.primary : colors.cardBorder,
                    },
                  ]}
                >
                  <ChatAvatar uri={u.avatar} initials={getInitials(u.displayName)} size={42} fontFamily={fonts.bold} />
                  <View style={{ flex: 1, alignItems: isAr ? 'flex-end' : 'flex-start' }}>
                    <Text style={[styles.memberName, { fontFamily: fonts.bold, color: colors.ink }]}>
                      {u.displayName}
                    </Text>
                    <Text style={[styles.memberSub, { fontFamily: fonts.regular, color: colors.muted }]}>
                      @{u.username}
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.checkCircle,
                      {
                        backgroundColor: picked ? colors.primary : 'transparent',
                        borderColor: picked ? colors.primary : colors.subtle,
                      },
                    ]}
                  >
                    {picked ? <Check size={14} color="#FFFFFF" strokeWidth={3} /> : null}
                  </View>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  centered: { alignItems: 'center', justifyContent: 'center' },
  header: {
    paddingHorizontal: 14,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  backCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: { fontSize: 17 },
  card: {
    borderRadius: 22,
    borderWidth: 1,
    padding: 16,
  },
  cardShadow: {
    shadowColor: '#8B5CF6',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.06,
    shadowRadius: 10,
    elevation: 2,
  },
  avatarWrap: {
    position: 'relative',
  },
  avatarPlaceholder: {
    width: 92,
    height: 92,
    borderRadius: 46,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cameraBadge: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 2.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  groupTitle: { fontSize: 20, textAlign: 'center' },
  statsPillsRow: { gap: 8, marginTop: 2 },
  statPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  statPillText: { fontSize: 12 },
  groupDesc: { fontSize: 13.5, textAlign: 'center', marginTop: 4, lineHeight: 19 },
  editPill: {
    marginTop: 6,
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
  },
  editPillText: { fontSize: 12.5 },
  editInput: {
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  editActions: { gap: 8, justifyContent: 'flex-end' },
  smallBtn: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 14,
  },
  smallBtnText: { fontSize: 13 },
  sectionTitle: { fontSize: 15.5 },
  settingRow: {
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  settingIconBox: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  settingLabel: { fontSize: 14 },
  settingHint: { fontSize: 11.5, marginTop: 1 },
  divider: { height: StyleSheet.hairlineWidth, opacity: 0.7 },
  toggleTrack: {
    width: 48,
    height: 28,
    borderRadius: 14,
    padding: 3,
    flexDirection: 'row',
    alignItems: 'center',
  },
  toggleThumb: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: '#FFFFFF',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.18,
    shadowRadius: 2,
    elevation: 2,
  },
  inviteUrlBox: {
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  inviteUrlText: { fontSize: 12.5, textAlign: 'left' },
  inviteActions: { gap: 8 },
  inviteBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: 14,
  },
  inviteBtnText: { fontSize: 12.5 },
  addMemberBtn: {
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 14,
  },
  addMemberText: { fontSize: 12.5 },
  memberDivider: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 4,
    opacity: 0.65,
  },
  memberRow: {
    alignItems: 'center',
    gap: 10,
    paddingVertical: 6,
  },
  memberName: { fontSize: 14 },
  memberSub: { fontSize: 12 },
  rolePill: {
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  roleText: { fontSize: 11 },
  leaveBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
    borderRadius: 18,
  },
  leaveText: { fontSize: 15 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
  },
  sheetCard: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 20,
    gap: 12,
  },
  sheetHandle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(156,163,175,0.45)',
    alignSelf: 'center',
    marginBottom: 4,
  },
  sheetTitle: { fontSize: 16, textAlign: 'center', marginBottom: 4 },
  sheetAction: {
    alignItems: 'center',
    gap: 10,
    padding: 14,
    borderRadius: 14,
  },
  sheetActionText: { fontSize: 14.5 },
  searchBox: {
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  checkCircle: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1.8,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
