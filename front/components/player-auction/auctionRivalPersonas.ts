export interface AuctionRivalPersona {
  id: string;
  nameAr: string;
  nameEn: string;
  titleAr: string;
  titleEn: string;
  icon: 'crown' | 'chess-king' | 'shield-star' | 'lightning-bolt' | 'trophy' | 'fire';
  accent: string;
  gradient: readonly [string, string];
}

export const AUCTION_RIVAL_PERSONAS: readonly AuctionRivalPersona[] = [
  {
    id: 'maestro',
    nameAr: 'المايسترو 90',
    nameEn: 'El Maestro 90',
    titleAr: 'خبير الصفقات',
    titleEn: 'Deal Master',
    icon: 'crown',
    accent: '#FACC15',
    gradient: ['#7C3AED', '#4C1D95'],
  },
  {
    id: 'sniper',
    nameAr: 'القناص VIP',
    nameEn: 'The Sniper',
    titleAr: 'صائد النجوم',
    titleEn: 'Star Hunter',
    icon: 'lightning-bolt',
    accent: '#38BDF8',
    gradient: ['#0284C7', '#1E3A8A'],
  },
  {
    id: 'capitano',
    nameAr: 'الكابيتانو',
    nameEn: 'Il Capitano',
    titleAr: 'قائد المزاد',
    titleEn: 'Auction Captain',
    icon: 'shield-star',
    accent: '#34D399',
    gradient: ['#059669', '#064E3B'],
  },
  {
    id: 'professor',
    nameAr: 'البروفيسور',
    nameEn: 'The Professor',
    titleAr: 'عقل تكتيكي',
    titleEn: 'Tactical Mind',
    icon: 'chess-king',
    accent: '#C084FC',
    gradient: ['#9333EA', '#581C87'],
  },
  {
    id: 'legend',
    nameAr: 'الأسطورة X',
    nameEn: 'Legend X',
    titleAr: 'بطل الساحة',
    titleEn: 'Arena Champion',
    icon: 'trophy',
    accent: '#FB923C',
    gradient: ['#EA580C', '#7C2D12'],
  },
  {
    id: 'tactician',
    nameAr: 'الفيلسوف',
    nameEn: 'The Tactician',
    titleAr: 'قارئ الملعب',
    titleEn: 'Pitch Genius',
    icon: 'fire',
    accent: '#F43F5E',
    gradient: ['#E11D48', '#881337'],
  },
] as const;

export function isGenericBotName(name?: string | null): boolean {
  const clean = (name ?? '').trim().toLowerCase();
  return !clean || clean === 'ai bot' || clean === 'bot' || clean === 'ai';
}

export function pickAuctionRivalPersona(seed?: string | number | null): AuctionRivalPersona {
  if (seed !== undefined && seed !== null && String(seed).trim()) {
    const str = String(seed);
    let hash = 0;
    for (let i = 0; i < str.length; i += 1) {
      hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
    }
    return AUCTION_RIVAL_PERSONAS[hash % AUCTION_RIVAL_PERSONAS.length];
  }
  const idx = Math.floor(Math.random() * AUCTION_RIVAL_PERSONAS.length);
  return AUCTION_RIVAL_PERSONAS[idx];
}

export function resolveRivalDisplayName(
  rawName: string | undefined | null,
  isAr: boolean,
  seed?: string | number | null,
): { name: string; persona: AuctionRivalPersona } {
  const clean = (rawName ?? '').trim();
  const matched = AUCTION_RIVAL_PERSONAS.find(
    (p) => p.nameAr === clean || p.nameEn.toLowerCase() === clean.toLowerCase(),
  );
  if (matched) {
    return { name: isAr ? matched.nameAr : matched.nameEn, persona: matched };
  }
  if (!isGenericBotName(clean)) {
    return { name: clean, persona: pickAuctionRivalPersona(clean) };
  }
  const picked = pickAuctionRivalPersona(seed);
  return { name: isAr ? picked.nameAr : picked.nameEn, persona: picked };
}
