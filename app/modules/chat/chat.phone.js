// Orders are linked to customers by phone number (orders have no user id). Two numbers belong
// to the same customer when their last 10 digits match, so "+8801712345678" and "01712345678" match.
const digitsOnly = (value) => String(value ?? "").replace(/\D/g, "");

const phoneKey = (value) => {
  const digits = digitsOnly(value);
  return digits.length >= 10 ? digits.slice(-10) : "";
};

const samePhone = (a, b) => {
  const left = phoneKey(a);
  return Boolean(left) && left === phoneKey(b);
};

// A Bangladeshi mobile number as 11 digits starting 01 (the +880 country code is accepted).
// Returns null when the value is not a valid mobile number.
const normalizeBdPhone = (value) => {
  let digits = digitsOnly(value);
  if (digits.length === 13 && digits.startsWith("880")) digits = digits.slice(2);
  return digits.length === 11 && digits.startsWith("01") ? digits : null;
};

module.exports = { phoneKey, samePhone, normalizeBdPhone };
