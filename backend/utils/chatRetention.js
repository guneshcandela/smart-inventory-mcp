const ChatConversation = require('../models/ChatConversation');
const ChatMessage = require('../models/ChatMessage');

/**
 * Ask Claude chat retention: a chat is deleted (with all its messages) CHAT_RETENTION_DAYS after its last
 * message - 90 by default. CHAT_RETENTION_DAYS=0 keeps chats forever.
 *
 * A cleanup job runs at start-up and every 6 hours. Between runs, the chat API already hides chats past the
 * cut-off (activeChatFilter), so an expired chat never shows up even before the job has removed it.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const PURGE_INTERVAL_MS = 6 * 60 * 60 * 1000;

function retentionDays() {
  const raw = process.env.CHAT_RETENTION_DAYS;
  const days = raw === undefined || String(raw).trim() === '' ? 90 : Number(raw);
  return Number.isFinite(days) && days > 0 ? days : 0;
}

/** Date before which a chat's last message makes it expired, or null when chats are kept forever. */
function retentionCutoff() {
  const days = retentionDays();
  return days ? new Date(Date.now() - days * DAY_MS) : null;
}

/** Mongo filter for chats that are still within the retention period (empty when kept forever). */
function activeChatFilter() {
  const cutoff = retentionCutoff();
  return cutoff ? { lastMessageAt: { $gte: cutoff } } : {};
}

async function purgeExpiredChats() {
  const cutoff = retentionCutoff();
  if (!cutoff) return { conversations: 0, messages: 0 };
  let conversations = 0;
  let messages = 0;
  // In batches, so a first run over a large backlog never builds one huge $in list.
  for (;;) {
    const expired = await ChatConversation.find({ lastMessageAt: { $lt: cutoff } }, { _id: 1 }).limit(500).lean();
    if (expired.length === 0) break;
    const ids = expired.map((c) => c._id);
    messages += (await ChatMessage.deleteMany({ conversation: { $in: ids } })).deletedCount || 0;
    conversations += (await ChatConversation.deleteMany({ _id: { $in: ids } })).deletedCount || 0;
  }
  return { conversations, messages };
}

async function runPurge() {
  try {
    const { conversations, messages } = await purgeExpiredChats();
    if (conversations) console.log(`[chats] Deleted ${conversations} chat(s) / ${messages} message(s) older than ${retentionDays()} days`);
  } catch (err) {
    console.warn(`[chats] Chat clean-up failed: ${err.message}`);
  }
}

/** Starts the clean-up job (no-op when CHAT_RETENTION_DAYS=0). */
function startChatRetention() {
  const days = retentionDays();
  if (!days) {
    console.log('[chats] CHAT_RETENTION_DAYS=0 - Ask Claude chats are kept forever');
    return;
  }
  console.log(`[chats] Ask Claude chats are deleted ${days} days after their last message`);
  runPurge();
  setInterval(runPurge, PURGE_INTERVAL_MS).unref();
}

module.exports = { retentionDays, activeChatFilter, purgeExpiredChats, startChatRetention };
