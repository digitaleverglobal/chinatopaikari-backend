const { test } = require("node:test");
const assert = require("node:assert/strict");
const { resolveChatConfig, maskKey } = require("../app/modules/chat/chat.config");
const { createAnthropicProvider } = require("../app/modules/chat/chat.provider");
const { CHAT_MODEL_DEFAULT } = require("../app/modules/chat/chat.constants");
const { createChatEngine } = require("../app/modules/chat/chat.engine");
const { makeStore, ctxFor } = require("./chat-fakes");

test("config: anthropic is the default provider and the model comes from ANTHROPIC_MODEL", () => {
  const cfg = resolveChatConfig({ ANTHROPIC_API_KEY: "sk-ant-test-1234", ANTHROPIC_MODEL: "claude-sonnet-5-5" });
  assert.deepEqual(cfg, { provider: "anthropic", model: "claude-sonnet-5-5", apiKey: "sk-ant-test-1234" });
  assert.equal(resolveChatConfig({}).model, CHAT_MODEL_DEFAULT);
});

test("config: an unsupported provider is refused with a clear message", () => {
  assert.throws(() => resolveChatConfig({ CHAT_PROVIDER: "bedrock" }), /Unsupported CHAT_PROVIDER "bedrock"/);
});

test("config: the key is masked to its last four characters only", () => {
  assert.equal(maskKey("sk-ant-api03-SECRETVALUE-9f2a"), "••••9f2a");
  assert.equal(maskKey(""), null);
  assert.ok(!maskKey("sk-ant-api03-SECRETVALUE-9f2a").includes("SECRET"));
});

test("provider: the agent loop calls only provider.run and passes system, tools and messages", async () => {
  const calls = [];
  const provider = { run: async (args) => { calls.push(args); return { stop_reason: "end_turn", content: [{ type: "text", text: "ok" }] }; } };
  const store = makeStore();
  const engine = createChatEngine({ provider, systemPrompt: "S", tools: { definitionsFor: () => [], run: async () => ({ ok: true }) }, store });
  const conversation = await store.createConversation({ userId: null });
  const result = await engine.handleMessage({ conversation, text: "hi", ctx: ctxFor(null, { conversationId: conversation.Id }) });
  assert.equal(result.reply, "ok");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].system[0].text, "S");
});

test("provider: the anthropic adapter forwards the model and token limit to the client", async () => {
  let sent;
  const client = { messages: { create: async (args) => { sent = args; return { stop_reason: "end_turn", content: [] }; } } };
  const provider = createAnthropicProvider({ client, model: "claude-sonnet-5-5", maxTokens: 512 });
  await provider.run({ system: [], tools: [], messages: [] });
  assert.equal(sent.model, "claude-sonnet-5-5");
  assert.equal(sent.max_tokens, 512);
});
