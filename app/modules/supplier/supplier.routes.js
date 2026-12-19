const { ENUM_USER_ROLE } = require("../../enums/user");
const auth = require("../../middlewares/auth");
const { requireDashboard } = require("../../middlewares/requireMenuPermission");
const {
  applyApprovalWorkflow,
  approvePendingWorkflow,
} = require("../../middlewares/approvalRouteWorkflow");
const SupplierController = require("./supplier.controller");
const router = require("express").Router();

router.post(
  "/create",
  auth(), requireDashboard("supplier.supplier_list", "supplier.supplier_add"),
  applyApprovalWorkflow({ modelKey: "supplier", entityLabel: "Supplier" }),
  SupplierController.insertIntoDB,
);
router.get("/", auth(), requireDashboard("supplier", "purchase", "products.product_manage"), SupplierController.getAllFromDB);
router.get("/all", auth(), requireDashboard("supplier", "purchase", "products.product_manage"), SupplierController.getAllFromDBWithoutQuery);
router.get("/:id", auth(), requireDashboard("supplier", "purchase", "products.product_manage"), SupplierController.getDataById);
router.delete(
  "/:id",
  auth(), requireDashboard("supplier.supplier_list", "supplier.supplier_add"),
  applyApprovalWorkflow({ modelKey: "supplier", entityLabel: "Supplier" }),
  SupplierController.deleteIdFromDB,
);
router.put(
  "/:id",
  auth(), requireDashboard("supplier.supplier_list", "supplier.supplier_add"),
  applyApprovalWorkflow({ modelKey: "supplier", entityLabel: "Supplier" }),
  SupplierController.updateOneFromDB,
);
router.post(
  "/:id/approve",
  auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN),
  approvePendingWorkflow({ modelKey: "supplier", entityLabel: "Supplier" }),
);
const SupplierRoutes = router;
module.exports = SupplierRoutes;
