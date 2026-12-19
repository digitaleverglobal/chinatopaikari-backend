// The models an admin can add credentials for. Each model has its own key, and saving a key makes
// that model the active one. The admin menu in holygift-admin mirrors this list; keep them in sync.
const CHAT_MODEL_CATALOG = [
  { id: "claude-fable-5-2", provider: "anthropic", label: "Claude Fable 5.2" },
  { id: "claude-opus-5-5", provider: "anthropic", label: "Claude Opus 5.5" },
  { id: "claude-sonnet-5-5", provider: "anthropic", label: "Claude Sonnet 5.5" },
  { id: "claude-haiku-5-5", provider: "anthropic", label: "Claude Haiku 5.5" },
  { id: "gpt-6.2-astra", provider: "openai", label: "GPT-6.2 Astra" },
  { id: "gpt-6.2-sol", provider: "openai", label: "GPT-6.2 Sol" },
  { id: "gpt-6.1-terra", provider: "openai", label: "GPT-6.1 Terra" },
  { id: "gpt-6-luna", provider: "openai", label: "GPT-6 Luna" },
  { id: "gemini-3.8-flash", provider: "gemini", label: "Gemini 3.8 Flash" },
  { id: "gemini-3.6-flash", provider: "gemini", label: "Gemini 3.6 Flash" },
  { id: "gemini-3.5-flash-lite", provider: "gemini", label: "Gemini 3.5 Flash-Lite" },
  { id: "gemini-3.1-pro-preview", provider: "gemini", label: "Gemini 3.1 Pro (preview)" },
];

const findCatalogModel = (modelId) => CHAT_MODEL_CATALOG.find((m) => m.id === modelId) || null;

module.exports = { CHAT_MODEL_CATALOG, findCatalogModel };
