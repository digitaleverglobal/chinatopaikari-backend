// Connects the chat module to the real Sequelize models and existing services.
// This is the ONLY chat file that loads models/index.js, because that file connects to the
// database when it loads. Unit tests inject fakes instead and never require this file.
const { Op } = require("sequelize");
const Anthropic = require("@anthropic-ai/sdk");
const db = require("../../../models");
const ProductService = require("../product/product.service");
const OrderService = require("../order/order.service");
const { priceOrderItems, getWebsiteDeliveryCharge } = require("../order/orderPricing");
const NotificationService = require("../notification/notification.service");
const { getClientIp } = require("../../utils/clientIp");
const { createStore } = require("./chat.store");
const { createOrderService } = require("./chat.orders");
const { createToolRegistry } = require("./chat.tools");
const { createChatEngine } = require("./chat.engine");
const { createChatController } = require("./chat.controller");
const { createOptionalAuth } = require("./chat.auth");
const { buildSystemPrompt } = require("./systemPrompt");
const { loadEntries } = require("./chat.faq");
const { CHAT_TIMEOUT_MS } = require("./chat.constants");
const { resolveChatConfig, maskKey } = require("./chat.config");
const { createProviderFromConfig } = require("./chat.provider");
const { createCredentialService, createCredentialRepo } = require("./chat.credentials");
const chatSecrets = require("./chat.secrets");
const crypto = require("crypto");

const store = createStore({
  conversation: db.chatConversation,
  message: db.chatMessage,
  cart: db.chatCart,
  draft: db.chatOrderDraft,
});

const parseNote = (note) => {
  try {
    return JSON.parse(note || "{}") || {};
  } catch {
    return {};
  }
};

const toOrderView = (row) => {
  const plain = typeof row.get === "function" ? row.get({ plain: true }) : row;
  const meta = parseNote(plain.note);
  const items = Array.isArray(meta.items)
    ? meta.items.map((item) => ({ name: item.name, variant: item.variant || null, qty: item.qty || 1, price: Number(item.price || 0) }))
    : [{ name: plain.productName, variant: null, qty: plain.quantity || 1, price: Number(plain.totalBill || 0) }];
  return {
    Id: plain.Id,
    orderId: plain.orderId,
    status: plain.status,
    total: Number(meta.total ?? plain.totalBill ?? 0),
    customerPhone: plain.customerPhone,
    createdAt: plain.createdAt,
    items,
  };
};

// Storefront products use "Id"; the chat module uses "id" everywhere, so map it once here.
const { normalizeStorefrontProduct: withId } = require("./chat.catalog");

const catalog = {
  // Storefront products only (status != Inactive), the same list the website shows.
  listProducts: async () => (await ProductService.getStorefrontProducts({ limit: 500 })).products.map(withId),
  getProduct: async (id) => withId(await ProductService.getStorefrontProductById(String(id))),
};

const pricing = {
  // Uses the same pricing code as website checkout, so the bot's total matches what checkout charges.
  priceLines: async (lines, district) => {
    const payload = await priceOrderItems(
      {
        items: lines.map((line) => ({ id: line.productId, variantId: line.variantId, qty: line.qty })),
        customerDistrict: district,
      },
      { strict: true },
    );
    const subtotal = payload.items.reduce((sum, item) => sum + Number(item.price || 0) * Number(item.qty || 1), 0);
    const deliveryCharge = Number(payload.deliveryCharge || 0);
    return {
      items: payload.items,
      subtotal,
      deliveryCharge,
      total: subtotal + deliveryCharge,
    };
  },
};

const orders = {
  createOrder: (payload) => OrderService.createOrderInDB(payload, {}),
  listOrdersForPhone: async (key, limit) => {
    const rows = await db.order.findAll({
      where: { customerPhone: { [Op.like]: `%${key}%` }, status: { [Op.ne]: "incomplete" } },
      order: [["Id", "DESC"]],
      limit,
    });
    return rows.map(toOrderView);
  },
  findOrderByInvoice: async (invoiceId, key) => {
    const row = await db.order.findOne({
      where: { orderId: String(invoiceId), customerPhone: { [Op.like]: `%${key}%` }, status: { [Op.ne]: "incomplete" } },
    });
    return row ? toOrderView(row) : null;
  },
};

const orderStatus = {
  cancel: (orderRowId, userId) => OrderService.updateOrderStatusInDB(orderRowId, "cancelled", userId),
};

