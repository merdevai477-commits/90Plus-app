import { create } from 'zustand';

export interface MockChatUser {
  id: string;
  name: string;
  initials: string;
  avatar?: string | null;
  isOnline: boolean;
  statusTextAr: string;
  statusTextEn: string;
  verified?: boolean;
  isDeveloper?: boolean;
  equippedBadge?: { key: string; accent: string } | null;
  favoriteTeamAr?: string;
  favoriteTeamEn?: string;
  badgeAr?: string;
  badgeEn?: string;
  bioAr?: string;
  bioEn?: string;
}

export type MockMessageStatus = 'read' | 'sent' | 'failed';
export type MockDayKey = 'yesterday' | 'today';

export interface MockMessageReplyRef {
  id: string;
  senderName: string;
  text: string;
}

export interface MockMessageReaction {
  emoji: string;
  count: number;
  byMe: boolean;
}

export interface MockChatMessage {
  id: string;
  sender: 'me' | 'them';
  text: string;
  time: string;
  dayKey?: MockDayKey;
  status: MockMessageStatus;
  deleted?: boolean;
  edited?: boolean;
  replyTo?: MockMessageReplyRef | null;
  reactions?: MockMessageReaction[];
}

export interface MockConversation {
  id: string;
  user: MockChatUser;
  lastMessage: string;
  lastTime: string;
  unreadCount: number;
  muted: boolean;
  archived: boolean;
  pinned: boolean;
  blocked: boolean;
  messages: MockChatMessage[];
}

export const MOCK_SUGGESTED_USERS: MockChatUser[] = [
  {
    id: 'u-omar',
    name: 'Omar H.',
    initials: 'OH',
    avatar: null,
    isOnline: true,
    statusTextAr: 'متصل الآن',
    statusTextEn: 'Online now',
    verified: true,
    isDeveloper: true,
    equippedBadge: { key: 'king_game', accent: '#F5B942' },
    favoriteTeamAr: 'ليفربول',
    favoriteTeamEn: 'Liverpool FC',
    badgeAr: 'محلل نخبة 90Plus',
    badgeEn: '90Plus Elite Analyst',
    bioAr: 'متابع للدوري الإنجليزي والأبطال — توقعات وتحليل بعد كل ماتش ⚽🔥',
    bioEn: 'Premier League & UCL analyst — match predictions & tactical breakdowns ⚽🔥',
  },
  {
    id: 'u-mahmoud',
    name: 'Mahmoud K.',
    initials: 'MK',
    avatar: null,
    isOnline: false,
    statusTextAr: 'آخر ظهور منذ 5 دقائق',
    statusTextEn: 'Last seen 5m ago',
    verified: false,
    isDeveloper: false,
    equippedBadge: { key: 'prediction_accuracy', accent: '#A78BFA' },
    favoriteTeamAr: 'ريال مدريد',
    favoriteTeamEn: 'Real Madrid',
    badgeAr: 'مشجع ذهبي',
    badgeEn: 'Gold Supporter',
    bioAr: 'هلا مدريد للأبد 👑 متابع لكل مباريات الليجا',
    bioEn: 'Hala Madrid forever 👑 La Liga addict',
  },
  {
    id: 'u-youssef',
    name: 'Youssef M.',
    initials: 'YM',
    avatar: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=160&h=160&fit=crop',
    isOnline: true,
    statusTextAr: 'متصل الآن',
    statusTextEn: 'Online now',
    verified: true,
    isDeveloper: false,
    equippedBadge: { key: 'daily_streak', accent: '#38BDF8' },
    favoriteTeamAr: 'الأهلي',
    favoriteTeamEn: 'Al Ahly SC',
    badgeAr: 'صانع محتوى ريلز',
    badgeEn: 'Reels Creator',
    bioAr: 'أقوى ملخصات وأهداف الكورة المصرية والعالمية 🎬⚽',
    bioEn: 'Best Egyptian & international football reels & clips 🎬⚽',
  },
  {
    id: 'u-ahmed',
    name: 'Ahmed S.',
    initials: 'AS',
    avatar: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=160&h=160&fit=crop',
    isOnline: false,
    statusTextAr: 'آخر ظهور أمس',
    statusTextEn: 'Last seen yesterday',
    verified: false,
    isDeveloper: false,
    equippedBadge: { key: 'coach_tactics', accent: '#34D399' },
    favoriteTeamAr: 'برشلونة',
    favoriteTeamEn: 'FC Barcelona',
    badgeAr: 'خبير فانتازي',
    badgeEn: 'Fantasy Pro',
    bioAr: 'فانتازي البريميرليج وتشكيلات الأسبوع 📊',
    bioEn: 'FPL strategy & weekly lineups 📊',
  },
  {
    id: 'u-kareem',
    name: 'Kareem A.',
    initials: 'KA',
    avatar: null,
    isOnline: false,
    statusTextAr: 'آخر ظهور منذ ساعة',
    statusTextEn: 'Last seen 1h ago',
    verified: false,
    favoriteTeamAr: 'إيه سي ميلان',
    favoriteTeamEn: 'AC Milan',
    badgeAr: 'عضو نشط',
    badgeEn: 'Active Member',
    bioAr: 'عاشق الكالتشيو والدوري الإيطالي 🔴⚫',
    bioEn: 'Serie A & Rossoneri fan 🔴⚫',
  },
  {
    id: 'u-tarek',
    name: 'Tarek N.',
    initials: 'TN',
    avatar: null,
    isOnline: true,
    statusTextAr: 'متصل الآن',
    statusTextEn: 'Online now',
    verified: true,
    isDeveloper: false,
    equippedBadge: null,
    favoriteTeamAr: 'مانشستر سيتي',
    favoriteTeamEn: 'Manchester City',
    badgeAr: 'بطل التوقعات',
    badgeEn: 'Predictions Champ',
    bioAr: 'دائماً في صدارة جدول التوقعات 🏆',
    bioEn: 'Always top of the predictions leaderboard 🏆',
  },
];

