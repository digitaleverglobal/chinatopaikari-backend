const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const card = (Id, referenceCode, note = null) => ({
  Id, referenceCode, note, status: 'Approved', courier: null, fullName: 'A', phone: '01700000000', address: 'Somewhere far away', prize: 'Rice Cooker',
  saved: null,
  setDataValue(key, value) { this[key] = value; },
  async update(values) { this.saved = values; },
});

// SC-OLD is booked at Steadfast already, SC-GONE was unlinked from it, SC-NEW is not there.
function setup(cards) {
  const bulkBodies = [];
  const db = { scratchCard: { async findAll() { return cards; } } };
  const courierClient = {
    async steadfastRequest(path, options) {
      if (path.startsWith('/status_by_invoice/')) {
        if (path.endsWith('SC-NEW')) throw Object.assign(new Error('Not found'), { statusCode: 401 });
        return { status: 200, delivery_status: 'in_review' };
      }
      bulkBodies.push(JSON.parse(options.body.data));
      return { data: [{ invoice: 'SC-NEW', status: 'success', consignment_id: 999, tracking_code: 'T999', delivery_status: 'in_review' }] };
    },
    steadfastBulkRows: (response) => (invoice) => response.data.find((row) => row.invoice === invoice) || {},
    mapSteadfastStatusToOrderStatus: () => 'in_courier',
    compactObject: (value) => value,
    normalizeCourierPhone: (value) => value,
  };
  const file = require.resolve('../app/modules/scratchCard/scratchCard.courier');
  const localRequire = createRequire(file);
  const context = { module: { exports: {} }, require(name) {
    if (name === '../../../models') return db;
    if (name === '../order/order.service') return { courierClient };
    if (name === './scratchCard.delivery') return { async getDeliveryCharges() { return {}; }, chargeFor: () => 150 };
    if (name === './scratchCard.pricing') return { async withCrossProductPrices(rows) { return rows; }, collectionTotal: () => 150 };
    return localRequire(name);
  } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context);
  return { send: (ids) => context.module.exports.sendToCourier('steadfast', ids), bulkBodies };
}

test('a card already booked at Steadfast is linked to that parcel, not booked again', async () => {
  const old = card(1, 'SC-OLD');
  const gone = card(2, 'SC-GONE', '[2026-10-30 10:00] Unlinked from Steadfast (CID 1, status In Review) by Admin');
  const fresh = card(3, 'SC-NEW');
  const api = setup([old, gone, fresh]);
  const result = await api.send([1, 2, 3]);

  assert.equal(old.saved.courier, 'Steadfast');
  assert.equal(old.saved.status, 'In Review');
  assert.equal(old.saved.courierStatus, 'in_review');
  assert.equal(gone.saved, null);
  assert.equal(fresh.saved.consignmentId, '999');

  assert.equal(api.bulkBodies.length, 1);
  assert.deepEqual(api.bulkBodies[0].map((row) => row.invoice), ['SC-NEW']);
  assert.deepEqual(Array.from(result.sent.map((row) => row.reference).sort()), ['SC-NEW', 'SC-OLD']);
  assert.deepEqual(Array.from(result.skipped.map((row) => row.reference)), ['SC-GONE']);
});

test('when every card is already booked, nothing is sent to the bulk endpoint', async () => {
  const old = card(1, 'SC-OLD');
  const api = setup([old]);
  const result = await api.send([1]);
  assert.equal(api.bulkBodies.length, 0);
  assert.equal(old.saved.courier, 'Steadfast');
  assert.deepEqual(Array.from(result.sent.map((row) => row.reference)), ['SC-OLD']);
});
