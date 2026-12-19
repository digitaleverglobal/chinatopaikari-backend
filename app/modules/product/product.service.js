const { Op, where } = require("sequelize"); // Ensure Op is imported
const paginationHelpers = require("../../../helpers/paginationHelper");
const db = require("../../../models");
const ApiError = require("../../../error/ApiError");
const { publicUrlForFile } = require("../../../helpers/storage");
const {
  normalizeVariantOptions,
  variantOptionKey,
  getVariationOptions,
  variationSalePrice,
  variationRegularPrice,
} = require("../../../shared/productVariants");
const { ProductSearchableFields } = require("./product.constants");
const { parsePrizeIds, getPrizeMap, prizesFor } = require("../scratchCardPrize/scratchCardPrize.service");
const Product = db.product;
const Variation = db.variation;
const SupplierHistory = db.supplierHistory;
const InventoryMaster = db.inventoryMaster;

const productNameSyncModels = [
  { Model: db.purchaseRequisition, reference: "product" },
  { Model: db.receivedProduct, reference: "product" },
  { Model: db.purchaseReturnProduct, reference: "inventory" },
  { Model: db.inTransitProduct, reference: "inventory" },
  { Model: db.returnProduct, reference: "inventory" },
  { Model: db.damageStock, reference: "product" },
  { Model: db.damageProduct, reference: "inventory" },
  { Model: db.damageRepair, reference: "damageStock" },
  { Model: db.damageReparingStock, reference: "product" },
  { Model: db.damageRepaired, reference: "repairingStock" },
];

