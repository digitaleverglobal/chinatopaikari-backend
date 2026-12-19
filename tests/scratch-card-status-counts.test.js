const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const Sequelize = require('sequelize');

function setup() {
  const db = { sequelize: Sequelize, scratchCard: {
    async findAll() { return [{ status: 'Pending', count: '5' }, { status: 'Approved', count: '2' }, { status: 'Rejected', count: '1' }]; },
    async count({ where }) { return where.status ? 4 : 10; },
  } };
  const file = require.resolve('../app/modules/scratchCard/scratchCard.service');
  const localRequire = createRequire(file);
  const context = { module: { exports: {} }, require(name) {
    return name === '../../../models' ? db : localRequire(name);
  } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context);
  return context.module.exports;
}

test('sent cards count under In Courier or Delivered, not Approved, and every status is present even at zero', async () => {
  const counts = await setup().getStatusCounts();
  assert.equal(counts.Pending, 5);
  assert.equal(counts.Approved, 2);
  assert.equal(counts['In Courier'], 6);
  assert.equal(counts.Delivered, 4);
  assert.equal(counts.Rejected, 1);
  assert.equal(counts['Not Responding'], 0);
  assert.equal(counts.all, 18);
});
