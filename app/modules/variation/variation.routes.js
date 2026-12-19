const { ENUM_USER_ROLE } = require("../../enums/user");
const auth = require("../../middlewares/auth");
const { requireDashboard } = require("../../middlewares/requireMenuPermission");
const VariationController = require("./variation.controller");
const router = require("express").Router();

router.post(
  "/create",
  auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN), requireDashboard("products.product_manage", "products.attribute"),
  VariationController.insertIntoDB,
);
router.get("/", auth(), requireDashboard("staff"), VariationController.getAllFromDB);
router.get("/all", auth(), requireDashboard("staff"), VariationController.getAllFromDBWithoutQuery);
router.get("/:id", auth(), requireDashboard("staff"), VariationController.getDataById);
router.delete(
  "/:id",
  auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN), requireDashboard("products.product_manage", "products.attribute"),
  VariationController.deleteIdFromDB,
);
router.put(
  "/:id",
  auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN), requireDashboard("products.product_manage", "products.attribute"),
  VariationController.updateOneFromDB,
);

const VariationRoutes = router;
module.exports = VariationRoutes;
