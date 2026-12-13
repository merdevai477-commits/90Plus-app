import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useAuth } from '@clerk/clerk-expo';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft, ChevronRight, Users } from 'lucide-react-native';

import { ChatAvatar } from '../../../components/messages/ChatAvatar';
import { useMessagesTheme } from '../../../components/messages/messagesTheme';
import { MessagesApi, type DmGroupInvitePreviewDTO } from '../../../services/messagesApi';
import { toastManager } from '../../../services/toastManager';
import { useTranslation } from '../../../src/i18n';
import { getInitials, useMessagesStore } from '../../../stores/useMessagesStore';

export default function JoinGroupInviteScreen() {
  const { code } = useLocalSearchParams<{ code: string }>();
  const inviteCode = Array.isArray(code) ? code[0] : code;
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { getToken, isLoaded, isSignedIn } = useAuth();
  const { language } = useTranslation();
  const isAr = language === 'ar';
  const { colors, isDark } = useMessagesTheme();

  const joinGroupByInvite = useMessagesStore((s) => s.joinGroupByInvite);
  const [preview, setPreview] = useState<DmGroupInvitePreviewDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;

  const BackIcon = isAr ? ChevronRight : ChevronLeft;
  const fonts = {
    regular: isAr ? 'Cairo_400Regular' : 'Inter_400Regular',
    medium: isAr ? 'Cairo_500Medium' : 'Inter_500Medium',
    semibold: isAr ? 'Cairo_600SemiBold' : 'Inter_600SemiBold',
    bold: isAr ? 'Cairo_700Bold' : 'Inter_700Bold',
  };

  useEffect(() => {
    if (!isLoaded || !isSignedIn || !inviteCode) return;
    let cancelled = false;
    setLoading(true);
    setErrorMsg(null);
    void MessagesApi.previewGroupInvite((opts) => getTokenRef.current(opts), inviteCode)
      .then((res) => {
        if (!cancelled) setPreview(res);
      })
      .catch((err: any) => {
        if (!cancelled) {
          setErrorMsg(
            err?.message || (isAr ? 'رابط الدعوة غير صالح أو معطل' : 'Invite link is invalid or disabled'),
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [inviteCode, isAr, isLoaded, isSignedIn]);

  const handleJoin = async () => {
    if (!inviteCode || joining) return;
    setJoining(true);
    try {
      const convId = await joinGroupByInvite(inviteCode);
      router.replace({ pathname: '/messages/[id]', params: { id: convId } });
    } catch (err: any) {
      toastManager.showError(
        isAr ? 'تعذر الانضمام' : 'Cannot Join',
        err?.message || (isAr ? 'فشل الانضمام للمجموعة' : 'Failed to join group'),
      );
    } finally {
      setJoining(false);
    }
  };

  return (
    <View style={[styles.root, { backgroundColor: colors.bg, paddingTop: insets.top + 10 }]}>
      <StatusBar barStyle={colors.statusBar} />
      <View style={styles.topRow}>
        <Pressable onPress={() => router.back()} hitSlop={10} style={{ padding: 6 }}>
          <BackIcon size={24} color={colors.ink} />
        </Pressable>
      </View>

      <View style={styles.center}>
        {loading ? (
          <ActivityIndicator size="large" color={colors.primary} />
        ) : errorMsg || !preview ? (
          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.cardBorder }]}>
            <Text style={[styles.title, { fontFamily: fonts.bold, color: colors.ink }]}>
              {isAr ? 'رابط غير صالح' : 'Invalid Invite'}
            </Text>
            <Text style={[styles.sub, { fontFamily: fonts.regular, color: colors.muted }]}>
              {errorMsg}
            </Text>
          </View>
        ) : (
          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.cardBorder }]}>
            {preview.avatar ? (
              <ChatAvatar
                uri={preview.avatar}
                initials={getInitials(preview.title)}
                size={80}
                fontFamily={fonts.bold}
              />
            ) : (
              <View
                style={[
                  styles.avatarCircle,
                  { backgroundColor: isDark ? 'rgba(139, 92, 246, 0.2)' : '#F3EDFF' },
                ]}
              >
                <Users size={34} color={colors.primary} />
              </View>
            )}

            <Text style={[styles.title, { fontFamily: fonts.bold, color: colors.ink }]}>
              {preview.title}
            </Text>
            <Text style={[styles.sub, { fontFamily: fonts.medium, color: colors.muted }]}>
              {`${preview.memberCount} / ${preview.maxMembers} ${isAr ? 'عضو' : 'members'}`}
            </Text>
            {preview.description ? (
              <Text style={[styles.desc, { fontFamily: fonts.regular, color: colors.muted }]}>
                {preview.description}
              </Text>
            ) : null}

            <Pressable
              onPress={() => void handleJoin()}
              disabled={joining}
              style={[styles.joinBtn, { backgroundColor: colors.primary, opacity: joining ? 0.65 : 1 }]}
            >
              {joining ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <Text style={[styles.joinBtnText, { fontFamily: fonts.bold }]}>
                  {preview.alreadyMember
                    ? isAr
                      ? 'فتح المجموعة'
                      : 'Open Group'
                    : isAr
                      ? 'انضمام للمجموعة'
                      : 'Join Group'}
                </Text>
              )}
            </Pressable>
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  topRow: { paddingHorizontal: 14 },
  center: { flex: 1, justifyContent: 'center', padding: 24 },
  card: {
    borderRadius: 24,
    borderWidth: 1,
    padding: 24,
    alignItems: 'center',
    gap: 10,
  },
  avatarCircle: {
    width: 80,
    height: 80,
    borderRadius: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { fontSize: 20, textAlign: 'center', marginTop: 4 },
  sub: { fontSize: 13.5, textAlign: 'center' },
  desc: { fontSize: 13.5, textAlign: 'center', marginTop: 4 },
  joinBtn: {
    marginTop: 12,
    width: '100%',
    paddingVertical: 14,
    borderRadius: 16,
    alignItems: 'center',
  },
  joinBtnText: { color: '#FFFFFF', fontSize: 15 },
});
