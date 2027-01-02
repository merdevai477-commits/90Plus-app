import type { AuctionMatchItem } from './AuctionMatchCard';
import type { AuctionPlayer } from './auctionTypes';
import { ARAB_LEGENDS_POOL, WORLD_LEGENDS_POOL } from './auctionLegendsData';

export { ARAB_LEGENDS_POOL, WORLD_LEGENDS_POOL };

/**
 * "Today's featured matches" rail (3 popular fixtures) on the auction home screen.
 * The UI is built and ready — flip this flag to `true` when the feature goes live.
 */
export const SHOW_TODAY_FEATURED_MATCHES = false;
export const TODAY_FEATURED_MATCHES_LIMIT = 3;

const MODE_BANNERS = {
  worldLegends: require('../../assets/images/auction/modes/world-legends.jpg'),
  arabLegends: require('../../assets/images/auction/modes/arab-legends.jpg'),
  cairoDerby: require('../../assets/images/auction/modes/cairo-derby.jpg'),
  saudiDerby: require('../../assets/images/auction/modes/saudi-derby.jpg'),
  elClasico: require('../../assets/images/auction/modes/el-clasico.jpg'),
  englandDerby: require('../../assets/images/auction/modes/england-derby.jpg'),
  milanDerby: require('../../assets/images/auction/modes/milan-derby.jpg'),
  germanyDerby: require('../../assets/images/auction/modes/germany-derby.jpg'),
};

function clubLogo(competitorId: number): string {
  return `https://imagecache.365scores.com/image/upload/f_png,w_128,h_128,c_limit,q_auto:eco,dpr_2,d_Competitors:default1.png/v1/Competitors/${competitorId}`;
}

