import { supabase } from './supabaseClient.js';

// ─── Saving a sale: all of it, or none of it ─────────────────────────────────
// Preferred path: the sell_player() Postgres function (atomic_sale_migration.sql),
// one transaction covering player, team purse and winning bid.
// Until that migration is run, a guarded fallback does the same steps in order
// and undoes the first if the second fails.

export class SaleError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

const NO_BUDGET = 'Team does not have enough budget';
const ALREADY_SOLD = 'This player has already been sold';
const RPC_RECHECK_MS = 5 * 60 * 1000;
let rpcMissingUntil = 0;

const isMissingFunction = (error) => error?.code === 'PGRST202' || error?.code === '42883';

// Did this exact sale already reach the database? (e.g. saved, but the reply was lost)
async function findCommittedSale({ auctionId, playerId, teamId, price }) {
    const { data: player, error } = await supabase
        .from('players').select('status, sold_price, sold_to_team')
        .eq('id', playerId).eq('auction_id', auctionId).maybeSingle();
    if (error) throw error;
    if (
        player?.status !== 'SOLD' ||
        Number(player.sold_to_team) !== Number(teamId) ||
        Number(player.sold_price) !== Number(price)
    ) return null;
    const { data: team, error: teamError } = await supabase
        .from('teams').select('budget').eq('id', teamId).eq('auction_id', auctionId).single();
    if (teamError) throw teamError;
    return { newBudget: Number(team.budget) };
}

async function sellWithFunction(sale) {
    const { data, error } = await supabase.rpc('sell_player', {
        p_auction_id: sale.auctionId,
        p_player_id: sale.playerId,
        p_team_id: sale.teamId,
        p_price: sale.price
    });
    if (!error) return { newBudget: Number(data) };
    if (isMissingFunction(error)) return null;

    const message = error.message || '';
    if (message.includes('INSUFFICIENT_BUDGET')) throw new SaleError(400, NO_BUDGET);
    if (message.includes('TEAM_NOT_FOUND')) throw new SaleError(400, 'Team not found');
    if (message.includes('PLAYER_NOT_FOUND')) throw new SaleError(404, 'Player not found');
    if (message.includes('ALREADY_SOLD')) {
        const same = await findCommittedSale(sale);
        if (same) return same;
        throw new SaleError(400, ALREADY_SOLD);
    }
    throw error;
}

async function sellStepByStep(sale) {
    const { auctionId, playerId, teamId, price } = sale;
    const readTeam = async () => {
        const { data, error } = await supabase
            .from('teams').select('budget').eq('id', teamId).eq('auction_id', auctionId).maybeSingle();
        if (error) throw error;
        if (!data) throw new SaleError(400, 'Team not found');
        if (parseFloat(data.budget) < price) throw new SaleError(400, NO_BUDGET);
        return data;
    };

    let team = await readTeam();
    const { data: before, error: beforeError } = await supabase
        .from('players').select('status, was_unsold').eq('id', playerId).eq('auction_id', auctionId).maybeSingle();
    if (beforeError) throw beforeError;
    if (!before) throw new SaleError(404, 'Player not found');

    const { data: claimed, error: claimError } = await supabase
        .from('players')
        .update({ status: 'SOLD', sold_price: price, sold_to_team: teamId, was_unsold: 0 })
        .eq('id', playerId).eq('auction_id', auctionId).neq('status', 'SOLD')
        .select('id');
    if (claimError) throw claimError;
    if (!claimed || claimed.length === 0) throw new SaleError(400, ALREADY_SOLD);

    try {
        for (let attempt = 0; attempt < 3; attempt++) {
            const newBudget = parseFloat(team.budget) - price;
            // Only applies if the purse is still what we just read
            const { data: updated, error } = await supabase
                .from('teams').update({ budget: newBudget })
                .eq('id', teamId).eq('auction_id', auctionId).eq('budget', team.budget)
                .select('id');
            if (error) throw error;
            if (updated && updated.length > 0) {
                const { error: bidError } = await supabase.from('bids').insert([{
                    auction_id: auctionId, player_id: playerId, team_id: teamId, amount: price, timestamp: new Date()
                }]);
                if (bidError) console.warn('[sale] winning bid log warning:', bidError.message);
                return { newBudget };
            }
            team = await readTeam();
        }
        throw new Error('Team purse kept changing during the sale');
    } catch (err) {
        const { error: undoError } = await supabase
            .from('players')
            .update({ status: before.status, sold_price: null, sold_to_team: null, was_unsold: before.was_unsold })
            .eq('id', playerId).eq('auction_id', auctionId);
        if (undoError) console.error('[sale] could not undo player update:', undoError.message);
        throw err;
    }
}

/** Save a sale. Returns { newBudget }. Throws without saving anything if it cannot complete. */
export async function commitSale({ auctionId, playerId, teamId, price }) {
    const sale = { auctionId, playerId: Number(playerId), teamId: Number(teamId), price: Number(price) };
    if (!Number.isFinite(sale.price) || sale.price < 0) throw new SaleError(400, 'Invalid sale price');

    if (Date.now() >= rpcMissingUntil) {
        try {
            const result = await sellWithFunction(sale);
            if (result) return result;
            rpcMissingUntil = Date.now() + RPC_RECHECK_MS;
            console.warn('[sale] sell_player() not found. Run backend/atomic_sale_migration.sql in Supabase. Using step-by-step sale for now.');
        } catch (err) {
            if (err instanceof SaleError) throw err;
            // Connection dropped or timed out: check whether it was saved anyway
            const saved = await findCommittedSale(sale);
            if (saved) return saved;
            throw err;
        }
    }
    return sellStepByStep(sale);
}