const orderService = createOrderService({ store, catalog, pricing, orders, orderStatus });

const handoff = async (ctx, reason) => {
  ctx.handoff = true;
  await store.markNeedsHuman(ctx.conversationId, reason);
  await NotificationService.createForRoles(
    ["superAdmin", "admin", "cs"],
    {
      title: "Chat: customer asked for a human",
      message: String(reason).slice(0, 200),
      type: "chat_handoff",
      priority: "high",
      url: "/#page=orders",
      data: { conversationId: ctx.conversationId, userId: ctx.user ? ctx.user.Id : null },
    },
  ).catch((error) => console.error(JSON.stringify({ scope: "chat_handoff", error: error.message })));
};

const tools = createToolRegistry({
  catalog,
  orderService,
  faq: {
    entries: loadEntries(),
    values: async () => ({
      dhakaCharge: await getWebsiteDeliveryCharge("Dhaka"),
      outsideCharge: await getWebsiteDeliveryCharge("outside"),
    }),
  },
  handoff,
});

let config;
try {
  config = resolveChatConfig();
} catch (error) {
  // A bad CHAT_PROVIDER disables the env fallback with a clear log line; admin-saved keys still work.
  console.error(JSON.stringify({ scope: "chat_config", error: error.message }));
  config = { provider: "anthropic", model: "", apiKey: "" };
}

const makeAnthropicClient = (apiKey) => new Anthropic({ apiKey, timeout: CHAT_TIMEOUT_MS, maxRetries: 2 });

// Env fallback, used only when no model has been activated from the admin panel.
const envProvider = createProviderFromConfig(config, { makeAnthropicClient });

const credentials = createCredentialService({
  repo: createCredentialRepo(db.chatProviderCredential),
  secrets: chatSecrets,
});

// The provider for the active admin-saved model. Rebuilt only when the key or model changes.
let providerCache = null;
const activeProvider = async () => {
  const active = await credentials.resolveActive();
  if (!active) return envProvider;
  const fingerprint = crypto.createHash("sha256").update(`${active.provider}|${active.model}|${active.apiKey}`).digest("hex");
  if (!providerCache || providerCache.fingerprint !== fingerprint) {
    providerCache = { fingerprint, provider: createProviderFromConfig(active, { makeAnthropicClient }) };
  }
  return providerCache.provider;
};

// The engine calls this on every model call, so a model switch takes effect on the next message.
const dynamicProvider = {
  name: "dynamic",
  run: async (args) => {
    const provider = await activeProvider();
    if (!provider) throw new Error("No AI model is configured");
    return provider.run(args);
  },
};

const engine = createChatEngine({
  provider: dynamicProvider,
  systemPrompt: buildSystemPrompt(),
  tools,
  store,
});

// Never throws: a decryption problem means the chat reports not configured, instead of crashing.
const isConfigured = async () => {
  try {
    return Boolean(await activeProvider());
  } catch (error) {
    console.error(JSON.stringify({ scope: "chat_config", error: error.message }));
    return false;
  }
};

const getStatus = async () => {
  let active = null;
  let error = null;
  try {
    active = await credentials.resolveActive();
  } catch (err) {
    error = err.code || "CREDENTIAL_READ_FAILED";
  }
  const current = active || { provider: config.provider, model: config.model, apiKey: config.apiKey };
  return {
    source: active ? "admin" : "env",
    provider: current.provider,
    model: current.model,
    configured: await isConfigured(),
    apiKeyMasked: maskKey(current.apiKey),
    error,
  };
};

const controller = createChatController({
  engine,
  store,
  isConfigured,
  getClientIp,
  getStatus,
  credentials,
});

const optionalAuth = createOptionalAuth({
  loadUser: async (id) => {
    const row = await db.user.findOne({ where: { Id: id }, attributes: { exclude: ["Password"] } });
    if (!row) return null;
    const user = row.get({ plain: true });
    return {
      Id: user.Id,
      role: user.role,
      status: user.status,
      phone: user.Phone,
      name: [user.FirstName, user.LastName].filter(Boolean).join(" ").trim() || "Customer",
    };
  },
});

module.exports = {
  controller,
  optionalAuth,
  adminStatus: controller.adminStatus,
  adminModels: controller.adminModels,
  adminSaveModel: controller.adminSaveModel,
  adminDeleteModel: controller.adminDeleteModel,
};
