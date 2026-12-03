import api from './axiosClient';

/** "Ask Claude" chat history, saved per user in MongoDB by the Inventory Backend (/api/chats, JWT). */

/** UI message -> stored message (assistant answers keep their full result so cards re-render on reopen). */
function toStored(m) {
  return m.role === 'user' ? { role: 'user', text: m.text } : { role: 'assistant', question: m.question, result: m.result };
}

/** Stored message -> UI message. */
export function fromStored(m) {
  return m.role === 'user'
    ? { id: m.id, role: 'user', text: m.text }
    : { id: m.id, role: 'assistant', question: m.question, result: m.result || { answer: '' } };
}

/** { conversations, retentionDays } - retentionDays 0 means chats are kept forever. */
export const listChats = (limit = 100) =>
  api.get('/chats', { params: { limit } }).then((r) => ({ conversations: r.data.conversations || [], retentionDays: r.data.retentionDays ?? 0 }));

export const getChat = (id) => api.get(`/chats/${id}`).then((r) => r.data);

/** First question + answer of a new chat; the backend titles it from the question. */
export const createChat = (messages) => api.post('/chats', { messages: messages.map(toStored) }).then((r) => r.data);

export const appendToChat = (id, messages) => api.post(`/chats/${id}/messages`, { messages: messages.map(toStored) }).then((r) => r.data);

export const deleteChat = (id) => api.delete(`/chats/${id}`).then((r) => r.data);
