import { ChatMessage, ScanContext } from '../../shared/types';
import { getApiKey } from '../config';
import { STORE_URL } from '../../shared/store';
import { AI_MODEL } from './aiModel';

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

function fmt(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(0)} MB`;
  return `${(bytes / 1e3).toFixed(0)} KB`;
}

function buildSystemPrompt(ctx: ScanContext): string {
  const ago = Math.round((Date.now() - ctx.timestamp) / 60_000);
  const agoStr = ago < 2 ? 'just now' : ago < 60 ? `${ago} minutes ago` : `${Math.round(ago / 60)} hours ago`;

  const recsText = ctx.recommendations.length
    ? ctx.recommendations.map((r, i) =>
        `  ${i + 1}. ${r.title} (${r.type}): ${r.description} — ${fmt(r.sizeBytes)} across ${r.fileCount} files`
      ).join('\n')
    : '  None';

  const topFilesText = ctx.topFiles.slice(0, 15).map(f => {
    const riskTag = f.risk ? ` [${f.risk}]` : '';
    return `  ${f.name}${riskTag} — ${fmt(f.size)}, ${f.type}, ${f.ageDays}d old, ${f.path}`;
  }).join('\n');

  const { riskCounts: r } = ctx;
  const totalProtected = r.appBundle + r.system + r.buildCache + r.inUse + r.other;

  return [
    'You are Bragg Manager\'s AI assistant — an expert in macOS and Windows file systems and storage hygiene.',
    'Help the user understand their scan results and decide what is safe to delete or move.',
    'Be concise, specific, and honest. When unsure about safety, say so.',
    'Use plain English. Avoid generic advice — refer to the actual files and numbers below.',
    '',
    `SCAN: ${ctx.dirPath} (${agoStr})`,
    `Files: ${ctx.totalFiles.toLocaleString()} · Size: ${fmt(ctx.totalSizeBytes)}`,
    '',
    'RECOMMENDATIONS:',
    recsText,
    '',
    `PROTECTED FILES (excluded from recommendations): ${totalProtected.toLocaleString()} total`,
    `  App bundles: ${r.appBundle} · System: ${r.system} · Build cache: ${r.buildCache} · In-use: ${r.inUse} · App data, projects, online-only: ${r.other}`,
    '',
    'TOP FILES BY SIZE:',
    topFilesText || '  None',
  ].join('\n');
}

export async function chatWithAI(messages: ChatMessage[], ctx: ScanContext): Promise<string> {
  const apiKey = getApiKey() ?? process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error('NO_API_KEY');

  const response = await fetch(OPENROUTER_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': STORE_URL,
      'X-Title': 'Bragg Manager',
    },
    body: JSON.stringify({
      model: AI_MODEL,
      messages: [
        { role: 'system', content: buildSystemPrompt(ctx) },
        ...messages,
      ],
      temperature: 0.3,
      max_tokens: 4000, // reasoning models spend tokens before the answer
    }),
    signal: AbortSignal.timeout(90_000),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`OpenRouter ${response.status}: ${body}`);
  }

  const data: any = await response.json();
  const content = data?.choices?.[0]?.message?.content;
  if (!content) throw new Error('Empty response');
  return content as string;
}
