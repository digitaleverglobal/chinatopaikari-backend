const express = require("express");
const { rateLimit, ipKeyGenerator } = require("express-rate-limit");
const { getClientIp } = require("../../utils/clientIp");
const wiring = require("./chat.wiring");
const auth = require("../../middlewares/auth");
const { ENUM_USER_ROLE } = require("../../enums/user");

const router = express.Router();

// Messages are expensive (Claude calls), so they get a tighter limit than the general API:
// 15 per minute per customer, or per IP for guests.
const messageLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 15,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => (req.chatUser ? `user:${req.chatUser.Id}` : `ip:${ipKeyGenerator(getClientIp(req) || req.ip)}`),
  message: { status: "error", message: "Too many messages. Please wait a minute and try again." },
});

// Admin only: which provider/model is active and whether a key is set (masked).
router.get("/admin/status", auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN), wiring.adminStatus);
// Admin: per-model credentials. Reads show masked keys only. Writes are super admin only.
router.get("/admin/models", auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN), wiring.adminModels);
router.put("/admin/models/:modelId", auth(ENUM_USER_ROLE.SUPER_ADMIN), wiring.adminSaveModel);
router.delete("/admin/models/:modelId", auth(ENUM_USER_ROLE.SUPER_ADMIN), wiring.adminDeleteModel);

router.post("/", wiring.optionalAuth, messageLimiter, wiring.controller.postMessage);
router.get("/conversations/:id", wiring.optionalAuth, wiring.controller.getConversation);

module.exports = router;
