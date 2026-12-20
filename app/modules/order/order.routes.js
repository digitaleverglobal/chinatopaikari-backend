const express = require("express");
const { ENUM_USER_ROLE } = require("../../enums/user");
const auth = require("../../middlewares/auth");
const { requireDashboard } = require("../../middlewares/requireMenuPermission");
const OrderController = require("./order.controller");

const router = express.Router();

// Public — customers place orders from the website without login
router.post("/", OrderController.createOrder);
router.post("/create", OrderController.createOrder);
router.post("/incomplete", OrderController.saveIncompleteOrder);
router.get("/track", OrderController.trackOrdersByPhone);
router.post("/:id/reconfirm/send-otp", OrderController.sendReconfirmOtp);
router.post("/:id/reconfirm/verify", OrderController.verifyReconfirmOtp);

// Admin panel — require authentication
router.post("/admin", auth(), requireDashboard("orders"), OrderController.createStaffOrder);
router.get("/status-counts", auth(), requireDashboard("staff"), OrderController.getOrderStatusCounts);
router.get("/courier/steadfast/balance", auth(), requireDashboard("orders"), OrderController.getSteadfastBalance);
router.get("/courier/steadfast/returns", auth(), requireDashboard("orders"), OrderController.getSteadfastReturnRequests);
router.get("/courier/steadfast/payments", auth(), requireDashboard("orders"), OrderController.getSteadfastPayments);
router.get("/courier/steadfast/payments/:paymentId", auth(), requireDashboard("orders"), OrderController.getSteadfastPayments);
router.get("/courier/steadfast/police-stations", auth(), requireDashboard("orders"), OrderController.getSteadfastPoliceStations);
router.get(
  "/assignees",
  auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN),
  OrderController.getAssignableEmployees,
);
router.post(
  "/assign",
  auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN),
  OrderController.bulkAssignOrdersToEmployee,
);
router.post(
  "/courier/steadfast/bulk",
  auth(
    ENUM_USER_ROLE.SUPER_ADMIN,
    ENUM_USER_ROLE.ADMIN,
    ENUM_USER_ROLE.CS,
    ENUM_USER_ROLE.LOGISTICS,
  ), requireDashboard("orders"),
  OrderController.bulkSendOrdersToSteadfast,
);
router.post(
  "/courier/pathao/bulk",
  auth(
    ENUM_USER_ROLE.SUPER_ADMIN,
    ENUM_USER_ROLE.ADMIN,
    ENUM_USER_ROLE.CS,
    ENUM_USER_ROLE.LOGISTICS,
  ), requireDashboard("orders"),
  OrderController.bulkSendOrdersToPathao,
);
router.get("/", auth(), requireDashboard("orders", "customers", "products.reviews"), OrderController.getOrders);
router.get("/:id/fraud-check", auth(), requireDashboard("orders"), OrderController.getOrderFraudCheck);
router.post(
  "/:id/courier/steadfast",
  auth(
    ENUM_USER_ROLE.SUPER_ADMIN,
    ENUM_USER_ROLE.ADMIN,
    ENUM_USER_ROLE.CS,
    ENUM_USER_ROLE.LOGISTICS,
  ), requireDashboard("orders"),
  OrderController.sendOrderToSteadfast,
);
router.post(
  "/:id/courier/pathao",
  auth(
    ENUM_USER_ROLE.SUPER_ADMIN,
    ENUM_USER_ROLE.ADMIN,
    ENUM_USER_ROLE.CS,
    ENUM_USER_ROLE.LOGISTICS,
  ), requireDashboard("orders"),
  OrderController.sendOrderToPathao,
);
router.get("/:id/courier/steadfast/status", auth(), requireDashboard("orders"), OrderController.syncSteadfastStatus);
router.get("/:id/courier/pathao/status", auth(), requireDashboard("orders"), OrderController.syncPathaoStatus);
router.post(
  "/:id/courier/steadfast/return",
  auth(
    ENUM_USER_ROLE.SUPER_ADMIN,
    ENUM_USER_ROLE.ADMIN,
    ENUM_USER_ROLE.CS,
    ENUM_USER_ROLE.LOGISTICS,
  ), requireDashboard("orders"),
  OrderController.createSteadfastReturnRequest,
);
router.get("/:id", auth(), requireDashboard("orders", "customers", "products.reviews"), OrderController.getOrderById);
router.put(
  "/status/bulk",
  auth(
    ENUM_USER_ROLE.SUPER_ADMIN,
    ENUM_USER_ROLE.ADMIN,
    ENUM_USER_ROLE.CS,
    ENUM_USER_ROLE.LOGISTICS,
  ), requireDashboard("orders", "customers"),
  OrderController.bulkUpdateOrderStatus,
);
router.put(
  "/:id/status",
  auth(
    ENUM_USER_ROLE.SUPER_ADMIN,
    ENUM_USER_ROLE.ADMIN,
    ENUM_USER_ROLE.CS,
    ENUM_USER_ROLE.LOGISTICS,
  ), requireDashboard("orders", "customers"),
  OrderController.updateOrderStatus,
);
router.put(
  "/:id",
  auth(
    ENUM_USER_ROLE.SUPER_ADMIN,
    ENUM_USER_ROLE.ADMIN,
    ENUM_USER_ROLE.CS,
    ENUM_USER_ROLE.LOGISTICS,
  ), requireDashboard("orders", "customers"),
  OrderController.updateOrder,
);
router.delete(
  "/:id",
  auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN), requireDashboard("orders", "customers"),
  OrderController.deleteOrder,
);

const OrderRoutes = router;
module.exports = OrderRoutes;
