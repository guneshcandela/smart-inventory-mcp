import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Bot, History, LoaderCircle, Send, Sparkles, SquarePen, TriangleAlert } from 'lucide-react';
import { askInventory } from '../../api/mcpClient';
import { apiError } from '../../api/axiosClient';
import { appendToChat, createChat, deleteChat, fromStored, getChat, listChats } from '../../api/chatApi';
import { useAuth } from '../../context/AuthContext';
import AnswerView from '../../components/answer/AnswerView';
import ChatHistory from './ChatHistory';

/** Last chat this browser tab had open, so the Ask Claude tab reopens it after visiting the Dashboard. */
const LAST_CHAT_KEY = 'smart-inventory-last-chat';

function sessionGet(key) {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function sessionSet(key, value) {
  try {
    if (value) window.sessionStorage.setItem(key, value);
    else window.sessionStorage.removeItem(key);
  } catch {
    /* storage unavailable - ignore */
  }
}

const EXAMPLES = [
  'How many AX200 radios do we have?',
  'What was taken out for the Ericsson order?',
  'Who took items out this week, and for what?',
  'What do we need to order?',
  'Which items are short for upcoming orders?',
  'Green vs grey chassis - how many of each?',
];

const THINKING_STEPS = ['Reading your question…', 'Looking up live stock…', 'Checking costs and orders…', 'Writing the answer…'];

function Thinking() {
  const [step, setStep] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setStep((s) => Math.min(s + 1, THINKING_STEPS.length - 1)), 2500);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="flex items-center gap-3 text-sm text-slate-500">
      <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-100 text-brand-600">
        <LoaderCircle className="h-5 w-5 animate-spin" />
      </div>
      {THINKING_STEPS[step]}
    </div>
  );
}

/** Text Claude said in an earlier turn, sent back as conversation history. */
function historyText(m) {
  if (m.role === 'user') return m.text;
  const r = m.result || {};
  return [r.answer, ...(r.points || []).map((p) => `- ${p}`)].filter(Boolean).join('\n');
}

/**
 * ENGINEER PORTAL · Ask Claude: one prompt bar; answers come back as summary + info boxes + item cards.
 * Every question and answer is saved to the signed-in user's chat history (MongoDB via /api/chats);
 * the open chat is in the URL (?chat=<id>), so a refresh or a visit to the Dashboard keeps it.
 */
