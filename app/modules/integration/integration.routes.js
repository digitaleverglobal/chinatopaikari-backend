const router = require("express").Router();
const auth = require("../../middlewares/auth");
const { requireDashboard } = require("../../middlewares/requireMenuPermission");
const C = require("./integration.controller");

router.post("/woocommerce/orders", C.receiveWooCommerceOrder);
router.post("/woocommerce/products", C.receiveWooCommerceProduct);
router.post("/:type/test", auth(), requireDashboard("api_integration"), C.test);

module.exports = router;