const INITIAL_CONVERSATIONS: MockConversation[] = [
  {
    id: 'c-omar',
    user: MOCK_SUGGESTED_USERS[0],
    lastMessage: 'إن شاء الله هدفين وأسيست كمان ⚽',
    lastTime: '12:05 م',
    unreadCount: 2,
    muted: false,
    archived: false,
    pinned: true,
    blocked: false,
    messages: [
      {
        id: 'm-1',
        sender: 'them',
        text: 'شوف مباراة ليفربول الليلة؟',
        time: '11:24 م',
        dayKey: 'yesterday',
        status: 'read',
      },
      {
        id: 'm-2',
        sender: 'me',
        text: 'أكيد! متحمس جدًا للمباراة 👀',
        time: '11:25 م',
        dayKey: 'yesterday',
        status: 'read',
        reactions: [{ emoji: '🔥', count: 1, byMe: false }],
      },
      {
        id: 'm-3',
        sender: 'them',
        text: 'شايف صلاح هيسجل النهارده ولا إيه؟ 🔥',
        time: '12:04 م',
        dayKey: 'today',
        status: 'read',
      },
      {
        id: 'm-4',
        sender: 'me',
        text: 'إن شاء الله هدفين وأسيست كمان ⚽',
        time: '12:05 م',
        dayKey: 'today',
        status: 'read',
        replyTo: {
          id: 'm-3',
          senderName: 'Omar H.',
          text: 'شايف صلاح هيسجل النهارده ولا إيه؟ 🔥',
        },
        reactions: [{ emoji: '❤️', count: 2, byMe: true }],
      },
    ],
  },
  {
    id: 'c-mahmoud',
    user: MOCK_SUGGESTED_USERS[1],
    lastMessage: 'توقعاتك للكلاسيكو؟',
    lastTime: '11:47 ص',
    unreadCount: 1,
    muted: true,
    archived: false,
    pinned: false,
    blocked: false,
    messages: [
      {
        id: 'm-201',
        sender: 'them',
        text: 'توقعاتك للكلاسيكو؟',
        time: '11:47 ص',
        status: 'read',
      },
      {
        id: 'm-202',
        sender: 'me',
        text: 'أتوقع 2-1 ماتش ناري جدًا 🔥',
        time: '11:48 ص',
        status: 'failed',
      },
    ],
  },
  {
    id: 'c-youssef',
    user: MOCK_SUGGESTED_USERS[2],
    lastMessage: 'فعلًا الشوط التاني كان عالمي',
    lastTime: 'أمس',
    unreadCount: 0,
    muted: false,
    archived: false,
    pinned: false,
    blocked: false,
    messages: [
      {
        id: 'm-301',
        sender: 'them',
        text: 'المباراة كانت قوية جدًا 👏',
        time: 'أمس',
        status: 'read',
      },
      {
        id: 'm-302',
        sender: 'me',
        text: 'فعلًا الشوط التاني كان عالمي',
        time: 'أمس',
        status: 'read',
        reactions: [{ emoji: '👏', count: 1, byMe: true }],
      },
    ],
  },
  {
    id: 'c-ahmed',
    user: MOCK_SUGGESTED_USERS[3],
    lastMessage: 'التشكيلة الأساسية متوقعة؟',
    lastTime: 'أمس',
    unreadCount: 0,
    muted: false,
    archived: false,
    pinned: false,
    blocked: false,
    messages: [
      {
        id: 'm-401',
        sender: 'them',
        text: 'التشكيلة الأساسية متوقعة؟',
        time: 'أمس',
        status: 'read',
      },
    ],
  },
  {
    id: 'c-kareem',
    user: MOCK_SUGGESTED_USERS[4],
    lastMessage: 'رأيك في أداء ميلان الفترة الأخيرة؟',
    lastTime: '8 ديسمبر',
    unreadCount: 0,
    muted: false,
    archived: false,
    pinned: false,
    blocked: false,
    messages: [
      {
        id: 'm-501',
        sender: 'them',
        text: 'رأيك في أداء ميلان الفترة الأخيرة؟',
        time: '8 ديسمبر',
        status: 'read',
      },
    ],
  },
  {
    id: 'c-tarek',
    user: MOCK_SUGGESTED_USERS[5],
    lastMessage: 'هنتقابل قبل الماتش بـ نص ساعة',
    lastTime: '5 ديسمبر',
    unreadCount: 0,
    muted: false,
    archived: true,
    pinned: false,
    blocked: false,
    messages: [
      {
        id: 'm-601',
        sender: 'them',
        text: 'هنتقابل قبل الماتش بـ نص ساعة',
        time: '5 ديسمبر',
        status: 'read',
      },
    ],
  },
];

