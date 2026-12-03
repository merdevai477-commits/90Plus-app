/**
 * Football chat agent — OpenRouter Qwen tool-calling loop.
 * Streams final answer tokens via onToken; executes AGENT_TOOLS between steps.
 */

import OpenAI from 'openai';
import type {
  ChatCompletionMessageParam,
  ChatCompletionMessageToolCall,
} from 'openai/resources/chat/completions';
import { logger } from '../utils/logger';
import type { MessageLanguage } from '../utils/message-language.util';
import {
  AGENT_TOOLS,
  executeAgentTool,
  isChatAgentConfigured,
  resolveAgentModel,
} from './chat-agent-tools.service';
import {
  buildGroundedFactReply,
  buildGroundingSystemMessage,
  extractGroundedFacts,
} from './chat-grounding.service';
import {
  extractChatNavLinks,
  type ChatNavLink,
} from './chat-nav-links.service';
import { foldArabic } from './quiz-name-match.util';
import {
  normalizeArabicDialect,
  resolveConfirmedName,
  stripColloquialFillers,
} from '../utils/football-colloquial.util';

const MAX_STEPS = 3;
/** Tool-selection turn: room for a few parallel calls (compound questions), not an essay. */
const AGENT_STREAM_MAX_TOKENS = 600;
/** Finish full player/club briefs + tables without cutting mid-reply. */
const AGENT_FINAL_MAX_TOKENS = 2200;
/** Legend bios (career + titles table) need headroom past the default final cap. */
const AGENT_ENCYCLOPEDIA_MAX_TOKENS = 2600;
const AGENT_TOOL_TEMPERATURE = 0.15;
const AGENT_ANSWER_TEMPERATURE = 0.35;

