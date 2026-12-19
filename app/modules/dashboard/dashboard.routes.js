const router = require("express").Router();
const auth = require("../../middlewares/auth");
const { requireDashboard } = require("../../middlewares/requireMenuPermission");
const { getStats } = require("./dashboard.controller");

router.get("/stats", auth(), requireDashboard("dashboard"), getStats);

module.exports = router;
