// Cart, order preview and order actions for the chat. Works for guests too, like the website checkout.
//
// Ownership: a logged-in customer owns carts and orders by their account id. A guest owns them by
// this chat conversation. Guests give a phone number to place an order; they can only track or cancel
// orders placed in this same conversation, and never see the orders of other customers.
//
// Prices and totals always come from the pricing service. Customer id and phone of a logged-in
// customer come from ctx.user (verified JWT), never from the model's input.
const crypto = require("crypto");
const { phoneKey, samePhone, normalizeBdPhone } = require("./chat.phone");
const {
  MAX_CART_LINES,
  CONFIRMATION_TTL_MS,
  CANCELLABLE_ORDER_STATUSES,
} = require("./chat.constants");

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

const ok = (data) => ({ ok: true, ...data });
const fail = (error, message, extra = {}) => ({ ok: false, error, message, ...extra });

// Carts and drafts are stored under the customer's account when logged in, otherwise under the chat.
const ownerOf = (ctx) => (ctx.user ? { userId: ctx.user.Id } : { conversationId: ctx.conversationId });

// Phone for the order: the logged-in customer's own phone, or the one a guest gives.
const orderPhone = (ctx, input) => {
  if (ctx.user && ctx.user.phone) return { phone: ctx.user.phone };
  const phone = normalizeBdPhone(input.customerPhone);
  if (!phone) {
    return { error: fail("phone_required", "অর্ডার করতে আপনার মোবাইল নম্বরটি দিন (01XXXXXXXXX)।") };
  }
  return { phone };
};