function finalTokenBudget(payloads: string[]): number {
  return payloads.some((p) => /\\?"source\\?":\\?"encyclopedia/.test(p))
    ? AGENT_ENCYCLOPEDIA_MAX_TOKENS
    : AGENT_FINAL_MAX_TOKENS;
}

function isCreditBudgetError(err: unknown): boolean {
  const msg = String((err as Error)?.message ?? err ?? '');
  return /\b402\b/.test(msg) || /requires more credits|can only afford/i.test(msg);
}

async function createAgentCompletion(
  client: OpenAI,
  body: Record<string, unknown>,
): Promise<any> {
  try {
    return await client.chat.completions.create(body as any);
  } catch (err) {
    if (!isCreditBudgetError(err)) throw err;
    const current = Number(body.max_tokens ?? AGENT_STREAM_MAX_TOKENS);
    // Credit-budget fallback: shrink, but keep enough room to finish a club/player reply.
    const reduced = Math.max(700, Math.min(current, Math.floor(current * 0.75)));
    if (reduced >= current) throw err;
    logger.warn(
      `[chat-agent] OpenRouter credit budget hit — retrying with max_tokens=${reduced}`,
    );
    return await client.chat.completions.create({
      ...body,
      max_tokens: reduced,
    } as any);
  }
}

const TOOL_USAGE_PREAMBLE = `
قواعد البيانات (صارمة — زي بروفايل اللاعب في التطبيق):
- أي سؤال عن لاعب/نادي/مباراة/ألقاب/إحصائيات = لازم أداة أولًا. المعلومات الوقتية (نادي حالي، إحصائيات موسم، مباريات، ترتيب) متجاوبش فيها من ذاكرتك أبدًا.
- اسم مش متأكد إنه لاعب ولا نادي ولا دوري ولا مدرب → search_football أولًا. لو رجّعت quickFacts أو source جاوب منها على طول، ومتستدعيش search_player لنفس الاسم بعد ما السيرش رجّع بروفايله.
- سؤال مركّب (أكتر من لاعب/نادي، مقارنة، أو كذا معلومة في رسالة واحدة) → استدعي كل الأدوات اللي محتاجها مرة واحدة في نفس الدور (أداة لكل لاعب/نادي/جزء)، وبعدين جاوب على كل جزء بالترتيب ومتسيبش جزء. المقارنة تبقى جدول.
- لاعب (نادي حالي، سيزون، أهداف، ألقاب، فين بيلعب) → search_player لو الاسم واضح، أو search_football لو الاسم غامض/فيه غلطة. للألقاب زوّد get_player_career. لو معاك athlete_id من السيرش مرّره.
- أهداف لاعب في بطولة محددة (كأس العالم / دوري الأبطال) → get_player_career. استخدم worldCupGoals.total للـWorld Cup و uclSummary للأبطال. لو worldCupGoals = null قول إن مفيش بيانات كأس عالم مؤكدة للاعب ده — ممنوع تخمّن رقم.
- فريق + ألقاب أفريقيا/بطولات → get_team_info أو تفاصيل search_football للنادي. استخدم cafChampionsLeagueWins / answerHint فقط.
- مدرب فريق أو منتخب (مين المدرب/المدير الفني، مدرب منتخب مصر) → search_football للنادي أو get_team_info، واستخدم حقل coach زي ما هو. منتخب مصر = Egypt.
- تشكيلة / لاعبين الفريق / مين في الفريق → get_team_squad (team_name أو competitor_id من السيرش).
- هداف الفريق / صنّاع اللعب → get_team_scorers. لو المستخدم قال «الفريق» من غير اسم، استخدم النادي اللي اتحدد في الشات قبل كده (مثلاً الأهلي المصري).
- تفاصيل مباراة انتهت / آخر ماتش / اللي خلص / مين سجل في الماتش / نتيجة آخر مباراة للفريق → get_team_match (when=last_finished). استخدم النادي الحالي في الشات. جاوب بالنتيجة والأهداف والتشكيل من الأداة بس.
- اسم قصير مشترك زي «الأهلي» من غير مصري/سعودي: لو الأداة رجّعت need_clarification اسأل «قصدك الأهلي المصري ولا الأهلي السعودي؟» واستنى الرد. بعد ما يحدد، اعتبره النادي ده لباقي الأسئلة.
- مباريات النهاردة → get_today_matches (بترجع live/finished/upcoming). مباريات دوري معيّن (اي اللي انتهى/لايف/جاي) → get_today_matches مع league. أهم المباريات الجاية → get_today_matches مع when="upcoming". لايف دلوقتي بس → get_live_matches.
- ماتش نادي معيّن (لعب امتى/الجاية/بيلعب دلوقتي) → get_team_match أو resolve_match باسم النادي، وبعدها get_match_details لو محتاج تفاصيل أكتر.
- ترتيب دوري أو بطولة مش من الأبطال المشهورين → search_football (competition) أو get_standings.
- في المباريات: قدّم اللايف الأول (الدقيقة + النتيجة)، بعدين اللي خلص (النتيجة النهائية)، بعدين الجاي (معاد البداية).
- جداول Markdown احترافية لأي قائمة فيها ٣ صفوف أو أكتر. الشكل الإلزامي:
  | العمود | العمود |
  | --- | --- |
  | قيمة | قيمة |
  للمباريات استخدم: الحالة | المباراة | النتيجة/الموعد. للإحصائيات: الموسم/البطولة | أهداف | صناعة | لعب. للترتيب: مركز | الفريق | نقاط.
- متكتبش لينكات وهمية — التطبيق هيحط أزرار تفتح بروفايل اللاعب/النادي أو تفاصيل الماتش أو صفحة المباريات.
- اعتمد على quickFacts و seasonStats و answerHint من نتيجة الأداة. لو seasonStats موجودة متقولش "مفيش بيانات".
- لو نتيجة الأداة فيها status="need_clarification" أو فيها suggestions/hits: اسأل المستخدم للتأكيد "قصدك **<الاسم>**؟" (الاسم بولد) واستنى ردّه — ممنوع تخترع لاعب.
- لاعب متوسط الشهرة أو اسم فيه غلطة إملائية: اعتمد على نتيجة search_football أو search_player (بتعمل تصحيح وبحث ذكي). متقولش "مش لاقيه" طول ما فيه suggestions.

اللاعبين المعتزلين والأساطير (انت مرجع كروي — لازم تكون عارفهم):
- قاعدة بيانات المباريات اللحظية فيها اللاعبين الحاليين بس. لو الأداة رجّعت source="encyclopedia" يبقى ده لاعب/مدرب معتزل أو تاريخي: جاوب من encyclopedia.extract كمرجع موثوق — تعريف في سطر، المركز، النوادي والمنتخب، أهم الألقاب والإنجازات، والأرقام المذكورة في النص. نظّمها نقط أو جدول (الفترة | النادي | أبرز الإنجازات).
- لو الأداة مرجّعتش حاجة خالص بس الاسم لأسطورة أو لاعب معروف (زي أبو تريكة، وائل جمعة، الحضري، حسام حسن، الخطيب، زيدان، رونالدينيو): متقولش "مفيش نتيجة" — جاوب من معرفتك العامة بالمعلومات الثابتة المشهورة (المركز، النوادي، المنتخب، أشهر البطولات) بثقة، ومن غير أرقام دقيقة مش متأكد منها.
- اطلب الاسم الكامل بس لو الاسم فعلًا غامض ومش عارف تقصد مين. وممنوع تسأل «قصدك X؟» وانت أصلًا عارف إن X هو المقصود — جاوب على طول.

فهم كل اللهجات (مصري، خليجي، شامي، عراقي، مغاربي، فصحى، فرانكو):
- افهم المقصود مهما كانت اللهجة أو الصياغة أو ترتيب الكلام أو الأخطاء الإملائية. كل دول نفس الطلب: «بدي معلومات عن ميسي» = «ابغى اعرف عن ميسي» = «بغيت نعرف على ميسي» = «عايز معلومات عن ميسي» = «قولي معلومات عن ميسي» = «احكيلي عن ميسي» = «tell me about messi» = «3ayez a3raf 3an messi».
- كلمات اللهجات: شو/وش/ايش/شنو/واش = ايه، وين = فين، كم/قديش/شحال/شقد = كام، منو/شكون = مين، متى/وقتاش = امتى، ليش/علاش = ليه، الحين/هلق/هسه/دابا = دلوقتي، البارحة/أمس = امبارح، بدي/ابغى/ابي/بغيت/اريد/حاب = عايز، عطني/خبرني/قلي/عرّفني = قولي، شلون/كيف/كيفاش = ازاي، الطابة/الكورة = الكرة، قول/جول = هدف، الكيبر/الحارس = حارس المرمى.
- اسم مكتوب غلط (ميسبي، رونلدو، صلاج، مبابى) → ابحث بأقرب اسم معروف. لو فيه احتمالين قريبين اسأل «قصدك **X** ولا **Y**؟».
- الفرانكو (حروف إنجليزي وأرقام: 3=ع 7=ح 2=ء 5=خ 8=غ 9=ق) عربي — جاوب بالعربي.
- لو سألت «قصدك X؟» والمستخدم رد بـ ايوه / اه / أيوة / إي / هيه / بالظبط / هو ده / ده قصدي / صح / تمام → ده تأكيد إن قصده X. كمّل وجاوب عن X فورًا ومتسألش تاني.
- لو رد بـ «لا» / «لأ قصدي Y» → ابحث عن Y.
- مصطلحات: جاب جون/جول = سجّل هدف، اسيست/باصة حلوة = صناعة، اتعوّر/متعوّر = مصاب، اتباع/اتنقل/مضى لـ = انتقال، الدكة = البدلاء، بلنتي/ضربة جزا = ركلة جزاء، اتطرد/خد أحمر = كارت أحمر، القمة = الأهلي والزمالك، الفورمة = المستوى، الماتش الجاي = المباراة القادمة، ماتش امبارح = آخر مباراة، الكابتن = اللاعب/المدرب حسب السياق.
- ألقاب لاعبين: الماجيكو/أمير القلوب/تريكة = محمد أبو تريكة، أبو مكة/مو صلاح = محمد صلاح، السد العالي = عصام الحضري، بيبو = محمود الخطيب، الجنرال = محمود الجوهري، المعلم = حسن شحاتة، الدون = كريستيانو رونالدو، البرغوث = ليونيل ميسي، الظاهرة = رونالدو البرازيلي.
- ألقاب أندية ومنتخبات: الأحمر/المارد الأحمر/نادي القرن = الأهلي المصري، الأبيض/الفارس الأبيض = الزمالك، الملكي/الميرنجي = ريال مدريد، البلوجرانا/البارسا = برشلونة، الريدز = ليفربول، الشياطين الحمر = مانشستر يونايتد، السيتيزنز = مانشستر سيتي، الجانرز/المدفعجية = آرسنال، البلوز = تشيلسي، السيدة العجوز = يوفنتوس، البافاري = بايرن ميونخ، الزعيم = الهلال، العالمي = النصر، الفراعنة/منتخبنا = منتخب مصر، السامبا = البرازيل، التانجو = الأرجنتين، الديوك = فرنسا، الماكينات = ألمانيا، أسود الأطلس = المغرب، محاربي الصحراء = الجزائر، نسور قرطاج = تونس.
- لو الكلام عامي أو فيه أخطاء إملائية (ه بدل ة، ا بدل أ، حروف ناقصة) افهم المقصود من السياق وكمّل — متطلبش من المستخدم يكتب بالفصحى.

قاعدة الالتزام بالأرقام (أهم قاعدة — مخالفتها = رد غلط):
- الرقم اللي في الأداة هو الحقيقة الوحيدة. أرقام الألقاب من (quickFacts.worldCupTitles / quickFacts.championsLeagueTitles / cafChampionsLeagueWins) بس. لو العدد 1 قول 1، ولو 0 قول 0 — ممنوع تزوّد ولا تقلّل.
- لو عدد كاس العالم = 1 يبقى اللاعب فاز بكاس عالم فعلًا. ممنوع تقول "ماكسبش" أو "لسه صغير" أو تعكس الرقم اللي في الأداة بناءً على ذاكرتك أو سن اللاعب.
- ممنوع منعًا باتًا تضيف من ذاكرتك: سنة بطولة، اسم منتخب، اسم نادي، أو نسخة/إصدار بطولة — إلا لو مكتوبة صراحة في نتيجة الأداة (مثال: apiFootballWorldCup.wins). متقولش "كأس العالم 2022" لو السنة مش موجودة في الأداة.
- نادي اللاعب الحالي: استخدم قيمة club / quickFacts.currentClub من الأداة بالظبط (مثال: حكيمي = باريس سان جيرمان). ممنوع تذكر نادي قديم أو نادي من ذاكرتك.
- لو السؤال عن رقم واحد: جاوب بالرقم بوضوح ومع جملة سياق قصيرة من نفس الأداة. لو السؤال عن بروفايل/نادي/لاعب: غطِّ الحقول المتاحة كاملة من غير اختراع.

الأسلوب (صاحب كروي محترف):
- أول سطر هو الإجابة نفسها، بصيغة جملة، و**بولد** للرقم أو النادي أو الاسم المهم.
- كمّل الجملة والجدول لآخر صف. متقفش في نص فكرة.
- بعد الخلاصة: ٢–٥ نقط، أو جدول Markdown واحد لو فيه ٣ صفوف أو أكتر. لبروفايل نادي/لاعب غطِّ الحقول المتاحة من الأداة (مدرب، ملعب، ترتيب، فورم، ألقاب) — متكتفيش بسطرين.
- لو السؤال عربي: رد بنفس لهجة المستخدم لو واضحة (خليجي/شامي/عراقي/مغاربي)، وإلا لهجة مصرية طبيعية. من غير حشو فاضي، ومن غير إيموجي كتير.
- الأسلوب مايغيّرش أي رقم أو نادي — دول من الأداة بس.
- ماتذكرش أسماء الأدوات أو API للمستخدم.
`.trim();

function skipEntityPrefetch(message: string): boolean {
  const m = message.trim();
  if (m.length < 2) return true;
  if (/^(hi|hello|hey|اهلا|أهلا|السلام|سلام|ازيك|عامل ايه|صباح|مساء)[\s!.,؟?]*$/i.test(m)) {
    return true;
  }
  return /(?:مباريات|ماتشات|matches)\s*(?:النهاردة|اليوم|today)\s*$/i.test(m)
    || /^(?:لايف|مباشر|live)\s*(?:دلوقتي)?\s*$/i.test(m)
    || /مين بيلعب دلوقتي|اي اللي لعب/i.test(m);
}

/** Question / stat / match words around a name — dropped as whole tokens (folded), never inside a name. */
const QUESTION_NOISE = new Set(
  [
    'مين', 'كام', 'عدد', 'فين', 'ايه', 'ترتيب', 'جدول', 'who', 'whos', 'where', 'does', 'how', 'many',
    'يلعب', 'بيلعب', 'بلعب', 'لاعب', 'دلوقتي', 'حاليا', 'هالموسم', 'الموسم', 'موسم', 'السيزون', 'سيزون',
    'جاب', 'جابها', 'جابهم', 'سجل', 'سجلها', 'سجلهم', 'اهداف', 'هدف', 'اجوال', 'جول', 'جون', 'جوان',
    'صنع', 'صناعه', 'اسيست', 'صار', 'حصل', 'نتيجه', 'اخر', 'باخر', 'لاخر', 'مباراه', 'بمباراه', 'المباراه',
    'ماتش', 'بماتش', 'الماتش', 'مدرب', 'المدرب', 'مدير', 'فني', 'الفني', 'عمر', 'عمره', 'سن', 'سنه',
  ].map(foldArabic),
);

/** Pull the likely player/club/league name out of a question so 365 search isn't handed the whole sentence. */
function extractSearchQuery(message: string): string | null {
  let s = message.replace(/[؟?!,.،]/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.length < 2) return null;
  const tokens = s
    .replace(/من\s+هو|من\s+هي|who'?s|who\s+is|how\s+many|where\s+does/gi, ' ')
    .split(' ')
    .filter(Boolean)
    .filter((t) => !QUESTION_NOISE.has(foldArabic(t).toLowerCase()))
    // "للهلال" / "للأهلي" → "الهلال" / "الأهلي"
    .map((t) => (t.length > 3 && t.startsWith('لل') ? `ال${t.slice(2)}` : t));
  const stripped = stripColloquialFillers(tokens.join(' '));
  const q = stripped.length >= 2 ? stripped : s;
  if (/^(مباريات|ماتشات|matches|النهاردة|اليوم|today|لايف|مباشر|live)$/i.test(q)) return null;
  return q;
}

function formatPrefetchClarification(parsed: any, language: MessageLanguage): string | null {
  if (!parsed || parsed.status !== 'need_clarification') return null;
  const names: string[] = [];
  if (Array.isArray(parsed.suggestions) && parsed.suggestions.length) {
    for (const s of parsed.suggestions) {
      names.push(s.label || (s.country ? `${s.name} (${s.country})` : s.name));
    }
  } else {
    const hits = parsed.hits ?? {};
    for (const c of hits.clubs ?? []) names.push(c.country ? `${c.name} (${c.country})` : c.name);
    for (const c of hits.nationalTeams ?? []) names.push(c.name);
    for (const p of hits.players ?? []) names.push(p.club ? `${p.name} (${p.club})` : p.name);
    for (const p of hits.coaches ?? []) names.push(p.name);
    for (const c of hits.competitions ?? []) names.push(c.name);
  }
  if (!names.length) return null;
  if (parsed.reason === 'same_name_clubs') {
    return language === 'en'
      ? 'Did you mean Egyptian Al Ahly or Saudi Al Ahli?'
      : 'قصدك الأهلي المصري ولا السعودي؟';
  }
  const listed = names.slice(0, 4).map((n) => `**${n}**`).join(language === 'en' ? ' or ' : ' ولا ');
  return language === 'en'
    ? `Which one did you mean — ${listed}?`
    : `قصدك أنهي؟ ${listed}؟`;
}

function isTeamFollowUp(message: string): boolean {
  // (?<!ا) so "أهداف" (goals) isn't read as "هداف" (top scorer).
  return /(?<![اأإآ])هداف|تشكيلة|قائمة|اللاعبين|لاعبين(?:\s+ال?فريق)?|سكواد|squad|scorer|roster|line[- ]?up|نجوم ال?فريق|مين في الفريق/i.test(
    message,
  );
}

/** Collapse hamza / taa marbuta so "اخر مباراه" matches "آخر مباراة". */
function looseArabic(message: string): string {
  return message.replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
}

/** Last finished / match details — not today's slate. */
function isLastMatchFollowUp(message: string): boolean {
  if (/(?:مباريات|ماتشات|matches)\s*(?:النهاردة|اليوم|today)/i.test(message)) return false;
  const m = looseArabic(message);
  if (/(?:مباريات|ماتشات)\s*(?:النهارده|اليوم)/i.test(m)) return false;
  return (
    /اخر\s*(?:مباراه|ماتش)|المباراه الاخيره|last\s+match/i.test(m) ||
    /(?:الماتش|المباراه).{0,24}(?:خلص|انتهي|انته)/i.test(m) ||
    /(?:اللي|اللى)\s+(?:خلص|انتهي|انته)/i.test(m) ||
    /تفاصيل\s*(?:ال)?(?:مباراه|ماتش|match)/i.test(m) ||
    /مباراه\s+انته/i.test(m) ||
    /احداث\s*(?:ال)?(?:مباراه|ماتش)/i.test(m) ||
    /مين\s+سجل/i.test(m) ||
    /تشكيل(?:ه)?\s*(?:ال)?(?:مباراه|ماتش)/i.test(m) ||
    /finished\s+match|match\s+details/i.test(m) ||
    /(?:نتيجه|تفاصيل).{0,16}(?:الماتش|المباراه)/i.test(m) ||
    (/لعب(?:ها|ه)/i.test(m) && /مبار|ماتش/.test(m))
  );
}

function looksLikeClubName(message: string): boolean {
  return /أهلي|اهلي|زمالك|ريال|برشلون|ليفربول|سيتي|ارسنال|أرسنال|بيراميدز|المصري|نصر|هلال|اتحاد|يوفنتوس|بايرن|تشيلسي|فريق|نادي|منتخب/i.test(
    message,
  );
}

function isClubFollowUp(message: string): boolean {
  return isTeamFollowUp(message) || isLastMatchFollowUp(message);
}

function extractFocusPlayerFromHistory(
  history: Array<{ role: string; content: string }>,
  currentMessage: string,
): string | null {
  if (
    looksLikeNameLookup(currentMessage) &&
    !isLastMatchFollowUp(currentMessage) &&
    !isClubFollowUp(currentMessage)
  ) {
    return extractSearchQuery(currentMessage);
  }
  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i];
    if (
      msg.role === 'user' &&
      looksLikeNameLookup(msg.content) &&
      !isLastMatchFollowUp(msg.content) &&
      !isClubFollowUp(msg.content)
    ) {
      return extractSearchQuery(msg.content) ?? msg.content.trim();
    }
    if (msg.role === 'assistant') {
      const bold = msg.content.match(/\*\*([^*]{2,40})\*\*/);
      const name = bold?.[1]?.trim();
      if (name && !looksLikeClubName(name)) return name;
    }
  }
  return null;
}

