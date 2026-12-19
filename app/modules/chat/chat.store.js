// Persistence for chat conversations, messages, carts and order drafts. The Sequelize models
// are passed in, so tests can use an in-memory fake with the same method names.
const { Op } = require("sequelize");

// Where clause and column values for a cart owner: a customer (userId) or a guest chat (conversationId).
const ownerWhere = (owner) => (owner.userId ? { userId: owner.userId } : { userId: null, conversationId: owner.conversationId });
const ownerFields = (owner) => (owner.userId ? { userId: owner.userId, conversationId: null } : { userId: null, conversationId: owner.conversationId });

const createStore = (models) => {
  const { conversation: Conversation, message: Message, cart: Cart, draft: Draft } = models;
  const plain = (row) => (row ? (typeof row.get === "function" ? row.get({ plain: true }) : row) : null);

  // MySQL JSON columns can come back as strings depending on the driver path; always parse them.
  const parseJsonField = (value) => {
    if (typeof value !== "string") return value;
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  };
  const readDraft = (row) => {
    const draft = plain(row);
    return draft ? { ...draft, lines: parseJsonField(draft.lines) } : null;
  };

  return {
    async createConversation({ userId }) {
      return plain(await Conversation.create({ userId: userId || null, turnCount: 0, status: "active" }));
    },

    async findConversation(id) {
      return plain(await Conversation.findByPk(id));
    },

    async adoptConversation(conversation, userId) {
      await Conversation.update({ userId }, { where: { Id: conversation.Id, userId: null } });
      conversation.userId = userId;
    },

    async incrementTurn(conversation) {
      await Conversation.increment("turnCount", { by: 1, where: { Id: conversation.Id } });
      const row = await Conversation.findByPk(conversation.Id);
      return Number(row.turnCount);
    },

    async loadHistory(conversationId, limit) {
      const rows = await Message.findAll({
        where: { conversationId },
        order: [["Id", "DESC"]],
        limit,
      });
      return rows.reverse().map((row) => ({ role: row.role, content: parseJsonField(row.content) }));
    },

    async appendMessages(conversationId, messages) {
      await Message.bulkCreate(messages.map((m) => ({ conversationId, role: m.role, content: m.content, cards: m.cards || null })));
    },

    async listVisibleMessages(conversationId, limit = 100) {
      const rows = await Message.findAll({ where: { conversationId }, order: [["Id", "ASC"]], limit: 500 });
      return rows
        .map((row) => ({ role: row.role, content: parseJsonField(row.content), cards: parseJsonField(row.cards) || null }))
        .filter((m) => typeof m.content === "string" || (Array.isArray(m.content) && m.content.some((b) => b.type === "text")))
        .map((m) => ({
          role: m.role,
          text: typeof m.content === "string" ? m.content : m.content.filter((b) => b.type === "text").map((b) => b.text).join("\n"),
          ...(m.cards && m.cards.length ? { cards: m.cards } : {}),
        }))
        .filter((m) => m.text)
        .slice(-limit);
    },

    async markNeedsHuman(conversationId, reason) {
      await Conversation.update({ status: "needs_human", handoffReason: String(reason).slice(0, 300) }, { where: { Id: conversationId } });
    },

    async createDraft(values) {
      await Draft.create(values);
    },

    async findDraft(tokenHash) {
      return readDraft(await Draft.findOne({ where: { tokenHash } }));
    },

    // Atomic claim: only one caller can move a draft from unused to used.
    async consumeDraft(tokenHash, at) {
      const [affected] = await Draft.update(
        { consumedAt: at },
        { where: { tokenHash, consumedAt: null, expiresAt: { [Op.gt]: at } } },
      );
      return affected > 0;
    },

    async releaseDraft(tokenHash) {
      await Draft.update({ consumedAt: null }, { where: { tokenHash } });
    },

    async markDraftOrdered(tokenHash, orderId) {
      await Draft.update({ orderId }, { where: { tokenHash } });
    },

    // An order placed through this chat conversation (used for guest track and cancel).
    async findConversationOrder(conversationId, invoiceId) {
      return readDraft(await Draft.findOne({ where: { conversationId, orderId: invoiceId } }));
    },

    // Carts belong to a customer (userId) or to a guest chat (conversationId). `owner` is one of those.
    async listCart(owner) {
      const rows = await Cart.findAll({ where: ownerWhere(owner), order: [["Id", "ASC"]] });
      return rows.map(plain);
    },

    async upsertCartLine(owner, { productId, variantId, qty }) {
      const [row, created] = await Cart.findOrCreate({
        where: { ...ownerWhere(owner), variantId },
        defaults: { ...ownerFields(owner), productId, qty },
      });
      if (!created) await row.update({ productId, qty });
    },

    async setCartQty(owner, variantId, qty) {
      await Cart.update({ qty }, { where: { ...ownerWhere(owner), variantId } });
    },

    async removeCartLine(owner, variantId) {
      await Cart.destroy({ where: { ...ownerWhere(owner), variantId } });
    },

    async removeCartLines(owner, variantIds) {
      await Cart.destroy({ where: { ...ownerWhere(owner), variantId: { [Op.in]: variantIds } } });
    },
  };
};

module.exports = { createStore };
