import { useState, useCallback } from 'react';
import { ChatMessage, ScanContext } from '../../shared/types';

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
        ? 'No API key set — add one in Settings → AI.'
        : raw.includes('OpenRouter 4')
          ? 'API key invalid or rate limited.'
          : 'Something went wrong. Try again.';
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
