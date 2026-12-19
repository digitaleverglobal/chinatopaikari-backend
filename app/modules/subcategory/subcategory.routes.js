const { ENUM_USER_ROLE } = require("../../enums/user");
const auth = require("../../middlewares/auth");
const { requireDashboard } = require("../../middlewares/requireMenuPermission");
const { inlineImagesToFiles } = require("../../../helpers/inlineImages");
const SubcategoryController = require("./subcategory.controller");
const router = require("express").Router();

router.post("/create", auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN, ENUM_USER_ROLE.ACCOUNTANT), requireDashboard("products.subcategories"), inlineImagesToFiles, SubcategoryController.insertIntoDB);
router.get("/", auth(), requireDashboard("staff"), SubcategoryController.getAllFromDB);
router.get("/all", auth(), requireDashboard("staff"), SubcategoryController.getAllFromDBWithoutQuery);
router.get("/:id", auth(), requireDashboard("staff"), SubcategoryController.getDataById);
router.put("/:id", auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN, ENUM_USER_ROLE.ACCOUNTANT), requireDashboard("products.subcategories"), inlineImagesToFiles, SubcategoryController.updateOneFromDB);
router.delete("/:id", auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN, ENUM_USER_ROLE.ACCOUNTANT), requireDashboard("products.subcategories"), SubcategoryController.deleteIdFromDB);

const SubcategoryRoutes = router;
module.exports = SubcategoryRoutes;
