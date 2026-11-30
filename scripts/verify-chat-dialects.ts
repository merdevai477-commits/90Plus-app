/**
 * Live check: runs the real football agent (OpenRouter + data tools) on
 * questions in every dialect and prints the tools used + the start of each reply.
 *   npx tsx scripts/verify-chat-dialects.ts
 */
import 'dotenv/config';
import { buildAgentVoicePrompt, runFootballAgent } from '../src/services/chat-agent.service';
import { buildLanguageLockPrompt, resolveChatLanguage } from '../src/utils/message-language.util';

const QUESTIONS = [
  'بدي معلومات عن ميسي',
  'عايز معلومات عن ميسبي',
  'قولي معلومات عن ميسي',
  'ابغى اعرف عن محمد صلاح',
  'بغيت نعرف على حكيمي',
  'ممكن تقولي معلومات عن مبابي لو سمحت',
  'وين يلعب حكيمي الحين؟',
  'قديش جاب صلاح أهداف هالموسم',
  'شو صار بآخر مباراة للهلال',
  'منو مدرب ريال مدريد',
  'قارن بين ميسي ورونالدو',
  'مين احسن صلاح ولا مبابي',
  'بدي اعرف عن ميسي وكم هدف جاب بكاس العالم',
  'tell me about haaland',
  '3ayez a3raf 3an salah',
  'رونلدو بيلعب فين',
];

async function main() {
  let failures = 0;
  for (const q of QUESTIONS) {
    const language = resolveChatLanguage(q, 'ar');
    const started = Date.now();
    try {
      const res = await runFootballAgent({
        systemPrompt: [buildLanguageLockPrompt(language), buildAgentVoicePrompt('medium')].join('\n\n'),
        history: [],
        userMessage: q,
        language,
        onToken: () => {},
      });
      const text = res.fullText.replace(/\s+/g, ' ').trim();
      console.log(
        `\n### ${q}\nlang=${language} tools=[${res.toolsUsed.join(', ')}] ${Date.now() - started}ms\n${text.slice(0, 260)}`,
      );
    } catch (err) {
      failures += 1;
      console.log(`\n### ${q}\nERROR ${(err as Error)?.message ?? err}`);
    }
  }
  console.log(`\nDone. errors=${failures}/${QUESTIONS.length}`);
  process.exit(0);
}

main();
