import type { AuctionMatchItem } from './AuctionMatchCard';
import { ARAB_LEGENDS_POOL, WORLD_LEGENDS_POOL } from './auctionLegendsData';

export { ARAB_LEGENDS_POOL, WORLD_LEGENDS_POOL };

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
