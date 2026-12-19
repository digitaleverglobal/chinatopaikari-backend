const { ENUM_USER_ROLE } = require("../../enums/user");
const auth = require("../../middlewares/auth");
const { requireDashboard } = require("../../middlewares/requireMenuPermission");
const { inlineImagesToFiles } = require("../../../helpers/inlineImages");
const CategoryController = require("./category.controller");
const router = require("express").Router();

router.post(
  "/create",
  auth(
    ENUM_USER_ROLE.SUPER_ADMIN,
    ENUM_USER_ROLE.ADMIN,
    ENUM_USER_ROLE.ACCOUNTANT,
  ), requireDashboard("products.categories"),
  inlineImagesToFiles,
  CategoryController.insertIntoDB,
);
router.get("/", auth(), requireDashboard("staff"), CategoryController.getAllFromDB);
router.get("/all", auth(), requireDashboard("staff"), CategoryController.getAllFromDBWithoutQuery);
router.get("/:id", auth(), requireDashboard("staff"), CategoryController.getDataById);
router.delete(
  "/:id",
  auth(
    ENUM_USER_ROLE.SUPER_ADMIN,
    ENUM_USER_ROLE.ADMIN,
    ENUM_USER_ROLE.ACCOUNTANT,
  ), requireDashboard("products.categories"),
  CategoryController.deleteIdFromDB,
);
router.put(
  "/:id",
  auth(
    ENUM_USER_ROLE.SUPER_ADMIN,
    ENUM_USER_ROLE.ADMIN,
    ENUM_USER_ROLE.ACCOUNTANT,
  ), requireDashboard("products.categories"),
  inlineImagesToFiles,
  CategoryController.updateOneFromDB,
);
const CategoryRoutes = router;
module.exports = CategoryRoutes;
