// Which model provider and model the chat uses. Exactly one is active at a time.
// Source is the environment for now; storage through the admin panel is decided later.
const { CHAT_MODEL_DEFAULT } = require("./chat.constants");

// Each provider reads its own key and model variable. The defaults are stable, mid-tier models.
const PROVIDERS = {
  anthropic: { keyEnv: "ANTHROPIC_API_KEY", modelEnv: "ANTHROPIC_MODEL", defaultModel: CHAT_MODEL_DEFAULT },
  openai: { keyEnv: "OPENAI_API_KEY", modelEnv: "OPENAI_MODEL", defaultModel: "gpt-6.2-sol" },
  gemini: { keyEnv: "GEMINI_API_KEY", modelEnv: "GEMINI_MODEL", defaultModel: "gemini-3.6-flash" },
};

const SUPPORTED_PROVIDERS = Object.keys(PROVIDERS);

const resolveChatConfig = (env = process.env) => {
  const provider = String(env.CHAT_PROVIDER || "anthropic").trim().toLowerCase();
  if (!SUPPORTED_PROVIDERS.includes(provider)) {
    throw new Error(`Unsupported CHAT_PROVIDER "${provider}". Supported: ${SUPPORTED_PROVIDERS.join(", ")}`);
  }
  const def = PROVIDERS[provider];
  return {
    provider,
    model: String(env[def.modelEnv] || def.defaultModel).trim(),
    apiKey: String(env[def.keyEnv] || "").trim(),
  };
};

// Only the last four characters are ever shown, so a key cannot be recovered from the status.
const maskKey = (key) => (key ? `••••${key.slice(-4)}` : null);

module.exports = { resolveChatConfig, maskKey, SUPPORTED_PROVIDERS, PROVIDERS };
