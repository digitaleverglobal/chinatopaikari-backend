const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const Sequelize = require('sequelize');
const { Op } = Sequelize;

function setup() {
  let listWhere, countWhere, listOrder;
  const db = { sequelize: Sequelize, scratchCard: {
    async findAll(options) {
      if (options.limit) { listWhere = options.where; listOrder = options.order; return []; }
      if (options.attributes.includes('courierStatus')) return [
        { courier: 'Pathao', status: 'In Transit', courierStatus: 'In Transit' },
        { courier: 'Pathao', status: 'On Way To Sorting Hub', courierStatus: 'On Way To Sorting Hub' },
        { courier: 'Pathao', status: 'In Courier', courierStatus: 'Pending' },
        { courier: 'Pathao', status: 'Received At Last Mile Hub', courierStatus: null },
        { courier: 'Steadfast', status: 'In Review', courierStatus: 'in_review' },
        { courier: 'Steadfast', status: 'In Courier', courierStatus: 'pending' },
      ];
      return [];
    },
    async count(options) { countWhere = options.where; return 0; },
  } };
  const file = require.resolve('../app/modules/scratchCard/scratchCard.service');
  const localRequire = createRequire(file);
  const context = { module: { exports: {} }, require(name) {
    if (name === '../../../models') return db;
    if (name === './scratchCard.courier') return { courierStage: () => 'in_courier' };
    return localRequire(name);
  } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context);
  return { get: context.module.exports.getAllFromDB, where: () => listWhere, order: () => listOrder, count: () => countWhere };
}

test('courier options include every stored display and raw status without duplicates', async () => {
  const { get } = setup();
  const result = await get({}, {}, { role: 'Admin' });
  assert.deepEqual(Array.from(result.meta.courierStatuses), ['In Courier', 'In Review', 'In Transit', 'On Way To Sorting Hub', 'Pending', 'Received At Last Mile Hub', 'in_review', 'pending']);
});

test('courier options are also listed per courier by the status the card shows', async () => {
  const { get } = setup();
  const { courierStatusesByCourier } = (await get({}, {}, { role: 'Admin' })).meta;
  assert.deepEqual(Array.from(courierStatusesByCourier.Pathao), ['In Courier', 'In Transit', 'On Way To Sorting Hub', 'Received At Last Mile Hub']);
  assert.deepEqual(Array.from(courierStatusesByCourier.Steadfast), ['In Courier', 'In Review']);
});

test('a courier-scoped status only matches that courier', async () => {
  const api = setup();
  await api.get({ courierStatus: JSON.stringify(['courierStatus:Steadfast:In Courier', 'courierStatus:Pathao:In Transit']) }, {}, { role: 'Admin' });
  const [steadfast, pathao] = api.where()[Op.and][0][Op.or];
  assert.equal(steadfast.courier, 'Steadfast');
  assert.equal(steadfast[Op.or][0].status, 'In Courier');
  assert.equal(pathao.courier, 'Pathao');
  assert.equal(pathao[Op.or][1].courierStatus, 'In Transit');
  for (const bad of ['courierStatus:eCourier:Delivered', 'courierStatus:Pathao:', 'courierStatus:Pathao', 'courierStage:eCourier:delivered', 'courierStage:Pathao:']) {
    await assert.rejects(api.get({ courierStatus: bad }, {}, { role: 'Admin' }));
  }
});

test('multi-status filters use OR and keep the count query in step', async () => {
  const api = setup();
  await api.get({ courierStatus: JSON.stringify(['status:In Transit', 'status:On Way To Sorting Hub']) }, { page: 2 }, { Id: 9, role: 'Agent' });
  const conditions = api.where()[Op.and];
  assert.equal(conditions.length, 1);
  const selected = conditions[0][Op.or];
  assert.equal(selected.length, 2);
  assert.equal(selected[0][Op.or][0].status, 'In Transit');
  assert.equal(selected[0][Op.or][1].courierStatus, 'In Transit');
  assert.equal(selected[1][Op.or][0].status, 'On Way To Sorting Hub');
  assert.equal(api.where(), api.count());
});

