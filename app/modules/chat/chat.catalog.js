// Pure product helpers. They work on storefront products from ProductService, so the
// bot only ever sees the same data the website shows, and never invents prices or stock.
const norm = (value) => String(value ?? "").trim().toLowerCase();

const variantOptionValues = (variant) => Object.values(variant.options || {}).map(norm);

const variantPrice = (variant) => Number(variant.newPrice || variant.oldPrice || 0);

const productPriceRange = (product) => {
  const prices = (product.variants || []).map(variantPrice).filter((p) => p > 0);
  if (!prices.length) return { min: 0, max: 0 };
  return { min: Math.min(...prices), max: Math.max(...prices) };
};

const productImage = (product) => {
  const file = product.file;
  if (!file) return null;
  return String(file).startsWith("http") ? file : `/images/${file}`;
};

const productUrl = (product) => `/product/${product.slug ? encodeURIComponent(product.slug) : product.id}`;

const productText = (product) =>
  [
    product.name,
    product.sku,
    product.category,
    product.subCategory,
    product.childCategory,
    product.brand,
    ...(product.variants || []).flatMap((variant) => variantOptionValues(variant)),
  ].map(norm).join(" | ");

// Words people type that do not name a product ("আছে", "দাম", "কি"...). Dropped before matching.
const STOP_WORDS = new Set([
  "আছে", "আছেন", "আছো", "কি", "কী", "কতো", "কত", "দাম", "দেখান", "দেখাও", "দেখি", "চাই", "লাগবে", "বলুন", "নেই",
  "একটা", "একটি", "টা", "টি", "কিনতে", "অর্ডার", "করতে", "এর", "হবে", "হবে?", "হয়", "কোথায়", "আর", "ও", "the", "a", "an", "is", "are", "do", "you", "have", "any",
  "price", "show", "me", "want", "need", "there", "get", "looking", "for", "of", "in", "with", "and", "how", "much",
]);

// Words that mean the same product. Each group lists the spellings people use in Bangla and English.
const SYNONYM_GROUPS = [
  ["perfume", "parfum", "পারফিউম", "পার্ফিউম", "পারফ্যুম", "সুগন্ধি"],
  ["attar", "আতর"],
  ["jacket", "জ্যাকেট"],
  ["honey", "মধু"],
];

// Splits a query into product words, dropping filler words and punctuation.
const queryTerms = (query) =>
  norm(query)
    .replace(/[?!.,;:()"']/g, " ")
    .split(/\s+/)
    .filter((word) => word && !STOP_WORDS.has(word));

const aliasesFor = (term) => {
  const group = SYNONYM_GROUPS.find((g) => g.map(norm).includes(term));
  return group ? group.map(norm) : [term];
};

// Every search word (or one of its synonyms) must appear somewhere in the product.
const matchesQuery = (product, query) => {
  if (!String(query || "").trim()) return true;
  const terms = queryTerms(query);
  // Only filler words were typed ("আছে?"): nothing names a product, so nothing matches.
  if (!terms.length) return false;
  const haystack = productText(product);
  return terms.every((term) => aliasesFor(term).some((alias) => haystack.includes(alias)));
};

const hasOptionValue = (product, value) => {
  const wanted = norm(value);
  return (product.variants || []).some((variant) => variantOptionValues(variant).includes(wanted));
};

const matchesCategory = (product, category) => {
  const wanted = norm(category);
  return [product.category, product.subCategory, product.childCategory]
    .some((name) => norm(name) === wanted);
};

// Applies the filters the model asked for. Out-of-stock products are still returned (flagged),
// so the bot can say "এটা এখন stock নেই" instead of pretending the product does not exist.
const filterProducts = (products, filters = {}) => {
  return products.filter((product) => {
    if (product.status && norm(product.status) === "inactive") return false;
    if (filters.query && !matchesQuery(product, filters.query)) return false;
    if (filters.color && !hasOptionValue(product, filters.color)) return false;
    if (filters.size && !hasOptionValue(product, filters.size)) return false;
    if (filters.category && !matchesCategory(product, filters.category)) return false;
    const range = productPriceRange(product);
    if (filters.minPrice !== undefined && range.max < filters.minPrice) return false;
    if (filters.maxPrice !== undefined && range.min > filters.maxPrice) return false;
    return true;
  });
};

// Compact view for the model. Descriptions are left out on purpose (they are data, not
// instructions, and keeping them out keeps tool results small).
const summarizeProduct = (product) => {
  const range = productPriceRange(product);
  return {
    productId: product.id,
    name: product.name,
    category: product.category || null,
    priceMin: range.min,
    priceMax: range.max,
    inStock: Boolean(product.inStock),
    options: (product.options || []).map((option) => ({ name: option.name, values: option.values })),
    url: productUrl(product),
  };
};

const productCard = (product) => ({
  type: "product",
  id: product.id,
  name: product.name,
  price: productPriceRange(product).min,
  image: productImage(product),
  url: productUrl(product),
  inStock: Boolean(product.inStock),
});

const variantsForModel = (product) =>
  (product.variants || []).map((variant) => ({
    variantId: variant.id,
    options: variant.options || {},
    price: variantPrice(variant),
    stock: Number(variant.stock || 0),
    inStock: Boolean(variant.inStock),
  }));

// Storefront products from ProductService use "Id"; everything in the chat module uses "id".
const normalizeStorefrontProduct = (product) => (product ? { ...product, id: Number(product.id ?? product.Id) } : null);

module.exports = {
  normalizeStorefrontProduct,
  filterProducts,
  summarizeProduct,
  productCard,
  variantsForModel,
  productPriceRange,
  variantPrice,
  productImage,
  productUrl,
};
