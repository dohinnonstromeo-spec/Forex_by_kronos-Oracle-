export function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function bodyError(message, statusCode, publicCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  if (publicCode) error.publicCode = publicCode;
  return error;
}

export function createReadBody({ maxBodyBytes, bodyReadTimeoutMs }) {
  if (!Number.isInteger(maxBodyBytes) || maxBodyBytes < 1 || !Number.isFinite(bodyReadTimeoutMs) || bodyReadTimeoutMs < 1) {
    throw new TypeError("invalid_http_body_limits");
  }
  return async function readBody(req) {
    const declaredLength = Number(req.headers["content-length"]);
    if (Number.isFinite(declaredLength) && declaredLength > maxBodyBytes) throw bodyError("payload_too_large", 413);
    const chunks = [];
    let total = 0;
    const timeout = setTimeout(() => req.destroy(bodyError("request_body_timeout", 408)), bodyReadTimeoutMs);
    timeout.unref?.();
    try {
      for await (const chunk of req) {
        total += chunk.length;
        if (total > maxBodyBytes) throw bodyError("payload_too_large", 413);
        chunks.push(chunk);
      }
    } finally {
      clearTimeout(timeout);
    }
    const raw = Buffer.concat(chunks).toString("utf8");
    if (!raw) return {};
    try { return JSON.parse(raw); }
    catch { throw bodyError("invalid_json", 400, "invalid_json"); }
  };
}
