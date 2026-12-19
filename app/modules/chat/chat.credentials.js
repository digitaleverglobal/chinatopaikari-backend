// Admin-managed credentials for the AI models. Each model in the catalog can have an API key and an
// optional secret key. Saving a model's key makes that model the single active one. Keys are
// encrypted at rest and only a masked tail is ever returned to the admin.
const { CHAT_MODEL_CATALOG, findCatalogModel } = require("./chat.modelCatalog");

const httpError = (status, message) => Object.assign(new Error(message), { status });

const MIN_KEY_LENGTH = 10;
const MAX_KEY_LENGTH = 500;

// Plain repository over the ChatProviderCredential model. Activation is one transaction, so there is
// never more than one active row.
const createCredentialRepo = (Model) => {
  const plain = (row) => (row ? (typeof row.get === "function" ? row.get({ plain: true }) : row) : null);
  return {
    async list() {
      return (await Model.findAll({ order: [["Id", "ASC"]] })).map(plain);
    },
    async find(modelId) {
      return plain(await Model.findOne({ where: { modelId } }));
    },
    async findActive() {
      return plain(await Model.findOne({ where: { isActive: true } }));
    },
    async activate(row) {
      return Model.sequelize.transaction(async (t) => {
        await Model.update({ isActive: false }, { where: { isActive: true }, transaction: t });
        const [saved] = await Model.upsert({ ...row, isActive: true }, { transaction: t, returning: true });
        return plain(saved);
      });
    },
    async remove(modelId) {
      await Model.destroy({ where: { modelId } });
    },
  };
};

const createCredentialService = ({ repo, secrets, catalog = CHAT_MODEL_CATALOG, cacheMs = 30 * 1000, now = Date.now, logger = console }) => {
  // The active key is cached briefly so each chat turn does not hit the database and decrypt.
  // A save or removal in this process clears the cache at once; other processes see it after cacheMs.
  let cache = null;
  const invalidate = () => {
    cache = null;
  };

  const toView = (model, row) => ({
    modelId: model.id,
    provider: model.provider,
    label: model.label,
    configured: Boolean(row),
    active: Boolean(row && row.isActive),
    keyMasked: row ? `••••${row.keyLast4}` : null,
    hasSecretKey: Boolean(row && row.secretKeyEnc),
  });

  const list = async () => {
    const rows = await repo.list();
    return catalog.map((model) => toView(model, rows.find((r) => r.modelId === model.id) || null));
  };

  const save = async (modelId, input = {}, actorId = null) => {
    const model = catalog.find((m) => m.id === modelId);
    if (!model) throw httpError(404, "Unknown model");

    const apiKey = String(input.apiKey ?? "").trim();
    const secretKey = String(input.secretKey ?? "").trim();
    const existing = await repo.find(modelId);
    if (!apiKey && !existing) throw httpError(400, "API key is required");
    if (apiKey && (apiKey.length < MIN_KEY_LENGTH || apiKey.length > MAX_KEY_LENGTH)) {
      throw httpError(400, `API key must be ${MIN_KEY_LENGTH} to ${MAX_KEY_LENGTH} characters`);
    }
    if (secretKey.length > MAX_KEY_LENGTH) throw httpError(400, `Secret key must be at most ${MAX_KEY_LENGTH} characters`);

    let secretKeyEnc = existing ? existing.secretKeyEnc : null;
    if (input.clearSecretKey === true) secretKeyEnc = null;
    if (secretKey) secretKeyEnc = secrets.encrypt(secretKey);

    const row = {
      modelId,
      provider: model.provider,
      apiKeyEnc: apiKey ? secrets.encrypt(apiKey) : existing.apiKeyEnc,
      keyLast4: apiKey ? apiKey.slice(-4) : existing.keyLast4,
      secretKeyEnc,
      updatedBy: actorId,
    };
    await repo.activate(row);
    invalidate();
    logger.log(JSON.stringify({ scope: "chat_credentials", action: "save", modelId, actorId }));
    return toView(model, await repo.find(modelId));
  };

  const remove = async (modelId, actorId = null) => {
    const model = catalog.find((m) => m.id === modelId);
    if (!model) throw httpError(404, "Unknown model");
    await repo.remove(modelId);
    invalidate();
    logger.log(JSON.stringify({ scope: "chat_credentials", action: "remove", modelId, actorId }));
    return toView(model, null);
  };

  // The active model's decrypted credentials, or null when no model has been activated from the admin.
  // Decryption errors are thrown, not hidden, so the chat stays off rather than silently using another key.
  const resolveActive = async () => {
    if (cache && now() - cache.at < cacheMs) return cache.value;
    const row = await repo.findActive();
    const value = row
      ? {
          provider: row.provider,
          model: row.modelId,
          apiKey: secrets.decrypt(row.apiKeyEnc),
          secretKey: row.secretKeyEnc ? secrets.decrypt(row.secretKeyEnc) : null,
        }
      : null;
    cache = { value, at: now() };
    return value;
  };

  return { list, save, remove, resolveActive, invalidate, findCatalogModel };
};

module.exports = { createCredentialService, createCredentialRepo, httpError };
