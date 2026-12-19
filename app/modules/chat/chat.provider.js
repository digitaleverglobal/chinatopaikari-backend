// The model providers the agent loop talks to. The loop only calls provider.run(), which takes
// Anthropic-style messages and tools and returns an Anthropic-style response ({ stop_reason,
// content }). Each adapter converts to and from its own API. Only one provider is active.
const { CHAT_MAX_TOKENS, CHAT_TIMEOUT_MS } = require("./chat.constants");

const systemText = (system) => (Array.isArray(system) ? system.map((b) => b.text).join("\n") : String(system || ""));

// Gemini and OpenAI tool schemas must not carry the JSON Schema meta field.
const stripMeta = (schema) => {
  const { $schema, ...rest } = schema || { type: "object", properties: {} };
  return rest;
};

const parseArgs = (text) => {
  try {
    return JSON.parse(text || "{}") || {};
  } catch {
    return {};
  }
};

const resultText = (block) => (typeof block.content === "string" ? block.content : JSON.stringify(block.content ?? null));

// Blocks saved from another provider can carry fields Anthropic rejects; keep only the known ones.
const cleanForAnthropic = (messages) =>
  messages.map((m) => {
    if (typeof m.content === "string") return { role: m.role, content: m.content };
    const content = m.content.map((b) => {
      if (b.type === "tool_use") return { type: "tool_use", id: b.id, name: b.name, input: b.input || {} };
      return b;
    });
    return { role: m.role, content };
  });

const createAnthropicProvider = ({ client, model, maxTokens = CHAT_MAX_TOKENS }) => {
  if (!client) throw new Error("Anthropic client is required");
  return {
    name: "anthropic",
    model,
    run: ({ system, tools, messages }) =>
      client.messages.create({ model, max_tokens: maxTokens, system, tools, messages: cleanForAnthropic(messages) }),
  };
};

// Gemini and OpenAI need a readable name for the tool they are answering; Anthropic only has an id.
const toolNamesById = (messages) => {
  const names = new Map();
  for (const m of messages) {
    if (!Array.isArray(m.content)) continue;
    for (const b of m.content) if (b.type === "tool_use") names.set(b.id, b.name);
  }
  return names;
};

// OpenAI Responses API. Tool calling works on the current GPT-6 models only through Responses.
const createOpenAIProvider = ({ apiKey, model, maxTokens = CHAT_MAX_TOKENS, fetchImpl = fetch, timeoutMs = CHAT_TIMEOUT_MS }) => {
  if (!apiKey) throw new Error("OpenAI API key is required");
  const toInput = (messages) => {
    const input = [];
    for (const m of messages) {
      if (typeof m.content === "string") {
        input.push({ role: m.role, content: m.content });
        continue;
      }
      if (m.role === "assistant") {
        const text = m.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
        if (text) input.push({ role: "assistant", content: text });
        for (const b of m.content) {
          if (b.type === "tool_use") input.push({ type: "function_call", call_id: b.id, name: b.name, arguments: JSON.stringify(b.input || {}) });
        }
      } else {
        for (const b of m.content) {
          if (b.type === "tool_result") input.push({ type: "function_call_output", call_id: b.tool_use_id, output: resultText(b) });
        }
      }
    }
    return input;
  };

  const run = async ({ system, tools, messages }) => {
    const body = {
      model,
      instructions: systemText(system),
      input: toInput(messages),
      tools: tools.map((t) => ({ type: "function", name: t.name, description: t.description, parameters: stripMeta(t.input_schema), strict: false })),
      max_output_tokens: maxTokens,
      store: false,
    };
    const res = await fetchImpl("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    // The error body is not included: it can echo request data.
    if (!res.ok) throw new Error(`OpenAI request failed with HTTP ${res.status}`);
    const data = await res.json();
    const content = [];
    for (const item of data.output || []) {
      if (item.type === "message") {
        for (const part of item.content || []) if (part.type === "output_text") content.push({ type: "text", text: part.text });
      } else if (item.type === "function_call") {
        content.push({ type: "tool_use", id: item.call_id, name: item.name, input: parseArgs(item.arguments) });
      }
    }
    const hasTool = content.some((b) => b.type === "tool_use");
    return { stop_reason: hasTool ? "tool_use" : "end_turn", content };
  };
  return { name: "openai", model, run };
};

// Gemini generateContent API.
const createGeminiProvider = ({ apiKey, model, maxTokens = CHAT_MAX_TOKENS, fetchImpl = fetch, timeoutMs = CHAT_TIMEOUT_MS }) => {
  if (!apiKey) throw new Error("Gemini API key is required");
  const toContents = (messages) => {
    const names = toolNamesById(messages);
    return messages.map((m) => {
      if (typeof m.content === "string") return { role: "user", parts: [{ text: m.content }] };
      if (m.role === "assistant") {
        const parts = m.content.map((b) => {
          if (b.type === "text") return { text: b.text };
          // thoughtSignature must be sent back with the call it belongs to, or Gemini refuses the request.
          if (b.type === "tool_use") {
            const part = { functionCall: { id: b.id, name: b.name, args: b.input || {} } };
            if (b.thoughtSignature) part.thoughtSignature = b.thoughtSignature;
            return part;
          }
          return null;
        }).filter(Boolean);
        return { role: "model", parts };
      }
      return {
        role: "user",
        parts: m.content.filter((b) => b.type === "tool_result").map((b) => ({
          functionResponse: { id: b.tool_use_id, name: names.get(b.tool_use_id) || "tool", response: { output: resultText(b) } },
        })),
      };
    });
  };

  const run = async ({ system, tools, messages }) => {
    const body = {
      systemInstruction: { parts: [{ text: systemText(system) }] },
      contents: toContents(messages),
      tools: [{
        functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: stripMeta(t.input_schema) })),
      }],
      generationConfig: { maxOutputTokens: maxTokens },
    };
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`Gemini request failed with HTTP ${res.status}`);
    const data = await res.json();
    const parts = data.candidates?.[0]?.content?.parts || [];
    const content = [];
    parts.forEach((part, index) => {
      if (part.functionCall) {
        const block = {
          type: "tool_use",
          id: part.functionCall.id || `gemini_${index}`,
          name: part.functionCall.name,
          input: part.functionCall.args || {},
        };
        if (part.thoughtSignature) block.thoughtSignature = part.thoughtSignature;
        content.push(block);
      } else if (typeof part.text === "string" && !part.thought) {
        content.push({ type: "text", text: part.text });
      }
    });
    const hasTool = content.some((b) => b.type === "tool_use");
    return { stop_reason: hasTool ? "tool_use" : "end_turn", content };
  };
  return { name: "gemini", model, run };
};

// Builds the one active provider from config. Returns null when no key is set, so the chat stays off.
// makeAnthropicClient(apiKey) builds the SDK client; it is injected so this file does not load the SDK.
const createProviderFromConfig = (config, { makeAnthropicClient, fetchImpl } = {}) => {
  if (!config.apiKey) return null;
  if (config.provider === "anthropic") {
    return createAnthropicProvider({ client: makeAnthropicClient(config.apiKey), model: config.model });
  }
  if (config.provider === "openai") return createOpenAIProvider({ apiKey: config.apiKey, model: config.model, fetchImpl });
  if (config.provider === "gemini") return createGeminiProvider({ apiKey: config.apiKey, model: config.model, fetchImpl });
  throw new Error(`Unsupported CHAT_PROVIDER "${config.provider}"`);
};

module.exports = { createAnthropicProvider, createOpenAIProvider, createGeminiProvider, createProviderFromConfig };
