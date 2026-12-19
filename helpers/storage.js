const fs = require("fs");
const path = require("path");

// Local disk file storage. Files live in UPLOAD_DIR (default ./images) and are
// served by express.static at /images. Names are random UUIDs and never
// overwritten. DigitalOcean Spaces is no longer used.

const UPLOAD_DIR = process.env.UPLOAD_DIR || "images";
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// Public URL of a stored file, e.g. "https://api.example.com/images/<uuid>.png".
// PUBLIC_API_URL must be the backend's own origin: a relative "/images/..." path
// resolves against whichever site the browser is on (e.g. the admin panel),
// which does not serve these files.
const PUBLIC_API_URL = (process.env.PUBLIC_API_URL || "").replace(/\/$/, "");
const publicUrlForFile = (name) => `${PUBLIC_API_URL}/images/${path.basename(name)}`;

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
