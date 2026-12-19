const router = require("express").Router();
const auth = require("../../middlewares/auth");
const { requireDashboard } = require("../../middlewares/requireMenuPermission");
const Controller = require("./notification.controller");

router.get("/", auth(), requireDashboard("staff"), Controller.getMine);
router.get("/unread-count", auth(), requireDashboard("staff"), Controller.getUnreadCount);
router.patch("/read-all", auth(), requireDashboard("staff"), Controller.markAllAsRead);
router.patch("/:id/read", auth(), requireDashboard("staff"), Controller.markAsRead);
router.post("/:id/read", auth(), requireDashboard("staff"), Controller.markAsRead);
router.delete("/:id", auth(), requireDashboard("staff"), Controller.removeMine);

module.exports = router;
