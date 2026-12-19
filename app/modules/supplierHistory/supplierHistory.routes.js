const { ENUM_USER_ROLE } = require("../../enums/user");
const auth = require("../../middlewares/auth");
const { requireDashboard } = require("../../middlewares/requireMenuPermission");
const SupplierHistoryController = require("./supplierHistory.controller");
const router = require("express").Router();

router.post(
  "/create",
  auth(
    ENUM_USER_ROLE.SUPER_ADMIN,
    ENUM_USER_ROLE.ADMIN,
    ENUM_USER_ROLE.INVENTOR,
  ), requireDashboard("supplier.payment_add", "supplier.payment_list"),
  SupplierHistoryController.insertIntoDB,
);
router.get("/", auth(), requireDashboard("supplier", "purchase"), SupplierHistoryController.getAllFromDB);
router.get("/all", auth(), requireDashboard("supplier", "purchase"), SupplierHistoryController.getAllFromDBWithoutQuery);
router.get("/:id", auth(), requireDashboard("supplier", "purchase"), SupplierHistoryController.getDataById);
router.delete(
  "/:id",
  auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN), requireDashboard("supplier.payment_add", "supplier.payment_list"),
  SupplierHistoryController.deleteIdFromDB,
);
router.put(
  "/:id",
  auth(
    ENUM_USER_ROLE.SUPER_ADMIN,
    ENUM_USER_ROLE.ADMIN,
    ENUM_USER_ROLE.INVENTOR,
  ), requireDashboard("supplier.payment_add", "supplier.payment_list"),
  SupplierHistoryController.updateOneFromDB,
);

const SupplierHistoryRoutes = router;
module.exports = SupplierHistoryRoutes;
