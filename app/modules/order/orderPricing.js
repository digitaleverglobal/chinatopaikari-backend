const { Op } = require("sequelize");
const db = require("../../../models");
const ApiError = require("../../../error/ApiError");
const { parsePrizeIds, getPrizeMap, prizesFor } = require("../scratchCardPrize/scratchCardPrize.service");
const {
  getVariationOptions,
  variationSalePrice,
  isVariationAvailable,
  variantLabel,
} = require("../../../shared/productVariants");

const MAX_ITEM_QTY = 1000;
// Also the minimum: a lower charge in settings or on a landing page is raised to these.
const DEFAULT_DHAKA_CHARGE = 70;
const DEFAULT_OUTSIDE_DHAKA_CHARGE = 130;

const toQty = (value) => Math.min(Math.max(1, Math.floor(Number(value) || 1)), MAX_ITEM_QTY);

const toPositiveNumber = (value, fallback = 0) => {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? amount : fallback;
};

const toMoney = (value) => {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? amount : 0;
};

const parseObject = (value) => {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value !== "string") return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

// Mirrors buildProductOptions() in the storefront landing page so the server charges
// exactly the price the customer was shown.
// Products with several variations sell every variation on the landing page at the offer
// price, unless the admin picked explicit variants for the offer. Single-variation products
// are left alone.
const expandLandingProductOptions = (configured, productsById) =>
  configured.map((item) => {
    const hasExplicit = Array.isArray(item.variants) && item.variants.some((variant) => Number(variant?.variationId) > 0);
    if (hasExplicit) return item;
    const product = productsById.get(Number(item.productId || item.id));
    const variations = product?.variations || [];
    if (variations.length < 2) return item;
    return {
      ...item,
      variants: variations.map((variation) => ({
        variationId: variation.Id,
        label: describeVariation(variation).variant || `Variant ${variation.Id}`,
        price: item.price,
        originalPrice: item.originalPrice,
        image: variation.colorImage || firstImage(product) || "",
      })),
    };
  });

// The landing page's regularData with each product's variations filled in from the product.
const withLandingVariants = (page, productsById = new Map()) => {
  const regularData = parseObject(page.regularData);
  if (!Array.isArray(regularData.productOptions)) return regularData;
  return { ...regularData, productOptions: expandLandingProductOptions(regularData.productOptions, productsById) };
};

const getLandingOptions = (page, productsById = new Map()) => {
  const regularData = withLandingVariants(page, productsById);
  const configured = Array.isArray(regularData.productOptions) ? regularData.productOptions : [];
  // A product with picked variants becomes one offer per variant, each with its own variationId.
  const options = configured
    .flatMap((item) => {
      const productId = item.productId || item.id || page.productId || page.Id;
      const linkedProductId = item.productId || page.productId || null;
      const name = String(item.name || page.product || page.title || "Landing Product");
      const fallbackPrice = toPositiveNumber(item.price, toPositiveNumber(page.price, 1899));
      const variants = Array.isArray(item.variants)
        ? item.variants.filter((variant) => Number(variant?.variationId) > 0)
        : [];
      if (variants.length) {
        return variants.map((variant) => ({
          productId,
          linkedProductId,
          name,
          variationId: Number(variant.variationId),
          price: toPositiveNumber(variant.price, fallbackPrice),
        }));
      }
      return [{ productId, linkedProductId, name, price: fallbackPrice }];
    })
    .filter((item) => item.name && item.price > 0);
  if (options.length) return options;

  return [{
    productId: page.productId || page.Id,
    linkedProductId: page.productId || null,
    name: page.product || page.title || "Product",
    price: toPositiveNumber(page.price, 0),
  }];
};

// Mirrors getDeliveryChargeForDistrict() in the storefront shipping service.
const hasInsideDhakaText = (note) =>
  /ঢাকার\s*ভিতরে|ঢাকা\s*ভিতরে|inside\s*dhaka|in\s*dhaka/i.test(note);
const hasOutsideDhakaText = (note) =>
  /ঢাকার\s*বাইরে|ঢাকা\s*বাইরে|outside\s*dhaka|out\s*of\s*dhaka/i.test(note);

