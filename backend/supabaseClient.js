import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Load env vars
dotenv.config({ path: join(__dirname, '.env') });

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_KEY;

if (!supabaseUrl || !supabaseKey) {
    console.error('❌ Supabase URL or Key missing in .env');
}

// Custom fetch with fast-fail timeout + safe automatic retries for reads.
// - Read queries (GET/HEAD, excluding /storage/v1/) use a 6s timeout and retry
//   up to 2 times on transient network/abort/502-504 errors so a dead keep-alive
//   socket recovers in ~250ms instead of hanging until browser 20s timeout.
// - Write mutations (POST/PATCH/PUT/DELETE) NEVER retry blindly (zero risk of
//   double-bidding or double-deduction) and keep generous 20s-30s headroom.
// - Storage uploads keep generous timeout so 600s bulk photo import is unaffected.
const READ_TIMEOUT_MS = 6_000;
const WRITE_TIMEOUT_MS = 30_000;
const STORAGE_TIMEOUT_MS = 30_000;
const MAX_READ_ATTEMPTS = 3;

function combineSignals(signalA, signalB) {
    if (!signalA) return signalB;
    if (typeof AbortSignal.any === 'function') {
        return AbortSignal.any([signalA, signalB]);
    }
    const combined = new AbortController();
    const forwardAbort = () => combined.abort();
    if (signalA.aborted) combined.abort();
    else signalA.addEventListener('abort', forwardAbort, { once: true });
    signalB.addEventListener('abort', forwardAbort, { once: true });
    return combined.signal;
}

async function fetchWithTimeout(url, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const urlStr = String(url);
    const isStorage = urlStr.includes('/storage/v1/');
    const isSafeRead = (method === 'GET' || method === 'HEAD') && !isStorage;
    const timeoutMs = isStorage ? STORAGE_TIMEOUT_MS : (isSafeRead ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS);
    const maxAttempts = isSafeRead ? MAX_READ_ATTEMPTS : 1;

    let lastError;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (options.signal?.aborted) {
            throw options.signal.reason || new Error('Aborted');
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await fetch(url, {
                ...options,
                signal: combineSignals(options.signal, controller.signal)
            });
            clearTimeout(timer);

            // Retry transient gateway hiccups on idempotent reads only
            if (isSafeRead && attempt < maxAttempts && [502, 503, 504].includes(response.status)) {
                await new Promise(r => setTimeout(r, 100 * attempt));
                continue;
            }
            return response;
        } catch (err) {
            clearTimeout(timer);
            lastError = err;
            if (options.signal?.aborted || !isSafeRead || attempt >= maxAttempts) {
                throw err;
            }
            await new Promise(r => setTimeout(r, 100 * attempt));
        }
    }
    throw lastError;
}

export const supabase = createClient(supabaseUrl, supabaseKey, {
    global: { fetch: fetchWithTimeout }
});

export function getDb() {
    return supabase;
}
