const router = require("express").Router();
const auth = require("../../middlewares/auth");
const { requireDashboard } = require("../../middlewares/requireMenuPermission");
const C = require("./expense.controller");
router.use(auth());
const categories = requireDashboard("expense.expense_categories");
const expenses = requireDashboard("expense.expense");
// Adding an expense needs the category list, so either page can read it.
router.get("/categories", requireDashboard("expense"), C.listCategories);
router.post("/categories", categories, C.createCategory);
router.put("/categories/:id", categories, C.updateCategory);
router.delete("/categories/:id", categories, C.deleteCategory);
router.get("/", requireDashboard("expense", "reports.expense_reports"), C.listExpenses);
router.post("/", expenses, C.createExpense);
router.put("/:id", expenses, C.updateExpense);
router.delete("/:id", expenses, C.deleteExpense);
module.exports = router;
