const crypto = require("crypto");

/**
 * Server-to-server authentication for callers that are not logged-in users
 * (currently Desk's backend). The caller sends the shared secret in the
 * `X-Service-Key` header; the expected value is read from the environment
 * variable named by `envName` on every request.
 *
 * Fails closed: when the variable is not set the route answers 503, it never
 * lets a request through.
 * @param {string} envName
 */
function serviceKeyAuth(envName) {
  return function requireServiceKey(req, res, next) {
    const expected = process.env[envName];
    if (!expected) {
      return res.status(503).json({ error: "Service key is not configured", code: "not_configured" });
    }
    const given = req.get("x-service-key") || "";
    // Hash both sides so the comparison is constant-time and length-safe.
    const a = crypto.createHash("sha256").update(given).digest();
    const b = crypto.createHash("sha256").update(expected).digest();
    if (!crypto.timingSafeEqual(a, b)) {
      return res.status(401).json({ error: "Invalid service key", code: "unauthorized" });
    }
    return next();
  };
}

module.exports = { serviceKeyAuth };
