// HTTP layer for the chat: validates the request, loads or creates the conversation, and
// runs one agent turn. Ownership of a conversation is checked on every request.
const { z } = require("zod");
const { MAX_MESSAGE_LENGTH, FALLBACK_REPLY } = require("./chat.constants");

const postSchema = z.object({
  message: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH),
  conversationId: z.string().uuid().optional(),
}).strict();

// Not strict on purpose: the auth middleware adds actorRole and userId to the body, and those are
// not credential fields. Unknown keys are dropped, so only the three fields below are used.
const credentialSchema = z.object({
  apiKey: z.string().max(500).optional(),
  secretKey: z.string().max(500).optional(),
  clearSecretKey: z.boolean().optional(),
});

// A guest conversation (no owner) can be used by whoever holds its unguessable id. A
// customer's conversation can only be used by that customer.
const canAccess = (conversation, user) => {
  if (!conversation) return false;
  if (!conversation.userId) return true;
  return Boolean(user) && Number(user.Id) === Number(conversation.userId);
};

const createChatController = ({
  engine,
  store,
  isConfigured,
  getClientIp,
  getStatus = async () => ({ configured: false }),
  credentials = null,
  logger = console,
}) => {
  // Admin status: provider, model and a masked key. Never the full key.
  const adminStatus = async (req, res) => res.json({ status: "success", data: await getStatus() });

  // Admin: list of models with masked key state. Never returns a key.
  const adminModels = async (req, res) => {
    if (!credentials) return res.status(503).json({ status: "error", message: "Credential storage is not available." });
    try {
      return res.json({ status: "success", data: await credentials.list() });
    } catch (error) {
      return sendCredentialError(res, error, logger);
    }
  };

  const adminSaveModel = async (req, res) => {
    if (!credentials) return res.status(503).json({ status: "error", message: "Credential storage is not available." });
    const parsed = credentialSchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ status: "error", message: "Invalid credential fields." });
    try {
      const data = await credentials.save(req.params.modelId, parsed.data, req.user ? req.user.Id : null);
      return res.json({ status: "success", data });
    } catch (error) {
      return sendCredentialError(res, error, logger);
    }
  };

  const adminDeleteModel = async (req, res) => {
    if (!credentials) return res.status(503).json({ status: "error", message: "Credential storage is not available." });
    try {
      const data = await credentials.remove(req.params.modelId, req.user ? req.user.Id : null);
      return res.json({ status: "success", data });
    } catch (error) {
      return sendCredentialError(res, error, logger);
    }
  };

  // One turn at a time per conversation: a second message while the first is still being answered
  // is refused, so two turns cannot interleave their history. In-memory, so single-process only.
  const busyConversations = new Set();

  const postMessage = async (req, res) => {
    if (!(await isConfigured())) {
      return res.status(503).json({ status: "error", message: "Chat assistant is not configured yet." });
    }
    const parsed = postSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({ status: "error", message: "Message must be 1 to 1000 characters." });
    }
    const { message, conversationId } = parsed.data;
    const user = req.chatUser || null;

    let conversation = null;
    if (conversationId) {
      conversation = await store.findConversation(conversationId);
      if (!canAccess(conversation, user)) {
        return res.status(404).json({ status: "error", message: "Conversation not found." });
      }
    }
    if (!conversation) {
      conversation = await store.createConversation({ userId: user ? user.Id : null });
    } else if (user && !conversation.userId) {
      // A guest chat continues as the customer once they log in.
      await store.adoptConversation(conversation, user.Id);
    }

    if (busyConversations.has(conversation.Id)) {
      return res.status(409).json({ status: "error", message: "আগের মেসেজের উত্তর আসছে, একটু অপেক্ষা করুন।" });
    }
    busyConversations.add(conversation.Id);
    try {
      const ctx = {
        user,
        conversationId: conversation.Id,
        ip: getClientIp ? getClientIp(req) : req.ip,
        cards: [],
        turn: 0,
        handoff: false,
      };

      try {
        const result = await engine.handleMessage({ conversation, text: message, ctx });
        return res.json({
          status: "success",
          data: {
            conversationId: conversation.Id,
            reply: result.reply,
            cards: result.cards,
            handoff: result.handoff,
          },
        });
      } catch (error) {
        logger.error(JSON.stringify({ scope: "chat", conversationId: conversation.Id, error: error.message }));
        // Friendly fallback for any provider or internal failure. Nothing from this turn is saved.
        return res.status(200).json({
          status: "success",
          data: { conversationId: conversation.Id, reply: FALLBACK_REPLY, cards: [], handoff: false, degraded: true },
        });
      }
    } finally {
      busyConversations.delete(conversation.Id);
    }
  };

  const getConversation = async (req, res) => {
    const id = req.params.id;
    if (!z.string().uuid().safeParse(id).success) {
      return res.status(404).json({ status: "error", message: "Conversation not found." });
    }
    const conversation = await store.findConversation(id);
    if (!canAccess(conversation, req.chatUser || null)) {
      return res.status(404).json({ status: "error", message: "Conversation not found." });
    }
    const messages = await store.listVisibleMessages(id);
    return res.json({ status: "success", data: { conversationId: id, messages } });
  };

  return { postMessage, getConversation, adminStatus, adminModels, adminSaveModel, adminDeleteModel };
};

// Errors from the credential service carry an HTTP status; anything else is logged and hidden.
function sendCredentialError(res, error, logger) {
  if (error.code === "CREDENTIAL_KEY_MISSING") {
    return res.status(503).json({ status: "error", message: "CHAT_CREDENTIAL_KEY is not set on the server. Keys cannot be saved." });
  }
  if (error.status) return res.status(error.status).json({ status: "error", message: error.message });
  logger.error(JSON.stringify({ scope: "chat_credentials", error: error.message }));
  return res.status(500).json({ status: "error", message: "Could not save the credential." });
}

module.exports = { createChatController, canAccess };