export default function AskClaude({ health }) {
  const { user } = useAuth();
  const lastChatKey = `${LAST_CHAT_KEY}:${user?.id || 'me'}`;
  const [searchParams, setSearchParams] = useSearchParams();
  const chatId = searchParams.get('chat');

  const [messages, setMessages] = useState([]);
  const [prompt, setPrompt] = useState('');
  const [loading, setLoading] = useState(false);
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState('');
  const [chats, setChats] = useState([]);
  const [chatsLoading, setChatsLoading] = useState(true);
  const [chatsError, setChatsError] = useState('');
  const [retentionDays, setRetentionDays] = useState(0);
  const [deletingId, setDeletingId] = useState(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const shownRef = useRef(null); // id of the chat whose messages are on screen (null = new, not yet saved)
  const viewRef = useRef(0); //     bumped on every chat switch, so late answers never land in the wrong chat
  const scrollRef = useRef(null);
  const inputRef = useRef(null);
  const data = health?.data;
  const claudeOk = health?.state === 'ok' && data?.claude?.ok;

  const location = useLocation();
  const navigate = useNavigate();
  const pendingAsk = location.state?.ask;

  const refreshChats = useCallback(async () => {
    try {
      const res = await listChats();
      setChats(res.conversations);
      setRetentionDays(res.retentionDays);
      setChatsError('');
    } catch (err) {
      setChatsError(apiError(err, 'Could not load your chats'));
    } finally {
      setChatsLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshChats();
  }, [refreshChats]);

  // Back on the Ask Claude tab without ?chat= -> reopen the chat this tab had open.
  useEffect(() => {
    if (chatId || pendingAsk) return;
    const last = sessionGet(lastChatKey);
    if (last) setSearchParams({ chat: last }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Show the chat named in the URL.
  useEffect(() => {
    if (chatId === shownRef.current) return;
    viewRef.current += 1;
    const view = viewRef.current;
    shownRef.current = chatId;
    setNotice('');
    setMessages([]);
    if (!chatId) return;
    sessionSet(lastChatKey, chatId);
    setOpening(true);
    getChat(chatId)
      .then((res) => {
        if (viewRef.current === view) setMessages((res.messages || []).map(fromStored));
      })
      .catch((err) => {
        if (viewRef.current !== view) return;
        sessionSet(lastChatKey, null);
        shownRef.current = null;
        setNotice(err?.response?.status === 404 ? 'That chat no longer exists.' : apiError(err, 'Could not open that chat'));
        setSearchParams({}, { replace: true });
      })
      .finally(() => {
        if (viewRef.current === view) setOpening(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId]);

  const startNewChat = useCallback(() => {
    viewRef.current += 1;
    shownRef.current = null;
    sessionSet(lastChatKey, null);
    setMessages([]);
    setNotice('');
    setOpening(false);
    setHistoryOpen(false);
    if (searchParams.get('chat')) setSearchParams({});
    inputRef.current?.focus();
  }, [lastChatKey, searchParams, setSearchParams]);

  const openChat = useCallback(
    (id) => {
      setHistoryOpen(false);
      if (id !== shownRef.current) setSearchParams({ chat: id });
    },
    [setSearchParams]
  );

  const removeChat = useCallback(
    async (chat) => {
      if (!window.confirm(`Delete the chat "${chat.title}"? This cannot be undone.`)) return;
      setDeletingId(chat.id);
      try {
        await deleteChat(chat.id);
        setChats((prev) => prev.filter((c) => c.id !== chat.id));
        if (chat.id === shownRef.current) startNewChat();
      } catch (err) {
        setNotice(apiError(err, 'Could not delete that chat'));
      } finally {
        setDeletingId(null);
      }
    },
    [startNewChat]
  );

  /** Saves one question + answer: a new chat on the first question, else appended to the open chat. */
  const saveTurn = useCallback(
    async (targetChat, pair, view) => {
      try {
        if (targetChat) {
          await appendToChat(targetChat, pair);
        } else {
          const { conversation } = await createChat(pair);
          if (viewRef.current === view) {
            shownRef.current = conversation.id;
            sessionSet(lastChatKey, conversation.id);
            setSearchParams({ chat: conversation.id }, { replace: true });
          }
        }
        refreshChats();
      } catch (err) {
        if (viewRef.current === view) setNotice(`This answer was not saved to your chat history: ${apiError(err, 'save failed')}`);
      }
    },
    [lastChatKey, refreshChats, setSearchParams]
  );

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, loading]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [prompt]);

  const ask = useCallback(
    async (text, { fresh = false } = {}) => {
      const question = String(text || '').trim();
      if (!question || loading || opening) return;
      const history = (fresh ? [] : messages)
        .filter((m) => !m.error)
        .slice(-6)
        .map((m) => ({ role: m.role, content: historyText(m) }));
      const view = viewRef.current;
      const targetChat = shownRef.current;
      const userMsg = { id: `${Date.now()}-q`, role: 'user', text: question };

      setMessages((prev) => [...prev, userMsg]);
      setPrompt('');
      setNotice('');
      setLoading(true);
      try {
        const result = await askInventory(question, history);
        const answerMsg = { id: `${Date.now()}-a`, role: 'assistant', result, question };
        if (viewRef.current === view) setMessages((prev) => [...prev, answerMsg]);
        // Saved before the input unlocks, so a quick follow-up joins this chat instead of starting another one.
        await saveTurn(targetChat, [userMsg, answerMsg], view);
      } catch (err) {
        if (viewRef.current === view) {
          setMessages((prev) => [...prev, { id: `${Date.now()}-e`, role: 'assistant', error: err.message, question }]);
        }
      } finally {
        setLoading(false);
        inputRef.current?.focus();
      }
    },
    [loading, opening, messages, saveTurn]
  );

  // "Ask Claude" buttons on the dashboard open this page with a ready-made question: it starts a new chat.
  useEffect(() => {
    if (!pendingAsk) return;
    viewRef.current += 1;
    shownRef.current = null;
    sessionSet(lastChatKey, null);
    setMessages([]);
    navigate(location.pathname, { replace: true, state: null });
    ask(pendingAsk, { fresh: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingAsk]);

  const empty = messages.length === 0 && !opening;

  return (
    <div className="flex h-full">
      <ChatHistory
        chats={chats}
        loading={chatsLoading}
        error={chatsError}
        retentionDays={retentionDays}
        activeId={chatId}
        busyId={deletingId}
        onSelect={openChat}
        onNew={startNewChat}
        onDelete={removeChat}
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-slate-200 bg-white px-4 py-2 lg:hidden">
          <button type="button" onClick={() => setHistoryOpen(true)} className="btn-ghost px-3 py-1.5 text-xs">
            <History className="h-4 w-4" /> Chats
          </button>
          <button type="button" onClick={startNewChat} className="btn-ghost ml-auto px-3 py-1.5 text-xs">
            <SquarePen className="h-4 w-4" /> New chat
          </button>
        </div>

        {notice && (
          <div className="flex items-start gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 sm:px-6">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="flex-1">{notice}</span>
            <button type="button" onClick={() => setNotice('')} className="font-bold underline">
              Dismiss
            </button>
          </div>
        )}

        <main ref={scrollRef} className="flex-1 overflow-y-auto">
          <div className="mx-auto flex min-h-full max-w-5xl flex-col px-4 py-6 sm:px-6">
            {opening && messages.length === 0 ? (
              <div className="flex flex-1 items-center justify-center gap-2 text-sm text-slate-500">
                <LoaderCircle className="h-5 w-5 animate-spin" /> Opening chat…
              </div>
            ) : empty ? (
              <div className="flex flex-1 flex-col items-center justify-center py-8 text-center">
                <div className="mb-5 flex h-16 w-16 items-center justify-center rounded-3xl bg-gradient-to-br from-brand-500 to-brand-700 text-white shadow-lg shadow-brand-200">
                  <Sparkles className="h-8 w-8" />
                </div>
                <h1 className="text-2xl font-extrabold text-slate-900 sm:text-3xl">Ask Claude about the inventory</h1>
                <p className="mt-2 max-w-xl text-sm text-slate-500">
                  Stock counts, who took what for which order, what to reorder, costs and shortages - in plain English.
                  {claudeOk ? ` Answers are written by ${data.engineLabel} from live data.` : ''}
                </p>
                {data && !claudeOk && (
                  <p className="mt-3 flex max-w-xl items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-left text-xs text-amber-900 ring-1 ring-amber-200">
                    <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
                    Claude is not available right now ({data.claude?.error || 'not configured'}), so answers will use basic mode.
                  </p>
                )}
                <div className="mt-6 grid w-full max-w-3xl gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {EXAMPLES.map((ex) => (
                    <button
                      key={ex}
                      type="button"
                      onClick={() => ask(ex)}
                      className="rounded-2xl bg-white px-4 py-3 text-left text-sm font-medium text-slate-700 shadow-sm ring-1 ring-slate-200 transition hover:bg-brand-50 hover:text-brand-700 hover:ring-brand-200"
                    >
                      {ex}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-6">
                {messages.map((m) =>
                  m.role === 'user' ? (
                    <div key={m.id} className="flex justify-end">
                      <div className="max-w-[80%] rounded-2xl rounded-tr-md bg-brand-600 px-4 py-2.5 text-[15px] text-white shadow-sm">{m.text}</div>
                    </div>
                  ) : (
                    <div key={m.id} className="flex animate-slide-up gap-3">
                      <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-white shadow-sm ${m.error ? 'bg-red-500' : 'bg-brand-600'}`}>
                        {m.error ? <TriangleAlert className="h-5 w-5" /> : <Bot className="h-5 w-5" />}
                      </div>
                      {m.error ? (
                        <div className="rounded-2xl rounded-tl-md bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-200">
                          <p className="font-semibold">Couldn't get an answer</p>
                          <p>{m.error}</p>
                          <button type="button" onClick={() => ask(m.question)} className="mt-2 text-xs font-bold underline">
                            Try again
                          </button>
                        </div>
                      ) : (
                        <AnswerView result={m.result} onFollowUp={ask} />
                      )}
                    </div>
                  )
                )}
                {loading && <Thinking />}
              </div>
            )}
          </div>
        </main>

        <footer className="border-t border-slate-200 bg-white px-4 py-3 sm:px-6">
          <form
            className="mx-auto max-w-5xl"
            onSubmit={(e) => {
              e.preventDefault();
              ask(prompt);
            }}
          >
            <div className="flex items-end gap-2 rounded-2xl border border-slate-200 bg-white p-2 shadow-sm focus-within:border-brand-400 focus-within:ring-4 focus-within:ring-brand-100">
              <textarea
                ref={inputRef}
                rows={1}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    ask(prompt);
                  }
                }}
                maxLength={1000}
                placeholder="Ask about stock, cost, orders… e.g. “What does an AX200 radio cost?”"
                className="max-h-[140px] flex-1 resize-none bg-transparent px-2 py-2 text-[15px] outline-none placeholder:text-slate-400"
                aria-label="Inventory question"
              />
              <button type="submit" disabled={!prompt.trim() || loading || opening} className="btn-primary h-11 w-11 shrink-0 rounded-xl p-0" aria-label="Send">
                {loading ? <LoaderCircle className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5" />}
              </button>
            </div>
            <p className="mt-1.5 text-center text-[11px] text-slate-400">
              Answers come from live inventory data · chats are saved to your account · stock changes happen at the inventory-room kiosk
            </p>
          </form>
        </footer>
      </div>
    </div>
  );
}