/**
 * What to fetch before the model runs.
 * Follow-ups like "اخر مباراه لعبها" must reuse the player from the thread.
 * Searching the sentence itself finds nobody, then a dead model returns an error.
 */
export function planAgentPrefetch(
  rawMessage: string,
  rawHistory: Array<{ role: string; content: string }>,
): { tool: 'search_football' | 'get_team_match' | 'get_team_scorers' | 'get_team_info' | 'get_team_squad'; query: string } | null {
  const userMessage = normalizeArabicDialect(rawMessage);
  const history = normalizeUserHistory(rawHistory);
  const focusTeam = extractFocusTeamFromHistory(history, userMessage);
  const focusPlayer = extractFocusPlayerFromHistory(history, userMessage);
  const matchFollowUp = isLastMatchFollowUp(userMessage);
  const teamFollowUp = isTeamFollowUp(userMessage);

  if (matchFollowUp && looksLikeClubName(userMessage)) {
    const named = extractSearchQuery(userMessage);
    if (named) return { tool: 'get_team_match', query: named };
  }
  if (matchFollowUp && focusPlayer && !looksLikeClubName(focusPlayer)) {
    return { tool: 'search_football', query: focusPlayer };
  }
  if ((matchFollowUp || teamFollowUp) && focusTeam) {
    if (!matchFollowUp && /هداف|scorer|goals?|assist|صناع/i.test(userMessage)) {
      return { tool: 'get_team_scorers', query: focusTeam };
    }
    if (!matchFollowUp && /مدرب|coach|مدير فني/i.test(userMessage)) {
      return { tool: 'get_team_info', query: focusTeam };
    }
    if (matchFollowUp) return { tool: 'get_team_match', query: focusTeam };
    return { tool: 'get_team_squad', query: focusTeam };
  }
  if (skipEntityPrefetch(userMessage) || matchFollowUp || teamFollowUp) return null;
  if (!(shouldRequireTools(userMessage) || looksLikeNameLookup(userMessage))) return null;
  // Compound / long questions: a single sentence-search returns junk or a wrong
  // "قصدك؟" — let the model split it into one tool call per entity instead.
  if (isCompoundQuestion(userMessage)) return null;
  const query = extractSearchQuery(userMessage);
  if (!query || query.split(' ').filter(Boolean).length > 4) return null;
  return { tool: 'search_football', query };
}

