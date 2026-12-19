const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createOrderService } = require("../app/modules/chat/chat.orders");
const { createToolRegistry } = require("../app/modules/chat/chat.tools");
const { makeProducts, makeCatalog, makePricing, makeStore, makeOrders, customer, ctxFor } = require("./chat-fakes");

const setup = ({ now } = {}) => {
  const products = makeProducts();
  const catalog = makeCatalog(products);
  const pricing = makePricing(products);
  const store = makeStore();
  const orders = makeOrders(pricing);
  const statusCalls = [];
  const orderStatus = { cancel: async (id, userId) => statusCalls.push({ id, userId }) };
  const clock = { t: Date.parse("2026-11-25T10:00:00Z") };
  const service = createOrderService({ store, catalog, pricing, orders, orderStatus, now: now || (() => clock.t) });
  const tools = createToolRegistry({
    catalog,
    orderService: service,
    faq: { entries: [], values: async () => ({}) },
    handoff: async () => {},
  });
  return { products, store, orders, orderStatus, statusCalls, clock, service, tools, catalog, pricing };
};

const ALICE = customer(1, "01711111111");
const BOB = customer(2, "01922222222");

// Puts one item in Alice's cart through the public tool path.
const aliceCartWith = async (s, { variantId = 101, qty = 2 } = {}) => {
  const ctx = ctxFor(ALICE, { turn: 1 });
  const productId = variantId === 201 ? 2 : 1;
  const result = await s.tools.run("add_to_cart", { productId, variantId, qty }, ctx);
  assert.equal(result.ok, true, JSON.stringify(result));
};

// ---------- Cart & pricing come from the database ----------

test("guests can use the cart and order tools, like on the website; only order history needs login", async () => {
  const s = setup();
  const guestCtx = ctxFor(null);
  const names = s.tools.definitionsFor(guestCtx).map((t) => t.name);
  for (const allowed of ["get_cart", "add_to_cart", "prepare_order", "confirm_order", "cancel_order", "track_order"]) {
    assert.ok(names.includes(allowed), allowed + " is offered to guests");
  }
  assert.ok(!names.includes("list_my_orders"), "order history stays login-only");
  const history = await s.tools.run("list_my_orders", {}, guestCtx);
  assert.equal(history.error, "login_required");
  const cart = await s.tools.run("get_cart", {}, guestCtx);
  assert.equal(cart.ok, true);
});

test("model input cannot carry userId, phone or prices (strict schema rejects them)", async () => {
  const s = setup();
  const ctx = ctxFor(ALICE);
  const r1 = await s.tools.run("add_to_cart", { productId: 1, variantId: 101, qty: 1, userId: 2 }, ctx);
  assert.equal(r1.error, "invalid_input");
  const r2 = await s.tools.run("add_to_cart", { productId: 1, variantId: 101, qty: 1, price: 1 }, ctx);
  assert.equal(r2.error, "invalid_input");
  const r3 = await s.tools.run("prepare_order", { address: "House 1, Road 2", district: "Dhaka", userId: 2 }, ctx);
  assert.equal(r3.error, "invalid_input");
  assert.equal((await s.store.listCart(ALICE.Id)).length, 0, "nothing was added");
});

test("cart refuses a variant that is out of stock or not on the product", async () => {
  const s = setup();
  const ctx = ctxFor(ALICE);
  const outOfStock = await s.tools.run("add_to_cart", { productId: 1, variantId: 102, qty: 1 }, ctx);
  assert.equal(outOfStock.error, "out_of_stock");
  const wrongVariant = await s.tools.run("add_to_cart", { productId: 1, variantId: 201, qty: 1 }, ctx);
  assert.equal(wrongVariant.error, "variant_not_found");
});

test("cart quantity is checked against stock including what is already in the cart", async () => {
  const s = setup();
  const ctx = ctxFor(ALICE);
  assert.equal((await s.tools.run("add_to_cart", { productId: 1, variantId: 101, qty: 2 }, ctx)).ok, true);
  const tooMany = await s.tools.run("add_to_cart", { productId: 1, variantId: 101, qty: 2 }, ctx); // 4 > stock 3
  assert.equal(tooMany.error, "out_of_stock");
});