const parseItems = (value) => {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string") return [];

  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const hasAttribute = (Model, attribute) =>
  Boolean(Model?.rawAttributes?.[attribute]);

const optionalId = (value) => {
  if (value === undefined || value === null || value === "") return null;
  const numberValue = Number(value);
  return Number.isFinite(numberValue) && numberValue > 0 ? numberValue : null;
};

const optionalPrice = (value) => {
  if (value === undefined || value === null || value === "") return null;
  const numberValue = Number(value);
  return Number.isFinite(numberValue) && numberValue >= 0 ? numberValue : null;
};

// A variant image is one of the product images: an existing path, or "new:<i>" meaning
// the i-th file uploaded with this same request.
const resolveVariantImage = (ref, uploadedPaths = []) => {
  const value = String(ref || "").trim();
  if (!value) return null;
  const match = /^new:(\d+)$/.exec(value);
  if (match) return uploadedPaths[Number(match[1])] || null;
  return value.slice(0, 500);
};

// Validates the admin "variations" payload. Returns undefined when the field was not sent.
const parseVariationRows = (raw, uploadedPaths = []) => {
  if (raw === undefined) return undefined;
  let rows = raw;
  if (typeof raw === "string") {
    try { rows = JSON.parse(raw); } catch { throw new ApiError(400, "Invalid variations payload"); }
  }
  if (!Array.isArray(rows)) throw new ApiError(400, "Invalid variations payload");

  const seen = new Set();
  return rows.map((v = {}) => {
    const options = normalizeVariantOptions(v.options);
    const key = variantOptionKey(options);
    if (seen.has(key)) {
      throw new ApiError(400, key ? `Duplicate variant: ${Object.values(options).join(" / ")}` : "Only one variant can have no options");
    }
    seen.add(key);
    return {
      Id:            optionalId(v.Id ?? v.id),
      options,
      colorId:       optionalId(v.colorId),
      colorImage:    resolveVariantImage(v.image ?? v.colorImage, uploadedPaths),
      attribute:     v.attribute || null,
      sku:           v.sku ? String(v.sku).trim() : null,
      availability:  v.availability === "out of stock" ? "out of stock" : "in stock",
      purchasePrice: optionalPrice(v.purchasePrice),
      oldPrice:      optionalPrice(v.oldPrice),
      newPrice:      optionalPrice(v.newPrice),
      stock:         Math.max(0, Math.floor(Number(v.stock) || 0)),
    };
  });
};

// Updates variations in place (keeping their Ids stable for carts and orders),
// creates new ones and soft-deletes the ones that were removed.
const syncProductVariations = async (productId, rows, transaction) => {
  const existing = await Variation.findAll({ where: { productId }, transaction });
  const existingIds = new Set(existing.map((row) => Number(row.Id)));
  const keptIds = new Set();

  for (const { Id, ...values } of rows) {
    if (Id && existingIds.has(Id)) {
      keptIds.add(Id);
      await Variation.update(values, { where: { Id, productId }, transaction });
    } else {
      await Variation.create({ ...values, productId }, { transaction });
    }
  }

  const removedIds = [...existingIds].filter((id) => !keptIds.has(id));
  if (removedIds.length) {
    await Variation.destroy({ where: { productId, Id: { [Op.in]: removedIds } }, transaction });
  }
};

const createSupplierPaymentIfNeeded = async ({
  purchaseEnabled,
  supplierId,
  payAmount,
  purchaseDate,
  productName,
  transaction,
}) => {
  const enabled = purchaseEnabled === true || purchaseEnabled === "true" || purchaseEnabled === "1" || purchaseEnabled === 1;
  const resolvedSupplierId = optionalId(supplierId);
  const amount = Number(payAmount || 0);
  if (!enabled || !SupplierHistory || !resolvedSupplierId || !amount) return null;

  return SupplierHistory.create({
    supplierId: resolvedSupplierId,
    amount,
    status: "Paid",
    date: String(purchaseDate || new Date().toISOString()).slice(0, 10),
    file: productName ? `Product purchase: ${productName}` : null,
  }, transaction ? { transaction } : undefined);
};

const buildJoinedName = (items = []) =>
  items
    .map((item) => String(item?.name || "").trim())
    .filter(Boolean)
    .join(", ");

const renameItemsByReference = (
  items = [],
  referenceIds = [],
  nextName,
  previousNames = [],
) => {
  const idSet = new Set(referenceIds.map((item) => Number(item)));
  const previousNameSet = new Set(
    previousNames.map((item) => String(item || "").trim()).filter(Boolean),
  );
  let changed = false;

  const renamedItems = items.map((item) => {
    const itemProductId = Number(item?.productId ?? item?.receivedId);
    const itemName = String(item?.name || "").trim();
    if (!idSet.has(itemProductId) && !previousNameSet.has(itemName)) {
      return item;
    }

    changed = true;
    return {
      ...item,
      name: nextName,
    };
  });

  return { changed, items: renamedItems };
};

const syncNameRows = async (
  Model,
  referenceIds,
  nextName,
  transaction,
  previousNames = [],
) => {
  if (!Model) return;

  const previousNameSet = new Set(
    previousNames.map((item) => String(item || "").trim()).filter(Boolean),
  );
  if (!referenceIds.length && !previousNameSet.size) return;

  const attributes = ["Id", "name"];
  if (hasAttribute(Model, "productId")) attributes.push("productId");
  if (hasAttribute(Model, "items")) attributes.push("items");

  const rows = await Model.findAll({
    attributes,
    transaction,
    paranoid: false,
  });

  await Promise.all(
    rows.map(async (row) => {
      const rowProductId = Number(row.productId);
      const items = parseItems(row.items);
      const data = {};

      if (items.length) {
        const renamed = renameItemsByReference(
          items,
          referenceIds,
          nextName,
          previousNames,
        );
        if (!renamed.changed) return;

        data.items = renamed.items;
        data.name = buildJoinedName(renamed.items) || nextName;
      } else if (
        referenceIds.includes(rowProductId) ||
        previousNameSet.has(String(row.name || "").trim())
      ) {
        data.name = nextName;
      } else {
        return;
      }

      await row.update(data, { transaction });
    }),
  );
};

const syncProductNameReferences = async (
  productId,
  nextName,
  transaction,
  previousNames = [],
) => {
  const fetchIds = async (Model, where) => {
    if (!Model) return [];
    const rows = await Model.findAll({ attributes: ["Id"], where, transaction, paranoid: false });
    return rows.map((row) => Number(row.Id));
  };

  const [inventoryIds, damageStockIds, repairingStockIds] = await Promise.all([
    fetchIds(InventoryMaster, { productId }),
    fetchIds(db.damageStock, { productId }),
    fetchIds(db.damageReparingStock, { productId }),
  ]);

  if (InventoryMaster) {
    await InventoryMaster.update(
      { name: nextName },
      { where: { productId }, transaction, paranoid: false },
    );
  }

  await Promise.all(
    productNameSyncModels.map(({ Model, reference }) => {
      const referenceIds = {
        damageStock: damageStockIds,
        inventory: inventoryIds,
        product: [productId],
        repairingStock: repairingStockIds,
      }[reference];

      return syncNameRows(
        Model,
        referenceIds || [],
        nextName,
        transaction,
        previousNames,
      );
    }),
  );
};

// URL-safe slug; Bangla-only names give "" and the product is linked by Id instead.
const slugify = (value) =>
  String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 200);

