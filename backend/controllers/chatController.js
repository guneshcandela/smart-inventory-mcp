const mongoose = require('mongoose');
const ChatConversation = require('../models/ChatConversation');
const ChatMessage = require('../models/ChatMessage');
const { activeChatFilter, retentionDays } = require('../utils/chatRetention');

/**
 * "Ask Claude" chat history, per user. Every route is scoped to req.user: a user (admin or employee)
 * can only see, extend or delete their own conversations - another user's chat id answers 404.
 */

const MAX_MESSAGES_PER_CHAT = 400; // 200 question / answer pairs
const MAX_BATCH = 10; //             messages per save call (the portal sends 2: question + answer)
const MAX_RESULT_CHARS = 300000; //  one stored answer (summary, stat boxes, table, up to 12 item cards)
const LIST_LIMIT_MAX = 200;

const httpError = (status, message) => Object.assign(new Error(message), { status });

function makeTitle(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return 'New chat';
  return t.length > 80 ? `${t.slice(0, 77).trimEnd()}…` : t;
}

/** Stored form of the MCP server's answer: raw tool output (`data`) is dropped, oversized parts are trimmed. */
function resultJson(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return '';
  const { data: _data, ...kept } = result;
  let json = JSON.stringify(kept);
  if (json.length > MAX_RESULT_CHARS) json = JSON.stringify({ ...kept, devices: [] });
  if (json.length > MAX_RESULT_CHARS) json = JSON.stringify({ answer: String(kept.answer || '').slice(0, 4000), engine: kept.engine });
  return json;
}

function cleanMessages(raw) {
  if (!Array.isArray(raw)) throw httpError(400, 'messages must be an array');
  if (raw.length > MAX_BATCH) throw httpError(400, `At most ${MAX_BATCH} messages per request`);
  return raw.map((m) => {
    if (!m || !['user', 'assistant'].includes(m.role)) throw httpError(400, "Each message needs role 'user' or 'assistant'");
    if (m.role === 'user') {
      const text = String(m.text || '').trim().slice(0, 4000);
      if (!text) throw httpError(400, 'A user message needs text');
      return { role: 'user', text };
    }
    const json = resultJson(m.result);
    if (!json) throw httpError(400, 'An assistant message needs a result object');
    return { role: 'assistant', question: String(m.question || '').slice(0, 4000), resultJson: json };
  });
}

async function findOwned(req) {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) throw httpError(404, 'Chat not found');
  const conversation = await ChatConversation.findOne({ _id: id, user: req.user._id, ...activeChatFilter() });
  if (!conversation) throw httpError(404, 'Chat not found');
  return conversation;
}

async function insertMessages(conversation, user, messages) {
  if (messages.length === 0) return [];
  if (conversation.messageCount + messages.length > MAX_MESSAGES_PER_CHAT) {
    throw httpError(409, 'This chat is full - start a new chat to keep asking');
  }
  const docs = await ChatMessage.insertMany(
    messages.map((m) => ({ ...m, conversation: conversation._id, user: user._id }))
  );
  conversation.messageCount += docs.length;
  conversation.lastMessageAt = new Date();
  await conversation.save();
  return docs;
}

/** GET /api/chats?limit=50 - the signed-in user's chats, most recent first (expired ones are never listed). */
async function listChats(req, res, next) {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), LIST_LIMIT_MAX);
    const conversations = await ChatConversation.find({ user: req.user._id, ...activeChatFilter() })
      .sort({ lastMessageAt: -1 })
      .limit(limit);
    res.json({ conversations, retentionDays: retentionDays() });
  } catch (err) {
    next(err);
  }
}

/** POST /api/chats { title?, messages? } - starts a chat, optionally with its first question and answer. */
async function createChat(req, res, next) {
  try {
    const messages = cleanMessages(req.body?.messages || []);
    const firstQuestion = messages.find((m) => m.role === 'user')?.text;
    const conversation = await ChatConversation.create({
      user: req.user._id,
      title: makeTitle(req.body?.title || firstQuestion),
    });
    const docs = await insertMessages(conversation, req.user, messages);
    res.status(201).json({ conversation, messages: docs });
  } catch (err) {
    next(err);
  }
}

/** GET /api/chats/:id - one chat with all its messages, oldest first. */
async function getChat(req, res, next) {
  try {
    const conversation = await findOwned(req);
    const messages = await ChatMessage.find({ conversation: conversation._id }).sort({ createdAt: 1, _id: 1 });
    res.json({ conversation, messages });
  } catch (err) {
    next(err);
  }
}

/** POST /api/chats/:id/messages { messages } - appends to a chat (the portal sends question + answer together). */
async function addMessages(req, res, next) {
  try {
    const conversation = await findOwned(req);
    const docs = await insertMessages(conversation, req.user, cleanMessages(req.body?.messages));
    res.status(201).json({ conversation, messages: docs });
  } catch (err) {
    next(err);
  }
}

/** DELETE /api/chats/:id - removes a chat and its messages. */
async function deleteChat(req, res, next) {
  try {
    const conversation = await findOwned(req);
    await ChatMessage.deleteMany({ conversation: conversation._id });
    await conversation.deleteOne();
    res.json({ deleted: true, id: conversation._id.toString() });
  } catch (err) {
    next(err);
  }
}

module.exports = { listChats, createChat, getChat, addMessages, deleteChat };
