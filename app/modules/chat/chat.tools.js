// Tool definitions and handlers for the chat agent.
//
// Rules enforced here, in code (not in the prompt):
//  - Every input is validated against a strict zod schema before a handler runs.
//  - Customer-only tools refuse guests, whatever the model asks for.
//  - user id, phone and prices never come from the model; they come from ctx.user or the DB.
//  - Results are compact JSON with only the fields the model needs.
const { z } = require("zod");
const schemas = require("./chat.schemas");
const catalogHelpers = require("./chat.catalog");
const { searchFaq, fillPlaceholders } = require("./chat.faq");
const { SEARCH_RESULT_LIMIT } = require("./chat.constants");

const SPECS = [
  {
    name: "search_products",
    auth: false,
    description: "Search active products by words (name, category, color, size, option values) and optional filters. Returns up to 8 products with price range and stock flag. Pass only the product words in query (for example 'পারফিউম' or 'perfume'), not filler words such as 'আছে' or 'দাম'. Use this for every product question; never guess products or prices.",
    handler: async (input, ctx, deps) => {
      const products = await deps.catalog.listProducts();
      const matches = catalogHelpers.filterProducts(products, input);
      const limit = input.limit || SEARCH_RESULT_LIMIT;
      const shown = matches.slice(0, limit);
      shown.forEach((product) => ctx.cards.push(catalogHelpers.productCard(product)));
      return {
        total: matches.length,
        products: shown.map(catalogHelpers.summarizeProduct),
        message: matches.length ? undefined : "No matching product found. Say so honestly and suggest trying other words or a category.",
      };
    },
  },
  {
    name: "get_product_details",
    auth: false,
    description: "Get one product's details: description excerpt, price range, and every variant (variantId, options such as size/color, price, stock). Use a productId returned by search_products.",
    handler: async (input, ctx, deps) => {
      const product = await deps.catalog.getProduct(input.productId);
      if (!product) return { found: false, message: "Product not found or no longer available." };
      ctx.cards.push(catalogHelpers.productCard(product));
      const description = String(product.shortDescription || product.description || "").replace(/\s+/g, " ").trim().slice(0, 300);
      return {
        found: true,
        ...catalogHelpers.summarizeProduct(product),
        description,
        variants: catalogHelpers.variantsForModel(product),
      };
    },
  },
  {
    name: "get_cart",
    auth: false,
    description: "Show the customer's cart with current prices and stock.",
    handler: (input, ctx, deps) => deps.orderService.getCart(ctx),
  },
  {
    name: "add_to_cart",
    auth: false,
    description: "Add a product variant to the customer's cart. Use variantId from get_product_details. Quantity defaults to 1. Works for guests too.",
    handler: (input, ctx, deps) => deps.orderService.addToCart(ctx, input),
  },
  {
    name: "update_cart_item",
    auth: false,
    description: "Change the quantity of a variant already in the cart (1 to 20).",
    handler: (input, ctx, deps) => deps.orderService.updateCartItem(ctx, input),
  },
  {
    name: "remove_cart_item",
    auth: false,
    description: "Remove a variant from the customer's cart.",
    handler: (input, ctx, deps) => deps.orderService.removeCartItem(ctx, input),
  },
  {
    name: "prepare_order",
    auth: false,
    description: "Step 1 of placing an order. Prices the whole cart from the database (items, delivery charge, total) and returns a summary plus a short-lived confirmationToken. Ask for the full address, district and, for guests, the mobile number (customerPhone) first if missing. Then show the summary to the customer and ask for explicit confirmation. Do NOT call confirm_order in this same reply.",
    handler: (input, ctx, deps) => deps.orderService.prepareOrder(ctx, input),
  },
  {
    name: "confirm_order",
    auth: false,
    description: "Step 2 of placing an order. Call ONLY after the customer explicitly confirmed the summary in a new message (for example 'yes', 'confirm', 'হ্যাঁ'). Pass the confirmationToken from prepare_order.",
    handler: (input, ctx, deps) => deps.orderService.confirmOrder(ctx, input),
  },
  {
    name: "list_my_orders",
    auth: true,
    description: "List the logged-in customer's most recent orders (invoice id, status, total, date). Only for logged-in customers.",
    handler: (input, ctx, deps) => deps.orderService.listMyOrders(ctx, input),
  },
  {
    name: "track_order",
    auth: false,
    description: "Get status and items of an order by invoice id. Works for the logged-in customer's orders, and for guests only for orders placed in this chat.",
    handler: (input, ctx, deps) => deps.orderService.trackOrder(ctx, input),
  },
  {
    name: "cancel_order",
    auth: false,
    description: "Cancel an order by invoice id. Only works while the order is pending, and only for the customer's own orders (or, for guests, orders placed in this chat). Confirm with the customer before calling.",
    handler: (input, ctx, deps) => deps.orderService.cancelOrder(ctx, input),
  },
  {
    name: "get_faq",
    auth: false,
    description: "Answer shop FAQs (delivery charge and time, return/exchange, payment, contact). Pass a short topic. Returns matching answers, or the list of topics if nothing matches.",
    handler: async (input, ctx, deps) => {
      const { matches, topics } = searchFaq(deps.faq.entries, input.topic);
      if (!matches.length) return { answers: [], topics };
      const values = await deps.faq.values();
      return {
        answers: matches.slice(0, 5).map((entry) => ({
          question: entry.question,
          answer: fillPlaceholders(entry.answer, values),
        })),
      };
    },
  },
  {
    name: "request_human_handoff",
    auth: false,
    description: "Hand the conversation to a human staff member. Use when the customer asks for an agent, is upset, or has a refund or complaint. Give a short reason.",
    handler: async (input, ctx, deps) => {
      await deps.handoff(ctx, input.reason);
      return { message: "A staff member has been notified and will contact the customer." };
    },
  },
];

const toJsonSchema = (schema) => {
  const { $schema, ...rest } = z.toJSONSchema(schema, { io: "input" });
  return rest;
};

const createToolRegistry = (deps) => {
  const specsByName = new Map(SPECS.map((spec) => [spec.name, spec]));

  // Tool list sent to Claude. Guests never see the customer-only tools at all.
  const definitionsFor = (ctx) =>
    SPECS.filter((spec) => !spec.auth || (ctx.user && ctx.user.phone))
      .map((spec) => ({
        name: spec.name,
        description: spec.description,
        input_schema: toJsonSchema(schemas[spec.name]),
      }));

  // Runs one tool call. Always returns a plain object with an `ok` flag, never throws.
  const run = async (name, rawInput, ctx) => {
    const spec = specsByName.get(name);
    if (!spec) return { ok: false, error: "unknown_tool", message: "Unknown tool." };
    if (spec.auth && !(ctx.user && ctx.user.phone)) {
      return { ok: false, error: "login_required", message: "Customer must log in for this action. Ask them politely to log in." };
    }
    const parsed = schemas[name].safeParse(rawInput ?? {});
    if (!parsed.success) {
      // Report which fields were wrong, without echoing the values back.
      const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join(".") || "(input)"))];
      return { ok: false, error: "invalid_input", message: "Invalid tool input.", fields };
    }
    try {
      const result = await spec.handler(parsed.data, ctx, deps);
      return result && typeof result === "object" && "ok" in result ? result : { ok: true, ...result };
    } catch (error) {
      console.error(JSON.stringify({ scope: "chat_tool", tool: name, error: error.message }));
      return { ok: false, error: "internal", message: "Temporary problem. Ask the customer to try again shortly." };
    }
  };

  return { definitionsFor, run, names: SPECS.map((s) => s.name) };
};

module.exports = { createToolRegistry, SPECS };
