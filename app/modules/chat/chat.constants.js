// Limits for the AI support chat. Kept in one place so the controller, tools and tests agree.
module.exports = {
  MAX_MESSAGE_LENGTH: 1000,
  MAX_AGENT_ITERATIONS: 8,
  MAX_HISTORY_MESSAGES: 60,
  MAX_CART_LINES: 20,
  MAX_LINE_QTY: 20,
  SEARCH_RESULT_LIMIT: 8,
  CONFIRMATION_TTL_MS: 10 * 60 * 1000,
  // Customers may cancel only while the order has not been picked up for packaging.
  CANCELLABLE_ORDER_STATUSES: ["pending"],
  CHAT_MODEL_DEFAULT: "claude-sonnet-5-5",
  CHAT_MAX_TOKENS: 1024,
  CHAT_TIMEOUT_MS: 30 * 1000,
  FALLBACK_REPLY:
    "দুঃখিত, এই মুহূর্তে উত্তর দিতে পারছি না। অনুগ্রহ করে একটু পরে আবার চেষ্টা করুন। / Sorry, I can't answer right now. Please try again shortly.",
};