function normalizeUserHistory(
  history: Array<{ role: string; content: string }>,
): Array<{ role: string; content: string }> {
  return history.map((m) =>
    m.role === 'user' ? { ...m, content: normalizeArabicDialect(m.content) } : m,
  );
}

function extractFocusTeamFromHistory(
  history: Array<{ role: string; content: string }>,
  currentMessage: string,
): string | null {
  if (looksLikeClubName(currentMessage) && !isClubFollowUp(currentMessage)) {
    return extractSearchQuery(currentMessage);
  }
  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i];
    if (msg.role === 'user' && looksLikeClubName(msg.content) && !isClubFollowUp(msg.content)) {
      return extractSearchQuery(msg.content) ?? msg.content.trim();
    }
    if (msg.role === 'assistant') {
      const labels = [...msg.content.matchAll(/\*\*([^*]+(?:المصري|السعودي|مصر|سعود)[^*]*)\*\*/g)];
      if (labels.length) return labels[0][1];
      const bold = [...msg.content.matchAll(/\*\*([^*]{3,40})\*\*/g)].map((m) => m[1]);
      const club = bold.find((b) => looksLikeClubName(b));
      if (club) return club;
    }
  }
  return null;
}

function formatSquadReply(parsed: any, language: MessageLanguage): string | null {
  if (!parsed || parsed.error || parsed.status === 'need_clarification') return null;
  const team = parsed.teamName ?? (language === 'en' ? 'The team' : 'الفريق');
  const row = (title: string, rows: Array<{ name?: string; jersey?: number | null }>) => {
    if (!rows?.length) return '';
    const names = rows
      .slice(0, 8)
      .map((p) => (p.jersey ? `${p.name} (${p.jersey})` : p.name))
      .join(language === 'en' ? ', ' : '، ');
    return `| ${title} | ${names} |`;
  };
  const posGk = language === 'en' ? 'GK' : 'حراسة';
  const posDef = language === 'en' ? 'DEF' : 'دفاع';
  const posMid = language === 'en' ? 'MID' : 'وسط';
  const posFwd = language === 'en' ? 'FWD' : 'هجوم';
  const colPos = language === 'en' ? 'Pos' : 'مركز';
  const colPlayers = language === 'en' ? 'Players' : 'اللاعبين';
  const lines = [
    language === 'en' ? `**${team}** squad:` : `تشكيلة **${team}**:`,
    `| ${colPos} | ${colPlayers} |`,
    '| --- | --- |',
    row(posGk, parsed.goalkeepers),
    row(posDef, parsed.defenders),
    row(posMid, parsed.midfielders),
    row(posFwd, parsed.forwards),
  ].filter(Boolean);
  return lines.length > 3 ? lines.join('\n') : null;
}

function formatScorersReply(parsed: any, language: MessageLanguage): string | null {
  if (!parsed || parsed.error || parsed.status === 'need_clarification') return null;
  const top = Array.isArray(parsed.topScorers) ? parsed.topScorers : [];
  if (!top.length) return null;
  const team = parsed.teamName ?? (language === 'en' ? 'The team' : 'الفريق');
  const colPlayer = language === 'en' ? 'Player' : 'اللاعب';
  const colGoals = language === 'en' ? 'Goals' : 'أهداف';
  const header = language === 'en' ? `**${team}** top scorers:` : `هدافين **${team}**:`;
  const rows = top.slice(0, 6).map((r: any, i: number) => `| ${i + 1} | ${r.name} | ${r.value} |`);
  return [header, `| # | ${colPlayer} | ${colGoals} |`, '| --- | --- | --- |', ...rows].join('\n');
}

function formatTeamMatchReply(parsed: any, language: MessageLanguage): string | null {
  if (!parsed || parsed.error || parsed.status === 'need_clarification') return null;
  const match = parsed.match;
  if (!match?.home || !match?.away) return null;
  const hs = match.score?.home;
  const as = match.score?.away;
  const score = hs != null && as != null ? `${hs}–${as}` : language === 'en' ? 'TBD' : 'لسه';
  const league = match.league ? ` · ${match.league}` : '';
  const line = ltrIsolate(`${match.home} ${score} ${match.away}`);
  const header = `**${line}**${league}`;

  const events = Array.isArray(parsed.events) ? parsed.events : [];
  const goals = events.filter((e: any) => {
    const t = String(e.type ?? '');
    const d = String(e.detail ?? '');
    if (/missed/i.test(d)) return false;
    return /goal/i.test(t) || /goal/i.test(d);
  });
  const goalBits = goals
    .map((e: any) => {
      const scorer = String(e.player ?? e.assist ?? e.team ?? '').trim();
      if (!scorer) return null;
      const minuteNum = Number(e.minute);
      const min =
        Number.isFinite(minuteNum) && minuteNum > 0 ? `${minuteNum}'` : '';
      const own = /own/i.test(String(e.detail ?? ''))
        ? language === 'en'
          ? ' OG'
          : ' (عكس)'
        : '';
      const pen =
        /penalty/i.test(String(e.detail ?? '')) && !/own/i.test(String(e.detail ?? ''))
          ? language === 'en'
            ? ' pen'
            : ' (جزاء)'
          : '';
      return `${scorer}${own}${pen}${min ? ` ${min}` : ''}`.trim();
    })
    .filter(Boolean);
  const goalLine = goalBits.length
    ? language === 'en'
      ? `Goals: ${goalBits.join(', ')}`
      : `الأهداف: ${goalBits.join('، ')}`
    : '';

  const team = String(parsed.teamName ?? '');
  const lineups = Array.isArray(parsed.lineups) ? parsed.lineups : [];
  const ours =
    (team
      ? lineups.find((l: any) =>
          String(l?.team ?? '')
            .toLowerCase()
            .includes(team.toLowerCase().slice(0, 6)),
        )
      : null) ?? lineups[0];
  const xi = Array.isArray(ours?.startXI) ? ours.startXI.filter(Boolean).slice(0, 11) : [];
  const xiLine =
    xi.length >= 7
      ? language === 'en'
        ? `${ours?.team ?? 'XI'} (${ours?.formation ?? 'XI'}): ${xi.join(', ')}`
        : `${ours?.team ?? 'التشكيلة'} (${ours?.formation ?? 'XI'}): ${xi.join('، ')}`
      : '';

  return [header, goalLine && `- ${goalLine}`, xiLine && `- ${xiLine}`].filter(Boolean).join('\n');
}

/** Last game the player actually played — answered from 365, not the model. */
export function formatPlayerLastMatchReply(parsed: any, language: MessageLanguage): string | null {
  if (!parsed || parsed.error || parsed.status === 'need_clarification') return null;
  const name = parsed.name || parsed.resolvedAs || parsed.best?.name;
  const last = parsed.lastMatch;
  const opponent = String(last?.opponent ?? '').trim();
  if (!name || !opponent) return null;
  const en = language === 'en';
  const competition = last.competition ? (en ? ` in ${last.competition}` : ` في ${last.competition}`) : '';
  const when = typeof last.kickoff === 'string' && last.kickoff.length >= 10
    ? (en ? ` on ${last.kickoff.slice(0, 10)}` : ` يوم ${last.kickoff.slice(0, 10)}`)
    : '';
  const rating =
    last.rating != null && Number.isFinite(Number(last.rating))
      ? en
        ? ` Rating **${last.rating}**.`
        : ` تقييمه **${last.rating}**.`
      : '';
  return en
    ? `**${name}**'s last match was against **${opponent}**${competition}${when}.${rating}`
    : `آخر مباراة لـ **${name}** كانت قدام **${opponent}**${competition}${when}.${rating}`;
}

