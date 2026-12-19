const { test } = require("node:test");
const assert = require("node:assert/strict");
const { resolveChatConfig, SUPPORTED_PROVIDERS } = require("../app/modules/chat/chat.config");
const { createOpenAIProvider, createGeminiProvider, createProviderFromConfig } = require("../app/modules/chat/chat.provider");

// A fake fetch that records the request and returns the given JSON body.
const fakeFetch = (body, status = 200) => {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return { ok: status < 400, status, json: async () => body };
  };
  return { fn, calls };
};

const tools = [{ name: "search_products", description: "Search", input_schema: { $schema: "x", type: "object", properties: { query: { type: "string" } } } }];
const system = [{ type: "text", text: "SYSTEM" }];

test("config: openai and gemini read their own key and model variables", () => {
  assert.deepEqual(SUPPORTED_PROVIDERS, ["anthropic", "openai", "gemini"]);
  const openai = resolveChatConfig({ CHAT_PROVIDER: "openai", OPENAI_API_KEY: "sk-test-1234", OPENAI_MODEL: "gpt-6.2-astra" });
  assert.deepEqual(openai, { provider: "openai", model: "gpt-6.2-astra", apiKey: "sk-test-1234" });
  const gemini = resolveChatConfig({ CHAT_PROVIDER: "gemini", GEMINI_API_KEY: "AIza-test-5678" });
  assert.equal(gemini.model, "gemini-3.6-flash");
  assert.equal(gemini.apiKey, "AIza-test-5678");
});

test("factory: no key means no provider, so the chat stays off", () => {
  assert.equal(createProviderFromConfig({ provider: "openai", model: "m", apiKey: "" }), null);
  assert.equal(createProviderFromConfig({ provider: "gemini", model: "m", apiKey: "" }), null);
});

test("openai: sends a Responses request and maps a tool call back to tool_use", async () => {
  const { fn, calls } = fakeFetch({ output: [{ type: "function_call", call_id: "call_1", name: "search_products", arguments: "{\"query\":\"honey\"}" }] });
  const p = createOpenAIProvider({ apiKey: "sk-test", model: "gpt-6.2-sol", fetchImpl: fn });
  const res = await p.run({ system, tools, messages: [{ role: "user", content: "honey?" }] });
  assert.equal(calls[0].url, "https://api.openai.com/v1/responses");
  assert.equal(calls[0].init.headers.Authorization, "Bearer sk-test");
  assert.equal(calls[0].body.model, "gpt-6.2-sol");
  assert.equal(calls[0].body.instructions, "SYSTEM");
  assert.equal(calls[0].body.tools[0].type, "function");
  assert.equal(calls[0].body.tools[0].parameters.$schema, undefined);
  assert.equal(res.stop_reason, "tool_use");
  assert.deepEqual(res.content, [{ type: "tool_use", id: "call_1", name: "search_products", input: { query: "honey" } }]);
});

test("openai: replays tool_use and tool_result as function_call and function_call_output", async () => {
  const { fn, calls } = fakeFetch({ output: [{ type: "message", content: [{ type: "output_text", text: "Found it" }] }] });
  const p = createOpenAIProvider({ apiKey: "sk-test", model: "m", fetchImpl: fn });
  const messages = [
    { role: "user", content: "honey?" },
    { role: "assistant", content: [{ type: "tool_use", id: "call_1", name: "search_products", input: { query: "honey" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: "{\"ok\":true}" }] },
  ];
  const res = await p.run({ system, tools, messages });
  const input = calls[0].body.input;
  assert.equal(input[1].type, "function_call");
  assert.equal(input[1].call_id, "call_1");
  assert.equal(input[2].type, "function_call_output");
  assert.equal(input[2].output, "{\"ok\":true}");
  assert.deepEqual(res.content, [{ type: "text", text: "Found it" }]);
  assert.equal(res.stop_reason, "end_turn");
});

test("openai: an HTTP error throws without echoing the response body", async () => {
  const { fn } = fakeFetch({ error: { message: "secret detail sk-test" } }, 401);
  const p = createOpenAIProvider({ apiKey: "sk-test", model: "m", fetchImpl: fn });
  await assert.rejects(p.run({ system, tools, messages: [{ role: "user", content: "hi" }] }), (e) => {
    assert.match(e.message, /HTTP 401/);
    assert.ok(!e.message.includes("secret detail"));
    return true;
  });
});

test("gemini: sends generateContent with the key header and maps functionCall to tool_use", async () => {
  const { fn, calls } = fakeFetch({ candidates: [{ content: { parts: [{ functionCall: { name: "search_products", args: { query: "honey" } }, thoughtSignature: "SIG" }] } }] });
  const p = createGeminiProvider({ apiKey: "AIza-test", model: "gemini-3.6-flash", fetchImpl: fn });
  const res = await p.run({ system, tools, messages: [{ role: "user", content: "honey?" }] });
  assert.match(calls[0].url, /\/v1beta\/models\/gemini-3\.6-flash:generateContent$/);
  assert.equal(calls[0].init.headers["x-goog-api-key"], "AIza-test");
  assert.equal(calls[0].body.systemInstruction.parts[0].text, "SYSTEM");
  assert.equal(calls[0].body.tools[0].functionDeclarations[0].name, "search_products");
  assert.equal(res.stop_reason, "tool_use");
  assert.equal(res.content[0].name, "search_products");
  assert.equal(res.content[0].thoughtSignature, "SIG");
  assert.ok(res.content[0].id, "a call id is always present");
});

test("gemini: returns the thought signature with the call and the result with its name", async () => {
  const { fn, calls } = fakeFetch({ candidates: [{ content: { parts: [{ text: "Done" }] } }] });
  const p = createGeminiProvider({ apiKey: "AIza-test", model: "m", fetchImpl: fn });
  const messages = [
    { role: "user", content: "honey?" },
    { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "search_products", input: { query: "honey" }, thoughtSignature: "SIG" }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "{\"ok\":true}" }] },
  ];
  const res = await p.run({ system, tools, messages });
  const contents = calls[0].body.contents;
  assert.equal(contents[1].role, "model");
  assert.equal(contents[1].parts[0].thoughtSignature, "SIG");
  assert.equal(contents[2].parts[0].functionResponse.name, "search_products");
  assert.equal(contents[2].parts[0].functionResponse.id, "t1");
  assert.deepEqual(res.content, [{ type: "text", text: "Done" }]);
});

test("gemini: an empty candidate (for example a safety block) gives no text, so the fallback reply is used", async () => {
  const { fn } = fakeFetch({ candidates: [{ finishReason: "SAFETY" }] });
  const p = createGeminiProvider({ apiKey: "AIza-test", model: "m", fetchImpl: fn });
  const res = await p.run({ system, tools, messages: [{ role: "user", content: "hi" }] });
  assert.deepEqual(res.content, []);
  assert.equal(res.stop_reason, "end_turn");
});
