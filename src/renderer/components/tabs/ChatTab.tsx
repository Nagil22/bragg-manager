import React, { useState, useRef, useEffect, memo, KeyboardEvent } from 'react';
import { ScanContext } from '../../../shared/types';
import { LicenseState } from '../../types/global';
import { useChat } from '../../hooks/useChat';
import { COLORS, FONT } from '../constants';

interface Props {
  scanContext:    ScanContext | null;
  license:        LicenseState;
  onShowPaywall:  () => void;
  onAfterChat:    () => void; // refresh license in parent
}

const SUGGESTIONS = [
  "What's safe to delete right now?",
  'Explain what these duplicate files are',
  'Are any build cache files safe to remove?',
  'Which files are taking the most space?',
];

function ChatTab({ scanContext, license, onShowPaywall, onAfterChat }: Props) {
  const { messages, isThinking, error, send, clear } = useChat();
  const [input, setInput] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Scroll to bottom whenever messages change
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isThinking]);

  const handleSend = () => {
    const text = input.trim();
    if (!text || !scanContext || isThinking) return;
    setInput('');
    send(text, scanContext);
    if (textareaRef.current) textareaRef.current.style.height = 'auto';
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleInput = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setInput(e.target.value);
    // auto-grow textarea
    e.target.style.height = 'auto';
    e.target.style.height = Math.min(e.target.scrollHeight, 120) + 'px';
  };

  // ── Pro gate ──────────────────────────────────────────────────────────────
  if (!license.isPro) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: 16, padding: 32 }}>
        <div style={{ fontSize: 40 }}>🔒</div>
        <div style={{ fontSize: 15, fontWeight: 600, color: COLORS.textPrimary }}>AI Chat is a Pro feature</div>
        <div style={{ fontSize: 13, color: COLORS.textSecondary, textAlign: 'center', maxWidth: 340, lineHeight: 1.6 }}>
          Ask questions like "What's safe to delete?", "What are these .rlib files?", or "Which folder is taking the most space?" Upgrade to unlock unlimited AI chat.
        </div>
        <button
          onClick={onShowPaywall}
          style={{
            padding: '10px 24px', borderRadius: 10, cursor: 'pointer',
            background: COLORS.accentDim, border: `1px solid rgba(0,212,184,0.4)`,
            color: COLORS.accent, fontSize: 13, fontWeight: 600, fontFamily: FONT.sans,
          }}
        >
          Upgrade to Pro →
        </button>
      </div>
    );
  }

  // ── No scan state ─────────────────────────────────────────────────────────
  if (!scanContext) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: 14, padding: 32 }}>
        <div style={{ fontSize: 40 }}>🤖</div>
        <div style={{ fontSize: 15, fontWeight: 600, color: COLORS.textPrimary }}>Ask AI about your storage</div>
        <div style={{ fontSize: 13, color: COLORS.textSecondary, textAlign: 'center', maxWidth: 340, lineHeight: 1.6 }}>
          Run a scan first. Once you have results, you can ask questions like "What's safe to delete?" or "What are these build cache files?"
        </div>
      </div>
    );
  }

  const isEmpty = messages.length === 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>

      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16, flexShrink: 0 }}>
        <div>
          <div style={{ fontSize: 13, color: COLORS.textMuted }}>
            Scanning: <span style={{ fontFamily: FONT.mono, color: COLORS.textSecondary }}>{scanContext.dirPath}</span>
          </div>
        </div>
        {messages.length > 0 && (
          <button
            onClick={clear}
            style={{
              background: 'none', border: `1px solid ${COLORS.border}`, borderRadius: 7,
              color: COLORS.textMuted, fontSize: 11, padding: '4px 10px', cursor: 'pointer',
              fontFamily: FONT.sans,
            }}
          >
            Clear
          </button>
        )}
      </div>

      {/* Messages area */}
      <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12, paddingRight: 4, minHeight: 0 }}>

        {/* Empty state — suggestion chips */}
        {isEmpty && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', flex: 1, gap: 20, padding: '24px 0' }}>
            <div style={{ fontSize: 36 }}>🤖</div>
            <div style={{ fontSize: 14, fontWeight: 600, color: COLORS.textPrimary, textAlign: 'center' }}>
              Ask me anything about your scan
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, width: '100%', maxWidth: 460 }}>
              {SUGGESTIONS.map(s => (
                <button
                  key={s}
                  onClick={() => { setInput(s); textareaRef.current?.focus(); }}
                  style={{
                    padding: '10px 14px', borderRadius: 10, cursor: 'pointer', textAlign: 'left',
                    background: COLORS.surface, border: `1px solid ${COLORS.border}`,
                    color: COLORS.textSecondary, fontSize: 12, lineHeight: 1.5,
                    fontFamily: FONT.sans, transition: 'border-color 0.15s, color 0.15s',
                  }}
                  onMouseEnter={e => { e.currentTarget.style.borderColor = COLORS.borderStrong; e.currentTarget.style.color = COLORS.textPrimary; }}
                  onMouseLeave={e => { e.currentTarget.style.borderColor = COLORS.border; e.currentTarget.style.color = COLORS.textSecondary; }}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Message bubbles */}
        {messages.map((m, i) => {
          const isUser = m.role === 'user';
          return (
            <div key={i} style={{ display: 'flex', justifyContent: isUser ? 'flex-end' : 'flex-start' }}>
              {!isUser && (
                <div style={{
                  width: 26, height: 26, borderRadius: 8, flexShrink: 0, marginRight: 8, marginTop: 2,
                  background: COLORS.accentDim, border: `1px solid rgba(0,212,184,0.2)`,
                  display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13,
                }}>
                  🤖
                </div>
              )}
              <div style={{
                maxWidth: '72%', padding: '10px 14px', borderRadius: isUser ? '14px 14px 4px 14px' : '14px 14px 14px 4px',
                background: isUser ? COLORS.accentDim : COLORS.surface,
                border: `1px solid ${isUser ? 'rgba(0,212,184,0.25)' : COLORS.border}`,
                color: isUser ? COLORS.accent : COLORS.textPrimary,
                fontSize: 13, lineHeight: 1.65, whiteSpace: 'pre-wrap', fontFamily: FONT.sans,
              }}>
                {m.content}
              </div>
            </div>
          );
        })}

        {/* Thinking indicator */}
        {isThinking && (
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
            <div style={{
              width: 26, height: 26, borderRadius: 8, flexShrink: 0,
              background: COLORS.accentDim, border: `1px solid rgba(0,212,184,0.2)`,
              display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13,
            }}>
              🤖
            </div>
            <div style={{
              padding: '10px 14px', borderRadius: '14px 14px 14px 4px',
              background: COLORS.surface, border: `1px solid ${COLORS.border}`,
              display: 'flex', alignItems: 'center', gap: 5,
            }}>
              {[0, 1, 2].map(n => (
                <span key={n} style={{
                  width: 6, height: 6, borderRadius: '50%', background: COLORS.textMuted,
                  display: 'inline-block',
                  animation: `chatDot 1.2s ease-in-out ${n * 0.2}s infinite`,
                }} />
              ))}
            </div>
          </div>
        )}

        {/* Error */}
        {error && (
          <div style={{
            padding: '8px 12px', borderRadius: 8, fontSize: 12,
            background: COLORS.redDim, border: `1px solid rgba(255,69,58,0.25)`, color: COLORS.red,
          }}>
            ⚠ {error}
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {/* Input bar */}
      <div style={{
        display: 'flex', gap: 8, alignItems: 'flex-end',
        paddingTop: 12, borderTop: `1px solid ${COLORS.border}`, flexShrink: 0, marginTop: 8,
      }}>
        <textarea
          ref={textareaRef}
          value={input}
          onChange={handleInput}
          onKeyDown={handleKeyDown}
          placeholder="Ask a question about your files…"
          rows={1}
          style={{
            flex: 1, resize: 'none', overflowY: 'hidden',
            background: COLORS.surface, border: `1px solid ${COLORS.border}`,
            borderRadius: 10, padding: '9px 12px',
            color: COLORS.textPrimary, fontSize: 13, fontFamily: FONT.sans,
            lineHeight: 1.5, outline: 'none',
            transition: 'border-color 0.15s',
          }}
          onFocus={e => { e.target.style.borderColor = 'rgba(0,212,184,0.4)'; }}
          onBlur={e => { e.target.style.borderColor = COLORS.border; }}
        />
        <button
          onClick={handleSend}
          disabled={!input.trim() || isThinking}
          style={{
            width: 36, height: 36, borderRadius: 10, cursor: (!input.trim() || isThinking) ? 'default' : 'pointer',
            background: (!input.trim() || isThinking) ? COLORS.surfaceHover : COLORS.accentDim,
            border: `1px solid ${(!input.trim() || isThinking) ? COLORS.border : 'rgba(0,212,184,0.4)'}`,
            color: (!input.trim() || isThinking) ? COLORS.textMuted : COLORS.accent,
            fontSize: 16, display: 'flex', alignItems: 'center', justifyContent: 'center',
            flexShrink: 0, transition: 'background 0.15s, border-color 0.15s',
          }}
        >
          ↑
        </button>
      </div>

      <style>{`
        @keyframes chatDot {
          0%, 80%, 100% { opacity: 0.3; transform: scale(0.8); }
          40% { opacity: 1; transform: scale(1); }
        }
      `}</style>
    </div>
  );
}

export default memo(ChatTab);
