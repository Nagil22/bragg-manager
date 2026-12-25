/** The one place the AI model is chosen (an OpenRouter model ID). */
export const AI_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b:free';

/** Models often wrap JSON in code fences or a sentence — take the outermost object. */
export function extractJson(raw: string): unknown {
  const start = raw.indexOf('{'), end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('AI returned no JSON');
  return JSON.parse(raw.slice(start, end + 1));
}
