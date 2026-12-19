const { test } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const { createChatController, canAccess } = require("../app/modules/chat/chat.controller");
const { createOptionalAuth } = require("../app/modules/chat/chat.auth");
const { makeStore } = require("./chat-fakes");

process.env.TOKEN_SECRET = process.env.TOKEN_SECRET || "test-token-secret";

const fakeRes = () => {
  const res = { statusCode: 200, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
};

test("a customer's conversation cannot be read or written by a guest or another customer", () => {
  const conversation = { Id: "c", userId: 5 };
  assert.equal(canAccess(conversation, null), false);
  assert.equal(canAccess(conversation, { Id: 6 }), false);
  assert.equal(canAccess(conversation, { Id: 5 }), true);
  assert.equal(canAccess({ Id: "g", userId: null }, null), true, "guest chats are open by their unguessable id");
});

test("the controller returns 404 for someone else's conversation", async () => {
  const store = makeStore();
  const owned = await store.createConversation({ userId: 5 });
  const controller = createChatController({ engine: { handleMessage: async () => { throw new Error("must not run"); } }, store, isConfigured: () => true });
  const res = fakeRes();
  await controller.postMessage({ body: { message: "hi", conversationId: owned.Id }, chatUser: null }, res);
  assert.equal(res.statusCode, 404);
});

test("the controller refuses to run when no API key is configured", async () => {
  const controller = createChatController({ engine: {}, store: makeStore(), isConfigured: () => false });
  const res = fakeRes();
  await controller.postMessage({ body: { message: "hi" } }, res);
  assert.equal(res.statusCode, 503);
});

test("messages are validated: empty or over-length text is rejected", async () => {
  const controller = createChatController({ engine: {}, store: makeStore(), isConfigured: () => true });
  for (const message of ["", "   ", "x".repeat(1001)]) {
    const res = fakeRes();
    await controller.postMessage({ body: { message } }, res);
    assert.equal(res.statusCode, 400, `rejects ${message.length} chars`);
  }
});

test("on an AI failure the customer gets a friendly fallback, not a stack trace", async () => {
  const store = makeStore();
  const controller = createChatController({
    engine: { handleMessage: async () => { throw new Error("upstream 529 overloaded"); } },
    store,
    isConfigured: () => true,
    logger: { error() {} },
  });
  const res = fakeRes();
  await controller.postMessage({ body: { message: "hello" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.degraded, true);
  assert.match(res.body.data.reply, /দুঃখিত/);
  assert.ok(!JSON.stringify(res.body).includes("overloaded"), "error text is not leaked");
});

test("optional auth: no token is a guest, a valid customer token loads the user, a bad token is 401", async () => {
  const loadUser = async (id) => (id === 5 ? { Id: 5, role: "user", status: "Active", phone: "01700000000", name: "A" } : null);
  const auth = createOptionalAuth({ loadUser });

  const guestReq = { headers: {} };
  await new Promise((resolve) => auth(guestReq, {}, resolve));
  assert.equal(guestReq.chatUser, null);

  const token = jwt.sign({ Id: 5, customer: true }, process.env.TOKEN_SECRET);
  const userReq = { headers: { authorization: `Bearer ${token}` } };
  await new Promise((resolve) => auth(userReq, {}, resolve));
  assert.equal(userReq.chatUser.Id, 5);

  const badReq = { headers: { authorization: "Bearer not-a-token" } };
  const error = await new Promise((resolve) => auth(badReq, {}, resolve));
  assert.equal(error.statusCode, 401);
  assert.equal(badReq.chatUser, null);
});

test("optional auth: a staff account (not role user) is treated as a guest", async () => {
  const loadUser = async () => ({ Id: 9, role: "admin", status: "Active", phone: "01800000000" });
  const auth = createOptionalAuth({ loadUser });
  const token = jwt.sign({ Id: 9 }, process.env.TOKEN_SECRET);
  const req = { headers: { authorization: `Bearer ${token}` } };
  await new Promise((resolve) => auth(req, {}, resolve));
  assert.equal(req.chatUser, null);
});

test("a second message to the same conversation while the first is answering gets 409", async () => {
  const store = makeStore();
  let release;
  const engine = {
    handleMessage: async ({ conversation }) => {
      await new Promise((resolve) => { release = resolve; });
      return { reply: "done", cards: [], handoff: false, turn: 1, conversationId: conversation.Id };
    },
  };
  const controller = createChatController({ engine, store, isConfigured: () => true, logger: { error() {} } });

  const first = { body: { message: "hello" }, chatUser: null };
  const firstRes = fakeRes();
  const firstDone = controller.postMessage(first, firstRes);
  await new Promise((resolve) => setImmediate(resolve));
  const conversationId = [...store.conversations.keys()][0];

  const second = { body: { message: "again", conversationId }, chatUser: null };
  const secondRes = fakeRes();
  await controller.postMessage(second, secondRes);
  assert.equal(secondRes.statusCode, 409);

  release();
  await firstDone;
  assert.equal(firstRes.statusCode, 200);

  // Lock is released once the first turn finishes, so the conversation works again.
  const thirdRes = fakeRes();
  const thirdPromise = controller.postMessage({ body: { message: "third", conversationId }, chatUser: null }, thirdRes);
  await new Promise((resolve) => setImmediate(resolve));
  release();
  await thirdPromise;
  assert.equal(thirdRes.statusCode, 200);
});