// Product URLs are /product/<slug>, so a taken slug gets a -2, -3, ... suffix.
const uniqueSlug = async (value, exceptId, transaction) => {
  const base = slugify(value);
  if (!base) return null;
  const where = { slug: { [Op.like]: `${base}%` } };
  if (exceptId) where.Id = { [Op.ne]: exceptId };
  const taken = new Set(
    (await Product.findAll({ attributes: ["slug"], where, transaction, raw: true })).map((row) => row.slug),
  );
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
};

const insertIntoDB = async (data, files = []) => {
  const {
    name, slug, sku,
    categoryId, subcategoryId, childcategoryId, brandId,
    productVideo, advanceAmount, stockAlert,
    description, shortDescription,
    metaTitle, metaKeyword, metaDescription,
    giftTitle, giftPrice, prizeIds, giftProductIds,
    bestDeals, freeShipping, status,
    variations: variationsRaw,
    purchaseEnabled, supplierId, payAmount, purchaseDate,
  } = data;

  // collect uploaded image paths
  const imagePaths = files.map(f => f.filename || f.path);

  const payload = {
    name,
    slug:            await uniqueSlug(slug || name),
    sku:             sku             || null,
    categoryId:      categoryId      ? Number(categoryId)      : null,
    subcategoryId:   subcategoryId   ? Number(subcategoryId)   : null,
    childcategoryId: childcategoryId ? Number(childcategoryId) : null,
    brandId:         brandId         ? Number(brandId)         : null,
    productVideo:    productVideo    || null,
    advanceAmount:   advanceAmount   ? Number(advanceAmount)   : null,
    stockAlert:      stockAlert      ? Number(stockAlert)      : null,
    description:     description     || null,
    shortDescription:shortDescription|| null,
    metaTitle:       metaTitle       || null,
    metaKeyword:     metaKeyword     || null,
    metaDescription: metaDescription || null,
    giftTitle:       giftTitle       || null,
    giftPrice:       giftPrice       ? Number(giftPrice)       : null,
    images:          imagePaths.length ? imagePaths : null,
    prizeIds:        parsePrizeIds(prizeIds),
    giftProductIds:  parsePrizeIds(giftProductIds),
    bestDeals:       bestDeals === 'true'    || bestDeals === true,
    freeShipping:    freeShipping === 'true' || freeShipping === true,
    status:          status || "Active",
    date:            new Date().toISOString().slice(0, 10),
  };

  const variationRows = parseVariationRows(variationsRaw, imagePaths);
  const product = await Product.create(payload);

  if (variationRows?.length) {
    await syncProductVariations(product.Id, variationRows);
  }

  await createSupplierPaymentIfNeeded({
    purchaseEnabled,
    supplierId,
    payAmount,
    purchaseDate,
    productName: product.name,
  });

  return product;
};

