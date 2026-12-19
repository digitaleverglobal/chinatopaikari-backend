const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');

function setup(rawStatus) {
  let saved;
  const card = { Id: 7, courier: 'Steadfast', consignmentId: '123', referenceCode: 'SC-1', async update(values) { saved = values; } };
  const db = { scratchCard: { async findOne() { return card; } } };
  const courierClient = {
    async steadfastRequest() { return { delivery_status: rawStatus }; },
    mapSteadfastStatusToOrderStatus: (s) => (s.startsWith('cancelled') ? 'cancelled' : 'in_courier'),
  };
  const file = require.resolve('../app/modules/scratchCard/scratchCard.courier');
  const localRequire = createRequire(file);
  const context = { module: { exports: {} }, require(name) {
    if (name === '../../../models') return db;
    if (name === '../order/order.service') return { courierClient };
    if (name.startsWith('./scratchCard.')) return {};
    return localRequire(name);
  } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context);
  return { sync: () => context.module.exports.syncSteadfastStatusInDB(7), saved: () => saved };
}

test('an approval-pending status keeps being synced; the confirmed one is final', async () => {
  const pending = setup('cancelled_approval_pending');
  await pending.sync();
  assert.equal(pending.saved().status, 'Cancelled Approval Pending');
  assert.equal(pending.saved().courierFinal, false);
  const cancelled = setup('cancelled');
  await cancelled.sync();
  assert.equal(cancelled.saved().courierFinal, true);
});