test("order total is computed from database prices and ignores any client-side price", async () => {
  const s = setup();
  await aliceCartWith(s, { qty: 2 });
  const ctx = ctxFor(ALICE, { turn: 1 });
  const result = await s.tools.run("prepare_order", { address: "House 1, Road 2", district: "Dhaka" }, ctx);
  assert.equal(result.ok, true);
  assert.equal(result.summary.subtotal, 1000, "2 x 500 from the DB");
  assert.equal(result.summary.deliveryCharge, 70);
  assert.equal(result.summary.total, 1070);
  assert.equal(ctx.cards.find((c) => c.type === "order_summary").total, 1070);
});

test("if database prices change after the summary, the order is refused and nothing is created", async () => {
  const s = setup();
  await aliceCartWith(s);
  const prep = ctxFor(ALICE, { turn: 1 });
  const { confirmationToken } = await s.tools.run("prepare_order", { address: "House 1", district: "Dhaka" }, prep);
  s.products[1].variants[0].newPrice = 650; // price changed in the admin panel
  const conf = await s.tools.run("confirm_order", { confirmationToken }, ctxFor(ALICE, { turn: 2 }));
  assert.equal(conf.error, "price_changed");
  assert.equal(s.orders.createdPayloads.length, 0);
});

// ---------- Order confirmation ----------

test("confirm_order rejects a token that was never issued", async () => {
  const s = setup();
  await aliceCartWith(s);
  const r = await s.tools.run("confirm_order", { confirmationToken: "x".repeat(40) }, ctxFor(ALICE, { turn: 5 }));
  assert.equal(r.error, "invalid_token");
  assert.equal(s.orders.createdPayloads.length, 0);
});

test("confirm_order refuses to run in the same turn that showed the summary", async () => {
  const s = setup();
  await aliceCartWith(s);
  const ctx = ctxFor(ALICE, { turn: 1 });
  const { confirmationToken } = await s.tools.run("prepare_order", { address: "House 1", district: "Dhaka" }, ctx);
  const same = await s.tools.run("confirm_order", { confirmationToken }, ctxFor(ALICE, { turn: 1 }));
  assert.equal(same.error, "needs_customer_confirmation");
  assert.equal(s.orders.createdPayloads.length, 0);
});

test("a confirmed order is created once, with the customer's phone from the session", async () => {
  const s = setup();
  await aliceCartWith(s);
  const { confirmationToken } = await s.tools.run("prepare_order", { address: "House 1", district: "Dhaka" }, ctxFor(ALICE, { turn: 1 }));
  const ok = await s.tools.run("confirm_order", { confirmationToken }, ctxFor(ALICE, { turn: 2 }));
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(ok.orderId, "HD-1");
  assert.equal(s.orders.createdPayloads.length, 1);
  const payload = s.orders.createdPayloads[0];
  assert.equal(payload.customerPhone, ALICE.phone);
  assert.equal(payload.paymentMethod, "cod");
  assert.deepEqual(payload.items.map((i) => Object.keys(i).sort()), [["id", "qty", "variantId"]], "no prices sent to order creation");
  assert.equal((await s.store.listCart(ALICE.Id)).length, 0, "ordered items leave the cart");

  const again = await s.tools.run("confirm_order", { confirmationToken }, ctxFor(ALICE, { turn: 3 }));
  assert.equal(again.error, "already_used", "the same token cannot create a second order");
  assert.equal(s.orders.createdPayloads.length, 1);
});

test("a confirmation token expires after 10 minutes", async () => {
  const s = setup();
  await aliceCartWith(s);
  const { confirmationToken } = await s.tools.run("prepare_order", { address: "House 1", district: "Dhaka" }, ctxFor(ALICE, { turn: 1 }));
  s.clock.t += 11 * 60 * 1000;
  const r = await s.tools.run("confirm_order", { confirmationToken }, ctxFor(ALICE, { turn: 2 }));
  assert.equal(r.error, "expired");
  assert.equal(s.orders.createdPayloads.length, 0);
});

