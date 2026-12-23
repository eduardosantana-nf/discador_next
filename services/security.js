const crypto = require('crypto');

const SESSION_COOKIE_NAME = 'nf_dialer_session';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 horas

function getMasterKey() {
  const secret =
    process.env.APP_ENCRYPTION_KEY ||
    process.env.DATABASE_URL ||
    'nextfit-dialer-fallback-dev-key-configure-app-encryption-key';
  return crypto.createHash('sha256').update(String(secret)).digest();
}

const MASTER_KEY = getMasterKey();

function hashToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

function generateSessionToken() {
  return crypto.randomBytes(32).toString('hex');
}

function parseCookies(req) {
  const header = req.headers?.cookie || '';
  const map = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) map[k] = decodeURIComponent(v);
  }
  return map;
}

function setSessionCookie(res, token) {
  const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.RENDER);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`
  ];
  if (process.env.RENDER) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res) {
  const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.RENDER);
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0'
  ];
  if (process.env.RENDER) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) return String(forwarded).split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

// Headers de segurança ajustados para liberar Microfone e Webphone Sonax
function securityHeadersMiddleware(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; " +
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://webphone2.sonax.cloud https://*.sonax.cloud https://*.sonax.net.br https://cdnjs.cloudflare.com blob:; " +
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://webphone2.sonax.cloud https://*.sonax.cloud https://cdnjs.cloudflare.com; " +
    "font-src 'self' data: https://fonts.gstatic.com; " +
    "img-src 'self' data: https://webphone2.sonax.cloud https://*.sonax.cloud https://*.sonax.net.br; " +
    "media-src 'self' blob: mediastream: https://webphone2.sonax.cloud https://*.sonax.cloud https://*.sonax.net.br https://www.doubango.org; " +
    "worker-src 'self' blob:; " +
    "connect-src 'self' https://webphone2.sonax.cloud https://*.sonax.cloud https://*.sonax.net.br wss://ws-sip.sonax.net.br wss://*.sonax.net.br wss://*.sonax.cloud; " +
    "frame-ancestors 'none';"
  );

  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const origin = req.headers.origin;
    const host = req.headers.host;
    if (origin && host) {
      try {
        const originHost = new URL(origin).host;
        if (originHost !== host) {
          return res.status(403).json({ error: 'Origem da requisição não autorizada (CSRF blocked).' });
        }
      } catch {
        return res.status(403).json({ error: 'Cabeçalho Origin inválido.' });
      }
    }
  }

  next();
}

function createRateLimiter({ windowMs, maxRequests, message }) {
  const hits = new Map();

  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits.entries()) {
      if (now > entry.resetAt) hits.delete(key);
    }
  }, Math.max(windowMs, 60000)).unref();

  return (req, res, next) => {
    const ip = getClientIp(req);
    const now = Date.now();
    let entry = hits.get(ip);

    if (!entry || now > entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(ip, entry);
    }

    entry.count++;
    if (entry.count > maxRequests) {
      const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        error: message || `Muitas tentativas. Aguarde ${retryAfter}s e tente novamente.`
      });
    }

    next();
  };
}

module.exports = {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  MASTER_KEY,
  hashToken,
  generateSessionToken,
  parseCookies,
  setSessionCookie,
  clearSessionCookie,
  getClientIp,
  securityHeadersMiddleware,
  createRateLimiter
};