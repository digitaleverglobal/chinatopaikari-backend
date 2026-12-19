const { ENUM_USER_ROLE } = require("../../enums/user");
const auth = require("../../middlewares/auth");
const { requireDashboard } = require("../../middlewares/requireMenuPermission");
const AttributeController = require("./attribute.controller");
const router = require("express").Router();

router.post("/create", auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN, ENUM_USER_ROLE.ACCOUNTANT), requireDashboard("products.attribute"), AttributeController.insertIntoDB);
router.get("/", auth(), requireDashboard("staff"), AttributeController.getAllFromDB);
router.get("/all", auth(), requireDashboard("staff"), AttributeController.getAllFromDBWithoutQuery);
router.get("/:id", auth(), requireDashboard("staff"), AttributeController.getDataById);
router.put("/:id", auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN, ENUM_USER_ROLE.ACCOUNTANT), requireDashboard("products.attribute"), AttributeController.updateOneFromDB);
router.delete("/:id", auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN, ENUM_USER_ROLE.ACCOUNTANT), requireDashboard("products.attribute"), AttributeController.deleteIdFromDB);

const AttributeRoutes = router;
module.exports = AttributeRoutes;
