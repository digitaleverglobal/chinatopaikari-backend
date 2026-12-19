const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const chatSecrets = require("../app/modules/chat/chat.secrets");
const { createCredentialService } = require("../app/modules/chat/chat.credentials");
const { CHAT_MODEL_CATALOG } = require("../app/modules/chat/chat.modelCatalog");

// In-memory repository with the same activation rule as the real one: one active row at a time.
const makeRepo = () => {
  const rows = [];
  return {
    rows,
    async list() { return rows.map((r) => ({ ...r })); },
    async find(modelId) { const r = rows.find((x) => x.modelId === modelId); return r ? { ...r } : null; },
    async findActive() { const r = rows.find((x) => x.isActive); return r ? { ...r } : null; },
    async activate(row) {
      rows.forEach((r) => { r.isActive = false; });
      const i = rows.findIndex((x) => x.modelId === row.modelId);
      const saved = { Id: i === -1 ? rows.length + 1 : rows[i].Id, ...row, isActive: true };
      if (i === -1) rows.push(saved); else rows[i] = saved;
      return { ...saved };
    },
    async remove(modelId) { const i = rows.findIndex((x) => x.modelId === modelId); if (i !== -1) rows.splice(i, 1); },
  };
};

const silent = { log() {}, error() {} };
let saved;
beforeEach(() => {
  saved = process.env.CHAT_CREDENTIAL_KEY;
  process.env.CHAT_CREDENTIAL_KEY = crypto.randomBytes(32).toString("hex");
});
afterEach(() => {
  if (saved === undefined) delete process.env.CHAT_CREDENTIAL_KEY; else process.env.CHAT_CREDENTIAL_KEY = saved;
});

const makeService = (extra = {}) => {
  const repo = makeRepo();
  const service = createCredentialService({ repo, secrets: chatSecrets, logger: silent, ...extra });
  return { repo, service };
};

test("secrets: encrypt and decrypt round trip, and the ciphertext does not contain the key", () => {
  const enc = chatSecrets.encrypt("sk-ant-api03-SUPERSECRET-1234");
  assert.ok(!enc.includes("SUPERSECRET"));
  assert.equal(chatSecrets.decrypt(enc), "sk-ant-api03-SUPERSECRET-1234");
});

test("secrets: without CHAT_CREDENTIAL_KEY nothing is stored or read", () => {
  delete process.env.CHAT_CREDENTIAL_KEY;
  assert.throws(() => chatSecrets.encrypt("x"), (e) => e.code === "CREDENTIAL_KEY_MISSING");
});

test("save: stores the key encrypted, activates the model and returns only a masked tail", async () => {
  const { repo, service } = makeService();
  const view = await service.save("gpt-6.2-sol", { apiKey: "sk-proj-ABCDEFGH1234" }, 7);
  assert.equal(view.active, true);
  assert.equal(view.keyMasked, "••••1234");
  assert.ok(!JSON.stringify(view).includes("ABCDEFGH"));
  assert.ok(!repo.rows[0].apiKeyEnc.includes("ABCDEFGH"));
  assert.equal(repo.rows[0].updatedBy, 7);
});

test("save: activating one model deactivates the previous one (only one active at a time)", async () => {
  const { service } = makeService();
  await service.save("gpt-6.2-sol", { apiKey: "sk-proj-AAAAAAAA1111" });
  await service.save("gemini-3.6-flash", { apiKey: "AIzaBBBBBBBB2222" });
  const list = await service.list();
  assert.deepEqual(list.filter((m) => m.active).map((m) => m.modelId), ["gemini-3.6-flash"]);
  const active = await service.resolveActive();
  assert.equal(active.provider, "gemini");
  assert.equal(active.model, "gemini-3.6-flash");
  assert.equal(active.apiKey, "AIzaBBBBBBBB2222");
});

test("save: a blank key keeps the saved key and only changes the secret key", async () => {
  const { repo, service } = makeService();
  await service.save("claude-sonnet-5-5", { apiKey: "sk-ant-KEEPME-9999" });
  const view = await service.save("claude-sonnet-5-5", { apiKey: "", secretKey: "second-secret-value" });
  assert.equal(view.keyMasked, "••••9999");
  assert.equal(view.hasSecretKey, true);
  const active = await service.resolveActive();
  assert.equal(active.apiKey, "sk-ant-KEEPME-9999");
  assert.equal(active.secretKey, "second-secret-value");
  assert.ok(!repo.rows[0].secretKeyEnc.includes("second-secret"));
});

test("save: validation errors and unknown models", async () => {
  const { service } = makeService();
  await assert.rejects(service.save("gpt-6.2-sol", { apiKey: "" }), (e) => e.status === 400);
  await assert.rejects(service.save("gpt-6.2-sol", { apiKey: "short" }), (e) => e.status === 400);
  await assert.rejects(service.save("not-a-model", { apiKey: "sk-long-enough-key" }), (e) => e.status === 404);
});

test("remove: deleting the active model leaves no active model, so the env fallback applies", async () => {
  const { service } = makeService();
  await service.save("gpt-6-luna", { apiKey: "sk-proj-LUNAKEY0001" });
  await service.remove("gpt-6-luna");
  assert.equal(await service.resolveActive(), null);
  assert.equal((await service.list()).find((m) => m.modelId === "gpt-6-luna").configured, false);
});

test("resolveActive: cached for the cache window and cleared by a save", async () => {
  let clock = 0;
  const { repo, service } = makeService({ now: () => clock, cacheMs: 1000 });
  await service.save("gpt-6-luna", { apiKey: "sk-proj-CACHE00001" });
  assert.equal((await service.resolveActive()).model, "gpt-6-luna");
  repo.rows.forEach((r) => { r.isActive = false; });
  clock = 500;
  assert.equal((await service.resolveActive()).model, "gpt-6-luna", "still cached inside the window");
  clock = 2000;
  assert.equal(await service.resolveActive(), null, "expired cache re-reads the database");
});

test("list: covers every catalog model, in catalog order, with no key fields", async () => {
  const { service } = makeService();
  await service.save("claude-haiku-5-5", { apiKey: "sk-ant-HAIKUKEY0002", secretKey: "s3cr3t-value-here" });
  const list = await service.list();
  assert.equal(list.length, CHAT_MODEL_CATALOG.length);
  assert.deepEqual(list.map((m) => m.modelId), CHAT_MODEL_CATALOG.map((m) => m.id));
  const text = JSON.stringify(list);
  assert.ok(!text.includes("HAIKUKEY"));
  assert.ok(!text.includes("s3cr3t"));
});

// Regression: the auth middleware adds actorRole and userId to the body. Saving must still work.
test("controller: a save with actorRole and userId added by auth middleware is accepted", async () => {
  const { createChatController } = require("../app/modules/chat/chat.controller");
  const { service } = makeService();
  const controller = createChatController({ engine: {}, store: {}, isConfigured: () => true, credentials: service, logger: silent });
  const res = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
  const req = {
    params: { modelId: "gemini-3.8-flash" },
    body: { apiKey: "AIzaREGRESSION9999", secretKey: "", clearSecretKey: false, actorRole: "superAdmin", userId: 3 },
    user: { Id: 3 },
  };
  await controller.adminSaveModel(req, res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.keyMasked, "••••9999");
  assert.ok(!JSON.stringify(res.body).includes("REGRESSION"));
});