const getAllFromDB = async (filters, options) => {
  const { page, limit, skip } = paginationHelpers.calculatePagination(options);

  const { searchTerm, startDate, endDate, ...otherFilters } = filters;

  const andConditions = [];

  // ✅ Search by product name or SKU/barcode. MySQL uses LIKE.
  if (searchTerm && searchTerm.trim()) {
    andConditions.push({
      [Op.or]: ProductSearchableFields.map((field) => ({
        [field]: { [Op.like]: `%${searchTerm.trim()}%` },
      })),
    });
  }

  // ✅ Exact filters (e.g. name)
  if (Object.keys(otherFilters).length) {
    andConditions.push(
      ...Object.entries(otherFilters).map(([key, value]) => ({
        [key]: { [Op.eq]: value },
      })),
    );
  }

  // ✅ Date range filter (createdAt)
  if (startDate && endDate) {
    const start = new Date(startDate);
    start.setHours(0, 0, 0, 0);

    const end = new Date(endDate);
    end.setHours(23, 59, 59, 999);

    andConditions.push({
      date: { [Op.between]: [start, end] },
    });
  }

  // ✅ Exclude soft deleted records
  andConditions.push({
    deletedAt: { [Op.is]: null }, // Only include records with deletedAt as null (not deleted)
  });

  const whereConditions = andConditions.length
    ? { [Op.and]: andConditions }
    : {};

  const result = await Product.findAll({
    where: whereConditions,
    offset: skip,
    limit,
    include: [
      {
        model: Variation,
        as: "variations",
      },
    ],
    paranoid: true,
    order: (() => {
      const ALLOWED_SORT_COLUMNS = new Set([
        "createdAt", "updatedAt", "name", "price", "stock",
      ]);
      const ALLOWED_SORT_ORDERS = new Set(["ASC", "DESC"]);
      const col = options.sortBy;
      const ord = (options.sortOrder || "").toUpperCase();
      if (col && ALLOWED_SORT_COLUMNS.has(col) && ALLOWED_SORT_ORDERS.has(ord)) {
        return [[col, ord]];
      }
      return [["createdAt", "DESC"]];
    })(),
  });

  const count = await Product.count({ where: whereConditions });

  return {
    meta: { count, page, limit },
    data: result,
  };
};

const getDataById = async (id) => {
  const result = await Product.findOne({
    where: {
      stockId: id,
    },
    include: [
      {
        model: db.variation,
        as: "variations",
      },
    ],
  });

  return result;
};

const deleteIdFromDB = async (id) => {
  const result = await Product.destroy({
    where: {
      Id: id,
    },
  });

  return result;
};

const updateOneFromDB = async (id, payload, files = []) => {
  const {
    name, slug, sku,
    categoryId, subcategoryId, childcategoryId, brandId,
    productVideo, advanceAmount, stockAlert,
    description, shortDescription,
    metaTitle, metaKeyword, metaDescription,
    giftTitle, giftPrice, prizeIds, giftProductIds,
    bestDeals, freeShipping, status,
    variations: variationsRaw,
    keptImages: keptImagesRaw,
    purchaseEnabled, supplierId, payAmount, purchaseDate,
  } = payload;

  const variationRows = parseVariationRows(variationsRaw, files.map(f => f.filename || f.path));

  return db.sequelize.transaction(async (transaction) => {
    const existingProduct = await Product.findOne({ where: { Id: id }, transaction, lock: transaction.LOCK.UPDATE });
    if (!existingProduct) throw new ApiError(404, "Product not found");

    // merge kept + new image filenames
    let keptImages = [];
    try { keptImages = typeof keptImagesRaw === 'string' ? JSON.parse(keptImagesRaw) : (keptImagesRaw || []); } catch { keptImages = []; }
    const newImagePaths = files.map(f => f.filename || f.path);
    const mergedImages = [...keptImages, ...newImagePaths];

    const data = {
      name,
      slug:            await uniqueSlug(slug || name, Number(id), transaction),
      sku:             sku             || null,
      categoryId:      categoryId      ? Number(categoryId)      : null,
      subcategoryId:   subcategoryId   ? Number(subcategoryId)   : null,
      childcategoryId: childcategoryId ? Number(childcategoryId) : null,
      brandId:         brandId         ? Number(brandId)         : null,
      productVideo:    productVideo    || null,
      stockAlert:      stockAlert      ? Number(stockAlert)      : null,
      description:     description     || null,
      shortDescription:shortDescription|| null,
      metaTitle:       metaTitle       || null,
      metaKeyword:     metaKeyword     || null,
      metaDescription: metaDescription || null,
      images:          mergedImages.length ? mergedImages : null,
      freeShipping:    freeShipping === 'true' || freeShipping === true,
      status:          status || "Active",
    };
    // Fields the admin form no longer (or not yet) sends keep their saved value.
    if (prizeIds !== undefined) data.prizeIds = parsePrizeIds(prizeIds);
    if (giftProductIds !== undefined) data.giftProductIds = parsePrizeIds(giftProductIds);
    if (advanceAmount !== undefined) data.advanceAmount = advanceAmount ? Number(advanceAmount) : null;
    if (giftTitle !== undefined) data.giftTitle = giftTitle || null;
    if (giftPrice !== undefined) data.giftPrice = giftPrice ? Number(giftPrice) : null;
    if (bestDeals !== undefined) data.bestDeals = bestDeals === 'true' || bestDeals === true;

    await Product.update(data, { where: { Id: id }, transaction });

    const nextName = String(name || "").trim();
    const oldName  = String(existingProduct.name || "").trim();
    if (nextName) {
      await syncProductNameReferences(Number(id), nextName, transaction, oldName && oldName !== nextName ? [oldName] : []);
    }

    if (variationRows !== undefined) {
      await syncProductVariations(Number(id), variationRows, transaction);
    }

    await createSupplierPaymentIfNeeded({
      purchaseEnabled,
      supplierId,
      payAmount,
      purchaseDate,
      productName: name || existingProduct.name,
      transaction,
    });

    return { id, updated: true };
  });
};

