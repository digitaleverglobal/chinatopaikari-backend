const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const Sequelize = require('sequelize');
const { Op } = Sequelize;

function setup({ earlier = null, agent = { Id: 7, FirstName: 'Test', LastName: 'Agent' }, claims = 1 } = {}) {
  const calls = { update: null, created: null };
  const db = {
    sequelize: Sequelize,
    user: { async findOne() { return agent; } },
    scratchCard: {
      async count() { return claims; },
      async findOne() { return earlier; },
      async findAll() { return [{ phone: '01960999798' }, { phone: '01960999798' }]; },
      async update(values, options) { calls.update = { values, where: options.where }; return [1]; },
      async create(values) { calls.created = values; return values; },
    },
  };
  const file = require.resolve('../app/modules/scratchCard/scratchCard.service');
  const localRequire = createRequire(file);
  const context = { module: { exports: {} }, require(name) {
    return name === '../../../models' ? db : localRequire(name);
  } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context);
  return { api: context.module.exports, calls };
}

const claim = { fullName: 'A', phone: '01960999798', address: 'Sapahar asharanda bazer', prize: 'Rice Cooker', additional: 'true' };
const image = { filename: 'card.jpg' };

test('assigning also takes the unassigned cards of the same phones, not other agents\' cards', async () => {
  const { api, calls } = setup();
  await api.assignToAgent([1], 7, { Id: 1 });
  const [selected, samePhone] = calls.update.where[Op.or];
  assert.deepEqual(Array.from(selected.Id[Op.in]), [1]);
  assert.deepEqual(Array.from(samePhone.phone[Op.in]), ['01960999798']);
  assert.equal(samePhone.assignedAgentId, null);
  assert.equal(calls.update.values.assignedAgentId, 7);
});

test('removing an assignment touches only the selected cards', async () => {
  const { api, calls } = setup();
  await api.assignToAgent([1], null, { Id: 1 });
  assert.deepEqual(Array.from(calls.update.where.Id[Op.in]), [1]);
  assert.equal(calls.update.where[Op.or], undefined);
  assert.equal(calls.update.values.assignedAgentId, null);
});

test('a new repeat card goes to the agent who has the phone\'s earlier cards', async () => {
  const { api, calls } = setup({ earlier: { assignedAgentId: 7, assignedById: 1 } });
  await api.submit(claim, image);
  assert.equal(calls.created.assignedAgentId, 7);
  assert.equal(calls.created.assignedAgentName, 'Test Agent');
  assert.equal(calls.created.assignedById, 1);
  assert.equal(calls.created.claimType, 'repeat');
});

test('a new card stays unassigned if nobody has the phone or the agent is inactive', async () => {
  for (const options of [{ earlier: null }, { earlier: { assignedAgentId: 7, assignedById: 1 }, agent: null }]) {
    const { api, calls } = setup(options);
    await api.submit(claim, image);
    assert.equal(calls.created.assignedAgentId, undefined);
  }
});

test('staff entry inherits too, but an agent keeps the card they enter', async () => {
  const earlier = { assignedAgentId: 7, assignedById: 1 };
  const byAdmin = setup({ earlier });
  await byAdmin.api.createByStaff(claim, null, { Id: 1, role: 'admin' });
  assert.equal(byAdmin.calls.created.assignedAgentId, 7);
  const byAgent = setup({ earlier });
  await byAgent.api.createByStaff(claim, null, { Id: 9, role: 'agent', FirstName: 'Other' });
  assert.equal(byAgent.calls.created.assignedAgentId, 9);
});