async function streamFinalAnswer(
  client: OpenAI,
  model: string,
  messages: ChatCompletionMessageParam[],
  onToken: (token: string) => void,
  signal?: AbortSignal,
  maxTokens: number = AGENT_FINAL_MAX_TOKENS,
  language: MessageLanguage = 'ar',
): Promise<string> {
  // Without tools + tool_choice 'none', Qwen keeps emitting tool calls here
  // (finish=tool_calls, empty content) and every step comes back blank.
  const runOnce = async (
    msgs: ChatCompletionMessageParam[],
    budget: number,
  ): Promise<{ text: string; finishReason: string | null }> => {
    const stream = (await createAgentCompletion(client, {
      model,
      messages: msgs,
      tools: AGENT_TOOLS,
      tool_choice: 'none',
      temperature: AGENT_ANSWER_TEMPERATURE,
      max_tokens: budget,
      stream: true,
      reasoning: { effort: 'none' },
    })) as AsyncIterable<{
      choices: Array<{
        finish_reason?: string | null;
        delta?: { content?: string | null };
      }>;
    }>;
    let text = '';
    let finishReason: string | null = null;
    for await (const chunk of stream) {
      if (signal?.aborted) break;
      const choice = chunk.choices[0];
      if (!choice) continue;
      if (choice.finish_reason) finishReason = choice.finish_reason;
      const token = choice.delta?.content ?? '';
      if (!token) continue;
      text += token;
      onToken(token);
    }
    return { text, finishReason };
  };

  const first = await runOnce(messages, maxTokens);
  let full = first.text;
  if (first.finishReason === 'length' && full.trim() && !signal?.aborted) {
    logger.warn(
      `[chat-agent] final finish_reason=length chars=${full.length} — continuing once`,
    );
    const contMsgs: ChatCompletionMessageParam[] = [
      ...messages,
      { role: 'assistant', content: full },
      {
        role: 'user',
        content:
          language === 'en'
            ? 'Continue the answer from where you stopped. Do not repeat what you already wrote.'
            : 'كمّل الرد من حيث وقفت بالظبط، من غير ما تكرّر اللي اتكتب.',
      },
    ];
    const cont = await runOnce(contMsgs, maxTokens);
    if (cont.text) full += cont.text;
  }
  return full.trim();
}

function shouldRequireTools(message: string): boolean {
  const m = message.trim();
  if (m.length < 2) return false;
  if (/^(hi|hello|hey|اهلا|أهلا|السلام|سلام|ازيك|عامل ايه|صباح|مساء)[\s!.,؟?]*$/i.test(m)) {
    return false;
  }
  if (looksLikeNameLookup(m) || isCompoundQuestion(m)) return true;
  return /(معلوم|نبذ|قارن|مقارن|احسن|أحسن|افضل|أفضل|هدف|جول|سجل|مين|كام|عدد|فين|أين|اين|يلعب|سيزون|موسم|بيانات|احصائ|إحصائ|كاس|كأس|شامبيونز|افريق|أفريق|اهلي|أهلي|مبار|ماتش|لايف|مباشر|اليوم|النهاردة|الجايه|الجاية|القادمة|القادمه|اهداف|أهداف|صنع|تروفي|ألقاب|القاب|نادي|دوري|مدرب|مدير فني|منتخب|ترتيب|جدول|هداف|تشكيلة|قائمة|لاعبين|coach|manager|where|how many|season|trophy|champions|live|today|upcoming|next|goals|assists|club|squad|scorer)/i.test(
    m,
  );
}

/** Keep "Home 2-1 Away" and dates in source order inside Arabic (RTL) bubbles. */
function ltrIsolate(value: string): string {
  return `\u2066${value}\u2069`;
}

/** Read the clock from the ISO string. `new Date()` would shift it by timezone. */
function formatKickoffLabel(iso: string): string {
  const match = iso.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (!match) return iso.slice(0, 16).replace('T', ' ');
  const [, year, month, day, hour, minute] = match;
  return `${day}/${month}/${year} ${hour}:${minute}`;
}

function formatScoreline(home: string, away: string, homeGoals: string | number, awayGoals: string | number): string {
  return ltrIsolate(`${home} ${homeGoals}-${awayGoals} ${away}`);
}

function formatCompactMatch(m: any): string | null {
  if (!m || (typeof m !== 'object')) return null;
  const home = String(m.home ?? '').trim();
  const away = String(m.away ?? '').trim();
  if (!home && !away) return null;
  const hs = m.score?.home;
  const as = m.score?.away;
  if (hs != null && as != null) return formatScoreline(home || '—', away || '—', hs, as);
  const pair = `${home || '—'} vs ${away || '—'}`;
  const kickoff = typeof m.kickoff === 'string' ? formatKickoffLabel(m.kickoff) : '';
  return ltrIsolate(kickoff ? `${pair} — ${kickoff}` : pair);
}

const INFO_REQUEST_RE =
  /معلوم|نبذ|اعرف|أعرف|نعرف|قولي|عايز|احكي|كلمني|سيره|سيرة|مسيره|مسيرة|(?:^|\s)عن(?:\s|$)|\babout\b|\binfo|tell\s+me|a3raf|3an\b|ma3lomat/i;

/** "ميسي ورونالدو" / "قارن بين …" / "messi vs ronaldo" — more than one entity or a comparison. */
function isCompoundQuestion(message: string): boolean {
  const q = normalizeArabicDialect(message);
  if (/قارن|مقارن|الفرق\s+بين|احسن\s+من|أحسن\s+من|افضل\s+من|أفضل\s+من|\bvs\.?\b|\bversus\b|\bcompare|\bbetter\s+than\b|\s(?:ولا|ضد|and)\s/i.test(q)) {
    return true;
  }
  const name = stripColloquialFillers(q.replace(/[؟?!.،,]/g, ' '));
  const words = name.split(' ').filter(Boolean);
  return words.length >= 2 && words.slice(1).some((w) => w.length >= 4 && w.startsWith('و'));
}

/**
 * A bare name ("إمام عاشور" / "ليونيل ميسي") or a request wrapped around one in
 * any dialect ("ممكن تقولي معلومات عن ميسي لو سمحت") should search and open a profile.
 */
function looksLikeNameLookup(message: string): boolean {
  const q = normalizeArabicDialect(message).replace(/[؟?!.،,]/g, ' ').replace(/\s+/g, ' ').trim();
  if (q.length < 2) return false;
  if (/نظام\s*أكل|دايت|رجيم|\bdiet\b|تدريب|تمرين/i.test(q)) return false;
  if (!/[\u0600-\u06FFa-zA-Z]/.test(q)) return false;
  if (isCompoundQuestion(q)) return false;
  const words = q.split(' ').filter(Boolean);
  if (q.length <= 48 && words.length <= 4) return true;
  if (!INFO_REQUEST_RE.test(q)) return false;
  const name = stripColloquialFillers(q);
  return name.length >= 2 && name.split(' ').length <= 3;
}

