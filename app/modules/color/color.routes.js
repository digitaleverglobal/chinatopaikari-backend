const { ENUM_USER_ROLE } = require("../../enums/user");
const auth = require("../../middlewares/auth");
const { requireDashboard } = require("../../middlewares/requireMenuPermission");
const ColorController = require("./color.controller");
const router = require("express").Router();

router.post("/create", auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN, ENUM_USER_ROLE.ACCOUNTANT), requireDashboard("products.attribute"), ColorController.insertIntoDB);
router.get("/", auth(), requireDashboard("staff"), ColorController.getAllFromDB);
router.get("/all", auth(), requireDashboard("staff"), ColorController.getAllFromDBWithoutQuery);
router.get("/:id", auth(), requireDashboard("staff"), ColorController.getDataById);
router.put("/:id", auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN, ENUM_USER_ROLE.ACCOUNTANT), requireDashboard("products.attribute"), ColorController.updateOneFromDB);
router.delete("/:id", auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN, ENUM_USER_ROLE.ACCOUNTANT), requireDashboard("products.attribute"), ColorController.deleteIdFromDB);

const ColorRoutes = router;
module.exports = ColorRoutes;
