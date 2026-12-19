const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const Sequelize = require('sequelize');
const { Op } = Sequelize;
const { prizeNames } = require('../app/modules/scratchCard/scratchCard.prizes');

function setup(card) {
  let listWhere;
  const db = { sequelize: Sequelize, scratchCard: {
    async findOne() { return card; },
    async findAll(options) {
      if (options.limit) { listWhere = options.where; return [{ prize: 'Rice Cooker', extraPrizes: '["Vacuum Flask Set"]', address: 'x' }]; }
      return [];
    },
    async count() { return 1; },
  } };
  const file = require.resolve('../app/modules/scratchCard/scratchCard.service');
  const localRequire = createRequire(file);
  const context = { module: { exports: {} }, require(name) {
    if (name === '../../../models') return db;
    if (name === './scratchCard.delivery') return { DELIVERY_AREAS: [], effectiveArea: () => 'inside', getDeliveryCharges: async () => ({}), chargeFor: () => 150 };
    if (name === './scratchCard.pricing') return { withCrossProductPrices: async (rows) => rows };
    return localRequire(name);
  } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context);
  return { ...context.module.exports, where: () => listWhere };
}

const editable = () => {
  const row = {
    saved: null,
    async update(values) { this.saved = values; },
    get() { return { prize: 'Rice Cooker', ...this.saved }; },
  };
  return row;
};
const admin = { role: 'Admin' };

test('prize names: first prize then extras, from arrays, JSON strings or nothing', () => {
  assert.deepEqual(prizeNames({ prize: 'A', extraPrizes: ['B', 'C'] }), ['A', 'B', 'C']);
  assert.deepEqual(prizeNames({ prize: 'A', extraPrizes: '["B"]' }), ['A', 'B']);
  assert.deepEqual(prizeNames({ prize: 'A', extraPrizes: null }), ['A']);
  assert.deepEqual(prizeNames({ prize: 'A', extraPrizes: '{bad' }), ['A']);
});

test('saving prizes keeps the first in prize and the rest in extraPrizes', async () => {
  const row = editable();
  const result = await setup(row).updateOneFromDB(1, { prizes: ['Rice Cooker', ' Vacuum Flask Set '] }, admin);
  assert.equal(row.saved.prize, 'Rice Cooker');
  assert.deepEqual(Array.from(row.saved.extraPrizes), ['Vacuum Flask Set']);
  assert.deepEqual(Array.from(result.prizes), ['Rice Cooker', 'Vacuum Flask Set']);
});

test('the same prize can be saved more than once', async () => {
  const row = editable();
  const result = await setup(row).updateOneFromDB(1, { prizes: ['Rice Cooker', 'Vacuum Flask Set', 'Rice Cooker'] }, admin);
  assert.equal(row.saved.prize, 'Rice Cooker');
  assert.deepEqual(Array.from(row.saved.extraPrizes), ['Vacuum Flask Set', 'Rice Cooker']);
  assert.deepEqual(Array.from(result.prizes), ['Rice Cooker', 'Vacuum Flask Set', 'Rice Cooker']);
});

test('one prize, or the old single prize field, clears the extras', async () => {
  for (const payload of [{ prizes: ['Rice Cooker'] }, { prize: 'Rice Cooker' }]) {
    const row = editable();
    await setup(row).updateOneFromDB(1, payload, admin);
    assert.equal(row.saved.extraPrizes, null);
  }
});

test('invalid prize lists are rejected', async () => {
  for (const prizes of [[], [''], 'Rice Cooker', ['x'.repeat(65)], Array(21).fill('x')]) {
    await assert.rejects(setup(editable()).updateOneFromDB(1, { prizes }, admin), (error) => error.statusCode === 400);
  }
});

test('combo prize filter finds cards that have extra prizes', async () => {
  const api = setup();
  await api.getAllFromDB({ productTag: 'combo_prize', claimType: 'first' }, {}, admin);
  const { attribute, logic } = api.where()[Op.and][0];
  assert.equal(attribute.fn, 'COALESCE');
  assert.equal(attribute.args[0].fn, 'JSON_LENGTH');
  assert.equal(attribute.args[0].args[0].col, 'extraPrizes');
  assert.equal(logic[Op.gt], 0);
});

test('product tag and product filters apply together; bad values are rejected', async () => {
  const api = setup();
  await api.getAllFromDB({ productTag: 'combo_prize', crossProductId: '5', claimType: 'first' }, {}, admin);
  const [tag, product] = api.where()[Op.and];
  assert.equal(tag.attribute.fn, 'COALESCE');
  assert.equal(product.attribute.fn, 'JSON_CONTAINS');
  assert.equal(product.attribute.args[1], '{"Id":5}');
  await api.getAllFromDB({ productTag: 'none', claimType: 'first' }, {}, admin);
  assert.equal(api.where()[Op.and][0].attribute.args[0].args[0].col, 'crossProducts');
  for (const filters of [{ productTag: 'bogus' }, { crossProductId: 'any' }]) {
    await assert.rejects(api.getAllFromDB(filters, {}, admin), (error) => error.statusCode === 400);
  }
});

test('the list returns all prizes and the prize filter also looks in extras', async () => {
  const api = setup();
  const result = await api.getAllFromDB({ prize: 'Vacuum Flask Set', claimType: 'first' }, {}, admin);
  assert.deepEqual(Array.from(result.data[0].prizes), ['Rice Cooker', 'Vacuum Flask Set']);
  const [main, extra] = api.where()[Op.and][0][Op.or];
  assert.equal(main.prize, 'Vacuum Flask Set');
  assert.equal(extra.attribute.fn, 'JSON_CONTAINS');
  assert.equal(extra.attribute.args[1], '"Vacuum Flask Set"');
});

test('an Approved or sent card can only be edited by a SuperAdmin', async () => {
  for (const card of [{ status: 'Approved' }, { status: 'In Review', courier: 'Steadfast' }]) {
    for (const role of ['admin', 'leader', 'AgentPro']) {
      const row = { ...editable(), ...card };
      await assert.rejects(setup(row).updateOneFromDB(1, { note: 'x' }, { Id: 1, role }), (error) => error.statusCode === 403);
      assert.equal(row.saved, null);
    }
    const row = { ...editable(), ...card };
    await setup(row).updateOneFromDB(1, { note: 'x' }, { Id: 1, role: 'superAdmin' });
    assert.equal(row.saved.note, 'x');
  }
});

test('a card can still be approved and edited before that', async () => {
  const row = { ...editable(), status: 'Pending' };
  await setup(row).updateOneFromDB(1, { status: 'Approved' }, { Id: 1, role: 'AgentPro' });
  assert.equal(row.saved.status, 'Approved');
});

test('once sent, nobody changes the prize or cross products, not even a SuperAdmin', async () => {
  const superAdmin = { Id: 1, role: 'superAdmin' };
  for (const payload of [{ prizes: ['Rice Cooker'] }, { prize: 'Rice Cooker' }, { crossProductIds: [] }]) {
    const row = { ...editable(), status: 'In Review', courier: 'Pathao' };
    await assert.rejects(setup(row).updateOneFromDB(1, payload, superAdmin), (error) => error.statusCode === 400);
    assert.equal(row.saved, null);
  }
  const unsent = { ...editable(), status: 'Approved', courier: null };
  await setup(unsent).updateOneFromDB(1, { prizes: ['Rice Cooker'], crossProductIds: [] }, superAdmin);
  assert.equal(unsent.saved.prize, 'Rice Cooker');
});
