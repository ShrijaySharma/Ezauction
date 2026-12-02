import { supabase } from './supabaseClient.js';

// ─── Per-auction state caches (Map keyed by auctionId) ───────────────────────
const auctionStateCaches = new Map();        // auctionId → auction_state row
const tradingWindowStates = new Map();       // auctionId → { isOpen, trades[] }
const adminAnonymousBids = new Map();        // auctionId → { amount, playerId }
const currentPlayerCaches = new Map();       // auctionId → current player object (full row)
const teamBudgetCaches = new Map();          // auctionId → Map(teamId → { budget, name, logo })
const teamCacheVersions = new Map();         // auctionId → monotonic counter guarding warmTeamCache
const pendingPlayersCaches = new Map();      // auctionId → players[] (AVAILABLE/UNSOLD, used to skip DB query in Phase 6)
const pendingCacheVersions = new Map();      // auctionId → monotonic counter preventing stale warm overwrites

function bumpTeamCacheVersion(auctionId) {
    const key = String(auctionId);
    teamCacheVersions.set(key, (teamCacheVersions.get(key) || 0) + 1);
}

// Internal: warm team budget cache (fire-and-forget, non-blocking)
async function warmTeamCache(auctionId) {
    const key = String(auctionId);
    const startVersion = teamCacheVersions.get(key) || 0;
    try {
        const { data: teams } = await supabase.from('teams').select('id, budget, name, logo').eq('auction_id', auctionId);
        // Discard stale snapshot if a budget mutation occurred while DB query was in flight
        if ((teamCacheVersions.get(key) || 0) !== startVersion) return;
        if (teams && teams.length > 0) {
            if (!teamBudgetCaches.has(key)) teamBudgetCaches.set(key, new Map());
            const map = teamBudgetCaches.get(key);
            teams.forEach(t => {
                if (!map.has(String(t.id))) {
                    map.set(String(t.id), { budget: t.budget, name: t.name, logo: t.logo });
                }
            });
        }
    } catch (e) { /* non-critical — mark-player falls back to DB */ }
}

function defaultAuctionState(auctionId) {
    return {
        auction_id: auctionId,
        status: 'STOPPED',
        current_player_id: null,
        bidding_locked: 0,
        bid_increment_1: 500,
        bid_increment_2: 1000,
        bid_increment_3: 5000,
        max_players_per_team: 10,
        enforce_max_bid: 0,
        sequential_mode: 0,
        sequential_last_serial: null,
        category_queue: null,
        category_slot_index: 0,
        category_slot_served: 0,
        updated_at: new Date()
    };
}

/**
 * Initializes or refreshes the auction state cache for a specific auction.
 * Call this on server startup (for all active auctions) and after any state mutation.
 */
export async function refreshAuctionState(auctionId) {
    try {
        // Fetch auction_state and broadcast_config in parallel (saves one DB round-trip)
        const [
            { data, error },
            { data: aData }
        ] = await Promise.all([
            supabase.from('auction_state').select('*').eq('auction_id', auctionId).maybeSingle(),
            supabase.from('auctions').select('broadcast_config').eq('id', auctionId).maybeSingle()
        ]);

        if (error) {
            console.error(`[Cache:${auctionId}] Error refreshing auction state:`, error);
            return;
        }

        if (data) {
            // Also merge persistent category queue state from auctions.broadcast_config if present
            let categoryQueue = data.category_queue ?? null;
            let slotIndex = data.category_slot_index ?? 0;
            let slotServed = data.category_slot_served ?? 0;

            const bCfg = aData?.broadcast_config || {};
            if (bCfg.category_queue !== undefined) categoryQueue = bCfg.category_queue;
            if (bCfg.category_slot_index !== undefined) slotIndex = bCfg.category_slot_index;
            if (bCfg.category_slot_served !== undefined) slotServed = bCfg.category_slot_served;

            auctionStateCaches.set(auctionId, {
                ...data,
                category_queue: categoryQueue,
                category_slot_index: slotIndex,
                category_slot_served: slotServed,
                broadcast_config: bCfg
            });
            // Warm team budget cache in background — non-blocking, no await
            if (!teamBudgetCaches.has(String(auctionId))) warmTeamCache(auctionId);
        } else {
            // Create it if missing
            console.warn(`[Cache:${auctionId}] Auction state not found. Initializing...`);
            const defaults = defaultAuctionState(auctionId);
            const { data: insertedState, error: insertError } = await supabase
                .from('auction_state')
                .insert([defaults])
                .select()
                .single();
            if (insertError) {
                console.error(`[Cache:${auctionId}] Error creating initial state:`, insertError);
            } else {
                auctionStateCaches.set(auctionId, insertedState);
            }
        }
    } catch (err) {
        console.error(`[Cache:${auctionId}] Unexpected error in refreshAuctionState:`, err);
    }
}

