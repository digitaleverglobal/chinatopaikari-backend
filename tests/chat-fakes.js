// In-memory fakes for the chat module. Tests never load models/index.js (which connects to the
// database on require), so every dependency is replaced with one of these.
const { randomUUID } = require("crypto");

const makeProducts = () => ({
  1: {
    id: 1, name: "Black Cotton T-Shirt", slug: "black-cotton-tshirt", file: "tshirt.jpg",
    category: "T-Shirts", status: "Active", inStock: true,
    variants: [
      { id: 101, options: { Color: "Black", Size: "M" }, newPrice: 500, oldPrice: 600, stock: 3, inStock: true },
      { id: 102, options: { Color: "Black", Size: "L" }, newPrice: 500, oldPrice: 600, stock: 0, inStock: false },
    ],
  },
  2: {
    id: 2, name: "White Cap", slug: "white-cap", file: "cap.jpg",
    category: "Caps", status: "Active", inStock: true,
    variants: [{ id: 201, options: { Color: "White" }, newPrice: 300, oldPrice: 300, stock: 10, inStock: true }],
  },
});

const makeCatalog = (products) => ({
  listProducts: async () => Object.values(products),
  getProduct: async (id) => products[Number(id)] || null,
});

// Same rules as the real pricing: DB sale price, stock check, district-based delivery charge.
const makePricing = (products) => ({
  priceLines: async (lines, district) => {
    let subtotal = 0;
    const items = lines.map((line) => {
      const product = products[Number(line.productId)];
      const variant = product && product.variants.find((v) => v.id === Number(line.variantId));
      if (!variant) throw new Error("variant not found");
      if (variant.stock < line.qty) throw new Error("পর্যাপ্ত stock নেই");
      subtotal += variant.newPrice * line.qty;
      return { id: product.id, name: product.name, options: variant.options, qty: line.qty, price: variant.newPrice };
    });
    const deliveryCharge = String(district).trim().toLowerCase() === "dhaka" ? 70 : 130;
    return { items, subtotal, deliveryCharge, total: subtotal + deliveryCharge };
  },
});

// Same owner rule as the real store: a customer (userId) or a guest chat (conversationId).
const sameOwner = (row, owner) => (owner.userId ? row.userId === owner.userId : row.userId == null && row.conversationId === owner.conversationId);
const ownerFields = (owner) => (owner.userId ? { userId: owner.userId, conversationId: null } : { userId: null, conversationId: owner.conversationId });

const makeStore = () => {
  const conversations = new Map();
  const messages = [];
  const cart = [];
  const drafts = new Map();
  return {
    conversations, messages, cart, drafts,
    async createConversation({ userId }) {
      const id = randomUUID();
      conversations.set(id, { Id: id, userId: userId || null, turnCount: 0, status: "active" });
      return { ...conversations.get(id) };
    },
    async findConversation(id) { const c = conversations.get(id); return c ? { ...c } : null; },
    async adoptConversation(conversation, userId) {
      conversations.get(conversation.Id).userId = userId;
      conversation.userId = userId;
    },
    async incrementTurn(conversation) {
      const row = conversations.get(conversation.Id);
      row.turnCount += 1;
      return row.turnCount;
    },
    async loadHistory(conversationId, limit) {
      return messages.filter((m) => m.conversationId === conversationId).slice(-limit).map((m) => ({ role: m.role, content: m.content }));
    },
    async appendMessages(conversationId, list) {
      list.forEach((m) => messages.push({ conversationId, role: m.role, content: m.content, cards: m.cards || null }));
    },
    async listVisibleMessages() { return []; },
    async markNeedsHuman(conversationId, reason) {
      Object.assign(conversations.get(conversationId), { status: "needs_human", handoffReason: reason });
    },
    async findConversationOrder(conversationId, invoiceId) {
      const d = [...drafts.values()].find((x) => x.conversationId === conversationId && x.orderId === invoiceId);
      return d ? { ...d } : null;
    },
    async createDraft(values) { drafts.set(values.tokenHash, { ...values, consumedAt: null, orderId: null }); },
    async findDraft(tokenHash) { const d = drafts.get(tokenHash); return d ? { ...d } : null; },
    async consumeDraft(tokenHash, at) {
      const d = drafts.get(tokenHash);
      if (!d || d.consumedAt || new Date(d.expiresAt) <= at) return false;
      d.consumedAt = at;
      return true;
    },
    async releaseDraft(tokenHash) { const d = drafts.get(tokenHash); if (d) d.consumedAt = null; },
    async markDraftOrdered(tokenHash, orderId) { drafts.get(tokenHash).orderId = orderId; },
    async listCart(owner) { return cart.filter((l) => sameOwner(l, owner)).map((l) => ({ ...l })); },
    async upsertCartLine(owner, { productId, variantId, qty }) {
      const row = cart.find((l) => sameOwner(l, owner) && l.variantId === variantId);
      if (row) Object.assign(row, { productId, qty });
      else cart.push({ ...ownerFields(owner), productId, variantId, qty });
    },
    async setCartQty(owner, variantId, qty) { cart.find((l) => sameOwner(l, owner) && l.variantId === variantId).qty = qty; },
    async removeCartLine(owner, variantId) {
      const index = cart.findIndex((l) => sameOwner(l, owner) && l.variantId === variantId);
      if (index >= 0) cart.splice(index, 1);
    },
    async removeCartLines(owner, variantIds) {
      for (let i = cart.length - 1; i >= 0; i -= 1) {
        if (sameOwner(cart[i], owner) && variantIds.includes(cart[i].variantId)) cart.splice(i, 1);
      }
    },
  };
};

const makeOrders = (pricing) => {
  const rows = [];
  let created = 0;
  return {
    rows,
    createdPayloads: [],
    async createOrder(payload) {
      created += 1;
      this.createdPayloads.push(payload);
      const priced = await pricing.priceLines(
        payload.items.map((i) => ({ productId: i.id, variantId: i.variantId, qty: i.qty })),
        payload.customerDistrict,
      );
      const row = {
        Id: 1000 + created, orderId: `HD-${created}`, status: "pending",
        customerPhone: payload.customerPhone, total: priced.total, createdAt: new Date(), items: priced.items,
      };
      rows.push(row);
      return { invoiceId: row.orderId, status: "pending", total: priced.total };
    },
    async listOrdersForPhone(key, limit) {
      return rows.filter((o) => o.customerPhone.includes(key)).slice(0, limit);
    },
    async findOrderByInvoice(invoiceId, key) {
      return rows.find((o) => o.orderId === invoiceId && o.customerPhone.includes(key)) || null;
    },
  };
};

const customer = (Id, phone) => ({ Id, phone, name: `Customer ${Id}`, role: "user", status: "Active" });
const ctxFor = (user, extra = {}) => ({
  user, conversationId: extra.conversationId || "conv-1", ip: "203.0.113.5", cards: [], turn: extra.turn || 1, handoff: false,
});

module.exports = { makeProducts, makeCatalog, makePricing, makeStore, makeOrders, customer, ctxFor };