const createOrderService = ({ store, catalog, pricing, orders, orderStatus, now = () => Date.now() }) => {
  const cartView = async (owner) => {
    const lines = await store.listCart(owner);
    if (!lines.length) return { lines: [], subtotal: 0 };
    const products = new Map();
    await Promise.all([...new Set(lines.map((l) => Number(l.productId)))].map(async (id) => {
      products.set(id, await catalog.getProduct(id));
    }));
    const view = lines.map((line) => {
      const product = products.get(Number(line.productId));
      const variant = product && (product.variants || []).find((v) => Number(v.id) === Number(line.variantId));
      if (!product || !variant) {
        return { productId: line.productId, variantId: line.variantId, qty: line.qty, unavailable: true };
      }
      const unitPrice = Number(variant.newPrice || variant.oldPrice || 0);
      return {
        productId: line.productId,
        variantId: line.variantId,
        name: product.name,
        options: variant.options || {},
        qty: line.qty,
        unitPrice,
        lineTotal: unitPrice * line.qty,
        inStock: Boolean(variant.inStock) && Number(variant.stock || 0) >= line.qty,
        unavailable: false,
      };
    });
    const subtotal = view.reduce((sum, line) => sum + (line.lineTotal || 0), 0);
    return { lines: view, subtotal };
  };

  // Checks that a variant exists on the product and has enough stock for the quantity wanted.
  const checkVariant = async (productId, variantId, qtyWanted) => {
    const product = await catalog.getProduct(productId);
    if (!product) return { error: "product_not_found", message: "এই পণ্যটি আর পাওয়া যাচ্ছে না।" };
    const variant = (product.variants || []).find((v) => Number(v.id) === Number(variantId));
    if (!variant) return { error: "variant_not_found", message: "এই variant (size/color) পাওয়া যায়নি। অনুগ্রহ করে আবার বাছাই করুন।" };
    const stock = Number(variant.stock || 0);
    if (!variant.inStock || stock < qtyWanted) {
      return { error: "out_of_stock", message: `"${product.name}" এর পর্যাপ্ত stock নেই।`, available: stock };
    }
    return { product, variant };
  };

  const addToCart = async (ctx, { productId, variantId, qty }) => {
    const owner = ownerOf(ctx);
    const lines = await store.listCart(owner);
    const existing = lines.find((l) => Number(l.variantId) === Number(variantId));
    if (!existing && lines.length >= MAX_CART_LINES) {
      return fail("cart_full", `কার্টে সর্বোচ্চ ${MAX_CART_LINES}টি আইটেম রাখা যাবে।`);
    }
    const qtyAfter = (existing ? Number(existing.qty) : 0) + qty;
    const checked = await checkVariant(productId, variantId, qtyAfter);
    if (checked.error) return fail(checked.error, checked.message, { available: checked.available });
    await store.upsertCartLine(owner, { productId, variantId, qty: qtyAfter });
    return ok({ cart: await cartView(owner) });
  };

  const updateCartItem = async (ctx, { variantId, qty }) => {
    const owner = ownerOf(ctx);
    const line = (await store.listCart(owner)).find((l) => Number(l.variantId) === Number(variantId));
    if (!line) return fail("not_in_cart", "এই আইটেমটি আপনার কার্টে নেই।");
    const checked = await checkVariant(line.productId, variantId, qty);
    if (checked.error) return fail(checked.error, checked.message, { available: checked.available });
    await store.setCartQty(owner, variantId, qty);
    return ok({ cart: await cartView(owner) });
  };

  const removeCartItem = async (ctx, { variantId }) => {
    const owner = ownerOf(ctx);
    await store.removeCartLine(owner, variantId);
    return ok({ cart: await cartView(owner) });
  };

  const getCart = async (ctx) => ok({ cart: await cartView(ownerOf(ctx)) });

  // Step 1 of ordering: price the cart from the database and store a short-lived draft.
  const prepareOrder = async (ctx, { customerName, customerPhone, address, district, area }) => {
    const owner = ownerOf(ctx);
    const who = orderPhone(ctx, { customerPhone });
    if (who.error) return who.error;

    const lines = (await store.listCart(owner)).map((l) => ({
      productId: Number(l.productId),
      variantId: Number(l.variantId),
      qty: Number(l.qty),
    }));
    if (!lines.length) return fail("cart_empty", "আপনার কার্ট খালি। আগে পণ্য যোগ করুন।");

    let priced;
    try {
      priced = await pricing.priceLines(lines, district);
    } catch (error) {
      return fail("cannot_order", error.message || "অর্ডার তৈরি করা যাচ্ছে না।");
    }

    const token = crypto.randomBytes(24).toString("base64url");
    const expiresAt = new Date(now() + CONFIRMATION_TTL_MS);
    const fullAddress = [area, address].filter(Boolean).join(", ");
    const summary = {
      items: priced.items.map((item) => ({
        name: item.name,
        options: item.options || {},
        qty: item.qty,
        unitPrice: item.price,
        lineTotal: item.price * item.qty,
      })),
      subtotal: priced.subtotal,
      deliveryCharge: priced.deliveryCharge,
      total: priced.total,
      paymentMethod: "Cash on Delivery",
      address: fullAddress,
      district,
      phone: who.phone,
    };
    await store.createDraft({
      tokenHash: sha256(token),
      conversationId: ctx.conversationId,
      userId: ctx.user ? ctx.user.Id : null,
      customerName: customerName || (ctx.user && ctx.user.name) || "Customer",
      customerPhone: who.phone,
      address: fullAddress,
      area: area || null,
      district,
      lines,
      total: priced.total,
      expiresAt,
      turn: ctx.turn,
    });
    ctx.cards.push({ type: "order_summary", ...summary, confirmationToken: token, expiresAt: expiresAt.toISOString() });
    return ok({
      summary,
      confirmationToken: token,
      expiresInMinutes: Math.round(CONFIRMATION_TTL_MS / 60000),
      instruction: "Show this summary and ask the customer to confirm. Call confirm_order only after the customer replies with explicit confirmation in a NEW message.",
    });
  };

  // Step 2: only after the customer confirms in a later message.
  const confirmOrder = async (ctx, { confirmationToken }) => {
    const tokenHash = sha256(confirmationToken);
    const draft = await store.findDraft(tokenHash);
    // The draft must belong to this same caller: the same account, or the same guest chat.
    const sameOwner = ctx.user ? Number(draft && draft.userId) === Number(ctx.user.Id) : Boolean(draft) && draft.userId == null;
    if (!draft || draft.conversationId !== ctx.conversationId || !sameOwner) {
      return fail("invalid_token", "এই কনফার্মেশন কোডটি বৈধ নয়। অনুগ্রহ করে অর্ডারের সারাংশ আবার দেখুন।");
    }
    if (draft.consumedAt) return fail("already_used", "এই অর্ডারটি ইতিমধ্যে তৈরি হয়েছে।", { orderId: draft.orderId });
    if (now() > new Date(draft.expiresAt).getTime()) {
      return fail("expired", "কনফার্মেশনের সময় শেষ হয়ে গেছে। অনুগ্রহ করে অর্ডারের সারাংশ আবার তৈরি করুন।");
    }
    if (ctx.turn <= Number(draft.turn)) {
      return fail("needs_customer_confirmation", "কাস্টমারের কাছ থেকে নতুন বার্তায় স্পষ্ট confirmation নিন।");
    }

    // Re-price before creating: if the total moved, the customer must review it again.
    let priced;
    try {
      priced = await pricing.priceLines(draft.lines, draft.district);
    } catch (error) {
      return fail("cannot_order", error.message || "অর্ডার তৈরি করা যাচ্ছে না।");
    }
    if (Math.round(priced.total * 100) !== Math.round(Number(draft.total) * 100)) {
      return fail("price_changed", "দাম বা stock পরিবর্তন হয়েছে। নতুন সারাংশ তৈরি করতে হবে।", { newTotal: priced.total });
    }

    // Atomic claim: two simultaneous confirms cannot both create an order.
    const claimed = await store.consumeDraft(tokenHash, new Date(now()));
    if (!claimed) return fail("already_used", "এই অর্ডারটি ইতিমধ্যে তৈরি হয়েছে।");

    try {
      const order = await orders.createOrder({
        customerName: draft.customerName,
        customerPhone: draft.customerPhone,
        customerAddress: draft.address,
        customerDistrict: draft.district,
        paymentMethod: "cod",
        orderSource: "Chatbot",
        checkoutKey: `chat-${tokenHash.slice(0, 48)}`,
        ipAddress: ctx.ip,
        items: draft.lines.map((line) => ({ id: line.productId, variantId: line.variantId, qty: line.qty })),
      });
      await store.markDraftOrdered(tokenHash, order.invoiceId);
      await store.removeCartLines(ownerOf(ctx), draft.lines.map((l) => l.variantId));
      return ok({
        orderId: order.invoiceId,
        status: order.status || "pending",
        total: order.total,
        paymentMethod: "Cash on Delivery",
      });
    } catch (error) {
      await store.releaseDraft(tokenHash);
      return fail("order_failed", error.message || "অর্ডার তৈরি করা যায়নি। আবার চেষ্টা করুন।");
    }
  };

  // Logged-in customers only: their order history by phone.
  const listMyOrders = async (ctx, { limit = 5 }) => {
    if (!ctx.user || !ctx.user.phone) {
      return fail("login_required", "Customer must log in to see past orders. Ask them politely to log in.");
    }
    const rows = await orders.listOrdersForPhone(phoneKey(ctx.user.phone), limit);
    return ok({ orders: rows.filter((o) => samePhone(o.customerPhone, ctx.user.phone)).slice(0, limit) });
  };

  // Finds an order this caller may see. Logged-in: their own phone. Guest: only an order placed in this chat.
  const findOwnOrder = async (ctx, invoiceId) => {
    if (ctx.user && ctx.user.phone) {
      const order = await orders.findOrderByInvoice(invoiceId, phoneKey(ctx.user.phone));
      return order && samePhone(order.customerPhone, ctx.user.phone) ? order : null;
    }
    const link = await store.findConversationOrder(ctx.conversationId, invoiceId);
    if (!link) return null;
    const order = await orders.findOrderByInvoice(invoiceId, phoneKey(link.customerPhone));
    return order && samePhone(order.customerPhone, link.customerPhone) ? order : null;
  };

  const trackOrder = async (ctx, { invoiceId }) => {
    const order = await findOwnOrder(ctx, invoiceId);
    if (!order) return fail("not_found", "এই অর্ডার আইডি আপনার অ্যাকাউন্টে বা এই চ্যাটে পাওয়া যায়নি।");
    return ok({ order });
  };

  const cancelOrder = async (ctx, { invoiceId }) => {
    const order = await findOwnOrder(ctx, invoiceId);
    if (!order) return fail("not_found", "এই অর্ডার আইডি আপনার অ্যাকাউন্টে বা এই চ্যাটে পাওয়া যায়নি।");
    if (!CANCELLABLE_ORDER_STATUSES.includes(String(order.status).toLowerCase())) {
      return fail("not_cancellable", `এই অর্ডারটি "${order.status}" অবস্থায় আছে, তাই এখন বাতিল করা যাবে না। দরকার হলে staff-এর সাথে কথা বলুন।`, { status: order.status });
    }
    await orderStatus.cancel(order.Id, ctx.user ? ctx.user.Id : null);
    return ok({ orderId: order.orderId, status: "cancelled" });
  };

  return {
    getCart,
    addToCart,
    updateCartItem,
    removeCartItem,
    prepareOrder,
    confirmOrder,
    listMyOrders,
    trackOrder,
    cancelOrder,
  };
};

module.exports = { createOrderService, sha256 };
