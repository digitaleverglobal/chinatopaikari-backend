const fs = require("fs");
const path = require("path");

// Local disk file storage. Files live in UPLOAD_DIR (default ./images) and are
// served by express.static at /images. Names are random UUIDs and never
// overwritten. DigitalOcean Spaces is no longer used.

const UPLOAD_DIR = process.env.UPLOAD_DIR || "images";
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// Public URL path of a stored file, e.g. "/images/<uuid>.png".
const publicUrlForFile = (name) => `/images/${name}`;

const DATA_URI = /^data:([^;,]+);base64,(.*)$/s;

/**
 * Save a Buffer or a base64 data URI to UPLOAD_DIR under `name`
 * (e.g. "<uuid>.jpg"). Resolves to { url, path }.
 */
const uploadFile = async (source, name) => {
  let body;
  if (Buffer.isBuffer(source)) {
    body = source;
  } else {
    const match = typeof source === "string" && source.match(DATA_URI);
    if (!match) throw new Error("uploadFile expects a Buffer or a base64 data URI");
    body = Buffer.from(match[2], "base64");
  }

  const filePath = path.join(UPLOAD_DIR, path.basename(name));
  await fs.promises.writeFile(filePath, body);
  return { url: publicUrlForFile(path.basename(name)), path: filePath };
};

module.exports = {
  UPLOAD_DIR,
  uploadFile,
  publicUrlForFile,
};
