const mongoose = require('mongoose');

/**
 * One "Ask Claude" conversation in the Engineer portal. Owned by exactly one user (admin or employee);
 * only that user can list, open or delete it. The messages live in ChatMessage (one document each),
 * so a long chat never runs into MongoDB's 16 MB document limit.
 */
const chatConversationSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    title: { type: String, default: 'New chat', trim: true, maxlength: 120 },
    messageCount: { type: Number, default: 0 },
    lastMessageAt: { type: Date, default: Date.now },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: {
      transform: (_doc, ret) => {
        ret.id = ret._id.toString();
        delete ret._id;
        delete ret.user;
        return ret;
      },
    },
  }
);

chatConversationSchema.index({ user: 1, lastMessageAt: -1 });
chatConversationSchema.index({ lastMessageAt: 1 }); // retention clean-up (utils/chatRetention.js)

module.exports = mongoose.model('ChatConversation', chatConversationSchema);
