const { ENUM_USER_ROLE } = require("../../enums/user");
const auth = require("../../middlewares/auth");
const { requireDashboard } = require("../../middlewares/requireMenuPermission");
const ChildcategoryController = require("./childcategory.controller");
const router = require("express").Router();

router.post("/create", auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN, ENUM_USER_ROLE.ACCOUNTANT), requireDashboard("products.childcategories"), ChildcategoryController.insertIntoDB);
router.get("/", auth(), requireDashboard("staff"), ChildcategoryController.getAllFromDB);
router.get("/all", auth(), requireDashboard("staff"), ChildcategoryController.getAllFromDBWithoutQuery);
router.get("/:id", auth(), requireDashboard("staff"), ChildcategoryController.getDataById);
router.put("/:id", auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN, ENUM_USER_ROLE.ACCOUNTANT), requireDashboard("products.childcategories"), ChildcategoryController.updateOneFromDB);
router.delete("/:id", auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN, ENUM_USER_ROLE.ACCOUNTANT), requireDashboard("products.childcategories"), ChildcategoryController.deleteIdFromDB);

const ChildcategoryRoutes = router;
module.exports = ChildcategoryRoutes;
