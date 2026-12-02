import express from 'express';
import { requireAuth, requireOwner } from '../middleware/auth.js';
import { supabase } from '../supabaseClient.js';
import { getAuctionState, getAdminAnonymousBid, clearAdminAnonymousBid, getCachedCurrentPlayer, setCachedCurrentPlayer } from '../auctionState.js';

const router = express.Router({ mergeParams: true });

function getAuctionId(req) {
    return req.params.auctionId || req.session.auctionId || req.headers['x-auction-id'] || null;
}

// All owner routes require authentication and owner role
router.use(requireAuth);
router.use(requireOwner);
router.use((req, res, next) => {
    const auctionId = getAuctionId(req);
    if (!auctionId || auctionId !== req.session.auctionId) {
        return res.status(403).json({ error: 'Access denied: auction scope mismatch' });
    }
    next();
});

// Get current player and bid info
router.get('/current-info', async (req, res) => {
    try {
        const teamId = req.session.teamId;
        const auctionId = getAuctionId(req);

        // 1. Initial independent fetches: Auction State & Current Team
        const state = getAuctionState(auctionId);
        const { data: team, error: teamError } = await supabase.from('teams').select('budget, bidding_locked').eq('id', teamId).eq('auction_id', auctionId).single();

        if (teamError || !team) return res.status(404).json({ error: 'Team not found' });

        // 2. Prepare second batch of promises
        let qSold = supabase.from('players').select('id', { count: 'exact', head: true }).eq('sold_to_team', teamId).eq('status', 'SOLD');
        let qUnsold = supabase.from('players').select('id', { count: 'exact', head: true }).eq('status', 'UNSOLD');
        let qAvail = supabase.from('players').select('id', { count: 'exact', head: true }).eq('status', 'AVAILABLE');

        qSold = qSold.eq('auction_id', auctionId);
        qUnsold = qUnsold.eq('auction_id', auctionId);
        qAvail = qAvail.eq('auction_id', auctionId);

        const promises = [qSold, qUnsold, qAvail];

        // If a player is current, reuse cached player row when available
        let cachedPlayer = null;
        if (state && state.current_player_id) {
            const candidate = getCachedCurrentPlayer(auctionId);
            if (candidate && Number(candidate.id) === Number(state.current_player_id)) {
                cachedPlayer = candidate;
            }
            promises.push(
                cachedPlayer
                    ? Promise.resolve({ data: cachedPlayer, error: null })
                    : supabase.from('players').select('*').eq('id', state.current_player_id).eq('auction_id', auctionId).single()
            );
            promises.push(
                supabase.from('bids')
                    .select('*')
                    .eq('player_id', state.current_player_id)
                    .eq('auction_id', auctionId)
                    .order('amount', { ascending: false })
                    .limit(1)
                    .maybeSingle()
            );
        }

        // Execute second batch
        const results = await Promise.all(promises);

        const soldResult = results[0];
        const unsoldResult = results[1];
        const availableResult = results[2];
        const playerResult = state.current_player_id ? results[3] : null;
        const bidResult = state.current_player_id ? results[4] : null;

        const stats = {
            sold: soldResult.count || 0,
            unsold: unsoldResult.count || 0,
            available: availableResult.count || 0
        };

        // 3. Process Player & Bid Data
        let player = null;
        let highestBid = null;
        let currentBid = 0;
        let committedAmount = 0;

        if (playerResult && playerResult.data) {
            player = playerResult.data;
            if (!cachedPlayer) setCachedCurrentPlayer(auctionId, player);
            if (bidResult && bidResult.data) {
                const b = bidResult.data;
                // We need the team name for the highest bid. 
                // Minimal impact to await here as it's a single likely-cached lookup, 
                // but strictly we could have fetched all teams map earlier if we wanted 100% parallel.
                const { data: bidTeam } = await supabase.from('teams').select('name').eq('id', b.team_id).eq('auction_id', auctionId).maybeSingle();

                highestBid = {
                    ...b,
                    team_name: bidTeam ? bidTeam.name : null,
                    team_id: b.team_id
                };
                currentBid = b.amount;
                if (b.team_id === teamId) {
                    committedAmount = b.amount;
                }
            } else {
                currentBid = player.base_price;
            }

            // Check running in-memory anonymous bid
            const anonBid = getAdminAnonymousBid(auctionId);
            if (anonBid.amount > 0 && anonBid.playerId === state.current_player_id) {
                if (anonBid.amount > currentBid) {
                    highestBid = {
                        id: -1,
                        player_id: state.current_player_id,
                        team_id: null,
                        amount: anonBid.amount,
                        team_name: '',
                        timestamp: new Date()
                    };
                    currentBid = anonBid.amount;
                    committedAmount = 0; // Anonymous bid is not committed by this team
                }
            }
        }

        // 4. Calculations
        const maxPlayersPerTeam = state?.max_players_per_team || 10;
        const playersBought = stats.sold;
        const remainingPlayers = maxPlayersPerTeam - playersBought;
        const enforceMaxBid = state?.enforce_max_bid === 1;
        const baseBidAmount = state?.bid_increment_3 !== undefined ? state.bid_increment_3 : 1000;
        // The current player being auctioned counts as one of the remaining players, so we deduct 1
        const reservedPlayersCount = Math.max(0, remainingPlayers - 1);
        const minimumAmountToKeep = enforceMaxBid ? (reservedPlayersCount * baseBidAmount) : 0;
        const totalBudget = team.budget;
        const availableBalance = totalBudget - committedAmount;
        const maxBidAllowed = enforceMaxBid ? Math.max(0, totalBudget - minimumAmountToKeep) : totalBudget;

        res.json({
            player,
            highestBid,
            currentBid,
            biddingLocked: state?.bidding_locked === 1,
            status: state?.status || 'STOPPED',
            bidIncrements: {
                increment1: state?.bid_increment_1 || 500,
                increment2: state?.bid_increment_2 || 1000
            },
            stats,
            walletBalance: availableBalance,
            totalBudget: totalBudget,
            committedAmount: committedAmount,
            teamBiddingLocked: team.bidding_locked === 1,
            totalAllowedPlayers: maxPlayersPerTeam,
            playersBought: playersBought,
            remainingPlayers: remainingPlayers,
            minimumAmountToKeep: minimumAmountToKeep,
            maxBidAllowed: maxBidAllowed,
            enforceMaxBid: enforceMaxBid,
            baseBidAmount: baseBidAmount
        });

    } catch (err) {
        console.error('Error in owner info:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

// Serialize bids inside one auction only. Independent auctions must never
// queue behind each other.
const currentBidLocks = new Map();

// Place bid
router.post('/bid', async (req, res) => {
    let { amount, expectedHighestBidAmount } = req.body;
    amount = parseInt(amount, 10);
    const teamId = req.session.teamId;
    const auctionId = getAuctionId(req);
    const io = req.app.locals.io;

    if (!amount || amount <= 0) {
        return res.status(400).json({ error: 'Invalid bid amount' });
    }

    // Rapid-bid guard: reject immediately if the previous bid is still being processed.
    // This prevents queuing multiple DB operations which causes timeouts under rapid clicking.
    if (currentBidLocks.has(auctionId)) {
      return res.status(429).json({ error: 'Please wait — a bid is already being processed.' });
    }

    // Acquire lock to serialize concurrent bids
    let release;
    const nextLock = new Promise(resolve => { release = resolve; });
    const previousLock = currentBidLocks.get(auctionId) || Promise.resolve();
    currentBidLocks.set(auctionId, nextLock);

    try {
        // Wait for any currently processing bid to finish
        await previousLock;

        // 1. Get Auction State (Using In-Memory Cache)
        const state = getAuctionState(auctionId);
        if (!state) return res.status(500).json({ error: 'Auction state error' });

        if (state.status !== 'LIVE') return res.status(400).json({ error: 'Auction is not live' });
        if (state.bidding_locked === 1) return res.status(400).json({ error: 'Bidding is locked' });
        if (!state.current_player_id) return res.status(400).json({ error: 'No player is currently being auctioned' });

        // 2. Parallel Fetching: Team, Player, Current Bid, Sold Count
        let qBid = supabase.from('bids').select('*').eq('player_id', state.current_player_id).order('amount', { ascending: false }).limit(1).maybeSingle();
        let qSold = supabase.from('players').select('id', { count: 'exact', head: true }).eq('sold_to_team', teamId).eq('status', 'SOLD');
        qBid = qBid.eq('auction_id', auctionId);
        qSold = qSold.eq('auction_id', auctionId);

        const [
            teamResult,
            playerResult,
            currentBidResult,
            soldCountResult
        ] = await Promise.all([
            // Team
            supabase.from('teams').select('budget, bidding_locked, name').eq('id', teamId).eq('auction_id', auctionId).single(),
            // Player
            supabase.from('players').select('*').eq('id', state.current_player_id).eq('auction_id', auctionId).single(),
            // Highest Bid
            qBid,
            // Sold Count
            qSold
        ]);

        const { data: team, error: teamError } = teamResult;
        const { data: player, error: playerError } = playerResult;
        const { data: currentHighest, error: bidError } = currentBidResult; // bidError usually null with maybeSingle
        const { count: playersBought, error: countError } = soldCountResult;

        // Include anonymous bid if active on this player
        const anonBid = getAdminAnonymousBid(auctionId);
        const anonAmount = (anonBid.amount > 0 && anonBid.playerId === state.current_player_id) ? anonBid.amount : 0;
        const dbHighestAmount = currentHighest ? currentHighest.amount : 0;
        const actualHighestBidAmount = Math.max(dbHighestAmount, anonAmount);

        // Optimistic Concurrency Control (Stale Bid Prevention)
        if (expectedHighestBidAmount !== undefined) {
            if (expectedHighestBidAmount !== actualHighestBidAmount) {
                return res.status(409).json({
                    error: 'The current bid changed while you were bidding. Please review the new bid and try again.',
                    actualHighestBidAmount
                });
            }
        }

        if (teamError || !team) return res.status(404).json({ error: 'Team not found' });
        if (team.bidding_locked === 1) return res.status(400).json({ error: 'Your team is locked from bidding by admin' });
        if (playerError || !player) return res.status(404).json({ error: 'Player not found' });

        // 3. Validation: Min Bid
        const minimumBid = actualHighestBidAmount > 0
            ? actualHighestBidAmount + Math.min(state.bid_increment_1, state.bid_increment_2)
            : player.base_price;

        if (amount < minimumBid) {
            return res.status(400).json({
                error: `Bid must be at least ${minimumBid}`,
                minimumBid
            });
        }

        // 4. Validation: Self-outbid
        // If highest bid is anonymous, any team can bid. Only block if the same team holds the highest real bid.
        if (actualHighestBidAmount === dbHighestAmount && currentHighest && currentHighest.team_id === teamId) {
            return res.status(400).json({ error: 'You are already the highest bidder' });
        }

        // 5. Validation: Financial / Logic
        const maxPlayersPerTeam = state.max_players_per_team || 10;
        const remainingPlayers = maxPlayersPerTeam - (playersBought || 0);

        if (remainingPlayers <= 0) {
            return res.status(400).json({
                error: `Your team has already reached the maximum of ${maxPlayersPerTeam} players`
            });
        }

        const enforceMaxBid = state.enforce_max_bid === 1;
        const baseBidAmount = state.bid_increment_3 !== undefined ? state.bid_increment_3 : 1000;
        // Similar to current-info, we must subtract 1 since we are actively bidding on one of these remaining players
        const reservedPlayersCount = Math.max(0, remainingPlayers - 1);
        const minimumAmountToKeep = enforceMaxBid ? (reservedPlayersCount * baseBidAmount) : 0;
        const maxBidAllowed = enforceMaxBid ? Math.max(0, team.budget - minimumAmountToKeep) : team.budget;

        if (amount > maxBidAllowed) {
            if (enforceMaxBid) {
                return res.status(400).json({
                    error: `Bid exceeds maximum allowed. You need to keep ${minimumAmountToKeep.toLocaleString('en-IN')} for ${reservedPlayersCount} remaining player(s).`,
                    maxBidAllowed,
                    minimumAmountToKeep,
                    remainingPlayers: reservedPlayersCount
                });
            } else {
                return res.status(400).json({
                    error: `Bid exceeds maximum allowed purse: ${maxBidAllowed.toLocaleString('en-IN')}`,
                    maxBidAllowed
                });
            }
        }

        // 6. Place Bid
        const { data: newBid, error: insertError } = await supabase
            .from('bids')
            .insert([{
                player_id: state.current_player_id,
                team_id: teamId,
                amount: amount,
                auction_id: auctionId,
                timestamp: new Date()
            }])
            .select('*')
            .single();

        if (insertError) throw insertError;

        // Clear anonymous bid now that a real team bid exists
        clearAdminAnonymousBid(auctionId);

        // Flatten
        const bidToSend = {
            ...newBid,
            team_name: team.name // Use the validated team object
        };

        // 7. Calculate new wallet balance info to return
        const committedAmount = amount; // Since we just become highest
        const availableBalance = team.budget - committedAmount;
        const previousBidAmount = actualHighestBidAmount > 0 ? actualHighestBidAmount : player.base_price;

        // Emit
        const increment = amount - previousBidAmount;

        io.of(`/auction/${auctionId}`).emit('bid-placed', {
            bid: bidToSend,
            playerId: state.current_player_id,
            previousBid: previousBidAmount,
            increment: increment
        });
        io.of(`/auction/${auctionId}`).emit('bid-updated', { highestBid: bidToSend, playerId: state.current_player_id });

        res.json({
            success: true,
            highestBid: bidToSend,
            message: 'Bid placed successfully',
            walletBalance: availableBalance,
            totalBudget: team.budget,
            committedAmount: committedAmount
        });

    } catch (err) {
        console.error('Error in owner bid:', err);
        res.status(500).json({ error: 'Server error' });
    } finally {
        release();
        if (currentBidLocks.get(auctionId) === nextLock) {
            currentBidLocks.delete(auctionId);
        }
    }
});

// Get players by status
router.get('/players-by-status/:status', async (req, res) => {
    const { status } = req.params;
    const teamId = req.session.teamId;
    const auctionId = getAuctionId(req);

    if (!['SOLD', 'AVAILABLE', 'UNSOLD'].includes(status)) {
        return res.status(400).json({ error: 'Invalid status' });
    }

    try {
        let query = supabase
            .from('players')
            .select('*')
            .eq('status', status);

        query = query.eq('auction_id', auctionId);

        if (status === 'SOLD') {
            query = query.eq('sold_to_team', teamId);
        }

        const { data: players, error } = await query.order('serial_number', { ascending: true }).order('id', { ascending: true });

        if (error) throw error;

        // Fetch teams manually
        const teamIds = [...new Set(players.map(p => p.sold_to_team).filter(id => id))];
        const teamMap = {};
        if (teamIds.length > 0) {
            let tQuery = supabase.from('teams').select('id, name').in('id', teamIds);
            tQuery = tQuery.eq('auction_id', auctionId);
            const { data: teams } = await tQuery;
            if (teams) teams.forEach(t => teamMap[t.id] = t.name);
        }

        const processedPlayers = players.map(p => ({
            ...p,
            team_name: p.sold_to_team ? teamMap[p.sold_to_team] : null
        }));

        res.json(processedPlayers);

    } catch (err) {
        console.error('Error players by status:', err);
        res.status(500).json({ error: 'Database error' });
    }
});

// Get all teams
router.get('/teams', async (req, res) => {
    try {
        const auctionId = getAuctionId(req);
        let query = supabase
            .from('teams')
            .select('id, name')
            .order('name');

        query = query.eq('auction_id', auctionId);

        const { data: teams, error } = await query;
        if (error) throw error;
        res.json(teams);
    } catch (err) {
        res.status(500).json({ error: 'Database error' });
    }
});

// Get players purchased by a specific team
router.get('/teams/:teamId/players', async (req, res) => {
    const { teamId } = req.params;
    const auctionId = getAuctionId(req);
    try {
        let query = supabase
            .from('players')
            .select('name, sold_price, serial_number')
            .eq('sold_to_team', teamId)
            .eq('status', 'SOLD')
            .order('serial_number')
            .order('name');

        query = query.eq('auction_id', auctionId);

        const { data: players, error } = await query;
        if (error) throw error;
        res.json(players);
    } catch (err) {
        res.status(500).json({ error: 'Database error' });
    }
});

export default router;