const AUTO_REPLIES_AR = [
  'أكيد! متفق معاك 100% 🔥',
  'ماتش جامد جدًا بصراحة 👏',
  'هنشوف اللي هيحصل في الشوط التاني 👀⚽',
  'توقعك في الجون يا نجم 😂',
];

const AUTO_REPLIES_EN = [
  'Totally agree 100% 🔥',
  'What a match honestly 👏',
  'Let’s see what happens in the second half 👀⚽',
  'Spot-on prediction 😂',
];

function formatNowTime(): string {
  const now = new Date();
  const h = now.getHours();
  const m = String(now.getMinutes()).padStart(2, '0');
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  return `${h12}:${m} ${suffix}`;
}

export function formatChatTime(raw: string, isAr: boolean): string {
  if (!raw) return '';
  if (isAr) {
    return raw
      .replace(/\bAM\b/g, 'ص')
      .replace(/\bPM\b/g, 'م')
      .replace(/^Yesterday$/i, 'أمس');
  }
  return raw
    .replace(/ص/g, 'AM')
    .replace(/م/g, 'PM')
    .replace(/^أمس$/, 'Yesterday')
    .replace(/ديسمبر/g, 'Dec');
}

function sortConversations(list: MockConversation[]): MockConversation[] {
  const pinned = list.filter((c) => c.pinned);
  const rest = list.filter((c) => !c.pinned);
  return [...pinned, ...rest];
}