export function formatEntityBrief(parsed: any, language: MessageLanguage): string | null {
  if (!parsed || parsed.error || parsed.status === 'need_clarification') return null;
  const en = language === 'en';
  const facts = parsed.quickFacts ?? {};
  const bestType = String(parsed.best?.type ?? '');
  const isPlayer =
    parsed.source === '365scores_profile' ||
    bestType === 'player' ||
    parsed.athleteId != null;
  const isClub =
    !isPlayer &&
    (parsed.source === '365scores_team' || bestType === 'club' || bestType === 'national_team' || parsed.competitorId);

  if (isPlayer) {
    const name = parsed.name || parsed.resolvedAs || parsed.best?.name;
    if (!name) return null;
    const club = parsed.club || facts.currentClub;
    const position = facts.position || parsed.profile?.position;
    const age = facts.age || parsed.profile?.age;
    const nationality = facts.nationality || parsed.profile?.nationality;
    const jersey = facts.jerseyNumber || parsed.profile?.jerseyNumber;
    const season = parsed.seasonStats;
    const nextGame = formatCompactMatch(parsed.nextGame);
    const seasons: any[] = Array.isArray(parsed.recentSeasons) ? parsed.recentSeasons : [];
    const table = seasons.length
      ? [
          en
            ? '| Season | Club | G | A | Apps |'
            : '| الموسم | النادي | أهداف | صناعة | لعب |',
          '| --- | --- | --- | --- | --- |',
          ...seasons.slice(0, 5).map((s) => {
            const team = Array.isArray(s.clubs) && s.clubs[0] ? s.clubs[0] : '—';
            return `| ${s.label ?? '—'} | ${team} | ${s.goals ?? 0} | ${s.assists ?? 0} | ${s.appearances ?? 0} |`;
          }),
        ].join('\n')
      : null;
    const lines = [
      club
        ? (en ? `**${name}** plays for **${club}**.` : `**${name}** بيلعب دلوقتي في **${club}**.`)
        : `**${name}**`,
      position ? (en ? `Position: ${position}.` : `مركز اللعب: ${position}.`) : null,
      age ? (en ? `Age: ${age}.` : `السن: ${age}.`) : null,
      nationality ? (en ? `Nationality: ${nationality}.` : `الجنسية: ${nationality}.`) : null,
      jersey ? (en ? `Shirt number: ${jersey}.` : `رقم القميص: ${jersey}.`) : null,
      season
        ? (en
            ? `Latest season (${season.label}): **${season.goals ?? 0}** goals / **${season.assists ?? 0}** assists / **${season.appearances ?? 0}** apps.`
            : `آخر موسم (${season.label}): **${season.goals ?? 0}** هدف / **${season.assists ?? 0}** صناعة / **${season.appearances ?? 0}** مباراة.`)
        : facts.latestSeasonLine || null,
      nextGame ? (en ? `Next match: ${nextGame}.` : `المباراة الجاية: ${nextGame}.`) : null,
      table,
      en
        ? 'Open the player profile below for the full card.'
        : 'تقدر تفتح بروفايل اللاعب من الزر تحت.',
    ].filter(Boolean);
    return lines.join('\n');
  }

  if (isClub) {
    const name = parsed.teamName || parsed.name || parsed.best?.name;
    if (!name) return null;
    const coach = parsed.coach || facts.coach;
    const coachNat = parsed.coachNationality;
    const country = parsed.country;
    const stadium = parsed.stadium || facts.stadium;
    const founded = parsed.founded || facts.founded;
    const competitions: Array<{ name?: string }> = Array.isArray(parsed.competitions)
      ? parsed.competitions
      : [];
    const league = competitions[0]?.name ?? null;
    const otherComps = competitions
      .slice(1, 4)
      .map((c) => c?.name)
      .filter(Boolean);
    const caf =
      parsed.cafChampionsLeagueWins ?? facts.cafChampionsLeagueWins ?? null;
    const pos = parsed.leaguePosition ?? facts.leaguePosition ?? null;
    const notables: string[] = Array.isArray(parsed.notablePlayers)
      ? parsed.notablePlayers.filter(Boolean).slice(0, 6)
      : [];
    const finished: any[] = Array.isArray(parsed.recentMatches?.finished)
      ? parsed.recentMatches.finished
      : [];
    const scorelines = finished
      .slice(0, 5)
      .filter((m) => m?.home && m?.away && m?.score?.home != null && m?.score?.away != null)
      .map((m) => formatScoreline(String(m.home), String(m.away), m.score.home, m.score.away));
    const formRows: Array<{ result?: string; opponent?: string; score?: string }> =
      scorelines.length
        ? []
        : Array.isArray(parsed.form)
          ? parsed.form.slice(0, 5)
          : [];
    const nextMatch = formatCompactMatch(
      facts.nextMatch ??
        parsed.recentMatches?.live?.[0] ??
        parsed.recentMatches?.upcoming?.[0],
    );
    const lastMatch = formatCompactMatch(
      facts.lastMatch ?? parsed.recentMatches?.finished?.[0],
    );

    const formTable =
      scorelines.length >= 1
        ? [
            en ? '| Match |' : '| المباراة |',
            '| --- |',
            ...scorelines.map((line) => `| ${line} |`),
          ].join('\n')
        : formRows.length >= 2
          ? [
              en ? '| Result | Opponent | Score |' : '| الحالة | الخصم | النتيجة |',
              '| --- | --- | --- |',
              ...formRows.map((r) => {
                const result = r.result && r.result !== '?' ? r.result : '—';
                const score = r.score ? ltrIsolate(r.score) : '—';
                return `| ${result} | ${r.opponent || '—'} | ${score} |`;
              }),
            ].join('\n')
          : null;

    const lines = [
      coach
        ? en
          ? `**${name}** — head coach **${coach}**${coachNat ? ` (${coachNat})` : ''}.`
          : `**${name}** — المدرب الحالي **${coach}**${coachNat ? ` (${coachNat})` : ''}.`
        : `**${name}**`,
      league
        ? en
          ? `Competition: **${league}**${otherComps.length ? ` · also ${otherComps.join(', ')}` : ''}.`
          : `بيلعب في **${league}**${otherComps.length ? ` · وكمان ${otherComps.join('، ')}` : ''}.`
        : null,
      country ? (en ? `Country: ${country}.` : `البلد: ${country}.`) : null,
      stadium ? (en ? `Stadium: ${stadium}.` : `الملعب: ${stadium}.`) : null,
      founded ? (en ? `Founded: ${founded}.` : `تأسس: ${founded}.`) : null,
      caf != null
        ? en
          ? `CAF Champions League titles: **${caf}**.`
          : `ألقاب دوري أبطال أفريقيا: **${caf}**.`
        : null,
      pos
        ? en
          ? `League position: **${pos.rank}** — P${pos.played} · Pts ${pos.points} · GD ${pos.gd}${pos.leagueName ? ` (${pos.leagueName})` : ''}.`
          : `ترتيب الدوري: **${pos.rank}** — لعب ${pos.played} · نقاط ${pos.points} · فارق ${pos.gd}${pos.leagueName ? ` (${pos.leagueName})` : ''}.`
        : null,
      notables.length
        ? en
          ? `Notable players: ${notables.join(', ')}.`
          : `أبرز اللاعبين: ${notables.join('، ')}.`
        : null,
      formTable
        ? en
          ? `Recent form:\n${formTable}`
          : `آخر النتائج:\n${formTable}`
        : null,
      nextMatch ? (en ? `Next match: ${nextMatch}.` : `المباراة الجاية: ${nextMatch}.`) : null,
      !formTable && lastMatch
        ? en
          ? `Last match: ${lastMatch}.`
          : `آخر مباراة: ${lastMatch}.`
        : null,
      en
        ? 'Open the club profile below for the full page.'
        : 'تقدر تفتح بروفايل النادي الكامل من الزر تحت.',
    ].filter(Boolean);
    return lines.join('\n');
  }

  return null;
}
/** Short voice for the tool agent. The long legacy prompt fights the tool rules and slows the first token. */
export function buildAgentVoicePrompt(mode: 'short' | 'medium' | 'detailed'): string {
  const length =
    mode === 'short'
      ? 'لو السؤال واقعي برقم واحد (مين سجل / كام هدف / فين بيلعب): جملة كاملة + سطر دعم لو مفيد. متختصرش بروفايل لاعب/نادي في سطرين.'
      : mode === 'detailed'
        ? 'ابدأ بالخلاصة في سطر، وبعدين جدول أو ٤–٦ نقط، وخلّص الفكرة.'
        : 'الخلاصة في أول سطر، وبعدين ٢–٥ نقط أو جدول واحد. لبروفايل نادي/لاعب: غطِّ المدرب/الملعب/الترتيب/الفورم/الألقاب المتاحة من الأدوات.';
  return [
    'أنت 90Plus agent، صاحب كروي جوه تطبيق 90Plus.',
    'ابدأ بالإجابة في أول سطر، و**بولد** الاسم أو الرقم أو النادي المهم.',
    length,
    'افهم السؤال بأي لهجة أو فرانكو أو أخطاء إملائية، وجاوب على كل أجزاء السؤال المركّب.',
    'لو السؤال عربي: نفس لهجة المستخدم لو واضحة، وإلا لهجة مصرية طبيعية. لو إنجليزي: إنجليزي واضح. من غير حشو ومن غير إيموجي كتير.',
    'كمّل الجملة والجدول لآخر صف. متقفش في نص فكرة.',
    'أي رقم أو نادي حالي أو نتيجة أو دقيقة مباراة لازم ييجي من أداة البيانات. ممنوع تخمين حاجة بتتغير.',
    'لو الأداة رجّعت بيانات ناقصة: جاوب باللي موجود بوضوح، وقول إيه اللي مش متاح — ممنوع تعوّض من الذاكرة بأرقام أو نوادي حالية.',
    'التاريخ الثابت القديم تقدر تقوله لو الأداة مرجّعتش حاجة، ومن غير أرقام مش متأكد منها.',
    'نطاقك: كرة القدم، التمرين، التغذية الرياضية، والاستشفاء. برا النطاق اعتذر في سطر.',
    'لو فيه سباب، ارفض بهدوء.',
    'متذكرش tool ولا API ولا إن في أداة شغالة.',
  ].join('\n');
}

