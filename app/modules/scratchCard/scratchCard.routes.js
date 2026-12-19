const router = require("express").Router();
const { ENUM_USER_ROLE } = require("../../enums/user");
const auth = require("../../middlewares/auth");
const { requireDashboard } = require("../../middlewares/requireMenuPermission");
const { uploadSingle } = require("../../middlewares/upload");
const ApiError = require("../../../error/ApiError");
const Controller = require("./scratchCard.controller");
const { isCustomer } = require("./scratchCard.service");

router.get(   "/check",  Controller.checkPhone);
router.get(   "/track",  Controller.trackByPhone);
router.post(  "/submit", uploadSingle, Controller.submit);
// Every staff role other than admin/superAdmin is an agent and gets its own
// assigned claims only; the service enforces that. Customers are kept out.
const ADMINS = [ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN];
const staffOnly = (req, res, next) =>
  isCustomer(req.user) ? next(new ApiError(403, "Forbidden")) : next();
// Either scratch card page (first or repeat claims) works the same API.
const scratchCardPages = requireDashboard("scratch_card", "scratch_card_repeat");
const ADMINS_AND_AGENTS = [auth(), staffOnly, scratchCardPages];
// Leaders see and work every claim like an admin, but cannot assign or delete.
const ADMINS_AND_LEADERS = [...ADMINS, ENUM_USER_ROLE.LEADER];
const LEADER_ROUTE = [auth(...ADMINS_AND_LEADERS), scratchCardPages];

router.get(   "/agents", ...LEADER_ROUTE, Controller.getAgents);
router.post(  "/assign", auth(...ADMINS), Controller.assignToAgent);
router.post(  "/courier/sync",      ...LEADER_ROUTE, Controller.syncCourierStatus);
router.post(  "/courier/unlink",    ...LEADER_ROUTE, Controller.unlinkCourier);
router.post(  "/sticker-printed",  ...LEADER_ROUTE, Controller.markStickersPrinted);
router.post(  "/courier/:provider", ...LEADER_ROUTE, Controller.sendToCourier);
router.post(  "/create", ...ADMINS_AND_AGENTS, uploadSingle, Controller.createByStaff);
router.get(   "/",       ...ADMINS_AND_AGENTS, Controller.getAllFromDB);
router.get(   "/status-counts", ...ADMINS_AND_AGENTS, Controller.getStatusCounts);
router.put(   "/:id",    ...ADMINS_AND_AGENTS, Controller.updateOneFromDB);
router.delete("/:id",    auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN), Controller.deleteIdFromDB);

module.exports = router;
