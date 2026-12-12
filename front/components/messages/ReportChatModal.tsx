import React, { memo, useEffect, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { Check, Flag } from 'lucide-react-native';

import { useMessagesTheme } from './messagesTheme';

const REPORT_REASONS = [
  {
    key: 'harassment',
    ar: 'محتوى غير لائق أو مسيء',
    en: 'Harassment or offensive content',
  },
  {
    key: 'spam',
    ar: 'رسائل مزعجة (سبام)',
    en: 'Spam or unwanted messages',
  },
  {
    key: 'impersonation',
    ar: 'انتحال شخصية',
    en: 'Impersonation',
  },
  {
    key: 'scam',
    ar: 'احتيال أو روابط مشبوهة',
    en: 'Scam or suspicious links',
  },
] as const;

interface ReportChatModalProps {
  visible: boolean;
  userName: string;
  isAlreadyBlocked: boolean;
  isAr: boolean;
  fonts: { regular: string; medium: string; semibold: string; bold: string };
  onClose: () => void;
  onSubmit: (reasonKey: string, alsoBlock: boolean) => void;
}

export const ReportChatModal = memo(function ReportChatModal({
  visible,
  userName,
  isAlreadyBlocked,
  isAr,
  fonts,
  onClose,
  onSubmit,
}: ReportChatModalProps) {
  const { colors, isDark } = useMessagesTheme();
  const rowDir = isAr ? ('row-reverse' as const) : ('row' as const);
  const [selectedReason, setSelectedReason] = useState<string>(REPORT_REASONS[0].key);
  const [alsoBlock, setAlsoBlock] = useState(true);

  useEffect(() => {
    if (visible) {
      setSelectedReason(REPORT_REASONS[0].key);
      setAlsoBlock(!isAlreadyBlocked);
    }
  }, [isAlreadyBlocked, visible]);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={[styles.overlay, { backgroundColor: colors.modalBackdrop }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[styles.card, { backgroundColor: colors.modalBg }]}>
          <View style={[styles.iconWrap, { backgroundColor: colors.dangerSoftBg }]}>
            <Flag size={24} color={colors.danger} />
          </View>

          <Text style={[styles.title, { fontFamily: fonts.bold, color: colors.ink }]}>
            {isAr ? `الإبلاغ عن ${userName}` : `Report ${userName}`}
          </Text>
          <Text style={[styles.subtitle, { fontFamily: fonts.regular, color: colors.muted }]}>
            {isAr
              ? 'اختر سبب الإبلاغ وسيتم مراجعته بسرية تامة.'
              : 'Select a reason. Your report will be reviewed confidentially.'}
          </Text>

          <View style={styles.reasonsList}>
            {REPORT_REASONS.map((reason) => {
              const active = selectedReason === reason.key;
              return (
                <Pressable
                  key={reason.key}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setSelectedReason(reason.key);
                  }}
                  style={[
                    styles.reasonRow,
                    {
                      flexDirection: rowDir,
                      backgroundColor: active ? colors.primarySoftBg : colors.composerInputBg,
                      borderColor: active
                        ? isDark
                          ? colors.primaryLight
                          : colors.primary
                        : colors.headerBorder,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.reasonText,
                      {
                        fontFamily: active ? fonts.semibold : fonts.regular,
                        color: colors.ink,
                        textAlign: isAr ? 'right' : 'left',
                      },
                    ]}
                  >
                    {isAr ? reason.ar : reason.en}
                  </Text>
                  <View
                    style={[
                      styles.radioOuter,
                      {
                        borderColor: active
                          ? isDark
                            ? colors.primaryLight
                            : colors.primary
                          : colors.subtle,
                      },
                    ]}
                  >
                    {active ? (
                      <View
                        style={[
                          styles.radioInner,
                          { backgroundColor: isDark ? colors.primaryLight : colors.primary },
                        ]}
                      />
                    ) : null}
                  </View>
                </Pressable>
              );
            })}
          </View>

          {!isAlreadyBlocked ? (
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                setAlsoBlock((v) => !v);
              }}
              style={[styles.blockToggleRow, { flexDirection: rowDir }]}
            >
              <View
                style={[
                  styles.checkbox,
                  {
                    backgroundColor: alsoBlock ? colors.danger : 'transparent',
                    borderColor: alsoBlock ? colors.danger : colors.subtle,
                  },
                ]}
              >
                {alsoBlock ? <Check size={13} color="#FFFFFF" strokeWidth={3} /> : null}
              </View>
              <Text
                style={[
                  styles.blockToggleText,
                  { fontFamily: fonts.medium, color: colors.ink, textAlign: isAr ? 'right' : 'left' },
                ]}
              >
                {isAr ? 'حظر هذا المستخدم أيضاً' : 'Also block this user'}
              </Text>
            </Pressable>
          ) : null}

          <View style={[styles.buttonsRow, { flexDirection: rowDir }]}>
            <Pressable
              onPress={() => {
                void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
                onSubmit(selectedReason, alsoBlock && !isAlreadyBlocked);
              }}
              style={[styles.submitBtn, { backgroundColor: colors.danger }]}
            >
              <Text style={[styles.submitText, { fontFamily: fonts.bold }]}>
                {isAr ? 'إرسال البلاغ' : 'Submit Report'}
              </Text>
            </Pressable>

            <Pressable
              onPress={onClose}
              style={[styles.cancelBtn, { backgroundColor: colors.chipIdleBg }]}
            >
              <Text style={[styles.cancelText, { fontFamily: fonts.bold, color: colors.chipIdleText }]}>
                {isAr ? 'إلغاء' : 'Cancel'}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
});

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 22,
  },
  card: {
    width: '100%',
    maxWidth: 360,
    borderRadius: 26,
    paddingHorizontal: 20,
    paddingVertical: 22,
    alignItems: 'center',
    gap: 10,
  },
  iconWrap: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 17,
    textAlign: 'center',
  },
  subtitle: {
    fontSize: 12.5,
    textAlign: 'center',
    marginBottom: 4,
  },
  reasonsList: {
    width: '100%',
    gap: 8,
  },
  reasonRow: {
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  reasonText: {
    flex: 1,
    fontSize: 13.5,
  },
  radioOuter: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1.8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioInner: {
    width: 9,
    height: 9,
    borderRadius: 4.5,
  },
  blockToggleRow: {
    width: '100%',
    alignItems: 'center',
    gap: 10,
    paddingTop: 4,
    paddingHorizontal: 4,
  },
  checkbox: {
    width: 20,
    height: 20,
    borderRadius: 6,
    borderWidth: 1.6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  blockToggleText: {
    flex: 1,
    fontSize: 13,
  },
  buttonsRow: {
    width: '100%',
    gap: 10,
    marginTop: 8,
  },
  submitBtn: {
    flex: 1.2,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  submitText: {
    color: '#FFFFFF',
    fontSize: 14,
  },
  cancelBtn: {
    flex: 1,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelText: {
    fontSize: 14,
  },
});
