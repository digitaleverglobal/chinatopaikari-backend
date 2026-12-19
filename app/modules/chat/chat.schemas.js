// Input schemas for every chat tool. Anything the model sends beyond these fields is rejected
// (strict), so it cannot smuggle in userId, prices, or a phone number to act on.
const { z } = require("zod");
const { MAX_LINE_QTY, SEARCH_RESULT_LIMIT } = require("./chat.constants");

const positiveInt = z.coerce.number().int().positive().max(2147483647);
const shortText = (max) => z.string().trim().min(1).max(max);

const schemas = {
  search_products: z.object({
    query: z.string().trim().max(100).optional(),
    color: z.string().trim().max(50).optional(),
    size: z.string().trim().max(50).optional(),
    category: z.string().trim().max(100).optional(),
    minPrice: z.coerce.number().min(0).max(10000000).optional(),
    maxPrice: z.coerce.number().min(0).max(10000000).optional(),
    limit: z.coerce.number().int().min(1).max(SEARCH_RESULT_LIMIT).optional(),
  }).strict(),

  get_product_details: z.object({ productId: positiveInt }).strict(),

  get_cart: z.object({}).strict(),

  add_to_cart: z.object({
    productId: positiveInt,
    variantId: positiveInt,
    qty: z.coerce.number().int().min(1).max(MAX_LINE_QTY).default(1),
  }).strict(),

  update_cart_item: z.object({
    variantId: positiveInt,
    qty: z.coerce.number().int().min(1).max(MAX_LINE_QTY),
  }).strict(),

  remove_cart_item: z.object({ variantId: positiveInt }).strict(),

  prepare_order: z.object({
    customerName: shortText(100).optional(),
    customerPhone: z.string().trim().max(20).optional(),
    address: shortText(300),
    district: shortText(60),
    area: z.string().trim().max(100).optional(),
  }).strict(),

  confirm_order: z.object({
    confirmationToken: z.string().min(20).max(100),
  }).strict(),

  list_my_orders: z.object({
    limit: z.coerce.number().int().min(1).max(5).optional(),
  }).strict(),

  track_order: z.object({ invoiceId: shortText(40) }).strict(),

  cancel_order: z.object({ invoiceId: shortText(40) }).strict(),

  get_faq: z.object({ topic: z.string().trim().max(100).optional() }).strict(),

  request_human_handoff: z.object({ reason: shortText(300) }).strict(),
};

module.exports = schemas;
