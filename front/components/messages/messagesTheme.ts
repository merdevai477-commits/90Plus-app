import { useResolvedAppScheme } from '../../hooks/useResolvedAppScheme';

export interface MessagesColors {
  bg: string;
  chatBg: string;
  headerBg: string;
  headerBorder: string;
  card: string;
  cardBorder: string;
  cardPinnedBg: string;
  cardPinnedBorder: string;
  cardSelected: string;
  cardSelectedAvatarBg: string;
  searchBg: string;
  chipIdleBg: string;
  chipIdleText: string;
  chipActiveBg: string;
  chipActiveText: string;
  primary: string;
  primaryLight: string;
  primaryDark: string;
  primaryGradient: readonly [string, string];
  primaryGradientSelected: readonly [string, string];
  primarySoftBg: string;
  danger: string;
  dangerSoftBg: string;
  online: string;
  ink: string;
  muted: string;
  subtle: string;
  incomingBubble: string;
  incomingText: string;
  outgoingText: string;
  quoteIncomingBg: string;
  quoteOutgoingBg: string;
  reactionBg: string;
  reactionActiveBg: string;
  reactionBorder: string;
  selectedRowHighlight: string;
  composerBg: string;
  composerInputBg: string;
  modalBg: string;
  modalBackdrop: string;
  dayPillBg: string;
  readReceipt: string;
  readReceiptCard: string;
  patternStroke: string;
  draftBadge: string;
  unreadDividerBg: string;
  swipeArchive: string;
  swipeMute: string;
  swipeDelete: string;
  statusBar: 'dark-content' | 'light-content';
}

const LIGHT: MessagesColors = {
  bg: '#F7F4FD',
  chatBg: '#F4F0FA',
  headerBg: '#FFFFFF',
  headerBorder: 'rgba(106, 43, 217, 0.10)',
  card: '#FFFFFF',
  cardBorder: 'rgba(139, 92, 246, 0.14)',
  cardPinnedBg: '#FAF7FF',
  cardPinnedBorder: 'rgba(106, 43, 217, 0.28)',
  cardSelected: '#6A2BD9',
  cardSelectedAvatarBg: '#4B1FA3',
  searchBg: '#FFFFFF',
  chipIdleBg: '#EFE7FF',
  chipIdleText: '#6A2BD9',
  chipActiveBg: '#6A2BD9',
  chipActiveText: '#FFFFFF',
  primary: '#6A2BD9',
  primaryLight: '#8B5CF6',
  primaryDark: '#4B1FA3',
  primaryGradient: ['#7C3AED', '#5B21B6'] as const,
  primaryGradientSelected: ['#5B21B6', '#3B0764'] as const,
  primarySoftBg: '#EAE0FF',
  danger: '#DC2626',
  dangerSoftBg: '#FEE2E2',
  online: '#22C55E',
  ink: '#210E47',
  muted: '#6B7280',
  subtle: '#9CA3AF',
  incomingBubble: '#FFFFFF',
  incomingText: '#210E47',
  outgoingText: '#FFFFFF',
  quoteIncomingBg: 'rgba(106, 43, 217, 0.08)',
  quoteOutgoingBg: 'rgba(255, 255, 255, 0.16)',
  reactionBg: '#FFFFFF',
  reactionActiveBg: '#EFE7FF',
  reactionBorder: 'rgba(106, 43, 217, 0.18)',
  selectedRowHighlight: 'rgba(106, 43, 217, 0.10)',
  composerBg: '#FFFFFF',
  composerInputBg: '#F3EEFC',
  modalBg: '#FFFFFF',
  modalBackdrop: 'rgba(18, 9, 38, 0.52)',
  dayPillBg: 'rgba(106, 43, 217, 0.08)',
  readReceipt: '#7DD3FC',
  readReceiptCard: '#0284C7',
  patternStroke: 'rgba(106, 43, 217, 0.055)',
  draftBadge: '#D97706',
  unreadDividerBg: 'rgba(106, 43, 217, 0.12)',
  swipeArchive: '#6A2BD9',
  swipeMute: '#D97706',
  swipeDelete: '#DC2626',
  statusBar: 'dark-content',
};

const DARK: MessagesColors = {
  bg: '#08060F',
  chatBg: '#090710',
  headerBg: '#100B1E',
  headerBorder: 'rgba(139, 92, 246, 0.20)',
  card: '#130F21',
  cardBorder: 'rgba(139, 92, 246, 0.20)',
  cardPinnedBg: '#1A1330',
  cardPinnedBorder: 'rgba(139, 92, 246, 0.42)',
  cardSelected: '#6A2BD9',
  cardSelectedAvatarBg: '#4B1FA3',
  searchBg: '#161126',
  chipIdleBg: 'rgba(139, 92, 246, 0.15)',
  chipIdleText: '#C4B5FD',
  chipActiveBg: '#7C3AED',
  chipActiveText: '#FFFFFF',
  primary: '#7C3AED',
  primaryLight: '#A78BFA',
  primaryDark: '#5B21B6',
  primaryGradient: ['#7C3AED', '#5B21B6'] as const,
  primaryGradientSelected: ['#5B21B6', '#3B0764'] as const,
  primarySoftBg: 'rgba(139, 92, 246, 0.20)',
  danger: '#F87171',
  dangerSoftBg: 'rgba(239, 68, 68, 0.18)',
  online: '#22C55E',
  ink: '#F8F7FC',
  muted: '#A49BAD',
  subtle: '#7C738A',
  incomingBubble: '#18122B',
  incomingText: '#F8F7FC',
  outgoingText: '#FFFFFF',
  quoteIncomingBg: 'rgba(139, 92, 246, 0.16)',
  quoteOutgoingBg: 'rgba(255, 255, 255, 0.16)',
  reactionBg: '#1F1736',
  reactionActiveBg: '#342263',
  reactionBorder: 'rgba(167, 139, 250, 0.28)',
  selectedRowHighlight: 'rgba(124, 58, 237, 0.18)',
  composerBg: '#100B1E',
  composerInputBg: '#1A1430',
  modalBg: '#161126',
  modalBackdrop: 'rgba(0, 0, 0, 0.72)',
  dayPillBg: 'rgba(139, 92, 246, 0.16)',
  readReceipt: '#7DD3FC',
  readReceiptCard: '#38BDF8',
  patternStroke: 'rgba(167, 139, 250, 0.065)',
  draftBadge: '#FBBF24',
  unreadDividerBg: 'rgba(139, 92, 246, 0.22)',
  swipeArchive: '#7C3AED',
  swipeMute: '#F59E0B',
  swipeDelete: '#EF4444',
  statusBar: 'light-content',
};

export function useMessagesTheme(): { colors: MessagesColors; isDark: boolean } {
  const { isDark } = useResolvedAppScheme();
  return { colors: isDark ? DARK : LIGHT, isDark };
}