test("another customer cannot use someone else's confirmation token", async () => {
  const s = setup();
  await aliceCartWith(s);
  const { confirmationToken } = await s.tools.run("prepare_order", { address: "House 1", district: "Dhaka" }, ctxFor(ALICE, { turn: 1 }));
  const r = await s.tools.run("confirm_order", { confirmationToken }, ctxFor(BOB, { turn: 2 }));
  assert.equal(r.error, "invalid_token");
  assert.equal(s.orders.createdPayloads.length, 0);
});

test("a token from a different conversation is rejected", async () => {
  const s = setup();
  await aliceCartWith(s);
  const { confirmationToken } = await s.tools.run("prepare_order", { address: "House 1", district: "Dhaka" }, ctxFor(ALICE, { turn: 1, conversationId: "conv-A" }));
  const r = await s.tools.run("confirm_order", { confirmationToken }, ctxFor(ALICE, { turn: 2, conversationId: "conv-B" }));
  assert.equal(r.error, "invalid_token");
});

// ---------- Ownership of existing orders ----------

test("track and cancel only find orders that belong to the logged-in customer", async () => {
  const s = setup();
  s.orders.rows.push(
    { Id: 50, orderId: "HD-OTHER", status: "pending", customerPhone: BOB.phone, total: 100, items: [] },
  );
  const track = await s.tools.run("track_order", { invoiceId: "HD-OTHER" }, ctxFor(ALICE));
  assert.equal(track.error, "not_found");
  const cancel = await s.tools.run("cancel_order", { invoiceId: "HD-OTHER" }, ctxFor(ALICE));
  assert.equal(cancel.error, "not_found");
  assert.equal(s.statusCalls.length, 0, "Bob's order was never touched");
});

test("list_my_orders shows only this customer's orders", async () => {
  const s = setup();
  s.orders.rows.push(
    { Id: 1, orderId: "HD-A", status: "pending", customerPhone: "+8801711111111", total: 10, items: [] },
    { Id: 2, orderId: "HD-B", status: "pending", customerPhone: BOB.phone, total: 20, items: [] },
  );
  const r = await s.tools.run("list_my_orders", {}, ctxFor(ALICE));
  assert.deepEqual(r.orders.map((o) => o.orderId), ["HD-A"], "phone formats with +880 still match");
});

test("cancel works for a pending order owned by the customer, through the status path", async () => {
  const s = setup();
  s.orders.rows.push({ Id: 7, orderId: "HD-7", status: "pending", customerPhone: ALICE.phone, total: 10, items: [] });
  const r = await s.tools.run("cancel_order", { invoiceId: "HD-7" }, ctxFor(ALICE));
  assert.equal(r.ok, true);
  assert.deepEqual(s.statusCalls, [{ id: 7, userId: ALICE.Id }]);
});

test("cancel refuses orders that are no longer pending", async () => {
  const s = setup();
  s.orders.rows.push({ Id: 8, orderId: "HD-8", status: "packaging", customerPhone: ALICE.phone, total: 10, items: [] });
  const r = await s.tools.run("cancel_order", { invoiceId: "HD-8" }, ctxFor(ALICE));
  assert.equal(r.error, "not_cancellable");
  assert.equal(s.statusCalls.length, 0);
});

// ---------- Guest orders (no login, owned by the chat conversation) ----------

const GUEST_PHONE = "01955555555";

test("a guest cart belongs to the chat: other guests and customers never see it", async () => {
  const s = setup();
  const guestA = ctxFor(null, { conversationId: "guest-A", turn: 1 });
  assert.equal((await s.tools.run("add_to_cart", { productId: 1, variantId: 101, qty: 1 }, guestA)).ok, true);
  const guestB = ctxFor(null, { conversationId: "guest-B" });
  assert.equal((await s.tools.run("get_cart", {}, guestB)).cart.lines.length, 0, "another guest sees nothing");
  assert.equal((await s.tools.run("get_cart", {}, ctxFor(ALICE))).cart.lines.length, 0, "a customer sees nothing");
  assert.equal((await s.tools.run("get_cart", {}, guestA)).cart.lines.length, 1);
});

