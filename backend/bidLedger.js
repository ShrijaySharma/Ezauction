import { supabase } from './supabaseClient.js';
import { getAuctionState } from './auctionState.js';

// ─── Single live-bid record (per auction) ────────────────────────────────────
// Every bid on the current player — owner, admin (socket or HTTP) and anonymous —
// goes into this one ordered list, so all screens and routes agree on the highest
// bid. Owner bids are also saved to the `bids` table; after a server restart the
// list is rebuilt from there on first use.
//
// Entry: { bid, dbId, persist }
//   bid     – the object sent to clients (team_id is null for anonymous bids)
//   dbId    – id of the matching `bids` row, or null if memory-only
//   persist – promise of an in-flight insert, or null

const ledgers = new Map();   // auctionId → { playerId, entries[] }
const hydrating = new Map(); // auctionId → { playerId, promise }

// Auctions where a sale / player switch is being processed. Bids are refused
// meanwhile so a late bid can never land on the wrong player.
export const saleLocks = new Set();
export const isSaleInProgress = (auctionId) => saleLocks.has(auctionId);
export const SALE_IN_PROGRESS_MESSAGE = 'This player is being closed. Please wait for the next player.';

/** Start an empty ledger for playerId, or forget the ledger when playerId is null. */
export function resetBidLedger(auctionId, playerId = null) {
    const key = String(auctionId);
    hydrating.delete(key);
    if (playerId == null) ledgers.delete(key);
    else ledgers.set(key, { playerId: Number(playerId), entries: [] });
}

async function readLedgerFromDb(auctionId, playerId) {
    const { data: bids, error } = await supabase
        .from('bids')
        .select('*')
        .eq('player_id', playerId)
        .eq('auction_id', auctionId)
        .order('amount', { ascending: true });
    if (error) throw error;

    const names = {};
    const teamIds = [...new Set((bids || []).map(b => b.team_id).filter(Boolean))];
    if (teamIds.length > 0) {
        const { data: teams } = await supabase
            .from('teams').select('id, name').in('id', teamIds).eq('auction_id', auctionId);
        (teams || []).forEach(t => { names[t.id] = t.name; });
    }
    return {
        playerId: Number(playerId),
        entries: (bids || []).map(b => ({
            bid: { ...b, amount: Number(b.amount), team_name: names[b.team_id] ?? null },
            dbId: b.id,
            persist: null
        }))
    };
}

/** Make sure the ledger for the current player is in memory (reads the DB only once). */
export async function ensureBidLedger(auctionId, playerId) {
    const key = String(auctionId);
    const pid = Number(playerId);
    const isCurrent = () => Number(getAuctionState(auctionId)?.current_player_id) === pid;

    const existing = ledgers.get(key);
    if (existing && existing.playerId === pid) return existing;
    if (!isCurrent()) return { playerId: pid, entries: [] }; // never overwrite the live ledger

    const running = hydrating.get(key);
    if (running && running.playerId === pid) return running.promise;

    const job = { playerId: pid, promise: null };
    hydrating.set(key, job);
    job.promise = readLedgerFromDb(auctionId, pid).then(
        (ledger) => {
            if (hydrating.get(key) !== job || !isCurrent()) {
                const live = ledgers.get(key);
                return live && live.playerId === pid ? live : { playerId: pid, entries: [] };
            }
            hydrating.delete(key);
            ledgers.set(key, ledger);
            return ledger;
        },
        (err) => {
            if (hydrating.get(key) === job) hydrating.delete(key);
            throw err;
        }
    );
    return job.promise;
}

function entriesFor(auctionId, playerId) {
    const ledger = ledgers.get(String(auctionId));
    return ledger && ledger.playerId === Number(playerId) ? ledger.entries : [];
}

export function getTopEntry(auctionId, playerId) {
    const entries = entriesFor(auctionId, playerId);
    return entries.length > 0 ? entries[entries.length - 1] : null;
}

/** Highest bid right now (synchronous; call ensureBidLedger first). */
export function getTopBid(auctionId, playerId) {
    return getTopEntry(auctionId, playerId)?.bid ?? null;
}

export function getPreviousBid(auctionId, playerId) {
    const entries = entriesFor(auctionId, playerId);
    return entries.length > 1 ? entries[entries.length - 2].bid : null;
}

/** Load if needed, then return the highest bid. */
export async function getLiveHighestBid(auctionId, playerId) {
    const ledger = await ensureBidLedger(auctionId, playerId);
    return ledger.entries.length > 0 ? ledger.entries[ledger.entries.length - 1].bid : null;
}

export function pushBid(auctionId, playerId, bid) {
    const entry = { bid, dbId: null, persist: null };
    entriesFor(auctionId, playerId).push(entry);
    return entry;
}

export function removeEntry(auctionId, playerId, entry) {
    const entries = entriesFor(auctionId, playerId);
    const index = entries.indexOf(entry);
    if (index !== -1) entries.splice(index, 1);
}

/** Save an entry to the `bids` table. Throws if the insert fails. */
export function persistEntry(auctionId, playerId, entry) {
    const job = (async () => {
        const { data, error } = await supabase
            .from('bids')
            .insert([{
                auction_id: auctionId,
                player_id: playerId,
                team_id: entry.bid.team_id,
                amount: entry.bid.amount,
                timestamp: new Date()
            }])
            .select()
            .single();
        if (error) throw error;
        entry.dbId = data.id;
        return data;
    })();
    entry.persist = job.catch(() => {}).finally(() => { entry.persist = null; });
    return job;
}

/** Wait for in-flight saves so a following DELETE cannot miss a row. */
export async function settleLedger(auctionId, playerId) {
    await Promise.all(entriesFor(auctionId, playerId).map(e => e.persist).filter(Boolean));
}
