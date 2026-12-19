// A card's first prize stays in `prize` (filters, customer tracking); any further
// ones an admin adds go in `extraPrizes`. Some drivers return JSON as a string.
const prizeNames = (card) => {
  let extra = card.extraPrizes;
  if (typeof extra === "string") {
    try { extra = JSON.parse(extra); } catch { extra = []; }
  }
  return [card.prize, ...(Array.isArray(extra) ? extra : [])].filter(Boolean);
};

module.exports = { prizeNames };