const getAllFromDBWithoutQuery = async () => {
  const result = await Product.findAll({
    paranoid: true,
    order: [["createdAt", "DESC"]],
  });

  return result;
};

const getReceivedDataById = async (id) => {
  const result = await Product.findOne({
    where: {
      Id: id,
    },
    include: [
      {
        model: db.variation,
        as: "variations",
      },
    ],
  });

  return result;
};

const parseJsonArray = (value) => {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string") return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const getNameMap = async (Model, ids) => {
  const cleanIds = [...new Set(ids.filter(Boolean).map((id) => Number(id)))];
  if (!Model || !cleanIds.length) return new Map();
  const rows = await Model.findAll({
    attributes: ["Id", "name"],
    where: { Id: { [Op.in]: cleanIds } },
    paranoid: true,
    raw: true,
  });
  return new Map(rows.map((row) => [Number(row.Id), row.name]));
};

// Products store uploads as bare file names ("<uuid>.jpg"), while the storefront
// needs a URL. Full URLs, data URIs and paths already starting with "/" pass through.
const toImageUrl = (value) => {
  const image = String(value || "").trim();
  if (!image) return null;
  if (/^(https?:|data:|\/)/i.test(image)) return image;
  return publicUrlForFile(image);
};

const uniqueList = (items) => {
  const seen = new Set();
  return items.filter((item) => {
    if (!item || seen.has(item)) return false;
    seen.add(item);
    return true;
  });
};

// Gift products by Id with their image, price and variants. Inactive products count too:
// a product kept off the shop can still be handed out as a gift.
const getGiftProductMap = async (ids) => {
  const cleanIds = [...new Set(ids.map(Number).filter((id) => id > 0))];
  if (!cleanIds.length) return new Map();
  const products = await Product.findAll({
    where: { Id: { [Op.in]: cleanIds } },
    include: [{ model: Variation, as: "variations" }],
    paranoid: true,
  });
  return new Map(products.map((product) => {
    const plain = product.toJSON();
    const image = toImageUrl([plain.file, ...parseJsonArray(plain.images), ...parseJsonArray(plain.gallery)].find(Boolean));
    const variants = (plain.variations || [])
      .filter((variation) => variationSalePrice(variation) > 0)
      .sort((a, b) => Number(a.Id) - Number(b.Id))
      .map((variation) => {
        const options = getVariationOptions(variation);
        return {
          id: variation.Id,
          label: Object.values(options).join(" / "),
          price: variationSalePrice(variation),
          image: toImageUrl(variation.colorImage),
          inStock: variation.availability !== "out of stock" && Number(variation.stock || 0) > 0,
        };
      });
    const prices = variants.map((variant) => variant.price);
    return [Number(plain.Id), {
      Id: plain.Id,
      name: plain.name,
      image,
      price: prices.length ? Math.min(...prices) : 0,
      variants,
    }];
  }));
};

const giftProductsFor = (giftProductIds, giftProductMap) =>
  (parsePrizeIds(giftProductIds) || []).map((id) => giftProductMap.get(id)).filter(Boolean);

