const multer = require("multer");
const path = require("path");
const { randomUUID } = require("crypto");
const ApiError = require("../../error/ApiError");
const { UPLOAD_DIR, publicUrlForFile } = require("../../helpers/storage");

// Uploads are written to local disk (UPLOAD_DIR, default ./images) and served
// by express.static at /images. Files are stored as "<uuid>.<ext>", and
// req.file.path becomes "/images/<uuid>.<ext>".

// Allowed MIME types — zip removed (security risk)
const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/gif",
  "image/webp",
  "application/pdf",
]);

const ALLOWED_EXTENSIONS = new Set([
  ".jpeg",
  ".jpg",
  ".png",
  ".gif",
  ".webp",
  ".pdf",
]);

// UUID filename — prevents path traversal and originalname injection
const generateFileName = (file) =>
  `${randomUUID()}${path.extname(file.originalname).toLowerCase()}`;

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => cb(null, generateFileName(file)),
});

const fileFilter = (req, file, cb) => {
  const ext = path.extname(file.originalname).toLowerCase();
  const mimeOk = ALLOWED_MIME_TYPES.has(file.mimetype);
  const extOk = ALLOWED_EXTENSIONS.has(ext);

  if (mimeOk && extOk) {
    cb(null, true);
  } else {
    cb(
      new Error("Invalid file format. Allowed: jpeg, jpg, png, gif, webp, pdf"),
    );
  }
};

// Profile photos: images only (no PDF), checked before anything is written to disk.
const imageOnlyFilter = (req, file, cb) => {
  const ext = path.extname(file.originalname).toLowerCase();
  if (
    file.mimetype.startsWith("image/") &&
    ALLOWED_MIME_TYPES.has(file.mimetype) &&
    ext !== ".pdf" &&
    ALLOWED_EXTENSIONS.has(ext)
  ) {
    cb(null, true);
  } else {
    cb(
      new ApiError(
        400,
        "Invalid image format. Allowed: jpeg, jpg, png, gif, webp",
      ),
    );
  }
};

const collectFiles = (req) => {
  if (req.file) return [req.file];
  if (Array.isArray(req.files)) return req.files;
  if (req.files && typeof req.files === "object")
    return Object.values(req.files).flat();
  return [];
};

// Maps multer errors to readable API errors, and sets each file's path to its
// public URL (/images/<uuid>.<ext>), the same format helpers/storage.js uses.
const withUploadErrors = (multerMiddleware) => (req, res, next) => {
  multerMiddleware(req, res, (err) => {
    if (err) {
      return next(
        err.code === "LIMIT_FILE_SIZE"
          ? new ApiError(400, "File is too large")
          : err,
      );
    }
    collectFiles(req).forEach((file) => {
      file.path = publicUrlForFile(file.filename);
    });
    next();
  });
};

const createUpload = () =>
  multer({
    storage,
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter,
  });

const uploadFile = withUploadErrors(createUpload().single("file"));

const uploadPdf = withUploadErrors(createUpload().single("file"));

const uploadSingle = withUploadErrors(createUpload().single("image"));

const uploadUserDocuments = withUploadErrors(
  createUpload().fields([
    { name: "image", maxCount: 1 },
    { name: "idCard", maxCount: 1 },
    { name: "cv", maxCount: 1 },
    { name: "guardianPhoto", maxCount: 1 },
    { name: "guardianIdCard", maxCount: 1 },
  ]),
);

const uploadMultiple = withUploadErrors(createUpload().array("gallery_images", 10));

const uploadAvatar = withUploadErrors(
  multer({
    storage,
    limits: { fileSize: 2 * 1024 * 1024 },
    fileFilter: imageOnlyFilter,
  }).single("image"),
);

// Admin image uploads (category, brand, landing page, site settings, ...):
// one image under the "file" field, up to 5 MB, images only.
const uploadImage = withUploadErrors(
  multer({
    storage,
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: imageOnlyFilter,
  }).single("file"),
);

module.exports = {
  uploadFile,
  uploadPdf,
  uploadSingle,
  uploadUserDocuments,
  uploadMultiple,
  uploadAvatar,
  uploadImage,
};