/**
 * Refresh all active auctions on server startup.
 */
export async function refreshAllAuctionStates() {
    try {
        const { data: auctions, error } = await supabase
            .from('auctions')
            .select('id')
            .eq('status', 'active');

        if (error) {
            console.error('[Cache] Error loading active auctions:', error);
            return;
        }

        if (!auctions || auctions.length === 0) {
            console.log('[Cache] No active auctions found on startup.');
            return;
        }

        await Promise.all(auctions.map(a => refreshAuctionState(a.id)));
        console.log(`[Cache] Loaded auction states for: ${auctions.map(a => a.id).join(', ')}`);
    } catch (err) {
        console.error('[Cache] Error in refreshAllAuctionStates:', err);
    }
}

/**
 * Returns whether cached auction state exists for a specific auction.
 */
export function hasAuctionState(auctionId) {
    return auctionStateCaches.has(auctionId);
}

/**
 * Returns the cached auction state for a specific auction.
 */
export function getAuctionState(auctionId) {
    return auctionStateCaches.get(auctionId) ?? defaultAuctionState(auctionId);
}

// ─── Trading Window State (per auction) ──────────────────────────────────────

export function getTradingWindowState(auctionId) {
    return tradingWindowStates.get(auctionId) ?? { isOpen: false, trades: [] };
}

export function setTradingWindowState(auctionId, newState) {
    const current = getTradingWindowState(auctionId);
    tradingWindowStates.set(auctionId, { ...current, ...newState });
}

export function addTradeToWindow(auctionId, trade) {
    const current = getTradingWindowState(auctionId);
    tradingWindowStates.set(auctionId, {
        ...current,
        trades: [trade, ...current.trades]
    });
}

export function resetTradingWindowState(auctionId) {
    tradingWindowStates.set(auctionId, { isOpen: false, trades: [] });
}

// ─── Admin Anonymous Bid (per auction, in-memory only) ────────────────────────

export function getAdminAnonymousBid(auctionId) {
    return adminAnonymousBids.get(auctionId) ?? { amount: 0, playerId: null };
}

export function setAdminAnonymousBid(auctionId, amount, playerId) {
    adminAnonymousBids.set(auctionId, { amount, playerId });
}

export function clearAdminAnonymousBid(auctionId) {
    adminAnonymousBids.set(auctionId, { amount: 0, playerId: null });
}

// ─── In-Memory Virtual Bid Stack (per auction, for optimistic admin bidding) ──
const auctionBidStacks = new Map(); // auctionId → Array of virtual bids

export function pushVirtualBid(auctionId, bid) {
    const stack = auctionBidStacks.get(auctionId) || [];
    stack.push(bid);
    auctionBidStacks.set(auctionId, stack);
}

export function popVirtualBid(auctionId) {
    const stack = auctionBidStacks.get(auctionId) || [];
    if (stack.length === 0) return null;
    stack.pop();
    const top = stack.length > 0 ? stack[stack.length - 1] : null;
    const previous = stack.length > 1 ? stack[stack.length - 2] : null;
    return { top, previous };
}

export function getVirtualHighestBid(auctionId) {
    const stack = auctionBidStacks.get(auctionId) || [];
    return stack.length > 0 ? stack[stack.length - 1] : null;
}

export function clearVirtualBids(auctionId) {
    auctionBidStacks.delete(auctionId);
}

// ─── Current Player Cache (per auction, full player row) ──────────────────────
export function setCachedCurrentPlayer(auctionId, player) {
    currentPlayerCaches.set(String(auctionId), player || null);
}
export function getCachedCurrentPlayer(auctionId) {
    return currentPlayerCaches.get(String(auctionId)) ?? null;
}
export function clearCachedCurrentPlayer(auctionId) {
    currentPlayerCaches.delete(String(auctionId));
}

