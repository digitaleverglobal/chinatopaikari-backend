const { ENUM_USER_ROLE } = require("../../enums/user");
const auth = require("../../middlewares/auth");
const { requireDashboard } = require("../../middlewares/requireMenuPermission");
const {
  applyApprovalWorkflow,
  approvePendingWorkflow,
} = require("../../middlewares/approvalRouteWorkflow");
const PurchaseRequisitionController = require("./purchaseRequisition.controller");
const { uploadFile } = require("../../middlewares/upload");
const router = require("express").Router();

router.post(
  "/create",
  uploadFile,
  auth(), requireDashboard("purchase.purchase_list", "purchase.purchase_add"),
  applyApprovalWorkflow({
    modelKey: "purchaseRequisition",
    entityLabel: "Purchase Requisition",
  }),
  PurchaseRequisitionController.insertIntoDB,
);
router.get("/", auth(), requireDashboard("purchase"), PurchaseRequisitionController.getAllFromDB);
router.get("/all", auth(), requireDashboard("purchase"), PurchaseRequisitionController.getAllFromDBWithoutQuery);
router.get("/:id", auth(), requireDashboard("purchase"), PurchaseRequisitionController.getDataById);
router.delete(
  "/:id",
  auth(), requireDashboard("purchase.purchase_list", "purchase.purchase_add"),
  applyApprovalWorkflow({
    modelKey: "purchaseRequisition",
    entityLabel: "Purchase Requisition",
  }),
  PurchaseRequisitionController.deleteIdFromDB,
);
router.put(
  "/:id",
  uploadFile,
  auth(), requireDashboard("purchase.purchase_list", "purchase.purchase_add"),
  applyApprovalWorkflow({
    modelKey: "purchaseRequisition",
    entityLabel: "Purchase Requisition",
    updatePrivilegedRoles: [
      ENUM_USER_ROLE.SUPER_ADMIN,
      ENUM_USER_ROLE.ADMIN,
      ENUM_USER_ROLE.ACCOUNTANT,
      ENUM_USER_ROLE.INVENTOR,
    ],
  }),
  PurchaseRequisitionController.updateOneFromDB,
);
router.post(
  "/:id/approve",
  uploadFile,
  auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN),
  approvePendingWorkflow({
    modelKey: "purchaseRequisition",
    entityLabel: "Purchase Requisition",
  }),
);

const PurchaseRequisitionRoutes = router;
module.exports = PurchaseRequisitionRoutes;
