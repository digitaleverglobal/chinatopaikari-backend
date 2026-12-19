// Optional customer auth for chat: guests pass through with req.chatUser = null; a valid
// customer token sets req.chatUser. An invalid or expired token is rejected with 401 so the
// widget can ask the customer to log in again.
const jwt = require("jsonwebtoken");
const ApiError = require("../../../error/ApiError");

const createOptionalAuth = ({ loadUser }) => async (req, res, next) => {
  try {
    req.chatUser = null;
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!token) return next();

    const verified = jwt.verify(token, process.env.TOKEN_SECRET);
    const user = await loadUser(verified.Id);
    // Only active customer accounts can use cart/order actions; anything else is a guest.
    if (user && user.role === "user" && user.status !== "Inactive") req.chatUser = user;
    return next();
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError || error instanceof jwt.TokenExpiredError) {
      return next(new ApiError(401, "Your session has expired. Please log in again."));
    }
    return next(error);
  }
};

module.exports = { createOptionalAuth };
