const { test } = require("node:test");
const assert = require("node:assert/strict");
const { filterProducts, summarizeProduct } = require("../app/modules/chat/chat.catalog");
const { createChatEngine, trimHistory } = require("../app/modules/chat/chat.engine");
const { createAnthropicProvider } = require("../app/modules/chat/chat.provider");
const { createToolRegistry } = require("../app/modules/chat/chat.tools");
const { loadEntries } = require("../app/modules/chat/chat.faq");
const { makeProducts, makeCatalog, makeStore, customer, ctxFor } = require("./chat-fakes");

// ---------- product search ----------

test("search matches colour, size and category words across the product", () => {
  const products = Object.values(makeProducts());
  const found = filterProducts(products, { query: "black t-shirt" }).map((p) => p.id);
  assert.deepEqual(found, [1]);
  assert.deepEqual(filterProducts(products, { color: "white" }).map((p) => p.id), [2]);
  assert.deepEqual(filterProducts(products, { size: "M" }).map((p) => p.id), [1]);
  assert.deepEqual(filterProducts(products, { category: "caps" }).map((p) => p.id), [2]);
});

test("price range filters use the database prices", () => {
  const products = Object.values(makeProducts());
  assert.deepEqual(filterProducts(products, { maxPrice: 400 }).map((p) => p.id), [2]);
  assert.deepEqual(filterProducts(products, { minPrice: 400 }).map((p) => p.id), [1]);
});

test("filler words such as আছে or দাম do not block a match", () => {
  const products = [
    { id: 13, name: "১০ পিস লক্সারি পারফিউম", status: "Active", variants: [{ id: 1, newPrice: 999, stock: 2, inStock: true, options: {} }] },
    { id: 2, name: "White Cap", status: "Active", variants: [{ id: 2, newPrice: 300, stock: 5, inStock: true, options: {} }] },
  ];
  assert.deepEqual(filterProducts(products, { query: "পারফিউম আছে?" }).map((p) => p.id), [13]);
  assert.deepEqual(filterProducts(products, { query: "পারফিউম এর দাম কত" }).map((p) => p.id), [13]);
});

test("English words match Bangla product names through the synonym list", () => {
  const products = [{ id: 13, name: "১০ পিস লক্সারি পারফিউম", status: "Active", variants: [{ id: 1, newPrice: 999, stock: 2, inStock: true, options: {} }] }];
  assert.deepEqual(filterProducts(products, { query: "perfume" }).map((p) => p.id), [13]);
  assert.deepEqual(filterProducts(products, { query: "Perfume price?" }).map((p) => p.id), [13]);
});

test("a message with only filler words does not list every product", () => {
  const products = Object.values(makeProducts());
  assert.deepEqual(filterProducts(products, { query: "আছে কি?" }), []);
});

test("out-of-stock products are still found and flagged, not hidden", () => {
  const products = Object.values(makeProducts());
  const only = products.map((p) => ({ ...p, inStock: false }));
  const found = filterProducts(only, { query: "cap" });
  assert.equal(found.length, 1);
  assert.equal(summarizeProduct(found[0]).inStock, false);
});

test("inactive products are never returned to the chat", () => {
  const products = Object.values(makeProducts()).map((p) => ({ ...p, status: "Inactive" }));
  assert.deepEqual(filterProducts(products, {}), []);
});

// ---------- agent loop ----------

const fakeAnthropic = (responses) => {
  const calls = [];
  return {
    calls,
    messages: {
      create: async (args) => {
        calls.push(JSON.parse(JSON.stringify(args)));
        const next = responses.shift();
        if (!next) throw new Error("no more fake responses");
        if (next instanceof Error) throw next;
        return next;
      },
    },
  };
};

const engineWith = (anthropic) => {
  const store = makeStore();
  const products = makeProducts();
  const tools = createToolRegistry({
    catalog: makeCatalog(products),
    orderService: {},
    faq: { entries: loadEntries(), values: async () => ({ dhakaCharge: 70, outsideCharge: 130 }) },
    handoff: async () => {},
  });
  const provider = createAnthropicProvider({ client: anthropic, model: "test-model" });
  const engine = createChatEngine({ provider, systemPrompt: "SYSTEM", tools, store });
  return { engine, store };
};

test("agent loop runs a tool, returns its result to Claude, and gives the final answer", async () => {
  const anthropic = fakeAnthropic([
    { stop_reason: "tool_use", content: [{ type: "text", text: "Checking..." }, { type: "tool_use", id: "t1", name: "get_faq", input: { topic: "delivery charge" } }] },
    { stop_reason: "end_turn", content: [{ type: "text", text: "Inside Dhaka ৳70." }] },
  ]);
  const { engine, store } = engineWith(anthropic);
  const conversation = await store.createConversation({ userId: null });
  const result = await engine.handleMessage({ conversation, text: "delivery charge koto?", ctx: ctxFor(null, { conversationId: conversation.Id }) });

  assert.equal(result.reply, "Inside Dhaka ৳70.");
  assert.equal(anthropic.calls.length, 2);
  const secondCall = anthropic.calls[1].messages;
  const toolResult = secondCall[secondCall.length - 1];
  assert.equal(toolResult.role, "user");
  assert.equal(toolResult.content[0].type, "tool_result");
  assert.equal(toolResult.content[0].tool_use_id, "t1");
  assert.match(toolResult.content[0].content, /Inside Dhaka/);
  assert.equal(store.messages.length, 4, "user, assistant(tool), tool_result, assistant(final) are stored");
});

