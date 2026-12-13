import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useAuth } from '@clerk/clerk-expo';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { Check, ChevronLeft, ChevronRight, Search, Users, X } from 'lucide-react-native';

import { ChatAvatar } from '../../components/messages/ChatAvatar';
import { useMessagesTheme } from '../../components/messages/messagesTheme';
import { MessagesApi, type ClerkSearchUserDTO } from '../../services/messagesApi';
import { toastManager } from '../../services/toastManager';
import { useTranslation } from '../../src/i18n';
import { getInitials, useMessagesStore } from '../../stores/useMessagesStore';

const MAX_GROUP_OTHER_MEMBERS = 199;

interface SelectableUser {
  id: string;
  username: string;
  displayName: string;
  avatar: string | null;
}

export default function NewGroupScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { getToken } = useAuth();
  const { language } = useTranslation();
  const isAr = language === 'ar';
  const { colors, isDark } = useMessagesTheme();

  const suggestedUsers = useMessagesStore((s) => s.suggestedUsers);
  const loadSuggestions = useMessagesStore((s) => s.loadSuggestions);
  const createGroupConversation = useMessagesStore((s) => s.createGroupConversation);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [query, setQuery] = useState('');
  const [remoteUsers, setRemoteUsers] = useState<ClerkSearchUserDTO[]>([]);
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState<Record<string, SelectableUser>>({});
  const [creating, setCreating] = useState(false);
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
    if (suggestedUsers.length === 0) {
      void loadSuggestions();
    }
  }, [loadSuggestions, suggestedUsers.length]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setRemoteUsers([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(() => {
      void MessagesApi.searchUsers((opts) => getTokenRef.current(opts), q, 20)
        .then((users) => {
          if (!cancelled) setRemoteUsers(users);
        })
        .catch(() => {
          if (!cancelled) setRemoteUsers([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 280);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  const candidates = useMemo<SelectableUser[]>(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<string, SelectableUser>();
    for (const u of suggestedUsers) {
      if (
        !q ||
        u.displayName.toLowerCase().includes(q) ||
        u.username.toLowerCase().includes(q)
      ) {
        map.set(u.id, {
          id: u.id,
          username: u.username,
          displayName: u.displayName,
          avatar: u.avatar,
        });
      }
    }
    for (const u of remoteUsers) {
      if (!map.has(u.id)) {
        map.set(u.id, {
          id: u.id,
          username: u.username,
          displayName: u.displayName || u.username,
          avatar: u.avatar,
        });
      }
    }
    return Array.from(map.values());
  }, [query, remoteUsers, suggestedUsers]);

  const selectedList = useMemo(() => Object.values(selected), [selected]);

  const toggleUser = (user: SelectableUser) => {
    void Haptics.selectionAsync();
    setSelected((prev) => {
      if (prev[user.id]) {
        const next = { ...prev };
        delete next[user.id];
        return next;
      }
      if (Object.keys(prev).length >= MAX_GROUP_OTHER_MEMBERS) {
        toastManager.showError(
          isAr ? 'الحد الأقصى' : 'Limit reached',
          isAr ? 'الحد الأقصى للمجموعة هو 200 عضو' : 'Group limit is 200 members',
        );
        return prev;
      }
      return { ...prev, [user.id]: user };
    });
  };

  const handleCreate = async () => {
    const trimmedTitle = title.trim();
    if (!trimmedTitle || creating) return;
    setCreating(true);
    try {
      const convId = await createGroupConversation(
        trimmedTitle,
        selectedList.map((u) => u.id),
        description.trim() || undefined,
      );
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.replace({ pathname: '/messages/[id]', params: { id: convId } });
    } catch (err: any) {
      toastManager.showError(
        isAr ? 'خطأ' : 'Error',
        err?.message || (isAr ? 'تعذر إنشاء المجموعة' : 'Failed to create group'),
      );
    } finally {
      setCreating(false);
    }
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
            borderBottomColor: colors.headerBorder,
            backgroundColor: colors.headerBg,
          },
        ]}
      >
        <Pressable onPress={() => router.back()} hitSlop={10} style={styles.backBtn}>
          <BackIcon size={24} color={colors.ink} />
        </Pressable>
        <Text style={[styles.headerTitle, { fontFamily: fonts.bold, color: colors.ink }]}>
          {isAr ? 'مجموعة جديدة' : 'New Group'}
        </Text>
        <Pressable
          onPress={() => void handleCreate()}
          disabled={!title.trim() || creating}
          style={[
            styles.createBtn,
            {
              backgroundColor: title.trim() ? colors.primary : colors.primarySoftBg,
              opacity: creating ? 0.6 : 1,
            },
          ]}
        >
          {creating ? (
            <ActivityIndicator size="small" color="#FFFFFF" />
          ) : (
            <Text
              style={[
                styles.createBtnText,
                { fontFamily: fonts.bold, color: title.trim() ? '#FFFFFF' : colors.muted },
              ]}
            >
              {isAr ? 'إنشاء' : 'Create'}
            </Text>
          )}
        </Pressable>
      </View>

      <View style={styles.metaSection}>
        <View style={[styles.metaRow, { flexDirection: rowDir }]}>
          <View
            style={[
              styles.groupIconCircle,
              { backgroundColor: isDark ? 'rgba(139, 92, 246, 0.2)' : '#F3EDFF' },
            ]}
          >
            <Users size={24} color={colors.primary} />
          </View>
          <View style={{ flex: 1, gap: 8 }}>
            <TextInput
              value={title}
              onChangeText={setTitle}
              maxLength={80}
              placeholder={isAr ? 'اسم المجموعة (مطلوب)...' : 'Group name (required)...'}
              placeholderTextColor={colors.subtle}
              style={[
                styles.inputBox,
                {
                  fontFamily: fonts.semibold,
                  color: colors.ink,
                  backgroundColor: colors.card,
                  borderColor: colors.cardBorder,
                  textAlign: isAr ? 'right' : 'left',
                },
              ]}
            />
            <TextInput
              value={description}
              onChangeText={setDescription}
              maxLength={300}
              placeholder={isAr ? 'وصف المجموعة (اختياري)...' : 'Group description (optional)...'}
              placeholderTextColor={colors.subtle}
              style={[
                styles.inputBox,
                {
                  fontFamily: fonts.regular,
                  color: colors.ink,
                  backgroundColor: colors.card,
                  borderColor: colors.cardBorder,
                  textAlign: isAr ? 'right' : 'left',
                },
              ]}
            />
          </View>
        </View>

        <Text style={[styles.countHint, { fontFamily: fonts.medium, color: colors.muted, textAlign: isAr ? 'right' : 'left' }]}>
          {isAr
            ? `الأعضاء المحددين: ${selectedList.length + 1} / 200`
            : `Selected members: ${selectedList.length + 1} / 200`}
        </Text>

        {selectedList.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={[styles.chipsRow, { flexDirection: rowDir }]}
          >
            {selectedList.map((u) => (
              <Pressable
                key={u.id}
                onPress={() => toggleUser(u)}
                style={[
                  styles.selectedChip,
                  {
                    flexDirection: rowDir,
                    backgroundColor: colors.primarySoftBg,
                    borderColor: colors.cardBorder,
                  },
                ]}
              >
                <Text style={[styles.chipName, { fontFamily: fonts.semibold, color: colors.primary }]} numberOfLines={1}>
                  {u.displayName}
                </Text>
                <X size={13} color={colors.primary} />
              </Pressable>
            ))}
          </ScrollView>
        ) : null}

        <View
          style={[
            styles.searchBox,
            {
              flexDirection: rowDir,
              backgroundColor: colors.searchBg,
              borderColor: colors.cardBorder,
            },
          ]}
        >
          <Search size={17} color={colors.muted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={isAr ? 'ابحث عن أعضاء لإضافتهم...' : 'Search members to add...'}
            placeholderTextColor={colors.subtle}
            style={[
              styles.searchInput,
              { fontFamily: fonts.regular, color: colors.ink, textAlign: isAr ? 'right' : 'left' },
            ]}
          />
          {searching ? <ActivityIndicator size="small" color={colors.primary} /> : null}
        </View>
      </View>

      <FlatList
        data={candidates}
        keyExtractor={(item) => item.id}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: insets.bottom + 24, gap: 8 }}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item }) => {
          const isPicked = Boolean(selected[item.id]);
          return (
            <Pressable
              onPress={() => toggleUser(item)}
              style={[
                styles.userRow,
                {
                  flexDirection: rowDir,
                  backgroundColor: isPicked ? colors.primarySoftBg : colors.card,
                  borderColor: isPicked ? colors.primary : colors.cardBorder,
                },
              ]}
            >
              <ChatAvatar
                uri={item.avatar}
                initials={getInitials(item.displayName)}
                size={44}
                fontFamily={fonts.bold}
              />
              <View style={{ flex: 1, alignItems: isAr ? 'flex-end' : 'flex-start' }}>
                <Text style={[styles.userName, { fontFamily: fonts.bold, color: colors.ink }]} numberOfLines={1}>
                  {item.displayName}
                </Text>
                <Text style={[styles.userSub, { fontFamily: fonts.regular, color: colors.muted }]} numberOfLines={1}>
                  @{item.username}
                </Text>
              </View>
              <View
                style={[
                  styles.checkCircle,
                  {
                    backgroundColor: isPicked ? colors.primary : 'transparent',
                    borderColor: isPicked ? colors.primary : colors.subtle,
                  },
                ]}
              >
                {isPicked ? <Check size={14} color="#FFFFFF" strokeWidth={3} /> : null}
              </View>
            </Pressable>
          );
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    paddingHorizontal: 14,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  backBtn: { padding: 4 },
  headerTitle: { fontSize: 17, flex: 1, textAlign: 'center' },
  createBtn: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 16,
    minWidth: 68,
    alignItems: 'center',
  },
  createBtnText: { fontSize: 13 },
  metaSection: { padding: 16, gap: 12 },
  metaRow: { alignItems: 'center', gap: 12 },
  groupIconCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  inputBox: {
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
  },
  countHint: { fontSize: 12 },
  chipsRow: { gap: 8, paddingVertical: 2 },
  selectedChip: {
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    maxWidth: 140,
  },
  chipName: { fontSize: 12 },
  searchBox: {
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  searchInput: { flex: 1, fontSize: 14, paddingVertical: 2 },
  userRow: {
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  userName: { fontSize: 14.5 },
  userSub: { fontSize: 12 },
  checkCircle: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1.8,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
