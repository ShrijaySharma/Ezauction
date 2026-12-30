// Slows down password guessing. Limits are per username, never per network alone,
// so captains sharing one venue Wi-Fi cannot lock each other out.
const WINDOW_MS = 10 * 60 * 1000;
const MAX_PER_USER_AND_IP = 8;
const MAX_PER_USER = 40; // backstop if the caller fakes its IP
const attempts = new Map(); // key → { count, resetAt }

function hit(key, now) {
    let entry = attempts.get(key);
    if (!entry || now >= entry.resetAt) {
        entry = { count: 0, resetAt: now + WINDOW_MS };
        attempts.set(key, entry);
    }
    entry.count += 1;
    return entry;
}

export function loginRateLimit(req, res, next) {
    const username = String(req.body?.username || '').trim().toLowerCase().slice(0, 100);
    if (!username) return next();

    const now = Date.now();
    if (attempts.size > 5000) {
        for (const [key, entry] of attempts) if (now >= entry.resetAt) attempts.delete(key);
    }

    const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.ip || 'unknown';
    const userKey = username;
    const pairKey = `${userKey}|${ip}`;

    // Counted up front so parallel guesses cannot slip through; given back below
    // unless the password was actually wrong.
    const pair = hit(pairKey, now);
    const user = hit(userKey, now);
    const blocked = pair.count > MAX_PER_USER_AND_IP ? pair : user.count > MAX_PER_USER ? user : null;
    if (blocked) {
        const seconds = Math.ceil((blocked.resetAt - now) / 1000);
        res.set('Retry-After', String(seconds));
        return res.status(429).json({
            error: `Too many wrong attempts. Please try again in ${Math.ceil(seconds / 60)} minute(s).`
        });
    }

    res.on('finish', () => {
        if (res.statusCode === 401) return;
        if (res.statusCode < 400) attempts.delete(pairKey);
        else pair.count = Math.max(0, pair.count - 1);
        user.count = Math.max(0, user.count - 1);
    });
    next();
}
