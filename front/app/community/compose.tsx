import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import * as ImagePicker from 'expo-image-picker';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { FadeIn, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { AtSign, BarChart3, Hash, RotateCcw, ShieldAlert, X } from 'lucide-react-native';

import { CommunityAvatar } from '../../components/community/CommunityAvatar';
import { ConfirmSheet } from '../../components/community/ConfirmSheet';
import { KeyboardDock } from '../../components/community/KeyboardDock';
import { MentionSuggestions } from '../../components/community/MentionSuggestions';
import { PageSuggestions } from '../../components/community/PageSuggestions';
import { filterPages, type AppPage } from '../../components/community/pageLinks';
import { activeMentionQuery, activeSlashQuery, everyoneSuggestionMatches, isArabicText } from '../../components/community/richTextParse';
import { communityErrorMessage, fillTemplate, isImageRejected } from '../../components/community/format';
import { CI, POST_IMAGE_RADIUS } from '../../components/community/theme';
import {
  cancelAllImageUploads,
  cancelImageUpload,
  imageDraftKey,
  listImageDrafts,
  MAX_POST_IMAGES,
  newClientId,
  nextImageSlot,
  publishPost,
  startImageUpload,
  usePublishStore,
  waitForAllImageUploads,
} from '../../hooks/community/publishQueue';
import { findPost, updatePostEverywhere } from '../../hooks/community/communityCache';
import { useCommunityMe } from '../../hooks/community/useCommunityMe';
import { useCommunityToken } from '../../hooks/community/useCommunityFeed';
import { useMentionSearch } from '../../hooks/community/useMentionSearch';
import { CommunityThemeProvider, useCommunityTheme } from '../../hooks/useCommunityTheme';
import { communityApi, postImages, type CommunityAuthor } from '../../services/community.api';
import { toastManager } from '../../services/toastManager';
import { useTranslation } from '../../src/i18n';
import { getAppFont } from '../../utils/fontSetup';

const MAX_LEN = 2000;
const WARN_AT = 200;

function UploadBar({ progress, accent }: { progress: number; accent: string }) {
  const value = useSharedValue(progress);
  useEffect(() => {
    value.value = withTiming(progress, { duration: 220 });
  }, [progress, value]);
  const style = useAnimatedStyle(() => ({ width: `${value.value * 100}%` }));
  return (
    <View style={styles.barTrack}>
      <Animated.View style={[styles.barFill, { backgroundColor: accent }, style]} />
    </View>
  );
}

function insertAt(text: string, caret: number, insert: string): { next: string; caret: number } {
  const next = `${text.slice(0, caret)}${insert}${text.slice(caret)}`.slice(0, MAX_LEN);
  return { next, caret: Math.min(MAX_LEN, caret + insert.length) };
}

function ComposeScreenInner() {
  const router = useRouter();
  const qc = useQueryClient();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { t, language } = useTranslation();
  const s = t.community;
  const isAr = language === 'ar';
  const { colors, isDark } = useCommunityTheme();
  const getToken = useCommunityToken();
  const me = useCommunityMe();
  const params = useLocalSearchParams<{ restore?: string; photo?: string; text?: string; edit?: string; poll?: string }>();
  const editId = typeof params.edit === 'string' && params.edit ? params.edit : null;
  const editing = !!editId;
  const existing = editId ? findPost(qc, editId) : undefined;
  const editingPoll = editing && existing?.kind === 'TEAM_POLL';

  const [clientId] = useState(() => {
    const restoring = params.restore && usePublishStore.getState().pending.find((p) => p.clientId === params.restore);
    return restoring ? restoring.clientId : newClientId();
  });
  const [postKind, setPostKind] = useState<'TEXT' | 'TEAM_POLL'>(() => {
    if (existing?.kind === 'TEAM_POLL') return 'TEAM_POLL';
    const pending = usePublishStore.getState().pending.find((x) => x.clientId === params.restore);
    if (pending?.kind === 'TEAM_POLL') return 'TEAM_POLL';
    if (params.poll === '1') return 'TEAM_POLL';
    return 'TEXT';
  });
  const [text, setText] = useState(() => {
    const pending = usePublishStore.getState().pending.find((x) => x.clientId === params.restore);
    if (pending) return pending.content;
    if (existing?.content) return existing.content;
    return typeof params.text === 'string' && params.text ? params.text : '';
  });
  const [options, setOptions] = useState<string[]>(() => {
    const pending = usePublishStore.getState().pending.find((x) => x.clientId === params.restore);
    const saved = pending?.pollOptions?.filter(Boolean);
    if (saved && saved.length >= 2) return saved;
    const fromPost = existing?.poll?.options?.map((option) => option.label).filter(Boolean);
    if (fromPost && fromPost.length >= 2) return fromPost;
    return [pending?.pollOptionA ?? existing?.poll?.optionA ?? '', pending?.pollOptionB ?? existing?.poll?.optionB ?? ''];
  });
  const [caret, setCaret] = useState(0);
  const [keepRemoteImages, setKeepRemoteImages] = useState(() => postImages(existing ?? { image: null, images: [] }));
  const [saving, setSaving] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const draftsMap = usePublishStore((st) => st.drafts);
  const imageDrafts = useMemo(() => listImageDrafts(clientId), [clientId, draftsMap]);
  const inputRef = useRef<TextInput>(null);
  const published = useRef(false);

  const fonts = useMemo(
    () => ({ regular: getAppFont(400, language), medium: getAppFont(500, language), semibold: getAppFont(600, language) }),
    [language],
  );

  useEffect(() => {
    if (params.restore) usePublishStore.getState().removePending(params.restore);
  }, [params.restore]);

  const pickImage = useCallback(async () => {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) return;
      const localCount = imageDrafts.length;
      const remoteCount = localCount ? 0 : keepRemoteImages.length;
      const remaining = Math.max(0, MAX_POST_IMAGES - localCount - remoteCount);
      if (remaining <= 0) {
        toastManager.showError(
          s.addPhoto,
          (s.maxPhotosHint || 'Max {n} photos').replace('{n}', String(MAX_POST_IMAGES)),
        );
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 1,
        allowsEditing: false,
        allowsMultipleSelection: true,
        selectionLimit: remaining,
      });
      if (result.canceled || !result.assets?.length) return;
      if (keepRemoteImages.length) setKeepRemoteImages([]);
      for (const asset of result.assets.slice(0, remaining)) {
        const slot = nextImageSlot(clientId);
        if (slot == null) break;
        startImageUpload(getToken, imageDraftKey(clientId, slot), {
          uri: asset.uri,
          width: asset.width || 1080,
          height: asset.height || 1080,
        });
      }
    } catch {
      toastManager.showError(s.addPhoto, s.imageFailed);
    }
  }, [clientId, getToken, imageDrafts.length, keepRemoteImages.length, s.addPhoto, s.imageFailed, s.maxPhotosHint]);

  useEffect(() => {
    if (params.photo === '1' && !params.restore) {
      const id = setTimeout(() => void pickImage(), 250);
      return () => clearTimeout(id);
    }
    if (
      typeof params.photo === 'string' &&
      params.photo.length > 4 &&
      params.photo !== '1' &&
      !params.restore
    ) {
      const slot = nextImageSlot(clientId);
      if (slot != null) {
        startImageUpload(getToken, imageDraftKey(clientId, slot), {
          uri: params.photo,
          width: 1080,
          height: 1440,
        });
      }
      return;
    }
    const id = setTimeout(() => inputRef.current?.focus(), 350);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const isPollMode = postKind === 'TEAM_POLL';
  const hasLocalImage = imageDrafts.length > 0;
  const photoCount = hasLocalImage ? imageDrafts.length : keepRemoteImages.length;
  const hasImage = !isPollMode && photoCount > 0;
  const canAddMorePhotos = !isPollMode && photoCount < MAX_POST_IMAGES;
  const trimmed = text.trim();
  const trimmedOptions = options.map((option) => option.trim());
  const teamsReady =
    trimmedOptions.length >= 2 &&
    trimmedOptions.every(Boolean) &&
    new Set(trimmedOptions.map((option) => option.toLowerCase())).size === trimmedOptions.length;
  const existingPhotoCount = postImages(existing ?? { image: null, images: [] }).length;
  const dirty =
    !editing ||
    trimmed !== (existing?.content ?? '').trim() ||
    (!editingPoll && hasLocalImage) ||
    (keepRemoteImages.length !== existingPhotoCount && !isPollMode);
  const hasContent = isPollMode ? teamsReady || trimmed.length > 0 : trimmed.length > 0 || hasImage;
  const overLimit = text.length > MAX_LEN;
  const canPost = isPollMode
    ? teamsReady && !overLimit && !saving && (!editing || dirty)
    : (trimmed.length > 0 || hasImage) && !overLimit && !saving && (!editing || dirty);

  const leave = useCallback(() => {
    if (!published.current) cancelAllImageUploads(clientId);
    router.back();
  }, [clientId, router]);

  const confirmLeave = useCallback(() => {
    if (!hasContent || (editing && !dirty)) {
      leave();
      return true;
    }
    setDiscardOpen(true);
    return true;
  }, [dirty, editing, hasContent, leave]);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', confirmLeave);
    return () => sub.remove();
  }, [confirmLeave]);

  const applyInsert = useCallback(
    (token: string) => {
      const { next, caret: pos } = insertAt(text, caret, token);
      setText(next);
      setCaret(pos);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.setNativeProps({ selection: { start: pos, end: pos } });
      });
    },
    [caret, text],
  );

  const saveEdit = useCallback(async () => {
    if (!editId || !canPost) return;
    setSaving(true);
    try {
      let mediaIds: string[] | undefined;
      if (imageDrafts.length) {
        for (const row of imageDrafts) {
          if (row.draft.status === 'failed' || !row.draft.media) {
            startImageUpload(getToken, row.key, row.draft.local);
          }
        }
        mediaIds = (await waitForAllImageUploads(clientId)).map((media) => media.id);
      }
      const removeImage = !keepRemoteImages.length && !imageDrafts.length && existingPhotoCount > 0;
      const post = await communityApi.updatePost(getToken, editId, {
        content: trimmed,
        ...(mediaIds?.length ? { mediaId: mediaIds[0], mediaIds } : {}),
        ...(removeImage ? { removeImage: true } : {}),
      });
      updatePostEverywhere(qc, editId, () => post);
      qc.setQueryData(['community', 'post', editId], post);
      cancelAllImageUploads(clientId);
      published.current = true;
      toastManager.showSuccess(s.posted, '');
      router.back();
    } catch (err) {
      toastManager.showError(s.failedToPost, communityErrorMessage(err, s));
    } finally {
      setSaving(false);
    }
  }, [
    canPost,
    clientId,
    editId,
    existingPhotoCount,
    getToken,
    imageDrafts,
    keepRemoteImages.length,
    qc,
    router,
    s,
    trimmed,
  ]);

  const post = useCallback(() => {
    if (!canPost) return;
    if (editing) {
      void saveEdit();
      return;
    }
    published.current = true;
    if (isPollMode) {
      publishPost({
        getToken,
        queryClient: qc,
        clientId,
        content: trimmed,
        kind: 'TEAM_POLL',
        pollOptionA: trimmedOptions[0],
        pollOptionB: trimmedOptions[1],
        pollOptions: trimmedOptions,
        author: me,
      });
    } else {
      publishPost({ getToken, queryClient: qc, clientId, content: trimmed, author: me });
    }
    router.back();
  }, [canPost, clientId, editing, getToken, isPollMode, me, qc, router, saveEdit, trimmed, trimmedOptions]);

  const mention = activeMentionQuery(text, caret);
  const slash = mention ? null : activeSlashQuery(text, caret);
  const pages = slash ? filterPages(slash.query) : [];
  const { results, loading } = useMentionSearch(mention ? mention.query : null);
  const showEveryone = !!mention && everyoneSuggestionMatches(mention.query);
  const insertToken = useCallback(
    (start: number, token: string) => {
      const next = `${text.slice(0, start)}${token} ${text.slice(caret)}`;
      setText(next);
      const pos = start + token.length + 1;
      setCaret(pos);
      requestAnimationFrame(() => inputRef.current?.setNativeProps({ selection: { start: pos, end: pos } }));
    },
    [caret, text],
  );
  const pickMention = useCallback(
    (u: CommunityAuthor) => {
      if (!mention) return;
      insertToken(mention.start, `@${u.username}`);
    },
    [insertToken, mention],
  );
  const pickPage = useCallback(
    (page: AppPage) => {
      if (!slash) return;
      insertToken(slash.start, page.insert ?? `/${page.token}`);
    },
    [insertToken, slash],
  );

  const previewW = Math.min(width, 640) - 40;
  const previewItems = hasLocalImage
    ? imageDrafts.map((row) => ({
        key: row.key,
        uri: row.draft.local.uri,
        draft: row.draft,
        width: row.draft.local.width,
        height: row.draft.local.height,
      }))
    : keepRemoteImages.map((img, index) => ({
        key: `remote-${index}`,
        uri: img.url,
        draft: null as null,
        width: img.width,
        height: img.height,
      }));
  const thumbW =
    previewItems.length > 1 ? Math.floor((previewW - 8 * (previewItems.length - 1)) / previewItems.length) : previewW;
  const left = MAX_LEN - text.length;
  const textAlign = text ? (isArabicText(text) ? 'right' : 'left') : isAr ? 'right' : 'left';
  const name = me.displayName || me.username;
  const title = editing ? s.editPostTitle : s.composerTitle;
  const cta = editing ? s.save : s.post;

  return (
    <View style={[styles.root, { paddingTop: insets.top, backgroundColor: colors.screen }]}>
      <StatusBar barStyle={colors.statusBar === 'dark' ? 'dark-content' : 'light-content'} />
      <View style={[styles.topBar, { flexDirection: 'row', backgroundColor: colors.header }]}>
        <Pressable
          onPress={confirmLeave}
          style={[
            styles.cancelBtn,
            {
              backgroundColor: isDark ? 'rgba(255,255,255,0.06)' : colors.headerPillBg,
              borderColor: isDark ? 'rgba(255,255,255,0.14)' : colors.headerPillBorder,
            },
          ]}
          accessibilityRole="button"
          accessibilityLabel={s.cancel}
        >
          <Text style={[styles.cancelText, { fontFamily: fonts.semibold, color: colors.text }]}>{s.cancel}</Text>
        </Pressable>
        <Text style={[styles.title, { fontFamily: fonts.semibold, color: colors.textStrong }]} numberOfLines={1}>
          {title}
        </Text>
        <Pressable
          onPress={post}
          disabled={!canPost}
          style={[styles.postBtnWrap, { shadowColor: colors.accent }, !canPost && styles.postBtnDisabled]}
          accessibilityRole="button"
        >
          <LinearGradient
            colors={
              canPost
                ? ['#A78BFA', '#7C3AED']
                : isDark
                  ? (['#3B2A63', '#2A1D4A'] as const)
                  : (['#D4C4F7', '#B8A0EF'] as const)
            }
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={styles.postBtn}
          >
            {saving ? (
              <ActivityIndicator color="#FFF" size="small" />
            ) : (
              <Text style={[styles.postText, { fontFamily: fonts.semibold }]}>{cta}</Text>
            )}
          </LinearGradient>
        </Pressable>
      </View>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
      >
        <View style={[styles.authorRow, { flexDirection: isAr ? 'row-reverse' : 'row' }]}>
          <CommunityAvatar uri={me.avatar} name={name} size={44} />
          <Text style={[styles.author, { fontFamily: fonts.semibold, color: colors.textStrong }]} numberOfLines={1}>
            {name}
          </Text>
        </View>

        {!editing && (
          <View style={[styles.kindToggle, { flexDirection: isAr ? 'row-reverse' : 'row' }]}>
            <Pressable
              onPress={() => setPostKind('TEXT')}
              style={[
                styles.kindBtn,
                { backgroundColor: colors.input, borderColor: colors.inputBorder },
                postKind === 'TEXT' && { backgroundColor: colors.followBtn, borderColor: colors.cardBorder },
              ]}
              accessibilityRole="button"
              accessibilityState={{ selected: postKind === 'TEXT' }}
            >
              <Text
                style={[
                  styles.kindBtnText,
                  { fontFamily: fonts.semibold, color: colors.muted },
                  postKind === 'TEXT' && { color: colors.followText },
                ]}
              >
                {s.textType}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => {
                cancelAllImageUploads(clientId);
                setKeepRemoteImages([]);
                setPostKind('TEAM_POLL');
              }}
              style={[
                styles.kindBtn,
                { backgroundColor: colors.input, borderColor: colors.inputBorder },
                postKind === 'TEAM_POLL' && { backgroundColor: colors.followBtn, borderColor: colors.cardBorder },
              ]}
              accessibilityRole="button"
              accessibilityState={{ selected: postKind === 'TEAM_POLL' }}
            >
              <Text
                style={[
                  styles.kindBtnText,
                  { fontFamily: fonts.semibold, color: colors.muted },
                  postKind === 'TEAM_POLL' && { color: colors.followText },
                ]}
              >
                {s.pollType}
              </Text>
            </Pressable>
          </View>
        )}

        <TextInput
          ref={inputRef}
          value={text}
          onChangeText={setText}
          onSelectionChange={(e) => setCaret(e.nativeEvent.selection.end)}
          placeholder={isPollMode ? s.pollQuestionPlaceholder : s.composerPlaceholder}
          placeholderTextColor={colors.placeholder}
          multiline
          scrollEnabled={false}
          maxLength={MAX_LEN + 50}
          selectionColor={colors.accent}
          style={[styles.input, { fontFamily: fonts.medium, textAlign, color: colors.text }]}
        />

        {isPollMode && (
          <View style={styles.pollFields}>
            {options.map((value, index) => (
              <View key={index} style={[styles.optionRow, { flexDirection: isAr ? 'row-reverse' : 'row' }]}>
                <TextInput
                  value={value}
                  onChangeText={(next) => setOptions((current) => current.map((item, i) => (i === index ? next : item)))}
                  placeholder={s.pollOptionPlaceholder.replace('{n}', String(index + 1))}
                  placeholderTextColor={colors.placeholder}
                  editable={!editingPoll}
                  maxLength={40}
                  style={[
                    styles.teamInput,
                    styles.optionInput,
                    {
                      fontFamily: fonts.medium,
                      textAlign: isAr ? 'right' : 'left',
                      color: colors.text,
                      backgroundColor: colors.contentBox,
                      borderColor: colors.inputBorder,
                    },
                    editingPoll && styles.teamInputLocked,
                  ]}
                />
                {!editingPoll && options.length > 2 ? (
                  <Pressable
                    onPress={() => setOptions((current) => current.filter((_, i) => i !== index))}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel={s.removePhoto}
                  >
                    <X size={18} color={colors.muted} />
                  </Pressable>
                ) : null}
              </View>
            ))}
            {!editingPoll && options.length < 6 ? (
              <Pressable
                onPress={() => setOptions((current) => [...current, ''])}
                style={styles.addOption}
                accessibilityRole="button"
              >
                <Text style={[styles.addOptionText, { fontFamily: fonts.semibold, color: colors.accentSoft }]}>
                  {s.pollAddOption}
                </Text>
              </Pressable>
            ) : null}
          </View>
        )}

        {!isPollMode && previewItems.length > 0 && (
          <View style={[styles.previewRow, { width: previewW }]}>
            {previewItems.map((item) => {
              const ratio = Math.min(1.25, Math.max(0.55, item.height / Math.max(1, item.width)));
              const h = Math.round(thumbW * ratio);
              const draft = item.draft;
              return (
                <Animated.View
                  key={item.key}
                  entering={FadeIn.duration(180)}
                  style={[styles.preview, { width: thumbW, height: h }]}
                >
                  <Image source={{ uri: item.uri }} style={StyleSheet.absoluteFill} contentFit="cover" transition={120} />
                  {draft?.status === 'uploading' && (
                    <View style={styles.previewShade}>
                      <ActivityIndicator color="#FFF" />
                      <Text style={[styles.previewLabel, { fontFamily: fonts.medium }]}>
                        {Math.round(draft.progress * 100)}%
                      </Text>
                    </View>
                  )}
                  {draft?.status === 'failed' &&
                    (isImageRejected(draft.error) ? (
                      <View style={[styles.previewShade, styles.previewShadeDanger]} accessibilityRole="alert">
                        <ShieldAlert size={22} color="#FECACA" />
                      </View>
                    ) : (
                      <Pressable
                        style={styles.previewShade}
                        onPress={() => startImageUpload(getToken, item.key, draft.local)}
                        accessibilityRole="button"
                      >
                        <RotateCcw size={22} color="#FFF" />
                      </Pressable>
                    ))}
                  {draft && draft.status !== 'failed' ? (
                    <UploadBar progress={draft.status === 'done' ? 1 : draft.progress} accent={colors.accent} />
                  ) : null}
                  <Pressable
                    onPress={() => {
                      if (draft) cancelImageUpload(item.key);
                      else setKeepRemoteImages((current) => current.filter((img) => img.url !== item.uri));
                    }}
                    hitSlop={8}
                    style={styles.removeImage}
                    accessibilityRole="button"
                    accessibilityLabel={s.removePhoto}
                  >
                    <X size={16} color="#FFF" />
                  </Pressable>
                </Animated.View>
              );
            })}
          </View>
        )}
      </ScrollView>

      <KeyboardDock bottomInset={insets.bottom} style={{ paddingBottom: insets.bottom }}>
        {slash && (
          <View style={{ paddingHorizontal: 16 }}>
            <PageSuggestions pages={pages} isAr={isAr} emptyLabel={s.noPages} fontFamily={fonts.regular} onPick={pickPage} />
          </View>
        )}
        {mention && (
          <View style={{ paddingHorizontal: 16 }}>
            <MentionSuggestions
              users={results}
              loading={loading}
              emptyLabel={s.noUsersFound}
              fontFamily={fonts.regular}
              onPick={pickMention}
              everyone={
                showEveryone
                  ? { label: s.everyoneMention, hint: s.everyoneHint, onPress: () => insertToken(mention.start, '@all') }
                  : null
              }
            />
          </View>
        )}
        <View
          style={[
            styles.toolbar,
            {
              flexDirection: isAr ? 'row-reverse' : 'row',
              borderTopColor: colors.inputBorder,
              backgroundColor: colors.composer,
            },
          ]}
        >
          <View style={[styles.tools, { flexDirection: isAr ? 'row-reverse' : 'row' }]}>
            <View
              style={[
                styles.mediaTools,
                { flexDirection: isAr ? 'row-reverse' : 'row' },
                isPollMode && styles.toolsDisabled,
              ]}
              pointerEvents={isPollMode ? 'none' : 'auto'}
            >
              {canAddMorePhotos && (
                <Pressable onPress={() => void pickImage()} style={styles.tool} accessibilityRole="button" accessibilityLabel={s.addPhoto}>
                  <Image source={CI.image} style={styles.toolIcon} contentFit="contain" />
                  <Text style={[styles.toolText, { fontFamily: fonts.medium, color: colors.accentSoft }]}>
                    {hasImage ? `${s.addPhoto} (${photoCount}/${MAX_POST_IMAGES})` : s.addPhoto}
                  </Text>
                </Pressable>
              )}
              <Pressable onPress={() => applyInsert('#')} style={styles.tool} accessibilityRole="button" accessibilityLabel={s.hashtagTool}>
                <View style={styles.toolGlyph}>
                  <Hash size={18} color={colors.accentSoft} strokeWidth={2.4} />
                </View>
                <Text style={[styles.toolText, { fontFamily: fonts.medium, color: colors.accentSoft }]}>{s.hashtagTool}</Text>
              </Pressable>
              <Pressable onPress={() => applyInsert('@')} style={styles.tool} accessibilityRole="button" accessibilityLabel={s.mentionTool}>
                <View style={styles.toolGlyph}>
                  <AtSign size={18} color={colors.accentSoft} strokeWidth={2.4} />
                </View>
                <Text style={[styles.toolText, { fontFamily: fonts.medium, color: colors.accentSoft }]}>{s.mentionTool}</Text>
              </Pressable>
            </View>
            {!editing ? (
              <Pressable
                onPress={() => {
                  if (isPollMode) {
                    setPostKind('TEXT');
                    return;
                  }
                  cancelAllImageUploads(clientId);
                  setKeepRemoteImages([]);
                  setPostKind('TEAM_POLL');
                }}
                style={styles.tool}
                accessibilityRole="button"
                accessibilityLabel={s.pollType}
                accessibilityState={{ selected: isPollMode }}
              >
                <View
                  style={[
                    styles.toolGlyph,
                    isPollMode && { backgroundColor: colors.accent, borderColor: colors.accent },
                  ]}
                >
                  <BarChart3 size={18} color={isPollMode ? '#FFFFFF' : colors.accentSoft} strokeWidth={2.4} />
                </View>
                <Text
                  style={[
                    styles.toolText,
                    { fontFamily: fonts.medium, color: colors.accentSoft },
                    isPollMode && styles.toolTextActive,
                  ]}
                >
                  {s.pollType}
                </Text>
              </Pressable>
            ) : null}
          </View>
          {left <= WARN_AT && (
            <Text
              style={[
                styles.counter,
                { fontFamily: fonts.semibold, color: colors.counter },
                left < 0 && { color: colors.danger },
              ]}
            >
              {fillTemplate(s.charsLeft, { n: left })}
            </Text>
          )}
        </View>
      </KeyboardDock>

      <ConfirmSheet
        visible={discardOpen}
        title={s.discardTitle}
        body={s.discardBody}
        confirmLabel={s.discard}
        cancelLabel={s.keepEditing}
        fontFamily={fonts.semibold}
        onConfirm={leave}
        onClose={() => setDiscardOpen(false)}
      />
    </View>
  );
}

