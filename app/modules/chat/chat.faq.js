// FAQ lookup from faq.json. Answers are plain data; placeholders are filled from live prices.
const path = require("path");
const fs = require("fs");

const FAQ_PATH = path.join(__dirname, "faq.json");
const loadEntries = (file = FAQ_PATH) => JSON.parse(fs.readFileSync(file, "utf8")).entries || [];

const norm = (value) => String(value ?? "").trim().toLowerCase();

// Returns the entries whose keywords or question match the topic. With no topic (or no
// match) it returns the list of available topics, so the model can ask the customer which one.
const searchFaq = (entries, topic = "") => {
  const wanted = norm(topic);
  if (!wanted) return { matches: [], topics: entries.map((e) => e.question) };
  const matches = entries.filter((entry) =>
    norm(entry.question).includes(wanted) ||
    wanted.includes(norm(entry.question)) ||
    (entry.keywords || []).some((keyword) => wanted.includes(norm(keyword)) || norm(keyword).includes(wanted)));
  return { matches, topics: entries.map((e) => e.question) };
};

const fillPlaceholders = (text, values) =>
  String(text).replace(/\{(\w+)\}/g, (match, key) => (values[key] !== undefined ? String(values[key]) : match));

module.exports = { loadEntries, searchFaq, fillPlaceholders, FAQ_PATH };
