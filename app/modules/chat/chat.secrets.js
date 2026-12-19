// Encrypts AI provider keys before they are stored. Unlike helpers/secretBox.js, this one fails
// closed: without CHAT_CREDENTIAL_KEY nothing can be saved or read, so a key is never stored in
// plain text by accident.
const crypto = require("crypto");

const PREFIX = "v1:";

class CredentialKeyMissingError extends Error {
  constructor() {
    super("CHAT_CREDENTIAL_KEY is not set on the server");
    this.code = "CREDENTIAL_KEY_MISSING";
  }
}

// 32 bytes, as 64 hex characters or base64.
const getKey = (env = process.env) => {
  const raw = String(env.CHAT_CREDENTIAL_KEY || "").trim();
  if (!raw) throw new CredentialKeyMissingError();
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("CHAT_CREDENTIAL_KEY must be 32 bytes (64 hex chars or base64)");
  return key;
};

const encrypt = (plain, env) => {
  const key = getKey(env);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  return PREFIX + [iv, cipher.getAuthTag(), data].map((part) => part.toString("base64")).join(".");
};

const decrypt = (stored, env) => {
  if (typeof stored !== "string" || !stored.startsWith(PREFIX)) throw new Error("Stored credential has an unknown format");
  const key = getKey(env);
  const [iv, tag, data] = stored.slice(PREFIX.length).split(".").map((part) => Buffer.from(part, "base64"));
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
};

module.exports = { encrypt, decrypt, CredentialKeyMissingError };