test("prompt caching is set on the system prompt and the last tool", async () => {
  const anthropic = fakeAnthropic([{ stop_reason: "end_turn", content: [{ type: "text", text: "hi" }] }]);
  const { engine, store } = engineWith(anthropic);
  const conversation = await store.createConversation({ userId: null });
  await engine.handleMessage({ conversation, text: "hello", ctx: ctxFor(null, { conversationId: conversation.Id }) });
  const args = anthropic.calls[0];
  assert.deepEqual(args.system[0].cache_control, { type: "ephemeral" });
  assert.deepEqual(args.tools[args.tools.length - 1].cache_control, { type: "ephemeral" });
});

test("the loop stops after the iteration cap and never loops forever", async () => {
  const looping = { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t", name: "get_faq", input: {} }] };
  const anthropic = fakeAnthropic(Array.from({ length: 20 }, () => looping));
  const { engine, store } = engineWith(anthropic);
  const conversation = await store.createConversation({ userId: null });
  const result = await engine.handleMessage({ conversation, text: "loop", ctx: ctxFor(null, { conversationId: conversation.Id }) });
  assert.equal(anthropic.calls.length, 8);
  assert.match(result.reply, /দুঃখিত/);
});

test("if Claude fails, the error propagates and this turn's messages are not saved", async () => {
  const anthropic = fakeAnthropic([new Error("overloaded")]);
  const { engine, store } = engineWith(anthropic);
  const conversation = await store.createConversation({ userId: null });
  await assert.rejects(engine.handleMessage({ conversation, text: "hi", ctx: ctxFor(null, { conversationId: conversation.Id }) }), /overloaded/);
  assert.equal(store.messages.length, 0);
});

test("history replay never starts with a tool result, so pairs are not split", () => {
  const history = [
    { role: "user", content: "a" },
    { role: "assistant", content: [{ type: "tool_use", id: "x", name: "n", input: {} }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "x", content: "{}" }] },
    { role: "assistant", content: [{ type: "text", text: "done" }] },
    { role: "user", content: "next" },
  ];
  const trimmed = trimHistory(history);
  assert.equal(trimmed[0].role, "user");
  assert.equal(trimmed[0].content, "a");
  assert.deepEqual(trimHistory(history.slice(1, 4)), []);
});

test("storefront products with capital Id are exposed as id (live shape regression)", () => {
  const { normalizeStorefrontProduct } = require("../app/modules/chat/chat.catalog");
  const live = { Id: 42, name: "মধু", slug: "honey", variants: [{ id: 7, options: {}, newPrice: 100, stock: 1, inStock: true }] };
  const normalized = normalizeStorefrontProduct(live);
  assert.equal(normalized.id, 42);
  assert.equal(normalizeStorefrontProduct(null), null);
  const { productCard, summarizeProduct } = require("../app/modules/chat/chat.catalog");
  assert.equal(productCard(normalized).id, 42);
  assert.equal(summarizeProduct(normalized).productId, 42);
  assert.equal(summarizeProduct(normalized).url, "/product/honey");
});

test("product cards are saved with the final reply and never sent back to Claude", async () => {
  const anthropic = fakeAnthropic([
    { stop_reason: "tool_use", content: [{ type: "tool_use", id: "s1", name: "search_products", input: { query: "black" } }] },
    { stop_reason: "end_turn", content: [{ type: "text", text: "এখানে কালো পণ্য আছে।" }] },
  ]);
  const { engine, store } = engineWith(anthropic);
  const conversation = await store.createConversation({ userId: null });
  await engine.handleMessage({ conversation, text: "black", ctx: ctxFor(null, { conversationId: conversation.Id }) });

  const saved = store.messages[store.messages.length - 1];
  assert.equal(saved.role, "assistant");
  assert.ok(Array.isArray(saved.cards) && saved.cards.length === 1, "card saved with the final reply");
  assert.equal(saved.cards[0].type, "product");

  const sentToClaude = JSON.stringify(anthropic.calls[1].messages);
  assert.ok(!sentToClaude.includes('"cards"'), "cards are not replayed to Claude");
});

test("store parses JSON columns that come back as strings (draft lines, message content, cards)", () => {
  const { createStore } = require("../app/modules/chat/chat.store");
  const asString = (value) => JSON.stringify(value);
  const models = {
    conversation: {},
    message: {
      // Newest first, as the real query orders them (loadHistory reverses to chronological order).
      findAll: async () => [
        { role: "assistant", content: asString([{ type: "text", text: "hello" }]), cards: asString([{ type: "product", id: 1 }]) },
        { role: "user", content: asString("hi"), cards: null },
      ],
    },
    cart: {},
    draft: {
      findOne: async () => ({ tokenHash: "h", lines: asString([{ productId: 1, variantId: 2, qty: 1 }]) }),
    },
  };
  const store = createStore(models);
  return Promise.all([
    store.loadHistory("c", 10),
    store.findDraft("h"),
  ]).then(([history, draft]) => {
    assert.equal(history[0].content, "hi");
    assert.deepEqual(history[1].content, [{ type: "text", text: "hello" }]);
    assert.ok(Array.isArray(draft.lines), "draft lines are an array");
    assert.equal(draft.lines[0].variantId, 2);
  });
});
