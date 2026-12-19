const test = require('node:test');
const assert = require('node:assert/strict');
const { canAccess, isPrivilegedRole } = require('../helpers/dashboardAccess');

const set = (...keys) => new Set(keys);

test('a section key grants every page of that section', () => {
  const perms = set('products');
  assert.equal(canAccess(perms, 'products', 'Agent'), true);
  assert.equal(canAccess(perms, 'products.categories', 'Agent'), true);
  assert.equal(canAccess(perms, 'reports.loss_profit', 'Agent'), false);
});

test('page keys limit a section to those pages, with or without the section key', () => {
  for (const perms of [set('reports.loss_profit'), set('reports', 'reports.loss_profit')]) {
    assert.equal(canAccess(perms, 'reports', 'Agent'), true);
    assert.equal(canAccess(perms, 'reports.loss_profit', 'Agent'), true);
    assert.equal(canAccess(perms, 'reports.stock_report', 'Agent'), false);
  }
});

test('"staff" is every role but the storefront customer', () => {
  assert.equal(canAccess(set(), 'staff', 'Agent'), true);
  assert.equal(canAccess(set(), 'staff', 'user'), false);
  assert.equal(canAccess(set(), 'staff', ' User '), false);
});

test('super admin and admin are privileged, other roles are not', () => {
  for (const role of ['superAdmin', 'super_admin', 'Super Admin', 'admin']) assert.equal(isPrivilegedRole(role), true);
  for (const role of ['leader', 'Agentpro', 'user', '']) assert.equal(isPrivilegedRole(role), false);
});

test('requireDashboard: privileged roles pass, customers and missing pages get 403, legacy keys count', async () => {
  const servicePath = require.resolve('../app/modules/rolePermission/rolePermission.service');
  require.cache[servicePath] = { id: servicePath, filename: servicePath, loaded: true, exports: {
    getEffectiveMenuPermissions: async () => [],
    hasMenuPermission: () => false,
    toManageableMenuPermissions: (perms) => (perms.includes('sale') ? ['orders'] : []),
  } };
  const { requireDashboard } = require('../app/middlewares/requireMenuPermission');
  const run = async (user, menuPermissions, ...rules) => {
    let result;
    await requireDashboard(...rules)({ user, menuPermissions }, {}, (error) => { result = error ? error.statusCode : 'next'; });
    return result;
  };
  assert.equal(await run({ role: 'superAdmin' }, [], 'reports.loss_profit'), 'next');
  assert.equal(await run({ role: 'user' }, [], 'staff'), 403);
  assert.equal(await run({ role: 'Agent' }, ['orders', 'products'], 'dashboard'), 403);
  assert.equal(await run({ role: 'Agent' }, ['orders', 'products'], 'dashboard', 'orders'), 'next');
  assert.equal(await run({ role: 'leader' }, ['sale'], 'orders'), 'next');
  assert.equal(await run({ role: 'Agent' }, ['reports.loss_profit'], (req) => `reports.${'stock_report'}`), 403);
  delete require.cache[servicePath];
});
