const router = require("express").Router();
const auth = require("../../middlewares/auth");
const { requireDashboard } = require("../../middlewares/requireMenuPermission");
const C = require("./report.controller");
router.get("/options", auth(), requireDashboard("reports"), C.getOptions);
router.get("/:type", auth(), requireDashboard((req) => `reports.${req.params.type}`), C.getReport);
module.exports = router;