test('legacy single filters, mixed selections and clearing work; malformed filters fail', async () => {
  const api = setup();
  await api.get({ courierStatus: 'status:In Transit' }, {}, { role: 'Admin' });
  assert.equal(api.where()[Op.and][0][Op.or].length, 1);
  await api.get({ courierStatus: JSON.stringify(['none', 'courier:Pathao']) }, {}, { role: 'Admin' });
  assert.equal(api.where()[Op.and][0][Op.or][0].courier, null);
  await api.get({ courierStatus: '[]' }, {}, { role: 'Admin' });
  assert.equal(Reflect.ownKeys(api.where()).length, 0);
  for (const value of ['[bad', '[null]', '[1]', '[""]', 'bad']) {
    await assert.rejects(api.get({ courierStatus: value }, {}, { role: 'Admin' }), error => error.statusCode === 400);
  }
});

test('"sent" matches cards with any courier', async () => {
  const api = setup();
  await api.get({ courierStatus: JSON.stringify(['sent']) }, {}, { role: 'Admin' });
  assert.equal(api.where()[Op.and][0][Op.or][0].courier[Op.ne], null);
});

test('"undelivered" matches sent cards that are not delivered yet', async () => {
  const api = setup();
  await api.get({ courierStatus: JSON.stringify(['undelivered']) }, {}, { role: 'Admin' });
  const condition = api.where()[Op.and][0][Op.or][0];
  assert.equal(condition.courier[Op.ne], null);
  assert.deepEqual(Array.from(condition.status[Op.notIn]), ['Delivered']);
});

test('a stage matches only cards showing that status, on that courier', async () => {
  const api = setup();
  await api.get({ courierStatus: JSON.stringify(['courierStage:Steadfast:in_courier', 'courierStage:Pathao:cancelled']) }, {}, { role: 'Admin' });
  const [steadfast, pathao] = api.where()[Op.and][0][Op.or];
  assert.equal(steadfast.courier, 'Steadfast');
  assert.deepEqual(Array.from(steadfast.status[Op.in]), ['In Courier']);
  assert.equal(pathao.courier, 'Pathao');
  assert.deepEqual(Array.from(pathao.status[Op.in]), ['Cancelled', 'Cancel']);
  await assert.rejects(api.get({ courierStatus: 'courierStage:Steadfast:bogus' }, {}, { role: 'Admin' }), error => error.statusCode === 400);
});

test('manual status and courier status are separate filters that must both match', async () => {
  const api = setup();
  await api.get({ status: 'Rejected', courierStatus: JSON.stringify(['courierStatus:Steadfast:In Courier']) }, {}, { role: 'Admin' });
  const [manual, courier] = api.where()[Op.and];
  assert.equal(manual.status, 'Rejected');
  assert.equal(manual.courier, null);
  assert.equal(courier[Op.or][0].courier, 'Steadfast');
});

test('manual Approved covers sent cards too, and with "none" gives the cards still to send', async () => {
  const api = setup();
  await api.get({ status: 'Approved' }, {}, { role: 'Admin' });
  const [unsent, sent] = api.where()[Op.and][0][Op.or];
  assert.equal(unsent.status, 'Approved');
  assert.equal(sent.courier[Op.ne], null);
  await api.get({ status: 'Approved', courierStatus: JSON.stringify(['none']) }, {}, { role: 'Admin' });
  assert.equal(api.where()[Op.and][1][Op.or][0].courier, null);
});

test('an agent sees every card with their own assigned ones first', async () => {
  const api = setup();
  await api.get({}, {}, { Id: 9, role: 'Agent' });
  assert.equal(Reflect.ownKeys(api.where()).length, 0);
  const [mineFirst, newest] = api.order();
  assert.equal(mineFirst[0].val, 'CASE WHEN assignedAgentId = 9 THEN 0 ELSE 1 END');
  assert.deepEqual(Array.from(newest), ['createdAt', 'DESC']);
  await api.get({}, {}, { Id: 1, role: 'Admin' });
  assert.deepEqual(Array.from(api.order()[0]), ['createdAt', 'DESC']);
});

test('print status: printed, not printed (sent to a courier only), and bad values rejected', async () => {
  const api = setup();
  await api.get({ printStatus: 'printed' }, {}, { role: 'Admin' });
  assert.notEqual(api.where()[Op.and][0].stickerPrintedAt[Op.ne], undefined);
  await api.get({ printStatus: 'not_printed' }, {}, { role: 'Admin' });
  const notPrinted = api.where()[Op.and][0];
  assert.equal(notPrinted.stickerPrintedAt, null);
  assert.equal(notPrinted.courier[Op.ne], null);
  await assert.rejects(api.get({ printStatus: 'bogus' }, {}, { role: 'Admin' }), (error) => error.statusCode === 400);
});
