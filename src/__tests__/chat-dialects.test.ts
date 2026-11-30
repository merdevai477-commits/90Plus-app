import { planAgentPrefetch } from '../services/chat-agent.service';
import {
  isConfirmationReply,
  normalizeArabicDialect,
  stripColloquialFillers,
} from '../utils/football-colloquial.util';
import { looksLikeArabizi, resolveChatLanguage } from '../utils/message-language.util';

const searchOf = (msg: string) => planAgentPrefetch(msg, []);

describe('player info request in any dialect', () => {
  it.each([
    ['بدي معلومات عن ميسي', 'ميسي'],
    ['عايز معلومات عن ميسي', 'ميسي'],
    ['قولي معلومات عن ميسي', 'ميسي'],
    ['ابغى اعرف عن ميسي', 'ميسي'],
    ['ابي معلومات عن ميسي', 'ميسي'],
    ['بغيت نعرف على ميسي', 'ميسي'],
    ['خبرني عن ميسي', 'ميسي'],
    ['عطني نبذة عن ميسي', 'ميسي'],
    ['ممكن تقولي معلومات عن ميسي لو سمحت', 'ميسي'],
    ['احكيلي شوية عن مسيرة ميسي', 'ميسي'],
    ['أريد معلومات عن ليونيل ميسي', 'ليونيل ميسي'],
    ['tell me about messi', 'messi'],
    ['3ayez a3raf 3an messi', 'messi'],
  ])('%s → search "%s"', (msg, query) => {
    expect(searchOf(msg)).toEqual({ tool: 'search_football', query });
  });

  it('keeps a misspelled name for the fuzzy search ("ميسبي")', () => {
    expect(searchOf('عايز معلومات عن ميسبي')).toEqual({ tool: 'search_football', query: 'ميسبي' });
  });
});

describe('question words never reach the search as part of the name', () => {
  it.each([
    ['وين يلعب حكيمي الحين؟', 'حكيمي'],
    ['فين بيلعب حكيمي دلوقتي', 'حكيمي'],
    ['قديش جاب صلاح أهداف هالموسم', 'صلاح'],
    ['كام هدف جاب صلاح', 'صلاح'],
    ['منو مدرب ريال مدريد', 'ريال مدريد'],
    ['كامافينجا', 'كامافينجا'],
  ])('%s → search "%s"', (msg, query) => {
    expect(searchOf(msg)).toEqual({ tool: 'search_football', query });
  });

  it('pulls the club out of a last-match question in any dialect', () => {
    expect(searchOf('شو صار بآخر مباراة للهلال')).toEqual({ tool: 'get_team_match', query: 'الهلال' });
    expect(searchOf('ايه نتيجة اخر ماتش للأهلي')).toEqual({ tool: 'get_team_match', query: 'الأهلي' });
  });
});

describe('compound questions go to the model, not a one-sentence search', () => {
  it.each([
    'قارن بين ميسي ورونالدو',
    'مين احسن ميسي ولا رونالدو',
    'بدي معلومات عن ميسي ورونالدو',
    'messi vs ronaldo',
    'بدي اعرف كل شي عن ميسي وكم هدف جاب بكاس العالم وفين بيلعب الحين',
  ])('%s', (msg) => {
    expect(searchOf(msg)).toBeNull();
  });
});

describe('normalizeArabicDialect', () => {
  it('maps dialect question words to Egyptian', () => {
    expect(normalizeArabicDialect('وين يلعب حكيمي الحين؟')).toBe('فين يلعب حكيمي دلوقتي؟');
    expect(normalizeArabicDialect('شو صار بمباراة الهلال البارحة')).toBe('ايه صار بمباراة الهلال امبارح');
    expect(normalizeArabicDialect('قديش جاب صلاح')).toBe('كام جاب صلاح');
    expect(normalizeArabicDialect('وكم هدف')).toBe('وكام هدف');
  });

  it('is idempotent and leaves names alone', () => {
    const once = normalizeArabicDialect('بدي معلومات عن وائل جمعة');
    expect(normalizeArabicDialect(once)).toBe(once);
    expect(once).toContain('وائل جمعة');
  });

  it('only reads "ابي" as "I want" at the start', () => {
    expect(normalizeArabicDialect('ابي اعرف')).toBe('عايز اعرف');
    expect(normalizeArabicDialect('اسم ابي')).toBe('اسم ابي');
  });
});

describe('fillers and confirmations', () => {
  it('strips dialect lead-ins around a name', () => {
    expect(stripColloquialFillers('بدي معلومات عن محمد صلاح')).toBe('محمد صلاح');
    expect(stripColloquialFillers('شو بتعرف عن')).not.toContain('شو');
  });

  it('accepts dialect confirmations', () => {
    expect(isConfirmationReply('إي')).toBe(true);
    expect(isConfirmationReply('اي والله')).toBe(true);
    expect(isConfirmationReply('هيه هو')).toBe(true);
    expect(isConfirmationReply('بالزبط')).toBe(true);
  });
});

describe('franco (Arabizi)', () => {
  it('detects franco and answers in Arabic', () => {
    expect(looksLikeArabizi('3ayez a3raf 3an messi')).toBe(true);
    expect(resolveChatLanguage('ezay salah 3amal eh embare7', 'en')).toBe('ar');
  });

  it('keeps real English as English', () => {
    expect(looksLikeArabizi('How many goals did Messi score?')).toBe(false);
    expect(looksLikeArabizi('cr7 stats')).toBe(false);
    expect(resolveChatLanguage('Tell me about Messi', 'ar')).toBe('en');
  });
});
