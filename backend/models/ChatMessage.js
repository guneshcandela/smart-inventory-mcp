const mongoose = require('mongoose');

/**
 * One message of an "Ask Claude" conversation.
 *  - user:      { role: 'user', text }
 *  - assistant: { role: 'assistant', question, result }  where result is the structured answer the MCP server
 *               returned (answer, highlights, points, table, devices, followUps, caveats...), kept so a reopened
 *               chat renders exactly the same stat boxes and item cards. It is stored as a JSON string because
 *               item records can carry Excel column names with "." or "$" that MongoDB field names do not allow.
 */
const chatMessageSchema = new mongoose.Schema(
  {
    conversation: { type: mongoose.Schema.Types.ObjectId, ref: 'ChatConversation', required: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    role: { type: String, enum: ['user', 'assistant'], required: true },
    text: { type: String, default: '', maxlength: 4000 },
    question: { type: String, default: '', maxlength: 4000 },
    resultJson: { type: String, default: '' },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    versionKey: false,
    toJSON: {
      transform: (_doc, ret) => {
        ret.id = ret._id.toString();
        if (ret.resultJson) {
          try {
            ret.result = JSON.parse(ret.resultJson);
          } catch {
            ret.result = null;
          }
        }
        delete ret.resultJson;
        delete ret._id;
        delete ret.user;
        delete ret.conversation;
        return ret;
      },
    },
  }
);

chatMessageSchema.index({ conversation: 1, createdAt: 1, _id: 1 });

module.exports = mongoose.model('ChatMessage', chatMessageSchema);