export function getCuratedAuctionModes(isAr: boolean): AuctionMatchItem[] {
  return [
    {
      id: 'world-legends',
      category: 'legends',
      bannerImage: MODE_BANNERS.worldLegends,
      badgeText: isAr ? '🏆 أساطير العالم' : '🏆 World Legends',
      subtitle: isAr
        ? 'ابنِ تشكيلتك من أعظم أساطير كرة القدم العالمية'
        : 'Build your dream XI from football’s greatest icons',
      themeGradient: ['#3B0764', '#6D28D9', '#B45309'],
      homeName: isAr ? 'أساطير العالم' : 'World Legends',
      awayName: isAr ? 'نجوم التاريخ' : 'All-Time Icons',
      homeLogo: null,
      awayLogo: null,
      timeLabel: isAr
        ? `${WORLD_LEGENDS_POOL.length} أسطورة • جاهز الآن`
        : `${WORLD_LEGENDS_POOL.length} Legends • Play Now`,
    },
    {
      id: 'arab-legends',
      category: 'legends',
      bannerImage: MODE_BANNERS.arabLegends,
      badgeText: isAr ? '🌟 أساطير العرب' : '🌟 Arab Legends',
      subtitle: isAr
        ? 'مصر والسعودية وأساطير الكرة في الوطن العربي'
        : 'Egypt, Saudi & Arab football legends',
      themeGradient: ['#064E3B', '#047857', '#B45309'],
      homeName: isAr ? 'أساطير العرب' : 'Arab Legends',
      awayName: isAr ? 'مصر والسعودية والعرب' : 'Egypt, Saudi & MENA',
      homeLogo: null,
      awayLogo: null,
      timeLabel: isAr
        ? `${ARAB_LEGENDS_POOL.length} أسطورة • جاهز الآن`
        : `${ARAB_LEGENDS_POOL.length} Legends • Play Now`,
    },
    {
      id: 'cairo-derby',
      category: 'derby',
      bannerImage: MODE_BANNERS.cairoDerby,
      badgeText: isAr ? '🇪🇬 ديربي القاهرة' : '🇪🇬 Cairo Derby',
      homeTeamId: 8200,
      awayTeamId: 8201,
      homeName: isAr ? 'الأهلي' : 'Al Ahly',
      awayName: isAr ? 'الزمالك' : 'Zamalek',
      homeLogo: clubLogo(8200),
      awayLogo: clubLogo(8201),
      timeLabel: isAr ? 'ديربي القاهرة • قمة مصر' : 'Cairo Derby • Egypt',
    },
    {
      id: 'saudi-derby',
      category: 'derby',
      bannerImage: MODE_BANNERS.saudiDerby,
      badgeText: isAr ? '🇸🇦 ديربي السعودية' : '🇸🇦 Saudi Derby',
      homeTeamId: 5457,
      awayTeamId: 7549,
      homeName: isAr ? 'الهلال' : 'Al Hilal',
      awayName: isAr ? 'النصر' : 'Al Nassr',
      homeLogo: clubLogo(5457),
      awayLogo: clubLogo(7549),
      timeLabel: isAr ? 'ديربي الرياض • دوري روشن' : 'Riyadh Derby • SPL',
    },
    {
      id: 'el-clasico',
      category: 'derby',
      bannerImage: MODE_BANNERS.elClasico,
      badgeText: isAr ? '🇪🇸 ديربي إسبانيا • الكلاسيكو' : '🇪🇸 El Clásico',
      homeTeamId: 131,
      awayTeamId: 132,
      homeName: isAr ? 'ريال مدريد' : 'Real Madrid',
      awayName: isAr ? 'برشلونة' : 'Barcelona',
      homeLogo: clubLogo(131),
      awayLogo: clubLogo(132),
      timeLabel: isAr ? 'كلاسيكو الأرض • الليجا' : 'El Clásico • La Liga',
    },
    {
      id: 'england-derby',
      category: 'derby',
      bannerImage: MODE_BANNERS.englandDerby,
      badgeText: isAr ? '🏴󠁧󠁢󠁥󠁮󠁧󠁿 ديربي إنجلترا' : '🏴󠁧󠁢󠁥󠁮󠁧󠁿 Premier League Clash',
      homeTeamId: 108,
      awayTeamId: 110,
      homeName: isAr ? 'ليفربول' : 'Liverpool',
      awayName: isAr ? 'مانشستر سيتي' : 'Man City',
      homeLogo: clubLogo(108),
      awayLogo: clubLogo(110),
      timeLabel: isAr ? 'قمة البريميرليج • إنجلترا' : 'England Clash • EPL',
    },
    {
      id: 'milan-derby',
      category: 'derby',
      bannerImage: MODE_BANNERS.milanDerby,
      badgeText: isAr ? '🇮🇹 ديربي ميلانو' : '🇮🇹 Milan Derby',
      homeTeamId: 224,
      awayTeamId: 227,
      homeName: isAr ? 'إنتر ميلان' : 'Inter Milan',
      awayName: isAr ? 'إيه سي ميلان' : 'AC Milan',
      homeLogo: clubLogo(224),
      awayLogo: clubLogo(227),
      timeLabel: isAr ? 'ديربي الغضب • إيطاليا' : 'Derby della Madonnina',
    },
    {
      id: 'germany-derby',
      category: 'derby',
      bannerImage: MODE_BANNERS.germanyDerby,
      badgeText: isAr ? '🇩🇪 ديربي ألمانيا' : '🇩🇪 Der Klassiker',
      homeTeamId: 331,
      awayTeamId: 341,
      homeName: isAr ? 'بايرن ميونخ' : 'Bayern Munich',
      awayName: isAr ? 'بوروسيا دورتموند' : 'Dortmund',
      homeLogo: clubLogo(331),
      awayLogo: clubLogo(341),
      timeLabel: isAr ? 'الكلاسيكير • البوندسليجا' : 'Der Klassiker • Bundesliga',
    },
  ];
}

interface DerbyLegendConfig {
  matchId: string;
  homeTeamId: number;
  awayTeamId: number;
  homeLabelAr: string;
  homeLabelEn: string;
  awayLabelAr: string;
  awayLabelEn: string;
  homeLegendIds: [string, string];
  awayLegendIds: [string, string];
}

