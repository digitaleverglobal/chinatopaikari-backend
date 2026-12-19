const { ENUM_USER_ROLE } = require("../../enums/user");
const auth = require("../../middlewares/auth");
const { requireDashboard } = require("../../middlewares/requireMenuPermission");
const ReviewController = require("./review.controller");
const router = require("express").Router();

router.post("/create", auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN, ENUM_USER_ROLE.ACCOUNTANT), requireDashboard("products.reviews"), ReviewController.insertIntoDB);
router.get("/public", ReviewController.getPublicApprovedReviews);
router.get("/", auth(), requireDashboard("staff"), ReviewController.getAllFromDB);
router.get("/all", auth(), requireDashboard("staff"), ReviewController.getAllFromDBWithoutQuery);
router.get("/:id", auth(), requireDashboard("staff"), ReviewController.getDataById);
router.put("/:id", auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN, ENUM_USER_ROLE.ACCOUNTANT), requireDashboard("products.reviews"), ReviewController.updateOneFromDB);
router.delete("/:id", auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN, ENUM_USER_ROLE.ACCOUNTANT), requireDashboard("products.reviews"), ReviewController.deleteIdFromDB);

const ReviewRoutes = router;
module.exports = ReviewRoutes;
