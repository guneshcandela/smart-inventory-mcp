import { LoaderCircle, MessageSquare, SquarePen, Trash2, X } from 'lucide-react';

const DAY = 24 * 60 * 60 * 1000;

/** Today / Yesterday / Previous 7 days / Older, newest first (the list already arrives sorted). */
function groupByDate(chats) {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const t0 = startOfToday.getTime();
  const groups = [
    { label: 'Today', from: t0 },
    { label: 'Yesterday', from: t0 - DAY },
    { label: 'Previous 7 days', from: t0 - 7 * DAY },
    { label: 'Older', from: -Infinity },
  ].map((g) => ({ ...g, items: [] }));
  for (const c of chats) {
    const t = new Date(c.lastMessageAt || c.updatedAt || c.createdAt).getTime();
    groups.find((g) => t >= g.from).items.push(c);
  }
  return groups.filter((g) => g.items.length > 0);
}

/**
 * "Ask Claude" history: the signed-in user's saved chats (MongoDB, per user).
 * Desktop: fixed left column. Small screens: slide-over drawer (open / onClose).
 */
export default function ChatHistory({ chats, loading, error, retentionDays, activeId, busyId, onSelect, onNew, onDelete, open, onClose }) {
  const groups = groupByDate(chats);

  const panel = (
    <div className="flex h-full w-72 flex-col border-r border-slate-200 bg-white">
      <div className="flex items-center gap-2 p-3">
        <button type="button" onClick={onNew} className="btn-primary flex-1 justify-center py-2 text-sm">
          <SquarePen className="h-4 w-4" /> New chat
        </button>
        <button type="button" onClick={onClose} className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 ring-1 ring-slate-200 hover:bg-slate-50 lg:hidden" aria-label="Close chat history">
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {loading && chats.length === 0 ? (
          <p className="flex items-center gap-2 px-3 py-2 text-xs text-slate-400">
            <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> Loading your chats…
          </p>
        ) : error && chats.length === 0 ? (
          <p className="px-3 py-2 text-xs text-red-600">{error}</p>
        ) : groups.length === 0 ? (
          <p className="px-3 py-2 text-xs leading-relaxed text-slate-400">Your questions and answers are saved here, so you can come back to them later.</p>
        ) : (
          groups.map((g) => (
            <div key={g.label} className="mt-2">
              <p className="px-3 pb-1 text-[10px] font-bold uppercase tracking-wide text-slate-400">{g.label}</p>
              <ul className="space-y-0.5">
                {g.items.map((c) => {
                  const active = c.id === activeId;
                  return (
                    <li key={c.id} className="group relative">
                      <button
                        type="button"
                        onClick={() => onSelect(c.id)}
                        title={c.title}
                        className={`flex w-full items-center gap-2 rounded-xl py-2 pl-3 pr-9 text-left text-sm transition ${
                          active ? 'bg-brand-50 font-semibold text-brand-700' : 'text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <MessageSquare className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-brand-500' : 'text-slate-400'}`} />
                        <span className="truncate">{c.title}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onDelete(c)}
                        disabled={busyId === c.id}
                        className={`absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 transition hover:bg-red-50 hover:text-red-600 ${
                          active || busyId === c.id ? 'opacity-100' : 'opacity-0 focus:opacity-100 group-hover:opacity-100'
                        }`}
                        aria-label={`Delete chat: ${c.title}`}
                        title="Delete chat"
                      >
                        {busyId === c.id ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))
        )}
      </div>

      {retentionDays > 0 && (
        <p className="border-t border-slate-100 px-4 py-2.5 text-[11px] leading-snug text-slate-400">
          Chats are deleted automatically {retentionDays} days after their last message.
        </p>
      )}
    </div>
  );

  return (
    <>
      <aside className="hidden h-full shrink-0 lg:block">{panel}</aside>
      {open && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div className="h-full animate-fade-in shadow-xl">{panel}</div>
          <button type="button" className="flex-1 bg-slate-900/30" onClick={onClose} aria-label="Close chat history" />
        </div>
      )}
    </>
  );
}