test("a guest must give a valid mobile number to place an order", async () => {
  const s = setup();
  const ctx = ctxFor(null, { conversationId: "guest-P", turn: 1 });
  await s.tools.run("add_to_cart", { productId: 1, variantId: 101, qty: 1 }, ctx);
  const none = await s.tools.run("prepare_order", { address: "House 1", district: "Dhaka" }, ctx);
  assert.equal(none.error, "phone_required");
  const bad = await s.tools.run("prepare_order", { address: "House 1", district: "Dhaka", customerPhone: "12345" }, ctx);
  assert.equal(bad.error, "phone_required");
  const good = await s.tools.run("prepare_order", { address: "House 1", district: "Dhaka", customerPhone: "+8801955555555" }, ctx);
  assert.equal(good.ok, true);
  assert.equal(good.summary.phone, GUEST_PHONE, "+880 form is stored as 11 digits");
});

test("a guest order is created once, with the phone given in the chat", async () => {
  const s = setup();
  const ctx = (turn) => ctxFor(null, { conversationId: "guest-O", turn });
  await s.tools.run("add_to_cart", { productId: 1, variantId: 101, qty: 2 }, ctx(1));
  const prep = await s.tools.run("prepare_order", { address: "House 1", district: "Dhaka", customerPhone: GUEST_PHONE }, ctx(1));
  const done = await s.tools.run("confirm_order", { confirmationToken: prep.confirmationToken }, ctx(2));
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(s.orders.createdPayloads[0].customerPhone, GUEST_PHONE);
  assert.equal((await s.store.listCart({ conversationId: "guest-O" })).length, 0, "ordered items leave the guest cart");
  const again = await s.tools.run("confirm_order", { confirmationToken: prep.confirmationToken }, ctx(3));
  assert.equal(again.error, "already_used");
});

test("a guest cannot confirm a summary that belongs to a logged-in customer, or to another chat", async () => {
  const s = setup();
  await aliceCartWith(s);
  const { confirmationToken } = await s.tools.run("prepare_order", { address: "House 1", district: "Dhaka" }, ctxFor(ALICE, { turn: 1 }));
  const asGuest = await s.tools.run("confirm_order", { confirmationToken }, ctxFor(null, { conversationId: "conv-1", turn: 2 }));
  assert.equal(asGuest.error, "invalid_token");

  const guest = ctxFor(null, { conversationId: "guest-X", turn: 1 });
  await s.tools.run("add_to_cart", { productId: 2, variantId: 201, qty: 1 }, guest);
  const prep = await s.tools.run("prepare_order", { address: "House 2", district: "Dhaka", customerPhone: GUEST_PHONE }, guest);
  const otherChat = await s.tools.run("confirm_order", { confirmationToken: prep.confirmationToken }, ctxFor(null, { conversationId: "guest-Y", turn: 2 }));
  assert.equal(otherChat.error, "invalid_token");
  assert.equal(s.orders.createdPayloads.length, 0);
});

test("a guest can track and cancel only orders placed in their own chat", async () => {
  const s = setup();
  const guest = ctxFor(null, { conversationId: "guest-T", turn: 1 });
  await s.tools.run("add_to_cart", { productId: 2, variantId: 201, qty: 1 }, guest);
  const prep = await s.tools.run("prepare_order", { address: "House 2", district: "Dhaka", customerPhone: GUEST_PHONE }, guest);
  await s.tools.run("confirm_order", { confirmationToken: prep.confirmationToken }, ctxFor(null, { conversationId: "guest-T", turn: 2 }));
  const invoice = s.orders.rows[0].orderId;

  const track = await s.tools.run("track_order", { invoiceId: invoice }, ctxFor(null, { conversationId: "guest-T", turn: 3 }));
  assert.equal(track.ok, true);
  const stranger = await s.tools.run("track_order", { invoiceId: invoice }, ctxFor(null, { conversationId: "guest-Z", turn: 1 }));
  assert.equal(stranger.error, "not_found");

  const strangerCancel = await s.tools.run("cancel_order", { invoiceId: invoice }, ctxFor(null, { conversationId: "guest-Z", turn: 1 }));
  assert.equal(strangerCancel.error, "not_found");
  assert.equal(s.statusCalls.length, 0);

  const cancel = await s.tools.run("cancel_order", { invoiceId: invoice }, ctxFor(null, { conversationId: "guest-T", turn: 3 }));
  assert.equal(cancel.ok, true);
  assert.deepEqual(s.statusCalls, [{ id: s.orders.rows[0].Id, userId: null }]);
});
