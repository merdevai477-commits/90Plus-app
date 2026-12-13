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
  Switch,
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
  LogOut,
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
    return [...(conversation?.participants ?? [])].sort(
      (a, b) => (rank[a.role] ?? 2) - (rank[b.role] ?? 2),
    );
  }, [conversation?.participants]);

  const addCandidates = useMemo(() => {
    const existingIds = new Set((conversation?.participants ?? []).map((p) => p.userId));
    const q = searchQuery.trim().toLowerCase();
    const map = new Map<string, { id: string; username: string; displayName: string; avatar: string | null }>();
    for (const u of suggestedUsers) {
      if (existingIds.has(u.id)) continue;
      if (!q || u.displayName.toLowerCase().includes(q) || u.username.toLowerCase().includes(q)) {
        map.set(u.id, { id: u.id, username: u.username, displayName: u.displayName, avatar: u.avatar });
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
        <Pressable onPress={() => router.back()} hitSlop={10} style={{ padding: 4 }}>
          <BackIcon size={24} color={colors.ink} />
        </Pressable>
        <Text style={[styles.headerTitle, { fontFamily: fonts.bold, color: colors.ink }]}>
          {isAr ? 'معلومات المجموعة' : 'Group Info'}
        </Text>
        <View style={{ width: 32 }} />
      </View>

      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 36, gap: 16 }}>
        {/* Group Header Card */}
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.cardBorder, alignItems: 'center' }]}>
          <Pressable onPress={() => void handlePickAvatar()} disabled={!canEditInfo || uploadingAvatar}>
            {conversation.avatar ? (
              <ChatAvatar
                uri={conversation.avatar}
                initials={getInitials(conversation.title || 'G')}
                size={84}
                fontFamily={fonts.bold}
              />
            ) : (
              <View
                style={[
                  styles.avatarPlaceholder,
                  { backgroundColor: isDark ? 'rgba(139, 92, 246, 0.2)' : '#F3EDFF' },
                ]}
              >
                <Users size={36} color={colors.primary} />
              </View>
            )}
            {canEditInfo ? (
              <View style={[styles.cameraBadge, { backgroundColor: colors.primary }]}>
                {uploadingAvatar ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Camera size={14} color="#FFFFFF" />
                )}
              </View>
            ) : null}
          </Pressable>

          {editingInfo ? (
            <View style={{ width: '100%', gap: 8, marginTop: 10 }}>
              <TextInput
                value={titleDraft}
                onChangeText={setTitleDraft}
                maxLength={80}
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
                placeholder={isAr ? 'وصف المجموعة...' : 'Group description...'}
                placeholderTextColor={colors.subtle}
                style={[
                  styles.editInput,
                  {
                    fontFamily: fonts.regular,
                    color: colors.ink,
                    borderColor: colors.cardBorder,
                    backgroundColor: colors.bg,
                    textAlign: isAr ? 'right' : 'left',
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
                    {savingInfo ? '...' : isAr ? 'حفظ' : 'Save'}
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <View style={{ alignItems: 'center', marginTop: 10, gap: 4 }}>
              <Text style={[styles.groupTitle, { fontFamily: fonts.bold, color: colors.ink }]}>
                {conversation.title}
              </Text>
              <Text style={[styles.groupSub, { fontFamily: fonts.medium, color: colors.muted }]}>
                {`${conversation.memberCount ?? conversation.participants.length} / ${conversation.maxMembers ?? 200} ${isAr ? 'عضو' : 'members'}`}
              </Text>
              {conversation.description ? (
                <Text style={[styles.groupDesc, { fontFamily: fonts.regular, color: colors.muted }]}>
                  {conversation.description}
                </Text>
              ) : null}
              {canEditInfo ? (
                <Pressable
                  onPress={() => setEditingInfo(true)}
                  style={[styles.editPill, { backgroundColor: colors.primarySoftBg }]}
                >
                  <Text style={[styles.editPillText, { fontFamily: fonts.semibold, color: colors.primary }]}>
                    {isAr ? 'تعديل الاسم والوصف' : 'Edit Name & Description'}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          )}
        </View>

        {/* Admin Permissions */}
        {isAdmin && settings ? (
          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.cardBorder, gap: 12 }]}>
            <Text style={[styles.sectionTitle, { fontFamily: fonts.bold, color: colors.ink, textAlign: isAr ? 'right' : 'left' }]}>
              {isAr ? 'إعدادات وصلاحيات المجموعة' : 'Group Permissions'}
            </Text>

            <View style={[styles.settingRow, { flexDirection: rowDir }]}>
              <Text style={[styles.settingLabel, { fontFamily: fonts.medium, color: colors.ink }]}>
                {isAr ? 'الإرسال للمشرفين فقط' : 'Only admins can send'}
              </Text>
              <Switch
                value={settings.sendMode === 'ADMINS_ONLY'}
                onValueChange={(v) => void handleTogglePermission('sendMode', v)}
                trackColor={{ true: colors.primary }}
              />
            </View>

            <View style={[styles.settingRow, { flexDirection: rowDir }]}>
              <Text style={[styles.settingLabel, { fontFamily: fonts.medium, color: colors.ink }]}>
                {isAr ? 'إضافة الأعضاء للمشرفين فقط' : 'Only admins can add members'}
              </Text>
              <Switch
                value={settings.addMembersMode === 'ADMINS_ONLY'}
                onValueChange={(v) => void handleTogglePermission('addMembersMode', v)}
                trackColor={{ true: colors.primary }}
              />
            </View>

            <View style={[styles.settingRow, { flexDirection: rowDir }]}>
              <Text style={[styles.settingLabel, { fontFamily: fonts.medium, color: colors.ink }]}>
                {isAr ? 'تعديل المعلومات للمشرفين فقط' : 'Only admins can edit info'}
              </Text>
              <Switch
                value={settings.editInfoMode === 'ADMINS_ONLY'}
                onValueChange={(v) => void handleTogglePermission('editInfoMode', v)}
                trackColor={{ true: colors.primary }}
              />
            </View>
          </View>
        ) : null}

        {/* Invite Link Section (Admins) */}
        {isAdmin ? (
          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.cardBorder, gap: 12 }]}>
            <View style={[styles.settingRow, { flexDirection: rowDir }]}>
              <View style={[styles.iconLabelRow, { flexDirection: rowDir }]}>
                <Link2 size={18} color={colors.primary} />
                <Text style={[styles.sectionTitle, { fontFamily: fonts.bold, color: colors.ink }]}>
                  {isAr ? 'رابط الدعوة' : 'Invite Link'}
                </Text>
              </View>
              <Switch
                value={Boolean(settings?.inviteEnabled)}
                disabled={inviteBusy}
                onValueChange={(v) => void handleToggleInviteEnabled(v)}
                trackColor={{ true: colors.primary }}
              />
            </View>

            {settings?.inviteEnabled ? (
              <>
                <Text
                  style={[styles.inviteUrlText, { fontFamily: fonts.regular, color: colors.muted }]}
                  numberOfLines={1}
                >
                  {inviteUrl || (isAr ? 'اضغط نسخ لإنشاء الرابط' : 'Tap Copy to generate link')}
                </Text>
                <View style={[styles.inviteActions, { flexDirection: rowDir }]}>
                  <Pressable
                    onPress={() => void handleCopyInvite()}
                    style={[styles.inviteBtn, { backgroundColor: colors.primarySoftBg }]}
                  >
                    <Copy size={15} color={colors.primary} />
                    <Text style={[styles.inviteBtnText, { fontFamily: fonts.semibold, color: colors.primary }]}>
                      {isAr ? 'نسخ' : 'Copy'}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void handleShareInvite()}
                    style={[styles.inviteBtn, { backgroundColor: colors.primarySoftBg }]}
                  >
                    <Share2 size={15} color={colors.primary} />
                    <Text style={[styles.inviteBtnText, { fontFamily: fonts.semibold, color: colors.primary }]}>
                      {isAr ? 'مشاركة' : 'Share'}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void handleResetInvite()}
                    style={[styles.inviteBtn, { backgroundColor: colors.dangerSoftBg }]}
                  >
                    <RefreshCw size={15} color={colors.danger} />
                    <Text style={[styles.inviteBtnText, { fontFamily: fonts.semibold, color: colors.danger }]}>
                      {isAr ? 'تجديد' : 'Reset'}
                    </Text>
                  </Pressable>
                </View>
              </>
            ) : null}
          </View>
        ) : null}

        {/* Members List */}
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.cardBorder, gap: 10 }]}>
          <View style={[styles.settingRow, { flexDirection: rowDir }]}>
            <Text style={[styles.sectionTitle, { fontFamily: fonts.bold, color: colors.ink }]}>
              {isAr
                ? `الأعضاء (${sortedParticipants.length}) · المشرفون (${adminCount}/3)`
                : `Members (${sortedParticipants.length}) · Admins (${adminCount}/3)`}
            </Text>
            {canAddMembers ? (
              <Pressable
                onPress={() => setAddModalOpen(true)}
                style={[styles.addMemberBtn, { flexDirection: rowDir, backgroundColor: colors.primarySoftBg }]}
              >
                <UserPlus size={15} color={colors.primary} />
                <Text style={[styles.addMemberText, { fontFamily: fonts.bold, color: colors.primary }]}>
                  {isAr ? 'إضافة' : 'Add'}
                </Text>
              </Pressable>
            ) : null}
          </View>

          {sortedParticipants.map((member) => {
            const isSelf = member.userId === currentUserId;
            const canManage =
              !isSelf &&
              Boolean(member.userId) &&
              (isOwner || (isAdmin && member.role === 'MEMBER'));
            return (
              <Pressable
                key={member.userId ?? member.username}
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
                  size={40}
                  fontFamily={fonts.bold}
                />
                <View style={{ flex: 1, alignItems: isAr ? 'flex-end' : 'flex-start' }}>
                  <Text style={[styles.memberName, { fontFamily: fonts.bold, color: colors.ink }]} numberOfLines={1}>
                    {isSelf ? (isAr ? `${member.displayName} (أنت)` : `${member.displayName} (You)`) : member.displayName}
                  </Text>
                  <Text style={[styles.memberSub, { fontFamily: fonts.regular, color: colors.muted }]} numberOfLines={1}>
                    @{member.username}
                  </Text>
                </View>
                {member.role === 'OWNER' ? (
                  <View style={[styles.rolePill, { backgroundColor: colors.primarySoftBg, flexDirection: rowDir }]}>
                    <Crown size={12} color={colors.primary} />
                    <Text style={[styles.roleText, { fontFamily: fonts.bold, color: colors.primary }]}>
                      {isAr ? 'المالك' : 'Owner'}
                    </Text>
                  </View>
                ) : member.role === 'ADMIN' ? (
                  <View style={[styles.rolePill, { backgroundColor: colors.primarySoftBg, flexDirection: rowDir }]}>
                    <Shield size={12} color={colors.primary} />
                    <Text style={[styles.roleText, { fontFamily: fonts.bold, color: colors.primary }]}>
                      {isAr ? 'مشرف' : 'Admin'}
                    </Text>
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </View>

        {/* Leave Group */}
        <Pressable
          onPress={handleLeaveGroup}
          style={[styles.leaveBtn, { flexDirection: rowDir, backgroundColor: colors.dangerSoftBg }]}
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
              style={[styles.smallBtn, { backgroundColor: colors.primary }]}
            >
              <Text style={[styles.smallBtnText, { fontFamily: fonts.bold, color: '#FFFFFF' }]}>
                {addingMembers ? '...' : isAr ? 'إضافة' : 'Add'}
              </Text>
            </Pressable>
          </View>

          <View style={{ padding: 16 }}>
            <View style={[styles.searchBox, { flexDirection: rowDir, backgroundColor: colors.searchBg, borderColor: colors.cardBorder }]}>
              <Search size={17} color={colors.muted} />
              <TextInput
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholder={isAr ? 'ابحث بالاسم أو اليوزر...' : 'Search by name or username...'}
                placeholderTextColor={colors.subtle}
                style={{ flex: 1, fontFamily: fonts.regular, color: colors.ink, textAlign: isAr ? 'right' : 'left' }}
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
                      borderRadius: 14,
                      borderWidth: 1,
                      backgroundColor: picked ? colors.primarySoftBg : colors.card,
                      borderColor: picked ? colors.primary : colors.cardBorder,
                    },
                  ]}
                >
                  <ChatAvatar uri={u.avatar} initials={getInitials(u.displayName)} size={40} fontFamily={fonts.bold} />
                  <View style={{ flex: 1, alignItems: isAr ? 'flex-end' : 'flex-start' }}>
                    <Text style={[styles.memberName, { fontFamily: fonts.bold, color: colors.ink }]}>{u.displayName}</Text>
                    <Text style={[styles.memberSub, { fontFamily: fonts.regular, color: colors.muted }]}>@{u.username}</Text>
                  </View>
                  {picked ? <Check size={18} color={colors.primary} /> : null}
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
  headerTitle: { fontSize: 17 },
  card: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 16,
  },
  avatarPlaceholder: {
    width: 84,
    height: 84,
    borderRadius: 42,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cameraBadge: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  groupTitle: { fontSize: 19, textAlign: 'center' },
  groupSub: { fontSize: 13 },
  groupDesc: { fontSize: 13, textAlign: 'center', marginTop: 4 },
  editPill: {
    marginTop: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
  },
  editPillText: { fontSize: 12.5 },
  editInput: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
  },
  editActions: { gap: 8, justifyContent: 'flex-end' },
  smallBtn: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 12,
  },
  smallBtnText: { fontSize: 13 },
  sectionTitle: { fontSize: 15 },
  settingRow: {
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  settingLabel: { fontSize: 14, flex: 1 },
  iconLabelRow: { alignItems: 'center', gap: 6 },
  inviteUrlText: { fontSize: 12.5 },
  inviteActions: { gap: 8 },
  inviteBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    borderRadius: 12,
  },
  inviteBtnText: { fontSize: 12.5 },
  addMemberBtn: {
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 12,
  },
  addMemberText: { fontSize: 12.5 },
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
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
  },
  roleText: { fontSize: 11 },
  leaveBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
    borderRadius: 16,
  },
  leaveText: { fontSize: 15 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'flex-end',
  },
  sheetCard: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 20,
    gap: 12,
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
});