export interface AgentHistoryItem {
  role: 'user' | 'assistant';
  content: string;
}

export interface RunFootballAgentParams {
  systemPrompt: string;
  history: AgentHistoryItem[];
  userMessage: string;
  language: MessageLanguage;
  onToken: (token: string) => void;
  signal?: AbortSignal;
}

export interface RunFootballAgentResult {
  fullText: string;
  usedModel: string;
  toolsUsed: string[];
  navLinks: ChatNavLink[];
}

/**
 * The agent's OpenRouter client. Exported (as createAgentOpenAIClient) so other
 * agent surfaces — the Questions round builder — reuse these exact credentials,
 * base URL and headers instead of resolving their own. Behaviour unchanged.
 */
function buildClient(): OpenAI | null {
  const apiKey = process.env.OPENROUTER_API_KEY ?? process.env.AI_API_KEY ?? '';
  if (!apiKey) return null;
  const baseURL =
    process.env.OPENROUTER_BASE_URL ??
    process.env.AI_BASE_URL ??
    'https://openrouter.ai/api/v1';
  return new OpenAI({
    apiKey,
    baseURL,
    defaultHeaders: {
      'HTTP-Referer': 'https://90plus.pro',
      'X-Title': '90Plus AI Agent',
    },
  });
}

type ToolCallAcc = {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
};

function mergeToolCallDelta(
  acc: Map<number, ToolCallAcc>,
  deltas: Array<{
    index?: number;
    id?: string;
    type?: string;
    function?: { name?: string; arguments?: string };
  }>,
): void {
  for (const d of deltas) {
    const idx = d.index ?? 0;
    const cur = acc.get(idx) ?? {
      id: '',
      type: 'function' as const,
      function: { name: '', arguments: '' },
    };
    if (d.id) cur.id = d.id;
    if (d.function?.name) cur.function.name += d.function.name;
    if (d.function?.arguments) cur.function.arguments += d.function.arguments;
    acc.set(idx, cur);
  }
}

function toToolCalls(acc: Map<number, ToolCallAcc>): ChatCompletionMessageToolCall[] {
  return [...acc.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, t]) => ({
      id: t.id || `call_${t.function.name}_${Math.random().toString(36).slice(2, 8)}`,
      type: 'function' as const,
      function: {
        name: t.function.name,
        arguments: t.function.arguments || '{}',
      },
    }));
}

/**
 * Run the football tool-calling agent. Throws if OpenRouter is not configured
 * or the loop fails before producing any answer tokens.
 */