// ─── Team Budget Cache (per auction) ─────────────────────────────────────────
// Stores Map(teamId → { budget, name, logo }) for instant budget lookups
export function setCachedTeamBudget(auctionId, teamId, teamData) {
    const key = String(auctionId);
    bumpTeamCacheVersion(key);
    if (!teamBudgetCaches.has(key)) teamBudgetCaches.set(key, new Map());
    teamBudgetCaches.get(key).set(String(teamId), teamData);
}
export function getCachedTeam(auctionId, teamId) {
    return teamBudgetCaches.get(String(auctionId))?.get(String(teamId)) ?? null;
}
export function updateCachedTeamBudget(auctionId, teamId, newBudget) {
    const key = String(auctionId);
    bumpTeamCacheVersion(key);
    const map = teamBudgetCaches.get(key);
    if (map) {
        const existing = map.get(String(teamId));
        if (existing) map.set(String(teamId), { ...existing, budget: newBudget });
    }
}
export function clearTeamBudgetCache(auctionId) {
    const key = String(auctionId);
    bumpTeamCacheVersion(key);
    teamBudgetCaches.delete(key);
}

// Evict a single team from the budget cache (force fresh DB fetch on next sell).
// Call this after any manual admin budget edit so stale cache can't corrupt calculations.
export function evictTeamFromCache(auctionId, teamId) {
    const key = String(auctionId);
    bumpTeamCacheVersion(key);
    teamBudgetCaches.get(key)?.delete(String(teamId));
}

// ─── Pending Players Cache ─────────────────────────────────────────────────────
// Stores the current list of AVAILABLE/UNSOLD players so mark-player Phase 6
// can pick the next player without a Supabase round-trip (saves 150-500ms per sell).
// A version counter guards background fills so an older DB query never overwrites
// a newer mutation (mark-player / add / edit / delete / reset).

export function getPendingCacheVersion(auctionId) {
    return pendingCacheVersions.get(String(auctionId)) || 0;
}

function bumpPendingCacheVersion(auctionId) {
    const key = String(auctionId);
    const next = (pendingCacheVersions.get(key) || 0) + 1;
    pendingCacheVersions.set(key, next);
    return next;
}

export function setPendingPlayersCache(auctionId, players) {
    bumpPendingCacheVersion(auctionId);
    pendingPlayersCaches.set(String(auctionId), players ? [...players] : []);
}

export function setPendingPlayersCacheIfVersion(auctionId, players, expectedVersion) {
    const key = String(auctionId);
    if (getPendingCacheVersion(key) !== expectedVersion) return false;
    bumpPendingCacheVersion(key);
    pendingPlayersCaches.set(key, players ? [...players] : []);
    return true;
}

export function getPendingPlayersCache(auctionId) {
    return pendingPlayersCaches.has(String(auctionId))
        ? pendingPlayersCaches.get(String(auctionId))
        : null;
}

// Remove a permanently-sold player from the pending list
export function removePlayerFromPendingCache(auctionId, playerId) {
    const key = String(auctionId);
    bumpPendingCacheVersion(key);
    const list = pendingPlayersCaches.get(key);
    if (list) {
        pendingPlayersCaches.set(key, list.filter(p => Number(p.id) !== Number(playerId)));
    }
}

// Update a player's status in cache (e.g. AVAILABLE → UNSOLD after mark-unsold)
// Preserves was_unsold ascending order to match DB query behavior.
export function updatePlayerInPendingCache(auctionId, playerId, updates) {
    const key = String(auctionId);
    bumpPendingCacheVersion(key);
    const list = pendingPlayersCaches.get(key);
    if (list) {
        const updated = list.map(p =>
            Number(p.id) === Number(playerId) ? { ...p, ...updates } : p
        );
        updated.sort((a, b) => (a.was_unsold ? 1 : 0) - (b.was_unsold ? 1 : 0));
        pendingPlayersCaches.set(key, updated);
    }
}

export function clearPendingPlayersCache(auctionId) {
    const key = String(auctionId);
    bumpPendingCacheVersion(key);
    pendingPlayersCaches.delete(key);
}