const toStorefrontProduct = (product, maps = {}) => {
  const plain = product.toJSON ? product.toJSON() : product;
  const variations = (plain.variations || [])
    .slice()
    .sort((a, b) => Number(a.Id) - Number(b.Id));
  const images = uniqueList([
    plain.file,
    ...parseJsonArray(plain.images),
    ...parseJsonArray(plain.gallery),
  ].map(toImageUrl).filter(Boolean));

  const variants = variations.map((variation) => {
    const colorName = maps.colors?.get(Number(variation.colorId)) || null;
    const stock = Number(variation.stock || 0);
    return {
      id: variation.Id,
      options: getVariationOptions(variation, colorName),
      sku: variation.sku || null,
      image: toImageUrl(variation.colorImage),
      oldPrice: variationRegularPrice(variation),
      newPrice: variationSalePrice(variation),
      stock,
      availability: variation.availability || null,
      inStock: variation.availability !== "out of stock" && stock > 0,
    };
  });

  // Option groups in first-seen order, e.g. [{ name: "Volume", values: ["3ml", "6ml"] }]
  const optionGroups = new Map();
  variants.forEach(({ options }) => {
    Object.entries(options).forEach(([name, value]) => {
      if (!optionGroups.has(name)) optionGroups.set(name, []);
      const values = optionGroups.get(name);
      if (!values.includes(value)) values.push(value);
    });
  });

  const priced = variants.filter((variant) => variant.newPrice > 0);
  const available = priced.filter((variant) => variant.inStock);
  // Default price shown on cards: the cheapest in-stock variant.
  const defaultVariant = (available.length ? available : priced)
    .reduce((best, variant) => (!best || variant.newPrice < best.newPrice ? variant : best), null);
  const newPrice = defaultVariant?.newPrice || 0;
  const oldPrice = defaultVariant?.oldPrice || newPrice;
  const discount = oldPrice > newPrice && newPrice > 0
    ? Math.round(((oldPrice - newPrice) / oldPrice) * 100)
    : 0;
  const salePrices = priced.map((variant) => variant.newPrice);
  const stock = variants.reduce((sum, variant) => sum + (variant.inStock ? variant.stock : 0), 0);

  return {
    Id: plain.Id,
    name: plain.name,
    category: maps.categories?.get(Number(plain.categoryId)) || null,
    categoryId: plain.categoryId,
    subCategory: maps.subcategories?.get(Number(plain.subcategoryId)) || null,
    subCategoryId: plain.subcategoryId,
    childCategory: maps.childcategories?.get(Number(plain.childcategoryId)) || null,
    childCategoryId: plain.childcategoryId,
    sale_price: newPrice,
    original_price: oldPrice,
    price_min: salePrices.length ? Math.min(...salePrices) : newPrice,
    price_max: salePrices.length ? Math.max(...salePrices) : newPrice,
    discount,
    quantity: stock,
    file: images[0] || null,
    gallery: images,
    description: plain.description || null,
    shortDescription: plain.shortDescription || null,
    features: plain.shortDescription ? [plain.shortDescription] : parseJsonArray(plain.features),
    options: [...optionGroups].map(([name, values]) => ({ name, values })),
    variants,
    sku: plain.sku,
    // Slugs shared by older products are left out so each link opens the right one.
    slug: plain.slug && !maps.sharedSlugs?.has(plain.slug) ? plain.slug : null,
    brand: maps.brands?.get(Number(plain.brandId)) || null,
    productVideo: plain.productVideo || null,
    metaTitle: plain.metaTitle || null,
    metaKeyword: plain.metaKeyword || null,
    metaDescription: plain.metaDescription || null,
    freeShipping: Boolean(plain.freeShipping),
    prizes: maps.prizes ? prizesFor(plain.prizeIds, maps.prizes) : [],
    giftProducts: maps.giftProducts ? giftProductsFor(plain.giftProductIds, maps.giftProducts) : [],
    inStock: stock > 0,
    status: plain.status,
  };
};

