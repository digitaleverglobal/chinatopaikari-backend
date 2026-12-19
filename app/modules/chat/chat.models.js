// Chat tables. Created by the existing sequelize.sync({ force: false }) at startup, which only
// adds tables that are missing and never alters existing ones.
const chatConversation = (sequelize, DataTypes) =>
  sequelize.define(
    "ChatConversation",
    {
      Id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true, allowNull: false },
      userId: { type: DataTypes.INTEGER(10), allowNull: true },
      status: { type: DataTypes.STRING(32), allowNull: false, defaultValue: "active" },
      turnCount: { type: DataTypes.INTEGER(10), allowNull: false, defaultValue: 0 },
      handoffReason: { type: DataTypes.STRING(300), allowNull: true },
    },
    { timestamps: true },
  );

const chatMessage = (sequelize, DataTypes) =>
  sequelize.define(
    "ChatMessage",
    {
      Id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
      conversationId: { type: DataTypes.UUID, allowNull: false },
      role: { type: DataTypes.STRING(16), allowNull: false },
      // Full API message content, including tool_use and tool_result blocks.
      content: { type: DataTypes.JSON, allowNull: false },
      // Product and order-summary cards shown with an assistant reply, so they survive a refresh.
      cards: { type: DataTypes.JSON, allowNull: true },
    },
    { timestamps: true, indexes: [{ fields: ["conversationId"] }] },
  );

const chatCart = (sequelize, DataTypes) =>
  sequelize.define(
    "ChatCart",
    {
      Id: { type: DataTypes.INTEGER(10), primaryKey: true, autoIncrement: true, allowNull: false },
      // Owner: a logged-in customer (userId) or a guest chat (conversationId). Exactly one is set.
      userId: { type: DataTypes.INTEGER(10), allowNull: true },
      conversationId: { type: DataTypes.STRING(36), allowNull: true },
      productId: { type: DataTypes.INTEGER(10), allowNull: false },
      variantId: { type: DataTypes.INTEGER(10), allowNull: false },
      qty: { type: DataTypes.INTEGER(10), allowNull: false, defaultValue: 1 },
    },
    {
      timestamps: true,
      indexes: [
        { unique: true, fields: ["userId", "variantId"] },
// The conversationId index is added by ensureChatGuestColumns (models/index.js), after the column exists.
      ],
    },
  );

// A priced order preview waiting for the customer's confirmation. Stored hashed, single use.
const chatOrderDraft = (sequelize, DataTypes) =>
  sequelize.define(
    "ChatOrderDraft",
    {
      Id: { type: DataTypes.INTEGER(10), primaryKey: true, autoIncrement: true, allowNull: false },
      tokenHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
      conversationId: { type: DataTypes.UUID, allowNull: false },
      // Null for a guest chat. The phone is the one the customer gave for this order.
      userId: { type: DataTypes.INTEGER(10), allowNull: true },
      customerName: { type: DataTypes.STRING(191), allowNull: false },
      customerPhone: { type: DataTypes.STRING(20), allowNull: true },
      address: { type: DataTypes.TEXT, allowNull: false },
      area: { type: DataTypes.STRING(100), allowNull: true },
      district: { type: DataTypes.STRING(100), allowNull: false },
      lines: { type: DataTypes.JSON, allowNull: false },
      total: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
      expiresAt: { type: DataTypes.DATE, allowNull: false },
      turn: { type: DataTypes.INTEGER(10), allowNull: false },
      consumedAt: { type: DataTypes.DATE, allowNull: true },
      orderId: { type: DataTypes.STRING(32), allowNull: true },
    },
    { timestamps: true },
  );


// One row per model that has credentials. Keys are stored encrypted (see chat.secrets.js).
const chatProviderCredential = (sequelize, DataTypes) =>
  sequelize.define(
    "ChatProviderCredential",
    {
      Id: { type: DataTypes.INTEGER(10), primaryKey: true, autoIncrement: true, allowNull: false },
      modelId: { type: DataTypes.STRING(64), allowNull: false, unique: true },
      provider: { type: DataTypes.STRING(32), allowNull: false },
      apiKeyEnc: { type: DataTypes.TEXT, allowNull: false },
      secretKeyEnc: { type: DataTypes.TEXT, allowNull: true },
      keyLast4: { type: DataTypes.STRING(8), allowNull: false },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      updatedBy: { type: DataTypes.INTEGER(10), allowNull: true },
    },
    { timestamps: true },
  );

module.exports = { chatConversation, chatMessage, chatCart, chatOrderDraft, chatProviderCredential };