const chargeAmount = (charge) => {
  const amount = Number(charge?.amount);
  return charge && Number.isFinite(amount) && amount >= 0 ? amount : null;
};

const getWebsiteDeliveryCharge = async (district) => {
  const isDhaka = String(district || "").trim().toLowerCase() === "dhaka";
  const minimum = isDhaka ? DEFAULT_DHAKA_CHARGE : DEFAULT_OUTSIDE_DHAKA_CHARGE;
  const charges = db.deliveryCharge
    ? await db.deliveryCharge.findAll({
        order: [["date", "DESC"], ["createdAt", "DESC"]],
        limit: 100,
        raw: true,
      })
    : [];
  const matcher = isDhaka ? hasInsideDhakaText : hasOutsideDhakaText;
  const matched = chargeAmount(charges.find((charge) => matcher(String(charge.note || ""))));
  if (matched !== null) return Math.max(matched, minimum);
  const fallback = chargeAmount(charges[isDhaka ? 0 : 1]);
  if (fallback !== null) return Math.max(fallback, minimum);
  return minimum;
};

const loadProducts = async (ids) => {
  const cleanIds = [...new Set(ids.map(Number).filter((id) => id > 0))];
  if (!cleanIds.length) return new Map();
  const products = await db.product.findAll({
    where: { Id: { [Op.in]: cleanIds } },
    include: [{ model: db.variation, as: "variations" }],
  });
  return new Map(products.map((product) => [Number(product.Id), product]));
};

// Picks the variation an item refers to. Old carts carry no variantId, so a product
// with a single variation, or a legacy size/color match, is accepted too.
const findVariation = (product, item) => {
  const variations = product.variations || [];
  if (item.variantId) {
    return variations.find((variation) => Number(variation.Id) === Number(item.variantId)) || null;
  }
  if (variations.length === 1) return variations[0];
  const wanted = [item.size, item.color].filter(Boolean).map(String);
  if (!wanted.length) return null;
  const matches = variations.filter((variation) => {
    const values = Object.values(getVariationOptions(variation));
    return wanted.every((value) => values.includes(value));
  });
  return matches.length === 1 ? matches[0] : null;
};

const describeVariation = (variation) => {
  const options = getVariationOptions(variation);
  return { options, variant: variantLabel(options) || undefined };
};

const priceLandingOrder = async (payload, landingPageId, strict) => {
  const page = await db.landingPage.findOne({ where: { Id: landingPageId } });
  if (!page) {
    if (strict) throw new ApiError(400, "Landing page not found");
    return payload;
  }
  const configuredIds = (Array.isArray(parseObject(page.regularData).productOptions)
    ? parseObject(page.regularData).productOptions
    : []).map((item) => item.productId || item.id);
  const products = await loadProducts([page.productId, ...configuredIds].filter(Boolean));
  const options = getLandingOptions(page, products);
  let allFreeShipping = payload.items.length > 0;

  const items = payload.items.map((item) => {
    const byId = options.filter((option) => Number(option.productId) === Number(item.id));
    // The variant the customer picked must match an offer; legacy items carry no variantId.
    const wantedVariant = Number(item.variantId) || 0;
    const matchesVariant = (candidate) => (candidate.variationId || 0) === wantedVariant;
    const option = byId.find((candidate) => matchesVariant(candidate) && candidate.name === item.name) ||
      byId.find(matchesVariant) ||
      options.find((candidate) => matchesVariant(candidate) && candidate.name === item.name);
    if (!option) {
      if (strict) throw new ApiError(400, `"${item.name || "Product"}" এই অফারে পাওয়া যাচ্ছে না`);
      allFreeShipping = false;
      return item;
    }
    // Landing offers keep their own price. The stock variation is the offer's variant, or the
    // only variation of a product that has just one.
    const product = option.linkedProductId && products.get(Number(option.linkedProductId));
    const variations = product?.variations || [];
    const variation = option.variationId
      ? variations.find((candidate) => Number(candidate.Id) === option.variationId) || null
      : variations.length === 1 ? variations[0] : null;
    const freeShipping = Boolean(product?.freeShipping);
    if (!freeShipping) allFreeShipping = false;
    return {
      ...item,
      variantId: variation ? variation.Id : undefined,
      variant: variation ? describeVariation(variation).variant : item.variant,
      name: option.name,
      price: option.price,
      qty: toQty(item.qty),
      freeShipping,
    };
  });

  const regularData = parseObject(page.regularData);
  const outside = String(payload.customerDistrict || "").trim().toLowerCase() === "outside";
  let deliveryCharge = 0;
  if (!allFreeShipping) {
    deliveryCharge = outside
      ? Math.max(toPositiveNumber(regularData.deliveryOutside, 0), DEFAULT_OUTSIDE_DHAKA_CHARGE)
      : Math.max(toPositiveNumber(regularData.deliveryInside, 0), DEFAULT_DHAKA_CHARGE);
  }

  return { ...payload, items, deliveryCharge };
};