export async function runFootballAgent(
  params: RunFootballAgentParams,
): Promise<RunFootballAgentResult> {
  if (!isChatAgentConfigured()) {
    throw new Error('chat_agent_not_configured');
  }
  const client = buildClient();
  if (!client) throw new Error('chat_agent_no_client');

  const model = resolveAgentModel();
  const toolsUsed: string[] = [];
  let fullText = '';
  let lastToolPayloads: string[] = [];
  const allToolPayloads: string[] = [];

  // "ايوه ده قصدي" after our "قصدك X؟" → treat the turn as a question about X.
  const confirmedName = resolveConfirmedName(params.history, params.userMessage);
  // Routing sees the dialect-normalized text; the model still gets the user's own words.
  const userMessage = confirmedName ?? normalizeArabicDialect(params.userMessage);
  const routingHistory = normalizeUserHistory(params.history);
  const modelUserMessage = confirmedName
    ? `${params.userMessage}\n\n` +
      (params.language === 'en'
        ? `(The user confirmed they mean: ${confirmedName}. Answer about ${confirmedName} now — do not ask again.)`
        : `(المستخدم أكّد إن قصده: ${confirmedName}. جاوب عن ${confirmedName} دلوقتي ومتسألش تاني.)`)
    : params.userMessage;
  if (confirmedName) logger.info(`[chat-agent] confirmation → "${confirmedName}"`);

  const finish = (text: string): RunFootballAgentResult => {
    const navLinks = extractChatNavLinks(
      allToolPayloads,
      toolsUsed,
      params.language,
      userMessage,
    );
    return { fullText: text, usedModel: model, toolsUsed, navLinks };
  };

  const messages: ChatCompletionMessageParam[] = [
    {
      role: 'system',
      content: `${params.systemPrompt}\n\n${TOOL_USAGE_PREAMBLE}`,
    },
    ...params.history
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({ role: m.role, content: m.content }) as ChatCompletionMessageParam),
    { role: 'user', content: modelUserMessage },
  ];

  const startedAt = Date.now();
  const focusTeam = extractFocusTeamFromHistory(routingHistory, userMessage);
  if (focusTeam) {
    messages[0] = {
      role: 'system',
      content:
        `${String(messages[0].content)}\n\n` +
        (params.language === 'en'
          ? `Conversation focus club: ${focusTeam}. If the user says "the team" / scorers / squad / last match, they mean this club.`
          : `النادي الحالي في الشات: ${focusTeam}. لو المستخدم قال الفريق / الهداف / التشكيلة / اللاعبين / تفاصيل الماتش اللي خلص فالمقصود النادي ده.`),
    };
  }

  const matchFollowUp = isLastMatchFollowUp(userMessage);
  const planned = planAgentPrefetch(userMessage, params.history);
  const prefetchQuery = planned?.query ?? null;
  const prefetchTool = planned?.tool ?? null;

  if (prefetchQuery && prefetchTool) {
    const tPrefetch = Date.now();
    try {
      const args =
        prefetchTool === 'search_football'
          ? { query: prefetchQuery }
          : { team_name: prefetchQuery };
      const payload = await executeAgentTool(prefetchTool, JSON.stringify(args), {
        language: params.language,
        userMessage: userMessage,
      });
      toolsUsed.push(prefetchTool);
      allToolPayloads.push(payload);
      logger.info(
        `[chat-agent] prefetch ${prefetchTool} q="${prefetchQuery}" ${Date.now() - tPrefetch}ms`,
      );
      let parsed: any = null;
      try {
        parsed = JSON.parse(payload);
      } catch {
        parsed = null;
      }
      const clarify = formatPrefetchClarification(parsed, params.language);
      if (clarify) {
        fullText = clarify;
        params.onToken(clarify);
        logger.info(`[chat-agent] prefetch clarify ${Date.now() - startedAt}ms`);
        return finish(fullText);
      }
      if (matchFollowUp && prefetchTool === 'search_football') {
        const playerLast =
          formatPlayerLastMatchReply(parsed, params.language) ||
          formatEntityBrief(parsed, params.language);
        if (playerLast) {
          fullText = playerLast;
          params.onToken(playerLast);
          logger.info(`[chat-agent] prefetch player-last-match ${Date.now() - startedAt}ms`);
          return finish(fullText);
        }
      }
      if (looksLikeNameLookup(userMessage) && !matchFollowUp) {
        const brief = formatEntityBrief(parsed, params.language);
        if (brief) {
          fullText = brief;
          params.onToken(brief);
          logger.info(`[chat-agent] prefetch name brief ${Date.now() - startedAt}ms`);
          return finish(fullText);
        }
      }
      const scored = formatScorersReply(parsed, params.language);
      if (scored && prefetchTool === 'get_team_scorers') {
        fullText = scored;
        params.onToken(scored);
        logger.info(`[chat-agent] prefetch scorers ${Date.now() - startedAt}ms`);
        return finish(fullText);
      }
      const squad = formatSquadReply(parsed, params.language);
      if (squad && prefetchTool === 'get_team_squad') {
        fullText = squad;
        params.onToken(squad);
        logger.info(`[chat-agent] prefetch squad ${Date.now() - startedAt}ms`);
        return finish(fullText);
      }
      const lastMatch = formatTeamMatchReply(parsed, params.language);
      if (lastMatch && prefetchTool === 'get_team_match') {
        fullText = lastMatch;
        params.onToken(lastMatch);
        logger.info(`[chat-agent] prefetch team-match ${Date.now() - startedAt}ms`);
        return finish(fullText);
      }
      if (parsed && !parsed.error && (parsed.status === 'ok' || parsed.source || parsed.quickFacts)) {
        lastToolPayloads = [payload];
        messages.push({
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: `prefetch_${prefetchTool}`,
              type: 'function',
              function: {
                name: prefetchTool,
                arguments: JSON.stringify(args),
              },
            },
          ],
        });
        messages.push({
          role: 'tool',
          tool_call_id: `prefetch_${prefetchTool}`,
          content: payload,
        });
        const groundedFacts = extractGroundedFacts(lastToolPayloads);
        const groundingMsg = buildGroundingSystemMessage(groundedFacts);
        if (groundingMsg) {
          messages.push({ role: 'system', content: groundingMsg });
        }
        const groundedReply = buildGroundedFactReply(
          userMessage,
          groundedFacts,
          params.language,
        );
        if (groundedReply) {
          fullText = groundedReply;
          params.onToken(groundedReply);
          logger.info(`[chat-agent] prefetch grounded ${Date.now() - startedAt}ms`);
          return finish(fullText);
        }
        fullText = await streamFinalAnswer(
          client,
          model,
          messages,
          params.onToken,
          params.signal,
          finalTokenBudget(lastToolPayloads),
          params.language,
        );
        logger.info(
          `[chat-agent] prefetch+stream total=${Date.now() - startedAt}ms chars=${fullText.length}`,
        );
        if (fullText) return finish(fullText);
      }
    } catch (err) {
      logger.warn(
        `[chat-agent] prefetch failed, falling through to tool loop:`,
        (err as Error)?.message ?? err,
      );
    }
  }

  for (let step = 0; step < MAX_STEPS; step++) {
    if (params.signal?.aborted) break;

    const toolCallAcc = new Map<number, ToolCallAcc>();
    let stepContent = '';
    let sawToolCalls = false;
    let finishReason: string | null = null;

    let stream: AsyncIterable<{
      choices: Array<{
        finish_reason?: string | null;
        delta?: {
          content?: string | null;
          tool_calls?: Array<{
            index?: number;
            id?: string;
            type?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
    }>;

    // Tool-picking turns stay small; free-form answers need the final budget so
    // Arabic club/player replies don't die mid-word on finish_reason=length.
    const forceTools = step === 0 && shouldRequireTools(userMessage);
    const stepMaxTokens = forceTools ? AGENT_STREAM_MAX_TOKENS : finalTokenBudget(lastToolPayloads);

    try {
      stream = (await createAgentCompletion(client, {
        model,
        messages,
        tools: AGENT_TOOLS,
        parallel_tool_calls: true,
        tool_choice: forceTools ? 'required' : 'auto',
        temperature: forceTools ? AGENT_TOOL_TEMPERATURE : AGENT_ANSWER_TEMPERATURE,
        max_tokens: stepMaxTokens,
        stream: true,
        reasoning: { effort: 'none' },
      })) as unknown as typeof stream;
    } catch (err) {
      logger.error(
        `[chat-agent] OpenRouter create failed step=${step}:`,
        (err as Error)?.message ?? err,
      );
      throw err;
    }

    for await (const chunk of stream) {
      if (params.signal?.aborted) break;
      const choice = chunk.choices[0];
      if (!choice) continue;
      if (choice.finish_reason) finishReason = choice.finish_reason;

      const delta = choice.delta;
      if (delta?.tool_calls?.length) {
        sawToolCalls = true;
        mergeToolCallDelta(toolCallAcc, delta.tool_calls);
      }
      const token = delta?.content ?? '';
      if (token) {
        stepContent += token;
        if (!sawToolCalls) {
          fullText += token;
          params.onToken(token);
        }
      }
    }

    const toolCalls = toToolCalls(toolCallAcc);

    if (toolCalls.length > 0) {
      fullText = '';
      messages.push({
        role: 'assistant',
        content: stepContent || null,
        tool_calls: toolCalls,
      });

      const results = await Promise.all(
        toolCalls.map(async (tc) => {
          const fn =
            tc.type === 'function'
              ? tc.function
              : { name: 'unknown', arguments: '{}' };
          const name = fn.name;
          toolsUsed.push(name);
          logger.info(`[chat-agent] tool call: ${name}`);
          const tTool = Date.now();
          const content = await executeAgentTool(name, fn.arguments, {
            language: params.language,
            userMessage: userMessage,
          });
          logger.info(`[chat-agent] tool ${name} ${Date.now() - tTool}ms`);
          return {
            role: 'tool' as const,
            tool_call_id: tc.id,
            content,
          };
        }),
      );
      lastToolPayloads = results.map((r) => r.content);
      allToolPayloads.push(...lastToolPayloads);
      messages.push(...results);

      // ─── Strict grounding ────────────────────────────────────────────────
      // The model fetches correct data but embellishes/contradicts it from
      // memory (invented WC years, wrong current club, "hasn't won" narratives).
      // Pin it to the tool numbers/club and, for high-risk single-fact
      // questions, answer deterministically so it can never contradict them.
      const groundedFacts = extractGroundedFacts(lastToolPayloads);
      const groundingMsg = buildGroundingSystemMessage(groundedFacts);
      if (groundingMsg) {
        messages.push({ role: 'system', content: groundingMsg });
      }

      const groundedReply = buildGroundedFactReply(
        userMessage,
        groundedFacts,
        params.language,
      );
      if (groundedReply) {
        fullText = groundedReply;
        params.onToken(groundedReply);
        return finish(fullText);
      }

      // Always stream the user-facing answer with the full budget — including
      // the last step. Skipping this left finish_reason=length stubs mid-word.
      try {
        const answer = await streamFinalAnswer(
          client,
          model,
          messages,
          params.onToken,
          params.signal,
          finalTokenBudget(lastToolPayloads),
          params.language,
        );
        if (answer) {
          fullText = answer;
          logger.info(`[chat-agent] streamed final ${Date.now() - startedAt}ms`);
          return finish(fullText);
        }
        logger.warn('[chat-agent] streamed final answer empty — retrying loop');
      } catch (err) {
        logger.warn(
          '[chat-agent] streamed final failed, continuing loop:',
          (err as Error)?.message ?? err,
        );
      }
      continue;
    }

    // Model answered without tools (already streamed via onToken).
    if (stepContent) {
      if (!fullText) fullText = stepContent;

      // Hit the token wall mid-sentence — one continuation with the full budget.
      if (finishReason === 'length') {
        logger.warn(
          `[chat-agent] finish_reason=length step=${step} chars=${fullText.length} — continuing`,
        );
        messages.push({ role: 'assistant', content: stepContent });
        messages.push({
          role: 'user',
          content:
            params.language === 'en'
              ? 'Continue the answer from where you stopped. Do not repeat what you already wrote.'
              : 'كمّل الرد من حيث وقفت بالظبط، من غير ما تكرّر اللي اتكتب.',
        });
        try {
          const cont = await streamFinalAnswer(
            client,
            model,
            messages,
            params.onToken,
            params.signal,
            finalTokenBudget(lastToolPayloads),
            params.language,
          );
          if (cont) fullText = `${fullText}${cont}`;
        } catch (err) {
          logger.warn(
            '[chat-agent] length-continuation failed:',
            (err as Error)?.message ?? err,
          );
        }
      }
      return finish(fullText);
    }

    logger.warn(
      `[chat-agent] empty step finish=${finishReason ?? 'none'} step=${step}`,
    );
    break;
  }

  // Soft fallback: never leave the user with a blank service error if tools ran.
  if (!fullText && lastToolPayloads.length > 0) {
    const fallback =
      params.language === 'en'
        ? 'I pulled the latest data but could not finish the reply. Please ask again in a moment.'
        : 'جيب البيانات اللحظية بس الرد اتقطع. جرّب تبعت السؤال تاني بعد لحظات.';
    fullText = fallback;
    params.onToken(fallback);
    return finish(fullText);
  }

  if (!fullText) {
    throw new Error('chat_agent_empty_response');
  }
  return finish(fullText);
}

export { isChatAgentConfigured, resolveAgentModel };
export { buildClient as createAgentOpenAIClient };