// Slugs used by more than one live product (saved before slugs were made unique).
const getSharedSlugs = async (slugs) => {
  const clean = [...new Set(slugs.filter(Boolean))];
  if (!clean.length) return new Set();
  const rows = await Product.findAll({
    attributes: ["slug", [db.sequelize.fn("COUNT", db.sequelize.col("Id")), "count"]],
    where: { slug: { [Op.in]: clean }, status: { [Op.ne]: "Inactive" } },
    group: ["slug"],
    paranoid: true,
    raw: true,
  });
  return new Set(rows.filter((row) => Number(row.count) > 1).map((row) => row.slug));
};

const getStorefrontProducts = async (options = {}) => {
  const page = Math.max(Number(options.page) || 1, 1);
  const limit = Math.min(Math.max(Number(options.limit) || 200, 1), 500);
  const skip = (page - 1) * limit;
  const searchTerm = String(options.searchTerm || "").trim();

  const andConditions = [{ status: { [Op.ne]: "Inactive" } }];
  if (searchTerm) {
    andConditions.push({
      [Op.or]: ProductSearchableFields.map((field) => ({
        [field]: { [Op.like]: `%${searchTerm}%` },
      })),
    });
  }
  const whereConditions = { [Op.and]: andConditions };

  const [total, products] = await Promise.all([
    Product.count({ where: whereConditions, paranoid: true }),
    Product.findAll({
      where: whereConditions,
      include: [{ model: Variation, as: "variations" }],
      paranoid: true,
      order: [["createdAt", "DESC"]],
      limit,
      offset: skip,
    }),
  ]);

  const variationColorIds = products.flatMap((product) =>
    (product.variations || []).map((variation) => variation.colorId),
  );

  const [categories, subcategories, childcategories, colors, prizes, brands, sharedSlugs, giftProducts] = await Promise.all([
    getNameMap(db.category, products.map((product) => product.categoryId)),
    getNameMap(db.subcategory, products.map((product) => product.subcategoryId)),
    getNameMap(db.childcategory, products.map((product) => product.childcategoryId)),
    getNameMap(db.color, variationColorIds),
    getPrizeMap(products.flatMap((product) => parsePrizeIds(product.prizeIds) || [])),
    getNameMap(db.brand, products.map((product) => product.brandId)),
    getSharedSlugs(products.map((product) => product.slug)),
    getGiftProductMap(products.flatMap((product) => parsePrizeIds(product.giftProductIds) || [])),
  ]);

  return {
    products: products.map((product) =>
      toStorefrontProduct(product, { categories, subcategories, childcategories, colors, prizes, brands, sharedSlugs, giftProducts }),
    ),
    meta: { total, page, limit },
  };
};

// Accepts the numeric Id (old links) or the product slug.
const getStorefrontProductById = async (idOrSlug) => {
  const key = String(idOrSlug || "").trim();
  const product = await Product.findOne({
    where: {
      ...(/^\d+$/.test(key) ? { Id: Number(key) } : { slug: key }),
      status: { [Op.ne]: "Inactive" },
    },
    include: [{ model: Variation, as: "variations" }],
    order: [["Id", "ASC"]],
    paranoid: true,
  });
  if (!product) return null;

  const variationColorIds = (product.variations || []).map((variation) => variation.colorId);
  const [categories, subcategories, childcategories, colors, prizes, brands, sharedSlugs, giftProducts] = await Promise.all([
    getNameMap(db.category, [product.categoryId]),
    getNameMap(db.subcategory, [product.subcategoryId]),
    getNameMap(db.childcategory, [product.childcategoryId]),
    getNameMap(db.color, variationColorIds),
    getPrizeMap(parsePrizeIds(product.prizeIds) || []),
    getNameMap(db.brand, [product.brandId]),
    getSharedSlugs([product.slug]),
    getGiftProductMap(parsePrizeIds(product.giftProductIds) || []),
  ]);

  return toStorefrontProduct(product, { categories, subcategories, childcategories, colors, prizes, brands, sharedSlugs, giftProducts });
};

const ProductService = {
  getAllFromDB,
  insertIntoDB,
  deleteIdFromDB,
  updateOneFromDB,
  getDataById,
  getReceivedDataById,
  getStorefrontProducts,
  getStorefrontProductById,
  getAllFromDBWithoutQuery,
};

module.exports = ProductService;
