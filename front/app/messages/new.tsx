import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useAuth } from '@clerk/clerk-expo';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react-native';

import { ChatAvatar } from '../../components/messages/ChatAvatar';
import { ChatUserBadges } from '../../components/messages/ChatUserBadges';
import { useMessagesTheme } from '../../components/messages/messagesTheme';
import { MessagesApi, type ClerkSearchUserDTO } from '../../services/messagesApi';
import { toastManager } from '../../services/toastManager';
import { useTranslation } from '../../src/i18n';
import { getInitials, useMessagesStore } from '../../stores/useMessagesStore';
import { getAppFont } from '../../utils/fontSetup';

export default function NewMessageScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { getToken, isSignedIn } = useAuth();
  const { language } = useTranslation();
  const isAr = language === 'ar';
  const { colors, isDark } = useMessagesTheme();
  const currentUserId = useMessagesStore((s) => s.currentUserId);
  const suggestedUsers = useMessagesStore((s) => s.suggestedUsers);
  const loadingSuggestions = useMessagesStore((s) => s.loadingSuggestions);
  const initSession = useMessagesStore((s) => s.initSession);
  const loadSuggestions = useMessagesStore((s) => s.loadSuggestions);
  const openOrCreateConversation = useMessagesStore((s) => s.openOrCreateConversation);

  const [query, setQuery] = useState('');
  const [searchUsers, setSearchUsers] = useState<ClerkSearchUserDTO[]>([]);
  const [searching, setSearching] = useState(false);
  const getTokenRef = useRef(getToken);
  useEffect(() => {
    getTokenRef.current = getToken;
  }, [getToken]);

  const fonts = useMemo(
    () => ({
      regular: getAppFont(400, language),
      semibold: getAppFont(600, language),
      bold: getAppFont(700, language),
    }),
    [language],
  );

  useEffect(() => {
    if (!isSignedIn) return;
    void initSession((opts) => getTokenRef.current(opts)).then(() => {
      void loadSuggestions();
    });
  }, [initSession, isSignedIn, loadSuggestions]);

  useEffect(() => {
    const q = query.trim();
    if (!isSignedIn || q.length < 2) {
      setSearchUsers([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(() => {
      void MessagesApi.searchUsers((opts) => getTokenRef.current(opts), q, 15)
        .then((list) => {
          if (!cancelled) setSearchUsers(list.filter((u) => u.id !== currentUserId));
        })
        .catch(() => {
          if (!cancelled) setSearchUsers([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [currentUserId, isSignedIn, query]);

  const users = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return suggestedUsers;
    const localMatches = suggestedUsers.filter(
      (u) =>
        u.displayName.toLowerCase().includes(q) ||
        u.username.toLowerCase().includes(q),
    );
    const seen = new Set(localMatches.map((u) => u.id));
    const merged: Array<ClerkSearchUserDTO & { isOnline?: boolean }> = [...localMatches];
    for (const s of searchUsers) {
      if (!seen.has(s.id)) {
        seen.add(s.id);
        merged.push(s);
      }
    }
    return merged;
  }, [query, searchUsers, suggestedUsers]);

  const rowDir = isAr ? ('row-reverse' as const) : ('row' as const);
  const BackIcon = isAr ? ChevronRight : ChevronLeft;

  const handleSelectUser = useCallback(
    async (user: ClerkSearchUserDTO) => {
      try {
        const conversationId = await openOrCreateConversation(user.id);
        router.replace({ pathname: '/messages/[id]', params: { id: conversationId } });
      } catch {
        toastManager.showError(
          isAr ? 'خطأ' : 'Error',
          isAr ? 'تعذر بدء المحادثة' : 'Failed to start conversation',
        );
      }
    },
    [isAr, openOrCreateConversation, router],
  );

  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <StatusBar barStyle={colors.statusBar} />

      <View
        style={[
          styles.header,
          { paddingTop: insets.top + 10, flexDirection: rowDir },
        ]}
      >
        <Pressable
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)/messages'))}
          hitSlop={12}
          style={styles.backBtn}
        >
          <BackIcon size={24} color={colors.ink} />
        </Pressable>
        <Text style={[styles.title, { fontFamily: fonts.bold, color: colors.ink }]}>
          {isAr ? 'محادثة جديدة' : 'New Chat'}
        </Text>
      </View>

      <View style={styles.searchWrap}>
        <View
          style={[
            styles.searchBox,
            {
              flexDirection: rowDir,
              backgroundColor: colors.searchBg,
              borderColor: colors.cardBorder,
            },
            !isDark && styles.shadowLight,
          ]}
        >
          <Search size={18} color={colors.muted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={isAr ? 'بحث عن اسم أو مستخدم...' : 'Search by name or username...'}
            placeholderTextColor={colors.subtle}
            autoFocus={false}
            style={[
              styles.searchInput,
              {
                fontFamily: fonts.regular,
                color: colors.ink,
                textAlign: isAr ? 'right' : 'left',
              },
            ]}
          />
        </View>
      </View>

      <Text
        style={[
          styles.sectionTitle,
          {
            fontFamily: fonts.bold,
            color: colors.ink,
            textAlign: isAr ? 'right' : 'left',
          },
        ]}
      >
        {isAr ? 'مقترح لك' : 'Suggested for you'}
      </Text>

      <FlatList
        data={users}
        keyExtractor={(item) => item.id}
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingBottom: insets.bottom + 24,
          gap: 12,
        }}
        showsVerticalScrollIndicator={false}
        ListEmptyComponent={
          searching || loadingSuggestions ? (
            <ActivityIndicator color={colors.primary} style={{ marginTop: 24 }} />
          ) : null
        }
        renderItem={({ item }) => {
          const displayName = (item.displayName || item.username || 'User').trim();
          return (
            <Pressable
              onPress={() => void handleSelectUser(item)}
              style={[
                styles.card,
                {
                  flexDirection: rowDir,
                  backgroundColor: colors.card,
                  borderColor: colors.cardBorder,
                },
                !isDark && styles.shadowLight,
              ]}
            >
              <ChatAvatar
                uri={item.avatar}
                initials={getInitials(displayName)}
                size={46}
                isOnline={false}
                ringColor={colors.card}
                fontFamily={fonts.bold}
              />
              <View style={[styles.meta, { alignItems: isAr ? 'flex-end' : 'flex-start' }]}>
                <View style={[styles.nameRow, { flexDirection: rowDir }]}>
                  <Text style={[styles.name, { fontFamily: fonts.bold, color: colors.ink }]}>
                    {displayName}
                  </Text>
                  <ChatUserBadges user={item} isAr={isAr} size={15} />
                </View>
                <Text style={[styles.status, { fontFamily: fonts.regular, color: colors.muted }]}>
                  @{item.username}
                </Text>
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
    paddingHorizontal: 16,
    paddingBottom: 14,
    alignItems: 'center',
    gap: 10,
  },
  backBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 22,
    fontWeight: '700',
  },
  searchWrap: {
    paddingHorizontal: 16,
    marginBottom: 18,
  },
  searchBox: {
    height: 48,
    borderRadius: 24,
    paddingHorizontal: 16,
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    paddingVertical: 0,
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: '700',
    paddingHorizontal: 20,
    marginBottom: 12,
  },
  card: {
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 14,
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
  },
  shadowLight: {
    shadowColor: '#8B5CF6',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 8,
    elevation: 2,
  },
  meta: {
    flex: 1,
    gap: 3,
  },
  nameRow: {
    alignItems: 'center',
    gap: 5,
  },
  name: {
    fontSize: 15,
    fontWeight: '700',
  },
  status: {
    fontSize: 12,
  },
});