export default function ComposeScreen() {
  return (
    <CommunityThemeProvider>
      <ComposeScreenInner />
    </CommunityThemeProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  topBar: {
    height: 58,
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    gap: 10,
  },
  cancelBtn: {
    minWidth: 78,
    height: 36,
    paddingHorizontal: 14,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
  cancelText: {
    fontSize: 14,
    fontWeight: '600',
  },
  title: {
    flex: 1,
    fontSize: 17,
    fontWeight: '700',
    textAlign: 'center',
  },
  postBtnWrap: {
    borderRadius: 18,
    overflow: 'hidden',
    shadowOpacity: 0.45,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 5,
  },
  postBtnDisabled: {
    shadowOpacity: 0,
    elevation: 0,
  },
  postBtn: {
    minWidth: 84,
    height: 36,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  postText: {
    color: '#FFF',
    fontSize: 15,
    fontWeight: '700',
  },
  body: {
    padding: 20,
    gap: 16,
    alignItems: 'stretch',
    maxWidth: 680,
    width: '100%',
    alignSelf: 'center',
  },
  authorRow: {
    alignItems: 'center',
    gap: 12,
  },
  author: {
    fontSize: 16,
    fontWeight: '600',
    flexShrink: 1,
  },
  kindToggle: {
    gap: 10,
  },
  kindBtn: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  kindBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  pollFields: {
    gap: 10,
  },
  optionRow: {
    alignItems: 'center',
    gap: 8,
  },
  optionInput: {
    flex: 1,
  },
  addOption: {
    alignSelf: 'flex-start',
    paddingVertical: 8,
    paddingHorizontal: 4,
  },
  addOptionText: {
    fontSize: 15,
  },
  teamInput: {
    fontSize: 16,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  teamInputLocked: {
    opacity: 0.7,
  },
  toolsDisabled: {
    opacity: 0.35,
  },
  input: {
    fontSize: 18,
    lineHeight: 26,
    minHeight: 120,
    textAlignVertical: 'top',
    padding: 0,
  },
  previewRow: {
    flexDirection: 'row',
    gap: 8,
    alignSelf: 'center',
    alignItems: 'flex-start',
  },
  preview: {
    borderRadius: POST_IMAGE_RADIUS,
    overflow: 'hidden',
    backgroundColor: '#15111F',
  },
  previewShade: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 24,
  },
  previewLabel: {
    color: '#FFF',
    fontSize: 13,
    textAlign: 'center',
  },
  previewRetry: {
    color: '#B79AF8',
    fontSize: 14,
    fontWeight: '600',
  },
  previewShadeDanger: {
    backgroundColor: 'rgba(127,29,29,0.82)',
  },
  errorMark: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(239,68,68,0.28)',
    borderWidth: 1.5,
    borderColor: 'rgba(252,165,165,0.7)',
    marginBottom: 4,
  },
  previewErrorTitle: {
    color: '#FECACA',
    fontSize: 16,
    fontWeight: '700',
    textAlign: 'center',
  },
  previewErrorBody: {
    color: '#FECACA',
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
  },
  removeImage: {
    position: 'absolute',
    top: 10,
    right: 10,
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.6)',
  },
  barTrack: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 4,
    backgroundColor: 'rgba(255,255,255,0.15)',
  },
  barFill: {
    height: 4,
  },
  toolbar: {
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  tools: {
    flex: 1,
    alignItems: 'center',
    gap: 18,
  },
  mediaTools: {
    alignItems: 'center',
    gap: 18,
  },
  tool: {
    alignItems: 'center',
    gap: 6,
    minWidth: 54,
  },
  toolGlyph: {
    width: 28,
    height: 28,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(183,154,248,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(183,154,248,0.28)',
  },
  toolIcon: { width: 24, height: 24 },
  toolText: {
    fontSize: 12,
    fontWeight: '600',
  },
  toolTextActive: {
    color: '#FFFFFF',
  },
  counter: {
    fontSize: 13,
  },
});
