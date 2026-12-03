const express = require('express');
const { listChats, createChat, getChat, addMessages, deleteChat } = require('../controllers/chatController');
const { protect } = require('../middleware/authMiddleware');

const router = express.Router();

// Engineer portal "Ask Claude" history: any logged-in admin or employee (JWT), each sees only their own chats.
router.use(protect);

router.get('/', listChats); //                  my chats, newest first (?limit=)
router.post('/', createChat); //                new chat { title?, messages? }
router.get('/:id', getChat); //                 one chat with its messages
router.post('/:id/messages', addMessages); //   append { messages: [{ role, text } | { role, question, result }] }
router.delete('/:id', deleteChat); //          delete a chat and its messages

module.exports = router;