interface MockMessagesState {
  conversations: MockConversation[];
  typingByConversation: Record<string, boolean>;
  draftsByConversation: Record<string, string>;
  setDraft: (conversationId: string, text: string) => void;
  markRead: (conversationId: string) => void;
  toggleMute: (conversationId: string) => void;
  toggleArchive: (conversationId: string) => void;
  togglePin: (conversationId: string) => void;
  toggleBlock: (conversationId: string) => void;
  deleteConversation: (conversationId: string) => void;
  startOrOpenConversation: (user: MockChatUser) => string;
  sendMessage: (
    conversationId: string,
    text: string,
    opts?: { simulateFail?: boolean; replyTo?: MockMessageReplyRef | null; isAr?: boolean },
  ) => void;
  retryMessage: (conversationId: string, messageId: string) => void;
  editMessage: (conversationId: string, messageId: string, nextText: string) => void;
  deleteMessage: (conversationId: string, messageId: string) => void;
  toggleReaction: (conversationId: string, messageId: string, emoji: string) => void;
}

export const useMockMessagesStore = create<MockMessagesState>((set, get) => ({
  conversations: sortConversations(INITIAL_CONVERSATIONS),
  typingByConversation: {},
  draftsByConversation: {},

  setDraft: (conversationId, text) =>
    set((state) => {
      if ((state.draftsByConversation[conversationId] ?? '') === text) {
        return state;
      }
      return {
        draftsByConversation: {
          ...state.draftsByConversation,
          [conversationId]: text,
        },
      };
    }),

  markRead: (conversationId) =>
    set((state) => ({
      conversations: state.conversations.map((c) =>
        c.id === conversationId ? { ...c, unreadCount: 0 } : c,
      ),
    })),

  toggleMute: (conversationId) =>
    set((state) => ({
      conversations: state.conversations.map((c) =>
        c.id === conversationId ? { ...c, muted: !c.muted } : c,
      ),
    })),

  toggleArchive: (conversationId) =>
    set((state) => ({
      conversations: state.conversations.map((c) =>
        c.id === conversationId ? { ...c, archived: !c.archived, pinned: false } : c,
      ),
    })),

  togglePin: (conversationId) =>
    set((state) => ({
      conversations: sortConversations(
        state.conversations.map((c) =>
          c.id === conversationId
            ? { ...c, pinned: !c.pinned, archived: c.pinned ? c.archived : false }
            : c,
        ),
      ),
    })),

  toggleBlock: (conversationId) =>
    set((state) => ({
      conversations: state.conversations.map((c) =>
        c.id === conversationId
          ? { ...c, blocked: !c.blocked, pinned: c.blocked ? c.pinned : false }
          : c,
      ),
    })),

  deleteConversation: (conversationId) =>
    set((state) => ({
      conversations: state.conversations.filter((c) => c.id !== conversationId),
    })),

  startOrOpenConversation: (user) => {
    const existing = get().conversations.find((c) => c.user.id === user.id);
    if (existing) {
      if (existing.archived) {
        set((state) => ({
          conversations: state.conversations.map((c) =>
            c.id === existing.id ? { ...c, archived: false } : c,
          ),
        }));
      }
      return existing.id;
    }
    const id = `c-${user.id}-${Date.now()}`;
    const created: MockConversation = {
      id,
      user,
      lastMessage: '',
      lastTime: formatNowTime(),
      unreadCount: 0,
      muted: false,
      archived: false,
      pinned: false,
      blocked: false,
      messages: [],
    };
    set((state) => ({
      conversations: sortConversations([created, ...state.conversations]),
    }));
    return id;
  },

  sendMessage: (conversationId, rawText, opts) => {
    const text = rawText.trim();
    if (!text) return;
    const conv = get().conversations.find((c) => c.id === conversationId);
    if (!conv || conv.blocked) return;

    const time = formatNowTime();
    const msgId = `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const newMsg: MockChatMessage = {
      id: msgId,
      sender: 'me',
      text,
      time,
      dayKey: 'today',
      status: opts?.simulateFail ? 'failed' : 'sent',
      replyTo: opts?.replyTo ?? null,
      reactions: [],
    };

    set((state) => {
      const updated = state.conversations.map((c) =>
        c.id === conversationId
          ? {
              ...c,
              archived: false,
              lastMessage: text,
              lastTime: time,
              messages: [...c.messages, newMsg],
            }
          : c,
      );
      const target = updated.find((c) => c.id === conversationId);
      const others = updated.filter((c) => c.id !== conversationId);
      const nextDrafts = { ...state.draftsByConversation };
      delete nextDrafts[conversationId];
      return {
        conversations: sortConversations(target ? [target, ...others] : updated),
        draftsByConversation: nextDrafts,
      };
    });

    if (!opts?.simulateFail) {
      // Transition sent -> read and show typing indicator before mock reply
      setTimeout(() => {
        set((state) => ({
          typingByConversation: { ...state.typingByConversation, [conversationId]: true },
          conversations: state.conversations.map((c) =>
            c.id === conversationId
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === msgId ? { ...m, status: 'read' } : m,
                  ),
                }
              : c,
          ),
        }));
      }, 420);

      setTimeout(() => {
        const current = get().conversations.find((c) => c.id === conversationId);
        set((state) => ({
          typingByConversation: { ...state.typingByConversation, [conversationId]: false },
        }));
        if (!current || current.blocked) return;
        const replies = opts?.isAr === false ? AUTO_REPLIES_EN : AUTO_REPLIES_AR;
        const replyText = replies[current.messages.length % replies.length];
        const replyTime = formatNowTime();
        const reply: MockChatMessage = {
          id: `r-${Date.now()}`,
          sender: 'them',
          text: replyText,
          time: replyTime,
          dayKey: 'today',
          status: 'read',
          reactions: [],
        };
        set((state) => ({
          conversations: state.conversations.map((c) =>
            c.id === conversationId
              ? {
                  ...c,
                  lastMessage: replyText,
                  lastTime: replyTime,
                  messages: [...c.messages, reply],
                }
              : c,
          ),
        }));
      }, 1500);
    }
  },

  retryMessage: (conversationId, messageId) =>
    set((state) => ({
      conversations: state.conversations.map((c) =>
        c.id === conversationId
          ? {
              ...c,
              messages: c.messages.map((m) =>
                m.id === messageId ? { ...m, status: 'read', time: formatNowTime() } : m,
              ),
            }
          : c,
      ),
    })),

  editMessage: (conversationId, messageId, rawNext) => {
    const nextText = rawNext.trim();
    if (!nextText) return;
    set((state) => ({
      conversations: state.conversations.map((c) => {
        if (c.id !== conversationId) return c;
        const messages = c.messages.map((m) =>
          m.id === messageId ? { ...m, text: nextText, edited: true } : m,
        );
        const last = messages[messages.length - 1];
        return {
          ...c,
          messages,
          lastMessage: last && !last.deleted ? last.text : c.lastMessage,
        };
      }),
    }));
  },

  deleteMessage: (conversationId, messageId) =>
    set((state) => ({
      conversations: state.conversations.map((c) => {
        if (c.id !== conversationId) return c;
        const messages = c.messages.map((m) =>
          m.id === messageId ? { ...m, deleted: true, reactions: [], replyTo: null } : m,
        );
        const last = messages[messages.length - 1];
        return {
          ...c,
          messages,
          lastMessage: last?.deleted ? 'تم حذف الرسالة' : (last?.text ?? ''),
        };
      }),
    })),

  toggleReaction: (conversationId, messageId, emoji) =>
    set((state) => ({
      conversations: state.conversations.map((c) => {
        if (c.id !== conversationId) return c;
        return {
          ...c,
          messages: c.messages.map((m) => {
            if (m.id !== messageId || m.deleted) return m;
            const current = m.reactions ?? [];
            const existing = current.find((r) => r.emoji === emoji);
            let next: MockMessageReaction[];
            if (existing?.byMe) {
              next = current
                .map((r) =>
                  r.emoji === emoji ? { ...r, count: Math.max(0, r.count - 1), byMe: false } : r,
                )
                .filter((r) => r.count > 0);
            } else {
              // Remove any previous self-reaction first (WhatsApp/Instagram single-reaction-per-user feel)
              const stripped = current
                .map((r) => (r.byMe ? { ...r, count: Math.max(0, r.count - 1), byMe: false } : r))
                .filter((r) => r.count > 0);
              const target = stripped.find((r) => r.emoji === emoji);
              if (target) {
                next = stripped.map((r) =>
                  r.emoji === emoji ? { ...r, count: r.count + 1, byMe: true } : r,
                );
              } else {
                next = [...stripped, { emoji, count: 1, byMe: true }];
              }
            }
            return { ...m, reactions: next };
          }),
        };
      }),
    })),
}));
