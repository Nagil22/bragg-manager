import { Recommendation } from '../../shared/types';
import { getApiKey } from '../config';
import { STORE_URL } from '../../shared/store';
import { AI_MODEL, extractJson } from './aiModel';

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

interface AISuggestion {
  id: string;
  suggestedFolder?: string;
  aiReason?: string;
}

interface AIResponse {
  recommendations: AISuggestion[];
}

export async function enhanceWithAI(ruleRecs: Recommendation[]): Promise<Recommendation[]> {
  const apiKey = getApiKey() ?? process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw new Error('NO_API_KEY');
  }

  try {
    const payload = ruleRecs.map(rec => ({
      id: rec.id,
      title: rec.title,
      description: rec.description,
      actionType: rec.type,
      files: rec.files.slice(0, 10).map(f => ({       // cap at 10 to keep prompt small
        name: f.name,
        type: f.type,
        size: formatBytesAI(f.size),
        ageDays: Math.round((Date.now() - f.mtime) / (24 * 60 * 60 * 1000)),
      })),
    }));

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
          {
            role: 'system',
            content: [
              'You are a storage organisation expert. Analyse each recommendation and return a JSON object.',
              'For "move" actions: suggest a concise human-readable destination folder path on an external drive (e.g. "Archive/Old Videos"), relative, no drive name.',
              'For "delete" actions: confirm or suggest a safer alternative.',
              'Add a brief "aiReason" (max 15 words) explaining the suggestion.',
              'Return ONLY valid JSON matching this schema: { "recommendations": [{ "id": string, "suggestedFolder"?: string, "aiReason"?: string }] }',
            ].join(' '),
          },
          { role: 'user', content: JSON.stringify({ recommendations: payload }) },
        ],
        response_format: { type: 'json_object' },
        temperature: 0.1,
        max_tokens: 6000, // reasoning models spend tokens before the answer
      }),
      signal: AbortSignal.timeout(90_000),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`OpenRouter ${response.status}: ${body}`);
    }

    const data: any = await response.json();
    const raw = data?.choices?.[0]?.message?.content;
    if (!raw) throw new Error('Empty response from AI');

    const parsed: AIResponse = extractJson(raw) as AIResponse;
    const suggestions: AISuggestion[] = Array.isArray(parsed?.recommendations)
      ? parsed.recommendations
      : [];

    return ruleRecs.map(rec => {
      const aiRec = suggestions.find(a => a.id === rec.id);
      if (!aiRec) return rec;
      return {
        ...rec,
        suggestedFolder: aiRec.suggestedFolder ?? undefined,
        aiEnhanced: true,
        aiReason: aiRec.aiReason ?? undefined,
      };
    });
  } catch (err) {
    console.error('AI enhancement failed:', err);
    throw err; // the UI keeps the rule-based results and tells the user
  }
}

function formatBytesAI(bytes: number): string {
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 ** 3) return (bytes / (1024 ** 2)).toFixed(1) + ' MB';
  return (bytes / (1024 ** 3)).toFixed(2) + ' GB';
}
