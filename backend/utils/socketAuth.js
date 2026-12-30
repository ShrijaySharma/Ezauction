import crypto from 'crypto';

// The browser connects its socket directly to the API host, where the login
// cookie may not be sent. So a logged-in admin first fetches a short-lived token
// over HTTP and presents it when connecting. The signing key is random per server
// start; clients fetch a new token on every (re)connect.
const KEY = crypto.randomBytes(32);
const TOKEN_TTL_MS = 2 * 60 * 1000;

const sign = (payload) => crypto.createHmac('sha256', KEY).update(payload).digest('base64url');

export function createAdminSocketToken(auctionId) {
    const payload = Buffer.from(JSON.stringify({ a: String(auctionId), e: Date.now() + TOKEN_TTL_MS })).toString('base64url');
    return `${payload}.${sign(payload)}`;
}

export function isValidAdminSocketToken(token, auctionId) {
    if (typeof token !== 'string') return false;
    const [payload, signature] = token.split('.');
    if (!payload || !signature) return false;
    const given = Buffer.from(signature);
    const expected = Buffer.from(sign(payload));
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return false;
    try {
        const { a, e } = JSON.parse(Buffer.from(payload, 'base64url').toString());
        return a === String(auctionId) && Date.now() < e;
    } catch {
        return false;
    }
}
