const router = require("express").Router();
const { ENUM_USER_ROLE } = require("../../enums/user");
const auth = require("../../middlewares/auth");
const { uploadImage } = require("../../middlewares/upload");
const ApiError = require("../../../error/ApiError");
const sendResponse = require("../../../shared/sendResponse");

// POST /api/v1/upload/image  (multipart/form-data, field "file")
// Stores the image on disk via multer and returns its public URL, which the
// admin panel then saves in the relevant record (category, brand, ...).
router.post(
  "/image",
  auth(
    ENUM_USER_ROLE.SUPER_ADMIN,
    ENUM_USER_ROLE.ADMIN,
    ENUM_USER_ROLE.ACCOUNTANT,
  ),
  uploadImage,
  (req, res, next) => {
    if (!req.file) return next(new ApiError(400, "No image file uploaded"));
    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Image uploaded!!",
      data: { url: req.file.path },
    });
  },
);

module.exports = router;