const firstImage = (product) => {
  let images = product.images;
  if (typeof images === "string") {
    try { images = JSON.parse(images); } catch { images = []; }
  }
  return product.file || (Array.isArray(images) ? images[0] : null) || null;
};

// Gift products are charged once per order, whatever their status, at the variant the
// customer picked (giftVariants: { [giftProductId]: variantId }), and added as their own
// lines so the total, invoice, courier description and stock include them.
const giftLinesFor = (products, giftProducts, giftVariants, strict) => {
  const giftIds = [...new Set([...products.values()].flatMap((product) => parsePrizeIds(product.giftProductIds) || []))];
  const picks = giftVariants && typeof giftVariants === "object" ? giftVariants : {};
  return giftIds.flatMap((id) => {
    const gift = giftProducts.get(id);
    const priced = (gift?.variations || []).filter((candidate) => variationSalePrice(candidate) > 0);
    if (!priced.length) return [];
    let variation = priced.find((candidate) => Number(candidate.Id) === Number(picks[id]));
    if (variation && strict && !isVariationAvailable(variation, 1)) {
      throw new ApiError(400, `উপহার "${gift.name}" এর এই variant এর stock নেই`);
    }
    if (!variation && priced.length > 1 && strict) {
      throw new ApiError(400, `উপহার "${gift.name}" এর variant বাছাই করুন`);
    }
    // Single-variant gifts (and drafts without a pick) fall back to the cheapest variant.
    variation = variation || priced.reduce((best, candidate) =>
      (!best || variationSalePrice(candidate) < variationSalePrice(best) ? candidate : best), null);
    return [{
      id: gift.Id,
      variantId: variation.Id,
      name: gift.name,
      image: variation.colorImage || firstImage(gift),
      ...describeVariation(variation),
      price: variationSalePrice(variation),
      qty: 1,
      gift: true,
    }];
  });
};

