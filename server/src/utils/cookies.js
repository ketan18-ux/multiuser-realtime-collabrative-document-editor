/**
 * Minimal Cookie header parser. Express routes use cookie-parser; this helper
 * exists for contexts without Express middleware, e.g. authenticating a future
 * WebSocket upgrade request (`authService.authenticateCookieHeader`).
 */
export function parseCookieHeader(header) {
  const cookies = {};
  if (typeof header !== 'string' || header.length === 0) return cookies;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const name = part.slice(0, index).trim();
    if (!name || name in cookies) continue;
    let value = part.slice(index + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      cookies[name] = value;
    }
  }
  return cookies;
}

/** Cookie attributes for the session cookie. `maxAge` is omitted for browser-session cookies. */
export function sessionCookieOptions(authConfig, { maxAgeMs } = {}) {
  const options = {
    httpOnly: true,
    secure: authConfig.cookieSecure,
    sameSite: authConfig.cookieSameSite,
    path: '/',
  };
  if (maxAgeMs) options.maxAge = maxAgeMs;
  return options;
}