const DERBY_MYSTERY_CONFIGS: readonly DerbyLegendConfig[] = [
  {
    matchId: 'cairo-derby',
    homeTeamId: 8200,
    awayTeamId: 8201,
    homeLabelAr: 'أسطورة الأهلي ✨',
    homeLabelEn: 'Al Ahly Legend ✨',
    awayLabelAr: 'أسطورة الزمالك ✨',
    awayLabelEn: 'Zamalek Legend ✨',
    // محمد أبو تريكة (CM) & وائل جمعة (CB) | أحمد حسام ميدو (ST) & محمد عبد الشافي (LB)
    homeLegendIds: ['wd-Q1799274', 'wd-Q937134'],
    awayLegendIds: ['wd-Q294387', 'wd-Q776925'],
  },
  {
    matchId: 'saudi-derby',
    homeTeamId: 5457,
    awayTeamId: 7549,
    homeLabelAr: 'أسطورة الهلال ✨',
    homeLabelEn: 'Al Hilal Legend ✨',
    awayLabelAr: 'أسطورة النصر ✨',
    awayLabelEn: 'Al Nassr Legend ✨',
    // سامي الجابر (ST) & محمد الدعيع (GK) | ماجد عبد الله (ST) & حسين عبد الغني (LB)
    homeLegendIds: ['wd-Q299555', 'wd-Q312179'],
    awayLegendIds: ['wd-Q446181', 'wd-Q495048'],
  },
  {
    matchId: 'el-clasico',
    homeTeamId: 131,
    awayTeamId: 132,
    homeLabelAr: 'أسطورة ريال مدريد ✨',
    homeLabelEn: 'Real Madrid Legend ✨',
    awayLabelAr: 'أسطورة برشلونة ✨',
    awayLabelEn: 'Barcelona Legend ✨',
    // زين الدين زيدان (CM) & كريستيانو رونالدو (ST) | أندريس إنييستا (CM) & رونالدينيو (LW)
    homeLegendIds: ['wd-Q1835', 'wd-Q11571'],
    awayLegendIds: ['wd-Q43729', 'wd-Q39444'],
  },
  {
    matchId: 'england-derby',
    homeTeamId: 108,
    awayTeamId: 110,
    homeLabelAr: 'أسطورة ليفربول ✨',
    homeLabelEn: 'Liverpool Legend ✨',
    awayLabelAr: 'أسطورة مانشستر سيتي ✨',
    awayLabelEn: 'Man City Legend ✨',
    // ستيفن جيرارد (CM) & فرناندو توريس (ST) | يايا توريه (CM) & كارلوس تيفيز (ST)
    homeLegendIds: ['wd-Q459830', 'wd-Q42731'],
    awayLegendIds: ['wd-Q184277', 'wd-Q50600'],
  },
  {
    matchId: 'milan-derby',
    homeTeamId: 224,
    awayTeamId: 227,
    homeLabelAr: 'أسطورة الإنتر ✨',
    homeLabelEn: 'Inter Legend ✨',
    awayLabelAr: 'أسطورة ميلان ✨',
    awayLabelEn: 'AC Milan Legend ✨',
    // خافيير زانيتي (RB) & ويسلي شنايدر (CM) | باولو مالديني (LB) & كاكا (CM)
    homeLegendIds: ['wd-Q52876', 'wd-Q124086'],
    awayLegendIds: ['wd-Q483027', 'wd-Q531814'],
  },
  {
    matchId: 'germany-derby',
    homeTeamId: 331,
    awayTeamId: 341,
    homeLabelAr: 'أسطورة البايرن ✨',
    homeLabelEn: 'Bayern Legend ✨',
    awayLabelAr: 'أسطورة دورتموند ✨',
    awayLabelEn: 'Dortmund Legend ✨',
    // باستيان شفاينشتايجر (CM) & آريين روبن (RW) | ياكوب بواشتشيكوفسكي (CM) & أندريه شورله (LW)
    homeLegendIds: ['wd-Q44298', 'wd-Q43913'],
    awayLegendIds: ['wd-Q151025', 'wd-Q58377'],
  },
];

const ALL_LEGENDS_BY_ID: Record<string, AuctionPlayer> = Object.fromEntries(
  [...WORLD_LEGENDS_POOL, ...ARAB_LEGENDS_POOL].map((p) => [p.id, p]),
);

/**
 * Returns the 2 home-club legends and 2 away-club legends for any curated derby mode
 * (matched by matchId or homeTeamId/awayTeamId pair), each tagged as a Mystery Card.
 */
export function getDerbyMysteryLegends(
  matchId?: string,
  homeTeamId?: number,
  awayTeamId?: number,
): { homeLegends: AuctionPlayer[]; awayLegends: AuctionPlayer[] } | null {
  const cfg = DERBY_MYSTERY_CONFIGS.find(
    (c) =>
      c.matchId === matchId ||
      (homeTeamId &&
        awayTeamId &&
        ((c.homeTeamId === homeTeamId && c.awayTeamId === awayTeamId) ||
          (c.homeTeamId === awayTeamId && c.awayTeamId === homeTeamId))),
  );
  if (!cfg) return null;

  const hydrate = (
    ids: readonly string[],
    teamId: number,
    labelAr: string,
    labelEn: string,
  ): AuctionPlayer[] =>
    ids
      .map((id) => ALL_LEGENDS_BY_ID[id])
      .filter((p): p is AuctionPlayer => Boolean(p))
      .map((p) => ({
        ...p,
        teamId,
        teamLogo: clubLogo(teamId),
        isMystery: true,
        mysteryLabelAr: labelAr,
        mysteryLabelEn: labelEn,
      }));

  return {
    homeLegends: hydrate(cfg.homeLegendIds, cfg.homeTeamId, cfg.homeLabelAr, cfg.homeLabelEn),
    awayLegends: hydrate(cfg.awayLegendIds, cfg.awayTeamId, cfg.awayLabelAr, cfg.awayLabelEn),
  };
}