const priceWebsiteOrder = async (payload, strict) => {
  // Gift lines are always rebuilt from the products, never taken from the client.
  const cartItems = payload.items.filter((item) => !item.gift);
  const products = await loadProducts(cartItems.map((item) => item.id));
  const [prizeMap, giftProducts] = await Promise.all([
    getPrizeMap([...products.values()].flatMap((product) => parsePrizeIds(product.prizeIds) || [])),
    loadProducts([...products.values()].flatMap((product) => parsePrizeIds(product.giftProductIds) || [])),
  ]);
  let allFreeShipping = cartItems.length > 0;

  const items = cartItems.map((item) => {
    const qty = toQty(item.qty);
    const product = products.get(Number(item.id));
    const fail = (message) => {
      if (strict) throw new ApiError(400, message);
      allFreeShipping = false;
      return { ...item, qty };
    };
    if (!product || product.status === "Inactive") {
      return fail(`"${item.name || "Product"}" পণ্যটি আর পাওয়া যাচ্ছে না`);
    }

    const variation = findVariation(product, item);
    if (!variation) return fail(`"${product.name}" এর variant (size/color/ml) বাছাই করুন`);

    const price = variationSalePrice(variation);
    if (!(price > 0)) return fail(`"${product.name}" এর দাম সেট করা নেই`);
    if (strict && !isVariationAvailable(variation, qty)) {
      throw new ApiError(400, `"${product.name}" এর পর্যাপ্ত stock নেই`);
    }

    const freeShipping = Boolean(product.freeShipping);
    if (!freeShipping) allFreeShipping = false;
    return {
      ...item,
      id: product.Id,
      variantId: variation.Id,
      name: product.name,
      ...describeVariation(variation),
      price,
      qty,
      freeShipping,
      // Recorded on the order so staff know which prize goes in the parcel.
      prizes: prizesFor(product.prizeIds, prizeMap).map(({ Id, name, nameBn }) => ({ Id, name, nameBn })),
    };
  });

  items.push(...giftLinesFor(products, giftProducts, payload.giftVariants, strict));

  // The storefront only charges delivery once a district is picked; a final order without
  // one (outdated client) is charged the outside-Dhaka rate rather than nothing.
  const district = String(payload.customerDistrict || "").trim();
  let deliveryCharge = 0;
  if (!allFreeShipping && (district || strict)) {
    deliveryCharge = await getWebsiteDeliveryCharge(district || "outside");
  }

  return { ...payload, items, deliveryCharge };
};

/**
 * Public checkout: replaces client-sent names, prices and delivery charge with the ones
 * stored in the database. strict=false (incomplete drafts) keeps unresolvable items.
 */
const priceOrderItems = async (payload = {}, { strict = true } = {}) => {
  if (!Array.isArray(payload.items)) throw new ApiError(400, "No items in order");
  if (strict && !payload.items.length) throw new ApiError(400, "No items in order");

  const landingPageId = Number(payload.tracking?.landingPageId || 0);
  const isLanding = landingPageId > 0 &&
    String(payload.orderSource || payload.source || "").toLowerCase() === "landing page";

  const priced = isLanding
    ? await priceLandingOrder(payload, landingPageId, strict)
    : await priceWebsiteOrder(payload, strict);

  // Customers cannot mark money as already paid; staff record advances from the panel.
  return { ...priced, advance: 0 };
};

/**
 * Staff orders (POS / order edit): staff set prices and per-line discounts, but every
 * product line must point at a real variant so stock is tracked. Lines without a product
 * id are kept as free-text lines (legacy orders).
 */
const resolveStaffItems = async (items = []) => {
  if (!Array.isArray(items) || !items.length) throw new ApiError(400, "No items in order");
  const products = await loadProducts(items.map((item) => item.id));

  return items.map((item) => {
    const qty = toQty(item.qty);
    const price = toMoney(item.price);
    const disc = Math.min(toMoney(item.disc), price * qty);
    const base = {
      name: String(item.name || "Product"),
      image: item.image || null,
      price,
      qty,
      disc,
      ...(item.gift ? { gift: true } : {}),
    };
    if (!item.id) return base;

    const product = products.get(Number(item.id));
    if (!product) throw new ApiError(400, `"${item.name || "Product"}" পণ্যটি পাওয়া যায়নি`);
    const variation = findVariation(product, item);
    if (!variation) throw new ApiError(400, `"${product.name}" এর variant বাছাই করুন`);

    return {
      ...base,
      id: product.Id,
      variantId: variation.Id,
      name: product.name,
      ...describeVariation(variation),
    };
  });
};

const calculateStaffTotals = (items, { deliveryCharge, discount }) => {
  const subtotal = items.reduce((sum, item) => sum + item.price * item.qty - (item.disc || 0), 0);
  const delivery = toMoney(deliveryCharge);
  const orderDiscount = Math.min(toMoney(discount), subtotal + delivery);
  return {
    subtotal,
    deliveryCharge: delivery,
    discount: orderDiscount,
    total: Math.max(0, subtotal + delivery - orderDiscount),
  };
};

module.exports = {
  priceOrderItems,
  resolveStaffItems,
  calculateStaffTotals,
  getLandingOptions,
  withLandingVariants,
  getWebsiteDeliveryCharge,
};
