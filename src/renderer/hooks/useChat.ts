import { useState, useCallback } from 'react';
import { ChatMessage, ScanContext } from '../../shared/types';

/** Plain-language reason for a failed AI request. */
export function aiErrorMessage(raw: string): string {
  if (raw.includes('NO_API_KEY'))      return 'No API key set — add one in Settings.';
  if (/OpenRouter 40[13]/.test(raw))   return 'OpenRouter rejected the API key — check it in Settings.';
  if (raw.includes('OpenRouter 402'))  return 'Your OpenRouter account is out of credit.';
  if (raw.includes('OpenRouter 404'))  return 'The AI model is unavailable. Check that your OpenRouter privacy settings allow free models.';
  if (raw.includes('OpenRouter 429'))  return 'The AI service is busy (rate limit). Wait a minute and try again.';
  return 'The AI service did not respond. Check your connection and try again.';
}

export function useChat() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isThinking, setIsThinking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = useCallback(async (
    userText: string,
    ctx: ScanContext,
    onSuccess?: () => void,
  ): Promise<boolean> => {
    const userMsg: ChatMessage = { role: 'user', content: userText.trim() };
    const next = [...messages, userMsg];
    setMessages(next);
    setIsThinking(true);
    setError(null);
    try {
      const reply = await window.storeSmartAPI.chatWithAI(next, ctx);
      setMessages(prev => [...prev, { role: 'assistant', content: reply }]);
      onSuccess?.();
      return true;
    } catch (e: any) {
      const raw: string = e?.message ?? '';
      const msg = raw.includes('NO_API_KEY')
        ? 'No API key set — add one in Settings.'
        : raw.includes('LIMIT_REACHED')
          ? 'Free question used — upgrade to Pro for unlimited questions.'
          : aiErrorMessage(raw);
      setMessages(messages); // drop the unanswered question so a retry isn't sent twice
      setError(msg);
      return false;
    } finally {
      setIsThinking(false);
    }
  }, [messages]);

  const clear = useCallback(() => {
    setMessages([]);
    setError(null);
  }, []);

  return { messages, isThinking, error, send, clear };
}
