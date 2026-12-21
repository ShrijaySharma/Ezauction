import express from 'express';
import bcrypt from 'bcrypt';
import fs from 'fs';
import os from 'os';
import { decode } from 'base64-arraybuffer';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import upload from '../middleware/upload.js';
import { supabase } from '../supabaseClient.js';
import path from 'path';
import sharp from 'sharp';
import ExcelJS from 'exceljs';
import AdmZip from 'adm-zip';
import multer from 'multer';
import SQLite3 from 'sqlite3';
import * as XLSX from 'xlsx';
import { refreshAuctionState, getAuctionState, hasAuctionState, getTradingWindowState, setTradingWindowState, addTradeToWindow, resetTradingWindowState, getAdminAnonymousBid, setAdminAnonymousBid, clearAdminAnonymousBid, popVirtualBid, getVirtualHighestBid, clearVirtualBids, setCachedCurrentPlayer, getCachedCurrentPlayer, clearCachedCurrentPlayer, setCachedTeamBudget, getCachedTeam, updateCachedTeamBudget, clearTeamBudgetCache, evictTeamFromCache, getPendingCacheVersion, setPendingPlayersCacheIfVersion, getPendingPlayersCache, removePlayerFromPendingCache, updatePlayerInPendingCache, clearPendingPlayersCache } from '../auctionState.js';
import {
  listAuctionRequestsWithDuplicates,
  acceptPlayerRequest,
  acceptAllPendingRequests,
  rejectPlayerRequest,
} from '../utils/registrationHelpers.js';

const router = express.Router({ mergeParams: true });

function getAuctionId(req) {
  return req.params.auctionId || req.body?.auctionId || req.query?.auctionId || req.headers['x-auction-id'] || req.session.auctionId || null;
}

function getAuctionIo(req) {
  const auctionId = getAuctionId(req);
  const baseIo = req.app.locals.io;
  return {
    emit: (event, ...args) => {
      baseIo.of(`/auction/${auctionId}`).emit(event, ...args);
    }
  };
}

// All admin routes require authentication and admin role
router.use(requireAuth);
router.use(requireAdmin);
router.use((req, res, next) => {
  if (req.session.role === 'super_admin') return next();
  const auctionId = getAuctionId(req);
  if (!auctionId || auctionId !== req.session.auctionId) {
    return res.status(403).json({ error: 'Access denied: auction scope mismatch' });
  }
  next();
});

// ─── Sequential & Category-Wise Auction — Helper ─────────────────────────────
// Picks the next player from pendingPlayers based on auction mode and category queue.
// When categoryFilter is null and sequential_mode=0 this executes the EXACT same logic as before.
// Fresh players (was_unsold === 0) are always prioritized before unsold players (was_unsold === 1).
function pickNextPlayer(pendingPlayers, state, categoryFilter = null) {
  let pool = pendingPlayers;

  // Apply category filter if active
  if (categoryFilter && categoryFilter.category) {
    const targetCat = categoryFilter.category.trim().toLowerCase();
    pool = pendingPlayers.filter(p =>
      p.category && p.category.trim().toLowerCase() === targetCat
    );
    // If no players in this category, return null (caller handles slot advance)
    if (pool.length === 0) return null;
  }

  if (state && state.sequential_mode === 1 && pool.length > 0) {
    // Only consider players that actually have a serial number
    const serialPlayers = pool.filter(p => p.serial_number != null);
    serialPlayers.sort((a, b) => a.serial_number - b.serial_number);

    if (serialPlayers.length > 0) {
      const lastSerial = state.sequential_last_serial || 0;
      // Next player strictly after last served serial
      let next = serialPlayers.find(p => p.serial_number > lastSerial);
      // Wrap around: none found ahead → restart from lowest
      if (!next) next = serialPlayers[0];
      if (next) return next;
    }
    // No serial-numbered players remain — fall through to random
  }

  // Original random logic: fresh players first, then unsold players
  const priority0 = pool.filter(p => !p.was_unsold || p.was_unsold === 0);
  const priority1 = pool.filter(p => p.was_unsold === 1 || p.was_unsold === true);
  if (priority0.length > 0) return priority0[Math.floor(Math.random() * priority0.length)];
  if (priority1.length > 0) return priority1[Math.floor(Math.random() * priority1.length)];
  if (pool.length > 0) return pool[Math.floor(Math.random() * pool.length)];
  return null;
}
// ─────────────────────────────────────────────────────────────────────────────

// Get auction state
router.get('/auction-state', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    if (!hasAuctionState(auctionId)) {
      await refreshAuctionState(auctionId);
    }
    const state = getAuctionState(auctionId);

    if (!state) {
      res.json({
        status: 'STOPPED',
        currentPlayerId: null,
        biddingLocked: false,
        bidIncrements: { increment1: 500, increment2: 1000 }
      });
    } else {
      res.json({
        status: state.status,
        currentPlayerId: state.current_player_id,
        biddingLocked: state.bidding_locked === 1,
        bidIncrements: {
          increment1: state.bid_increment_1,
          increment2: state.bid_increment_2
        },
        maxPlayersPerTeam: state.max_players_per_team || 10,
        enforceMaxBid: state.enforce_max_bid === 1,
        baseBidAmount: state.bid_increment_3 !== undefined ? state.bid_increment_3 : 1000,
        sequentialMode: state.sequential_mode === 1,
        sequentialLastSerial: state.sequential_last_serial || null,
        categoryQueue: state.category_queue || null,
        categorySlotIndex: state.category_slot_index || 0,
        categorySlotServed: state.category_slot_served || 0
      });
    }
  } catch (err) {
    console.error('Unexpected error in auction-state:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ─── Sequential Auction Mode ─────────────────────────────────────────────────
// Toggle sequential player selection on/off.
// When disabled, resets the last-serial tracker so next enable starts fresh.
router.post('/sequential-mode', async (req, res) => {
  const { enabled } = req.body;
  const io = getAuctionIo(req);

  try {
    const updateData = {
      sequential_mode: enabled ? 1 : 0,
      updated_at: new Date()
    };
    // Reset tracker when disabling so the next enable starts from serial 1
    if (!enabled) updateData.sequential_last_serial = null;

    const { error } = await supabase
      .from('auction_state')
      .update(updateData)
      .eq('auction_id', getAuctionId(req));

    if (error) throw error;

    await refreshAuctionState(getAuctionId(req));
    io.emit('sequential-mode-changed', { enabled: !!enabled });
    res.json({ success: true, enabled: !!enabled });
  } catch (err) {
    console.error('Error updating sequential mode:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Update enforce max bid setting
router.post('/enforce-max-bid', async (req, res) => {
  const { enforceMaxBid, baseBidAmount } = req.body;
  const io = getAuctionIo(req);

  try {
    const { error } = await supabase
      .from('auction_state')
      .update({
        enforce_max_bid: enforceMaxBid ? 1 : 0,
        bid_increment_3: baseBidAmount !== undefined ? baseBidAmount : 1000,
        updated_at: new Date()
      })
      .eq('auction_id', getAuctionId(req));

    if (error) {
      console.error('Database error updating enforce-max-bid:', error);
      return res.status(500).json({ error: 'Database error' });
    }

    await refreshAuctionState(getAuctionId(req)); // Sync Cache
    io.emit('enforce-max-bid-changed', { enforceMaxBid, baseBidAmount });
    res.json({ success: true, enforceMaxBid, baseBidAmount });
  } catch (err) {
    console.error('Unexpected error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ─── Category-Wise Auction Helpers & Endpoints ──────────────────────────────

const broadcastConfigWriteQueues = new Map();

function serializeBroadcastConfigWrite(auctionId, fn) {
  const key = String(auctionId);
  const prev = broadcastConfigWriteQueues.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  broadcastConfigWriteQueues.set(key, next.catch(() => {}));
  return next;
}

function resolveActiveCategorySlot(categoryQueue, startIndex, startServed, pendingList) {
  if (!Array.isArray(categoryQueue) || categoryQueue.length === 0) {
    return { categoryFilter: null, activeCategory: null, activeSlotIndex: 0, slotServed: 0, slotAdvanced: false };
  }

  let activeSlotIndex = Math.max(0, startIndex || 0);
  let slotServed = Math.max(0, startServed || 0);
  let slotAdvanced = false;
  let categoryFilter = null;
  let activeCategory = null;
  const hasAnyFreshInAuction = pendingList.some(p => !p.was_unsold || p.was_unsold === 0);

  while (activeSlotIndex < categoryQueue.length) {
    const slot = categoryQueue[activeSlotIndex];
    if (!slot || !slot.category) {
      activeSlotIndex++;
      slotServed = 0;
      slotAdvanced = true;
      continue;
    }

    const slotCount = parseInt(slot.count) || 0;
    if (slotCount > 0 && slotServed >= slotCount) {
      activeSlotIndex++;
      slotServed = 0;
      slotAdvanced = true;
      continue;
    }

    const targetCat = slot.category.trim().toLowerCase();
    // Never repeat UNSOLD players inside a category slot while fresh players remain in the auction,
    // and never loop infinitely on UNSOLD players in an "All" (slotCount === 0) round.
    const requireFresh = slotCount === 0 || hasAnyFreshInAuction;
    const hasRemaining = requireFresh
      ? pendingList.some(
          p =>
            p.category &&
            p.category.trim().toLowerCase() === targetCat &&
            (!p.was_unsold || p.was_unsold === 0)
        )
      : pendingList.some(
          p => p.category && p.category.trim().toLowerCase() === targetCat
        );
    if (!hasRemaining) {
      activeSlotIndex++;
      slotServed = 0;
      slotAdvanced = true;
      continue;
    }

    categoryFilter = { category: slot.category };
    activeCategory = slot.category;
    break;
  }

  return { categoryFilter, activeCategory, activeSlotIndex, slotServed, slotAdvanced };
}

async function getCategoryQueueData(auctionId) {
  let state = getAuctionState(auctionId);
  if (state?.category_queue !== undefined && state?.category_queue !== null) {
    return {
      category_queue: state.category_queue,
      category_slot_index: state.category_slot_index ?? 0,
      category_slot_served: state.category_slot_served ?? 0
    };
  }
  const { data } = await supabase
    .from('auctions')
    .select('broadcast_config')
    .eq('id', auctionId)
    .maybeSingle();
  const cfg = data?.broadcast_config || {};
  return {
    category_queue: cfg.category_queue || null,
    category_slot_index: cfg.category_slot_index ?? 0,
    category_slot_served: cfg.category_slot_served ?? 0
  };
}

function applyCategoryQueueCache(auctionId, { queue, slotIndex, slotServed }) {
  const state = getAuctionState(auctionId);
  if (!state) return;
  if (queue !== undefined) state.category_queue = queue;
  if (slotIndex !== undefined) state.category_slot_index = slotIndex;
  if (slotServed !== undefined) state.category_slot_served = slotServed;
  state.broadcast_config = {
    ...(state.broadcast_config || {}),
    ...(queue !== undefined ? { category_queue: queue } : {}),
    ...(slotIndex !== undefined ? { category_slot_index: slotIndex } : {}),
    ...(slotServed !== undefined ? { category_slot_served: slotServed } : {}),
  };
}

async function updateCategoryQueueData(auctionId, { queue, slotIndex, slotServed }) {
  // Keep in-memory cache synchronized immediately before awaiting DB write
  applyCategoryQueueCache(auctionId, { queue, slotIndex, slotServed });

  return serializeBroadcastConfigWrite(auctionId, async () => {
    const { data: existing } = await supabase
      .from('auctions')
      .select('broadcast_config')
      .eq('id', auctionId)
      .maybeSingle();
    const current = existing?.broadcast_config || {};
    const updated = {
      ...current,
      category_queue: queue !== undefined ? queue : (current.category_queue ?? null),
      category_slot_index: slotIndex !== undefined ? slotIndex : (current.category_slot_index ?? 0),
      category_slot_served: slotServed !== undefined ? slotServed : (current.category_slot_served ?? 0)
    };
    const { error } = await supabase
      .from('auctions')
      .update({ broadcast_config: updated })
      .eq('id', auctionId);
    if (error) throw error;
    applyCategoryQueueCache(auctionId, { queue, slotIndex, slotServed });
  });
}

// GET /admin/category-queue — returns current queue, slot index, served count, categories and counts
router.get('/category-queue', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    const { category_queue, category_slot_index, category_slot_served } = await getCategoryQueueData(auctionId);

    // Fetch distinct categories configured across all players for this auction
    const { data: allPlayers, error: pErr } = await supabase
      .from('players')
      .select('category, status')
      .eq('auction_id', auctionId);

    if (pErr) throw pErr;

    const categoriesSet = new Set();
    const categoryCounts = {};

    (allPlayers || []).forEach(p => {
      const cat = p.category ? String(p.category).trim() : null;
      if (cat) {
        categoriesSet.add(cat);
        if (p.status === 'AVAILABLE' || p.status === 'UNSOLD') {
          categoryCounts[cat] = (categoryCounts[cat] || 0) + 1;
        }
      }
    });

    const categories = Array.from(categoriesSet).sort((a, b) => a.localeCompare(b));

    res.json({
      queue: category_queue || [],
      slotIndex: category_slot_index ?? 0,
      slotServed: category_slot_served ?? 0,
      categories,
      categoryCounts
    });
  } catch (err) {
    console.error('Error fetching category-queue:', err);
    res.status(500).json({ error: 'Server error fetching category queue' });
  }
});

// PUT /admin/category-queue — save or update queue sequence
// resetProgress=true resets slot index to 0 (explicit restart). Default: preserve current progress.
router.put('/category-queue', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    const io = getAuctionIo(req);
    const { queue, resetProgress } = req.body;

    if (!Array.isArray(queue)) {
      return res.status(400).json({ error: 'Queue must be an array of slots' });
    }

    const cleanQueue = queue.map(slot => ({
      category: String(slot.category || '').trim(),
      count: parseInt(slot.count) || 0
    })).filter(s => s.category.length > 0);

    // Only reset slot progress if caller explicitly requests it (new queue from scratch)
    const existing = await getCategoryQueueData(auctionId);
    const newSlotIndex = resetProgress ? 0 : (existing.category_slot_index ?? 0);
    const newSlotServed = resetProgress ? 0 : (existing.category_slot_served ?? 0);

    await updateCategoryQueueData(auctionId, {
      queue: cleanQueue.length > 0 ? cleanQueue : null,
      slotIndex: newSlotIndex,
      slotServed: newSlotServed
    });

    io.emit('category-queue-updated', { queue: cleanQueue, slotIndex: newSlotIndex, slotServed: newSlotServed });
    res.json({ success: true, queue: cleanQueue, slotIndex: newSlotIndex, slotServed: newSlotServed });
  } catch (err) {
    console.error('Error updating category-queue:', err);
    res.status(500).json({ error: 'Server error saving category queue' });
  }
});

// POST /admin/advance-category — manual advance to next category slot
router.post('/advance-category', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    const io = getAuctionIo(req);
    const { category_queue, category_slot_index } = await getCategoryQueueData(auctionId);

    const newIndex = (category_slot_index ?? 0) + 1;
    await updateCategoryQueueData(auctionId, { slotIndex: newIndex, slotServed: 0 });

    const nextCategory = (category_queue && category_queue[newIndex]) ? category_queue[newIndex].category : null;
    io.emit('category-slot-changed', { slotIndex: newIndex, category: nextCategory, slotServed: 0 });

    res.json({ success: true, slotIndex: newIndex, nextCategory });
  } catch (err) {
    console.error('Error advancing category:', err);
    res.status(500).json({ error: 'Server error advancing category' });
  }
});

// POST /admin/clear-category-queue — remove category queue and return to default auction mode
router.post('/clear-category-queue', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    const io = getAuctionIo(req);

    await updateCategoryQueueData(auctionId, { queue: null, slotIndex: 0, slotServed: 0 });
    io.emit('category-queue-updated', { queue: [], slotIndex: 0, slotServed: 0 });

    res.json({ success: true, message: 'Category queue cleared' });
  } catch (err) {
    console.error('Error clearing category queue:', err);
    res.status(500).json({ error: 'Server error clearing category queue' });
  }
});

// Delete all players, teams, bids, and assets permanently
router.delete('/players-all', async (req, res) => {
  const io = getAuctionIo(req);
  const auctionId = getAuctionId(req);

  try {
    const pathsToDelete = [];

    const extractStoragePath = (url) => {
      if (!url) return null;
      // Extract from /auction-images/ onwards
      const match = url.match(/\/auction-images\/(.+)$/);
      return match ? match[1] : null;
    };

    // 1. Get all player images
    const { data: players, error: fetchError } = await supabase
      .from('players')
      .select('image, thumb_url')
      .eq('auction_id', auctionId);

    if (fetchError) {
      console.error('Error fetching players for image deletion:', fetchError);
    } else if (players && players.length > 0) {
      players.forEach(p => {
        const mainPath = extractStoragePath(p.image);
        if (mainPath) pathsToDelete.push(mainPath);

        const thumbPath = extractStoragePath(p.thumb_url);
        if (thumbPath) pathsToDelete.push(thumbPath);
      });
    }

    // 2. Get all team logos
    const { data: teams, error: fetchTeamsError } = await supabase
      .from('teams')
      .select('logo')
      .eq('auction_id', auctionId);

    if (fetchTeamsError) {
      console.error('Error fetching teams for logo deletion:', fetchTeamsError);
    } else if (teams && teams.length > 0) {
      teams.forEach(t => {
        const logoPath = extractStoragePath(t.logo);
        if (logoPath) pathsToDelete.push(logoPath);
      });
    }

    // 3. Delete from storage
    if (pathsToDelete.length > 0) {
      const { error: storageError } = await supabase
        .storage
        .from('auction-images')
        .remove(pathsToDelete);

      if (storageError) console.error('Error deleting images from storage:', storageError);
    }

    // 4. Delete database data
    // Decouple current player from auction_state first to satisfy foreign key constraints
    const { error: updateStateError } = await supabase
      .from('auction_state')
      .update({ current_player_id: null, status: 'STOPPED' })
      .eq('auction_id', auctionId);
    if (updateStateError) throw updateStateError;

    // Break circular dependency between teams and users
    await supabase.from('teams').update({ owner_id: null }).eq('auction_id', auctionId);

    // Delete dependent child rows before parent rows
    const { error: deleteBidsError } = await supabase.from('bids').delete().eq('auction_id', auctionId);
    if (deleteBidsError) throw deleteBidsError;

    const { error: deleteTradesError } = await supabase.from('trades').delete().eq('auction_id', auctionId);
    if (deleteTradesError) console.error('Error deleting trades:', deleteTradesError);

    const { error: deleteUsersError } = await supabase.from('users').delete().eq('role', 'owner').eq('auction_id', auctionId);
    if (deleteUsersError) console.error('Error deleting owners:', deleteUsersError);

    const { error: deletePlayersError } = await supabase.from('players').delete().eq('auction_id', auctionId);
    if (deletePlayersError) throw deletePlayersError;

    const { error: deleteTeamsError } = await supabase.from('teams').delete().eq('auction_id', auctionId);
    if (deleteTeamsError) throw deleteTeamsError;

    clearAdminAnonymousBid(auctionId);
    clearVirtualBids(auctionId);
    resetTradingWindowState(auctionId);
    clearCachedCurrentPlayer(auctionId);
    clearPendingPlayersCache(auctionId);  // All players deleted — pending cache is fully stale
    clearTeamBudgetCache(auctionId);      // Teams deleted — budget cache also stale
    await updateCategoryQueueData(auctionId, { queue: null, slotIndex: 0, slotServed: 0 });
    await refreshAuctionState(auctionId); // Sync Cache
    io.emit('category-queue-updated', { queue: [], slotIndex: 0, slotServed: 0 });
    io.emit('all-players-deleted');
    io.emit('team-deleted');
    res.json({ success: true, message: 'All data deleted permanently' });
  } catch (err) {
    console.error('Error clearing data:', err);
    res.status(500).json({ error: 'Database error clearing data' });
  }
});

// Update auction status
router.post('/auction-status', async (req, res) => {
  const { status } = req.body;
  const io = getAuctionIo(req);

  if (!['STOPPED', 'LIVE', 'PAUSED'].includes(status)) {
    return res.status(400).json({ error: 'Invalid status' });
  }

  try {
    const { error } = await supabase
      .from('auction_state')
      .update({ status, updated_at: new Date() })
      .eq('auction_id', getAuctionId(req));

    if (error) throw error;

    await refreshAuctionState(getAuctionId(req)); // Sync Cache
    io.emit('auction-status-changed', { status });
    res.json({ success: true, status });
  } catch (err) {
    console.error('Error updating auction status:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Load next player
router.post('/load-player', async (req, res) => {
  const numericPlayerId = parseInt(req.body.playerId);
  if (!numericPlayerId || isNaN(numericPlayerId)) {
    return res.status(400).json({ error: 'Valid player ID is required' });
  }

  const io = getAuctionIo(req);
  const auctionId = getAuctionId(req);

  try {
    // 1. Get player scoped to auction
    let playerQuery = supabase
      .from('players')
      .select('*')
      .eq('id', numericPlayerId);
    playerQuery = playerQuery.eq('auction_id', auctionId);

    const { data: player, error: playerError } = await playerQuery.maybeSingle();

    if (playerError) throw playerError;
    if (!player) return res.status(404).json({ error: 'Player not found' });

    // 2. Update auction state (ensure state exists for this auction)
    let stateForLoad = getAuctionState(auctionId);
    if (!stateForLoad) {
      await refreshAuctionState(auctionId);
      stateForLoad = getAuctionState(auctionId);
    }
    const prevCurrentPlayerId = stateForLoad?.current_player_id ?? null;
    const loadPayload = {
      current_player_id: numericPlayerId,
      status: 'LIVE',
      updated_at: new Date()
    };
    if (stateForLoad && stateForLoad.sequential_mode === 1 && player.serial_number != null) {
      loadPayload.sequential_last_serial = player.serial_number;
    }

    let { error: updateError } = await supabase
      .from('auction_state')
      .update(loadPayload)
      .eq('auction_id', auctionId);

    if (updateError) {
      await refreshAuctionState(auctionId);
      const { error: retryError } = await supabase
        .from('auction_state')
        .update(loadPayload)
        .eq('auction_id', auctionId);
      if (retryError) throw retryError;
    }

    await refreshAuctionState(auctionId); // Sync Cache

    // Track manual player load against active category queue slot so Slot 1 counts accurately (no off-by-one)
    const refreshedState = getAuctionState(auctionId);
    const activeQueue = refreshedState?.category_queue;
    if (Array.isArray(activeQueue) && activeQueue.length > 0 && Number(prevCurrentPlayerId) !== Number(numericPlayerId)) {
      let slotIdx = Math.max(0, refreshedState.category_slot_index ?? 0);
      let served = Math.max(0, refreshedState.category_slot_served ?? 0);
      let queueChanged = false;

      while (slotIdx < activeQueue.length) {
        const slot = activeQueue[slotIdx];
        if (!slot || !slot.category) {
          slotIdx++;
          served = 0;
          queueChanged = true;
          continue;
        }
        const slotCount = parseInt(slot.count) || 0;
        if (slotCount > 0 && served >= slotCount) {
          slotIdx++;
          served = 0;
          queueChanged = true;
          continue;
        }
        break;
      }

      const activeSlot = activeQueue[slotIdx];
      const loadedCat = player.category ? String(player.category).trim().toLowerCase() : '';
      if (activeSlot && loadedCat && loadedCat === String(activeSlot.category).trim().toLowerCase()) {
        served += 1;
        queueChanged = true;
      }

      if (queueChanged) {
        await updateCategoryQueueData(auctionId, { slotIndex: slotIdx, slotServed: served });
        io.emit('category-slot-changed', {
          slotIndex: slotIdx,
          category: activeQueue[slotIdx]?.category || null,
          slotServed: served
        });
      }
    }

    // 3. Clear bids for this player
    let deleteBidsQuery = supabase
      .from('bids')
      .delete()
      .eq('player_id', numericPlayerId);
    deleteBidsQuery = deleteBidsQuery.eq('auction_id', auctionId);
    await deleteBidsQuery;

    // Admin Bidding: clear anonymous bid and virtual bids
    clearAdminAnonymousBid(auctionId);
    clearVirtualBids(auctionId);

    // ── Populate in-memory cache for instant mark-player ──────────────────────
    setCachedCurrentPlayer(auctionId, player);

    io.emit('player-loaded', { player });
    res.json({ success: true, player });

    // ── Background: pre-warm pending players cache (non-blocking) ─────────────
    // Capture cache version before querying so a concurrent mark-player/edit
    // invalidates this background warm instead of getting overwritten by stale data.
    const warmVersion = getPendingCacheVersion(auctionId);
    (async () => {
      try {
        const { data: pending } = await supabase
          .from('players')
          .select('*')
          .in('status', ['AVAILABLE', 'UNSOLD'])
          .eq('auction_id', auctionId)
          .order('was_unsold', { ascending: true });
        if (pending) setPendingPlayersCacheIfVersion(auctionId, pending, warmVersion);
      } catch (_) { /* non-critical — Phase 6 falls back to DB */ }
    })();

  } catch (err) {
    console.error('Error loading player:', err);
    res.status(500).json({ error: 'Database error: ' + (err.message || 'Unknown database error') });
  }
});

// Get current highest bid
router.get('/current-bid', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    if (!hasAuctionState(auctionId)) {
      await refreshAuctionState(auctionId);
    }
    const state = getAuctionState(auctionId);

    if (!state || !state.current_player_id) {
      return res.json({ highestBid: null, player: null });
    }

    // Parallel fetch: Bid and Player
    const [bidResult, playerResult] = await Promise.all([
      supabase
        .from('bids')
        .select('*')
        .eq('player_id', state.current_player_id)
        .eq('auction_id', auctionId)
        .order('amount', { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabase
        .from('players')
        .select('*')
        .eq('id', state.current_player_id)
        .eq('auction_id', auctionId)
        .single()
    ]);

    const { data: bid, error: bidError } = bidResult;
    const { data: player, error: playerError } = playerResult;

    if (bidError) throw bidError;
    if (playerError) throw playerError;

    // Flatten the joined data to match frontend expectation
    let processedBid = null;
    if (bid) {
      // Fetch team details manually
      const { data: team, error: teamError } = await supabase
        .from('teams')
        .select('name')
        .eq('id', bid.team_id)
        .eq('auction_id', auctionId)
        .maybeSingle();

      processedBid = {
        ...bid,
        team_name: team ? team.name : null,
        team_id: bid.team_id
      };
    }

    // ─── Optimistic Admin Bid: check in-memory virtual highest bid ───
    const vBid = getVirtualHighestBid(auctionId);
    if (vBid && vBid.player_id === state.current_player_id) {
      processedBid = vBid;
    }

    // ─── Admin Bidding 2.0: check in-memory anonymous bid ───
    // If an anonymous bid is active for the current player and it's higher
    // than the DB bid (or there is no DB bid), return it as the highest bid.
    // This ensures a page refresh still shows the running anonymous bid amount.
    const anonBid = getAdminAnonymousBid(auctionId);
    if (anonBid.amount > 0 && anonBid.playerId === state.current_player_id) {
      const dbAmount = processedBid ? processedBid.amount : 0;
      if (anonBid.amount > dbAmount) {
        // Return anonymous bid as a virtual bid object (team_name blank = anonymous)
        processedBid = {
          id: -1, // virtual — not a real DB row
          player_id: state.current_player_id,
          team_id: null,
          amount: anonBid.amount,
          team_name: '',
          timestamp: new Date()
        };
      }
    }

    res.json({
      highestBid: processedBid,
      player: player || null,
      currentBid: processedBid ? processedBid.amount : (player ? player.base_price : 0)
    });

  } catch (err) {
    console.error('Error getting current bid:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Get all bids for current player
router.get('/bids', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    const state = getAuctionState(auctionId);

    if (!state || !state.current_player_id) {
      return res.json({ bids: [] });
    }

    const { data: bids, error: bidsError } = await supabase
      .from('bids')
      .select('*')
      .eq('player_id', state.current_player_id)
      .eq('auction_id', auctionId)
      .order('amount', { ascending: false })
      .order('timestamp', { ascending: false });

    if (bidsError) throw bidsError;

    // Fetch teams manually
    const { data: teams, error: teamsError } = await supabase
      .from('teams')
      .select('id, name')
      .eq('auction_id', auctionId);

    if (teamsError) throw teamsError;

    const teamMap = {};
    if (teams) teams.forEach(t => teamMap[t.id] = t.name);

    const processedBids = bids.map(b => ({
      ...b,
      team_name: teamMap[b.team_id]
    }));

    res.json({ bids: processedBids });
  } catch (err) {
    console.error('Error getting bids:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Undo last bid
router.post('/undo-bid', async (req, res) => {
  const io = getAuctionIo(req);
  const auctionId = getAuctionId(req);

  try {
    const state = getAuctionState(auctionId);

    if (!state || !state.current_player_id) {
      return res.status(400).json({ error: 'No active player' });
    }

    // ─── Optimistic Admin Bid: check in-memory virtual bids first ───
    const undoVirtual = popVirtualBid(auctionId);
    if (undoVirtual) {
      const newHighest = undoVirtual.top || null;
      const newPrevious = undoVirtual.previous ? undoVirtual.previous.amount : null;
      io.emit('bid-updated', {
        highestBid: newHighest,
        playerId: state.current_player_id,
        previousBid: newPrevious
      });
      return res.json({ success: true, highestBid: newHighest, undoneVirtual: true });
    }

    // ─── Admin Bidding 2.0: check if an anonymous in-memory bid is active ───
    // If so, undo it first (before touching DB bids).
    const anonBid = getAdminAnonymousBid(auctionId);
    if (anonBid.amount > 0 && anonBid.playerId === state.current_player_id) {
      clearAdminAnonymousBid(auctionId);

      // Find the real DB highest bid after clearing anon (to restore display)
      const { data: remainingBids } = await supabase
        .from('bids')
        .select('*')
        .eq('player_id', state.current_player_id)
        .eq('auction_id', auctionId)
        .order('amount', { ascending: false })
        .limit(1);

      const dbHighest = remainingBids && remainingBids.length > 0 ? remainingBids[0] : null;
      let processedHighest = null;
      if (dbHighest) {
        const { data: team } = await supabase
          .from('teams').select('name').eq('id', dbHighest.team_id).eq('auction_id', auctionId).maybeSingle();
        processedHighest = { ...dbHighest, team_name: team ? team.name : null };
      }

      io.emit('bid-updated', {
        highestBid: processedHighest,
        playerId: state.current_player_id,
        previousBid: null
      });

      return res.json({ success: true, highestBid: processedHighest, undoneAnonymous: true });
    }

    // No anonymous bid active — proceed with normal DB bid undo
    const { data: lastBid, error: lastBidError } = await supabase
      .from('bids')
      .select('id, amount, team_id')
      .eq('player_id', state.current_player_id)
      .eq('auction_id', auctionId)
      .order('timestamp', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (lastBidError) throw lastBidError;
    if (!lastBid) return res.status(400).json({ error: 'No bids to undo' });

    // Delete it
    const { error: deleteError } = await supabase
      .from('bids')
      .delete()
      .eq('id', lastBid.id)
      .eq('auction_id', auctionId);

    if (deleteError) throw deleteError;

    // Fetch new highest bid (top 2 so we also know previous)
    const { data: remainingBids, error: remainingBidsError } = await supabase
      .from('bids')
      .select('*')
      .eq('player_id', state.current_player_id)
      .eq('auction_id', auctionId)
      .order('amount', { ascending: false })
      .limit(2);

    if (remainingBidsError) throw remainingBidsError;

    const newHighest = remainingBids && remainingBids.length > 0 ? remainingBids[0] : null;
    const newPrevious = remainingBids && remainingBids.length > 1 ? remainingBids[1] : null;

    let processedHighest = null;
    if (newHighest) {
      const { data: team } = await supabase
        .from('teams')
        .select('name')
        .eq('id', newHighest.team_id)
        .eq('auction_id', auctionId)
        .maybeSingle();

      processedHighest = {
        ...newHighest,
        team_name: team ? team.name : null
      };
    }

    io.emit('bid-updated', {
      highestBid: processedHighest,
      playerId: state.current_player_id,
      previousBid: newPrevious ? newPrevious.amount : null
    });

    res.json({ success: true, highestBid: processedHighest });

  } catch (err) {
    console.error('Error undoing bid:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Lock/unlock bidding
router.post('/lock-bidding', async (req, res) => {
  const { locked } = req.body;
  const io = getAuctionIo(req);

  try {
    const { error } = await supabase
      .from('auction_state')
      .update({
        bidding_locked: locked ? 1 : 0,
        updated_at: new Date()
      })
      .eq('auction_id', getAuctionId(req));

    if (error) throw error;

    await refreshAuctionState(getAuctionId(req)); // Sync Cache
    io.emit('bidding-locked', { locked });
    res.json({ success: true, locked });
  } catch (err) {
    console.error('Error locking bidding:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Get max players per team
router.get('/max-players', async (req, res) => {
  try {
    const state = getAuctionState(getAuctionId(req));
    res.json({ maxPlayersPerTeam: state?.max_players_per_team || 10 });
  } catch (err) {
    console.error('Error getting max players:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Update max players per team
router.post('/max-players', async (req, res) => {
  const { maxPlayersPerTeam } = req.body;
  const io = getAuctionIo(req);

  if (!maxPlayersPerTeam || maxPlayersPerTeam < 1 || maxPlayersPerTeam > 50) {
    return res.status(400).json({ error: 'Invalid max players per team (must be between 1 and 50)' });
  }

  try {
    const { error } = await supabase
      .from('auction_state')
      .update({
        max_players_per_team: maxPlayersPerTeam,
        updated_at: new Date()
      })
      .eq('auction_id', getAuctionId(req));

    if (error) throw error;

    await refreshAuctionState(getAuctionId(req)); // Sync Cache
    io.emit('max-players-changed', { maxPlayersPerTeam });
    res.json({ success: true, maxPlayersPerTeam });
  } catch (err) {
    console.error('Error updating max players:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Update bid increments
router.post('/bid-increments', async (req, res) => {
  const { increment1, increment2 } = req.body;
  const io = getAuctionIo(req);

  try {
    const { error } = await supabase
      .from('auction_state')
      .update({
        bid_increment_1: increment1,
        bid_increment_2: increment2,
        updated_at: new Date()
      })
      .eq('auction_id', getAuctionId(req));

    if (error) throw error;

    await refreshAuctionState(getAuctionId(req)); // Sync Cache
    io.emit('bid-increments-changed', { increment1, increment2 });
    res.json({ success: true, increments: { increment1, increment2 } });
  } catch (err) {
    console.error('Error updating bid increments:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// In-memory mutex to prevent double-marking / rapid click race conditions
const markPlayerLocks = new Set();

// Shared async Phase 6 runner for mark-player and sell-as-owner.
// Uses the in-memory pendingPlayersCache to skip the heavy Supabase query when warm,
// and ensures dbWrites finish before emitting player-loaded or releasing the lock.
function scheduleNextPlayerLoad({
  auctionId,
  io,
  playerId,
  status,
  dbWrites,
  currentState,
  sequentialBaseline,
  categoryQueueSnap,
  slotIndexSnap,
  slotServedSnap,
  logTag
}) {
  setImmediate(async () => {
    try {
      const cachedPending = getPendingPlayersCache(auctionId);
      let allPendingPlayers;
      let dbWritesPending = dbWrites;

      if (cachedPending !== null) {
        allPendingPlayers = cachedPending.filter(p => Number(p.id) !== Number(playerId));

        if (status === 'SOLD') {
          removePlayerFromPendingCache(auctionId, playerId);
        } else {
          updatePlayerInPendingCache(auctionId, playerId, { status: 'UNSOLD', was_unsold: 1 });
        }
      } else {
        const cacheVersion = getPendingCacheVersion(auctionId);
        const [pendingResult] = await Promise.all([
          supabase
            .from('players')
            .select('*')
            .in('status', ['AVAILABLE', 'UNSOLD'])
            .eq('auction_id', auctionId)
            .order('was_unsold', { ascending: true }),
          dbWrites
        ]);
        dbWritesPending = Promise.resolve();

        const { data, error: pendingError } = pendingResult;
        if (pendingError) {
          console.error(`[${logTag}] pending players query error:`, pendingError);
          io.emit('player-loaded', { player: null });
          return;
        }
        const rawPending = data || [];
        let normalizedCacheList;
        if (status === 'SOLD') {
          normalizedCacheList = rawPending.filter(p => Number(p.id) !== Number(playerId));
        } else {
          normalizedCacheList = rawPending.map(p =>
            Number(p.id) === Number(playerId) ? { ...p, status: 'UNSOLD', was_unsold: 1 } : p
          );
          normalizedCacheList.sort((a, b) => (a.was_unsold ? 1 : 0) - (b.was_unsold ? 1 : 0));
        }
        setPendingPlayersCacheIfVersion(auctionId, normalizedCacheList, cacheVersion);
        allPendingPlayers = normalizedCacheList.filter(p => Number(p.id) !== Number(playerId));
      }

      const pendingList = allPendingPlayers;

      // Category queue logic (uses snapshotted in-memory values, deterministic & race-free)
      const {
        categoryFilter,
        activeCategory,
        activeSlotIndex,
        slotServed,
        slotAdvanced
      } = resolveActiveCategorySlot(categoryQueueSnap, slotIndexSnap, slotServedSnap, pendingList);

      let nextPlayer = pendingList.length > 0 ? pickNextPlayer(pendingList, sequentialBaseline, categoryFilter) : null;
      if (!nextPlayer && pendingList.length > 0) nextPlayer = pendingList[0];

      if (nextPlayer) {
        if (currentState) {
          currentState.current_player_id = nextPlayer.id;
          currentState.status = 'LIVE';
          if (currentState.sequential_mode === 1 && nextPlayer.serial_number != null) {
            currentState.sequential_last_serial = nextPlayer.serial_number;
          }
        }

        const nextStateUpdate = {
          current_player_id: nextPlayer.id,
          status: 'LIVE',
          updated_at: new Date()
        };
        if (currentState && currentState.sequential_mode === 1 && nextPlayer.serial_number != null) {
          nextStateUpdate.sequential_last_serial = nextPlayer.serial_number;
        }

        const hasQueueProgressUpdate = Boolean(categoryFilter || slotAdvanced);
        const finalSlotServed = categoryFilter ? (slotServed + 1) : slotServed;

        // Wait for dbWrites + auction_state + category progress BEFORE emitting socket events
        // so clients and cache never observe stale queue progress.
        const persistOps = [
          supabase.from('auction_state').update(nextStateUpdate).eq('auction_id', auctionId),
          supabase.from('bids').delete().eq('player_id', nextPlayer.id).eq('auction_id', auctionId),
          dbWritesPending
        ];
        if (hasQueueProgressUpdate) {
          persistOps.push(
            updateCategoryQueueData(auctionId, { slotIndex: activeSlotIndex, slotServed: finalSlotServed })
          );
        }
        await Promise.all(persistOps);

        clearAdminAnonymousBid(auctionId);
        if (!currentState) {
          await refreshAuctionState(auctionId).catch(e => console.error(`[${logTag}] refreshAuctionState error:`, e));
        }

        if (hasQueueProgressUpdate) {
          io.emit('category-slot-changed', {
            slotIndex: activeSlotIndex,
            category: activeCategory,
            slotServed: finalSlotServed
          });
        }

        console.log(`[${logTag}] Auto-loaded next player:`, nextPlayer.name);
        setCachedCurrentPlayer(auctionId, nextPlayer);
        io.emit('player-loaded', { player: nextPlayer });
      } else {
        if (currentState) {
          currentState.current_player_id = null;
          currentState.status = 'STOPPED';
        }

        const endOps = [
          supabase.from('auction_state').update({
            current_player_id: null,
            status: 'STOPPED',
            updated_at: new Date()
          }).eq('auction_id', auctionId),
          dbWritesPending
        ];
        if (slotAdvanced) {
          endOps.push(
            updateCategoryQueueData(auctionId, { slotIndex: activeSlotIndex, slotServed })
          );
        }
        await Promise.all(endOps);

        if (!currentState) {
          await refreshAuctionState(auctionId).catch(e => console.error(`[${logTag}] refreshAuctionState error:`, e));
        }
        if (slotAdvanced) {
          io.emit('category-slot-changed', { slotIndex: activeSlotIndex, category: activeCategory, slotServed });
        }
        io.emit('player-loaded', { player: null });
      }
    } catch (asyncErr) {
      console.error(`[${logTag}] async next-player load error:`, asyncErr);
      io.emit('player-loaded', { player: null });
    } finally {
      markPlayerLocks.delete(auctionId);
    }
  });
}

// Mark player as sold/unsold
router.post('/mark-player', async (req, res) => {
  const { playerId, status, soldPrice, soldToTeam } = req.body;
  const io = getAuctionIo(req);
  const auctionId = getAuctionId(req);

  if (!['SOLD', 'UNSOLD'].includes(status)) {
    return res.status(400).json({ error: 'Invalid status' });
  }

  if (markPlayerLocks.has(auctionId)) {
    return res.status(429).json({ error: 'Player mark operation already in progress' });
  }
  markPlayerLocks.add(auctionId);

  let lockTransferredToAsync = false;

  // ── PHASE 1: Validate synchronously (use in-memory cache, avoid extra DB call) ──
  const state = getAuctionState(auctionId);
  if (!state?.current_player_id || Number(state.current_player_id) !== Number(playerId)) {
    markPlayerLocks.delete(auctionId);
    return res.status(400).json({ error: 'Only the currently loaded player can be marked sold or unsold' });
  }

  try {
    // ── PHASE 2: Resolve player + team from IN-MEMORY CACHE (zero DB calls) ──────
    // Cache is populated by load-player and team budget updates.
    // DB fallback only fires when cache misses (first request after restart).
    let preTeamId = soldToTeam || null;
    if (!preTeamId) {
      const vBid = getVirtualHighestBid(auctionId);
      if (vBid && Number(vBid.player_id) === Number(playerId)) preTeamId = vBid.team_id;
    }

    // Try cache first
    let currentPlayer = getCachedCurrentPlayer(auctionId);
    // Validate cache is for the right player
    if (currentPlayer && Number(currentPlayer.id) !== Number(playerId)) currentPlayer = null;

    let cachedTeam = (status === 'SOLD' && preTeamId) ? getCachedTeam(auctionId, preTeamId) : null;

    // DB fallback only if cache missed
    if (!currentPlayer || (status === 'SOLD' && preTeamId && !cachedTeam)) {
      const playerFetch = !currentPlayer
        ? supabase.from('players').select('id, name, serial_number, category, was_unsold, status, sold_price, sold_to_team, base_price, age, image, thumb_url, role, country').eq('id', playerId).eq('auction_id', auctionId).single()
        : Promise.resolve({ data: currentPlayer, error: null });

      const teamFetch = (status === 'SOLD' && preTeamId && !cachedTeam)
        ? supabase.from('teams').select('budget, name, logo').eq('id', preTeamId).eq('auction_id', auctionId).single()
        : Promise.resolve({ data: cachedTeam, error: null });

      const [{ data: fetchedPlayer, error: playerErr }, { data: fetchedTeam }] = await Promise.all([playerFetch, teamFetch]);
      if (playerErr) throw playerErr;
      currentPlayer = fetchedPlayer;
      if (fetchedTeam) cachedTeam = fetchedTeam;
    }

    if (!currentPlayer) return res.status(404).json({ error: 'Player not found' });

    // Guard against double-deduction: never allow selling a player that is already SOLD
    if (status === 'SOLD' && currentPlayer.status === 'SOLD') {
      return res.status(400).json({ error: 'This player has already been sold' });
    }

    let finalSoldPrice = 0;
    let finalSoldToTeam = null;
    let teamName = null;
    let teamLogo = null;
    let newBudget = null;

    if (status === 'SOLD') {
      finalSoldPrice = soldPrice || 0;
      finalSoldToTeam = preTeamId;

      // Fallback: virtual bid stack then DB
      if (!finalSoldPrice || !finalSoldToTeam) {
        const vBid = getVirtualHighestBid(auctionId);
        if (vBid && Number(vBid.player_id) === Number(playerId)) {
          finalSoldPrice = finalSoldPrice || vBid.amount;
          finalSoldToTeam = finalSoldToTeam || vBid.team_id;
        }

        if (!finalSoldPrice || !finalSoldToTeam) {
          const { data: highestBid, error: bidError } = await supabase
            .from('bids').select('amount, team_id').eq('player_id', playerId).eq('auction_id', auctionId)
            .order('amount', { ascending: false }).limit(1).maybeSingle();
          if (bidError) throw bidError;
          if (!highestBid && !finalSoldPrice) {
            return res.status(400).json({ error: 'No bids found for this player. Cannot mark as SOLD without a bid.' });
          }
          finalSoldPrice = finalSoldPrice || (highestBid ? highestBid.amount : 0);
          finalSoldToTeam = finalSoldToTeam || (highestBid ? highestBid.team_id : null);
        }
      }

      if (!finalSoldToTeam) {
        return res.status(400).json({ error: 'No team selected for sale' });
      }

      // Resolve team: use cache if it matches, else fetch
      let team = (cachedTeam && String(preTeamId) === String(finalSoldToTeam)) ? cachedTeam : null;
      if (!team) {
        // Try cache for the final team (may differ from preTeamId if fallback chain changed it)
        team = getCachedTeam(auctionId, finalSoldToTeam);
      }
      if (!team) {
        const { data: fetchedTeam, error: fetchTeamErr } = await supabase
          .from('teams').select('budget, name, logo').eq('id', finalSoldToTeam).eq('auction_id', auctionId).single();
        if (fetchTeamErr) throw fetchTeamErr;
        team = fetchedTeam;
        if (team) setCachedTeamBudget(auctionId, finalSoldToTeam, team);
      }

      if (!team) return res.status(400).json({ error: 'Team not found' });
      if (parseFloat(team.budget) < parseFloat(finalSoldPrice)) {
        return res.status(400).json({ error: 'Team does not have enough budget' });
      }

      newBudget = parseFloat(team.budget) - parseFloat(finalSoldPrice);
      teamName = team.name;
      teamLogo = team.logo;

      // Update in-memory team budget cache immediately
      updateCachedTeamBudget(auctionId, finalSoldToTeam, newBudget);
    }

    // Clear current player cache — it's being marked, next player cache set after load
    clearCachedCurrentPlayer(auctionId);

    // ── PHASE 3: Emit socket events IMMEDIATELY (UI feels instant) ───────────────
    clearVirtualBids(auctionId);

    if (status === 'SOLD') {
      io.emit('player-marked', { playerId, status, soldPrice: finalSoldPrice, soldToTeam: finalSoldToTeam, soldToTeamName: teamName, soldToTeamLogo: teamLogo });
      io.emit('team-budget-updated', { teamId: finalSoldToTeam, newBudget });
      io.emit('player-sold', { playerId, status, soldPrice: finalSoldPrice, soldToTeam: finalSoldToTeam, soldToTeamName: teamName, soldToTeamLogo: teamLogo });
    } else {
      io.emit('player-marked', { playerId, status, soldPrice: null, soldToTeam: null });
    }

    // ── PHASE 4: Initiate DB writes (non-blocking — kicked off before HTTP response) ──
    const dbWrites = status === 'SOLD'
      ? Promise.all([
          supabase.from('teams').update({ budget: newBudget }).eq('id', finalSoldToTeam).eq('auction_id', auctionId),
          supabase.from('players').update({
            status: 'SOLD',
            sold_price: finalSoldPrice,
            sold_to_team: finalSoldToTeam,
            was_unsold: 0
          }).eq('id', playerId).eq('auction_id', auctionId),
          supabase.from('bids').insert([{
            auction_id: auctionId,
            player_id: playerId,
            team_id: finalSoldToTeam,
            amount: finalSoldPrice,
            timestamp: new Date()
          }])
        ]).then(([{ error: e1 }, { error: e2 }, { error: e3 }]) => {
          if (e1) console.error('[mark-player] budget update error:', e1);
          if (e2) console.error('[mark-player] player status update error:', e2);
          if (e3) console.warn('[mark-player] bid insert warning:', e3);
        })
      : supabase.from('players').update({
          status: 'UNSOLD',
          sold_price: null,
          sold_to_team: null,
          was_unsold: 1
        }).eq('id', playerId).eq('auction_id', auctionId)
        .then(({ error }) => { if (error) console.error('[mark-player] unsold update error:', error); });

    // ── PHASE 5: Snapshot state for async next-player work, respond IMMEDIATELY ──
    // The pending players query and all subsequent work is deferred to setImmediate.
    // HTTP response fires RIGHT NOW — well under any timeout threshold.
    // The actual next player arrives via the `player-loaded` socket event (~200-800ms later).
    const currentState = getAuctionState(auctionId);
    const sequentialBaseline = (currentState && currentState.sequential_mode === 1)
      ? { ...currentState, sequential_last_serial: currentPlayer.serial_number ?? currentState.sequential_last_serial }
      : currentState;

    // Snapshot category queue values (all in-memory, no DB needed)
    const categoryQueueSnap = currentState?.category_queue ? [...currentState.category_queue] : null;
    const slotIndexSnap = currentState?.category_slot_index ?? 0;
    const slotServedSnap = currentState?.category_slot_served ?? 0;

    // Respond immediately — UI unblocks now, next player comes via socket
    lockTransferredToAsync = true;
    res.json({ success: true, nextPlayerLoaded: true, nextPlayer: null });

    // ── PHASE 6 (async): resolve pending players, pick next, persist, emit ──
    scheduleNextPlayerLoad({
      auctionId,
      io,
      playerId,
      status,
      dbWrites,
      currentState,
      sequentialBaseline,
      categoryQueueSnap,
      slotIndexSnap,
      slotServedSnap,
      logTag: 'mark-player'
    });

  } catch (err) {
    console.error('Error in mark-player:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Database error' });
    }
  } finally {
    if (!lockTransferredToAsync) {
      markPlayerLocks.delete(auctionId);
    }
  }
});

// ─── Sell as Owner (zero cost, no budget deduction) ──────────────────────────
router.post('/sell-as-owner', async (req, res) => {
  const { playerId, teamId } = req.body;
  const io = getAuctionIo(req);
  const auctionId = getAuctionId(req);

  if (!playerId || !teamId) {
    return res.status(400).json({ error: 'playerId and teamId are required' });
  }

  if (markPlayerLocks.has(auctionId)) {
    return res.status(429).json({ error: 'Player mark operation already in progress' });
  }

  const state = getAuctionState(auctionId);
  if (!state?.current_player_id || Number(state.current_player_id) !== Number(playerId)) {
    return res.status(400).json({ error: 'Only the currently loaded player can be sold as owner' });
  }

  markPlayerLocks.add(auctionId);
  let lockTransferredToAsync = false;

  try {
    // Resolve player from cache or DB
    let currentPlayer = getCachedCurrentPlayer(auctionId);
    if (currentPlayer && Number(currentPlayer.id) !== Number(playerId)) currentPlayer = null;

    if (!currentPlayer) {
      const { data: fetchedPlayer, error: playerErr } = await supabase
        .from('players')
        .select('id, name, serial_number, category, was_unsold, status, sold_price, sold_to_team, base_price, age, image, thumb_url, role, country')
        .eq('id', playerId).eq('auction_id', auctionId).single();
      if (playerErr) throw playerErr;
      currentPlayer = fetchedPlayer;
    }

    if (!currentPlayer) return res.status(404).json({ error: 'Player not found' });
    if (currentPlayer.status === 'SOLD') return res.status(400).json({ error: 'This player has already been sold' });

    // Resolve team (name + logo only — no budget deduction)
    let team = getCachedTeam(auctionId, teamId);
    if (!team) {
      const { data: fetchedTeam, error: teamErr } = await supabase
        .from('teams').select('budget, name, logo').eq('id', teamId).eq('auction_id', auctionId).single();
      if (teamErr) throw teamErr;
      team = fetchedTeam;
    }
    if (!team) return res.status(404).json({ error: 'Team not found' });

    const teamName = team.name;
    const teamLogo = team.logo;
    const currentBudget = parseFloat(team.budget) || 0;

    // Clear caches — do NOT touch budget cache
    clearCachedCurrentPlayer(auctionId);
    clearVirtualBids(auctionId);

    // Emit socket events immediately (UI feels instant)
    io.emit('player-marked', { playerId, status: 'SOLD', soldPrice: null, soldToTeam: teamId, soldToTeamName: teamName, soldToTeamLogo: teamLogo, isOwnerPick: true });
    io.emit('team-budget-updated', { teamId, newBudget: currentBudget }); // budget unchanged
    io.emit('player-sold', { playerId, status: 'SOLD', soldPrice: null, soldToTeam: teamId, soldToTeamName: teamName, soldToTeamLogo: teamLogo, isOwnerPick: true });

    // Non-blocking DB write
    const dbWrite = Promise.all([
      supabase.from('players').update({
        status: 'SOLD',
        sold_price: null,
        sold_to_team: teamId,
        is_owner_pick: true,
        was_unsold: 0
      }).eq('id', playerId).eq('auction_id', auctionId)
    ]).then(([{ error: e1 }]) => {
      if (e1) console.error('[sell-as-owner] player update error:', e1);
    });

    // Snapshot for async next-player work
    const currentState = getAuctionState(auctionId);
    const sequentialBaseline = (currentState && currentState.sequential_mode === 1)
      ? { ...currentState, sequential_last_serial: currentPlayer.serial_number ?? currentState.sequential_last_serial }
      : currentState;
    const categoryQueueSnap = currentState?.category_queue ? [...currentState.category_queue] : null;
    const slotIndexSnap = currentState?.category_slot_index ?? 0;
    const slotServedSnap = currentState?.category_slot_served ?? 0;

    lockTransferredToAsync = true;
    res.json({ success: true, nextPlayerLoaded: true, nextPlayer: null });

    scheduleNextPlayerLoad({
      auctionId,
      io,
      playerId,
      status: 'SOLD',
      dbWrites: dbWrite,
      currentState,
      sequentialBaseline,
      categoryQueueSnap,
      slotIndexSnap,
      slotServedSnap,
      logTag: 'sell-as-owner'
    });

  } catch (err) {
    console.error('Error in sell-as-owner:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Database error' });
  } finally {
    if (!lockTransferredToAsync) markPlayerLocks.delete(auctionId);
  }
});

// Reset bidding for next player
router.post('/reset-bidding', async (req, res) => {
  const io = getAuctionIo(req);
  const auctionId = getAuctionId(req);

  try {
    const state = getAuctionState(auctionId);

    if (!state || !state.current_player_id) {
      return res.status(400).json({ error: 'No active player' });
    }

    const { error: deleteError } = await supabase
      .from('bids')
      .delete()
      .eq('player_id', state.current_player_id)
      .eq('auction_id', auctionId);

    if (deleteError) throw deleteError;

    // ─── Admin Bidding: clear anonymous bid and virtual bids so next bid starts from base price ───
    clearAdminAnonymousBid(auctionId);
    clearVirtualBids(auctionId);

    // Fetch player base price so frontend can reset bid display without API call
    const { data: resetPlayer } = await supabase
      .from('players').select('base_price').eq('id', state.current_player_id).eq('auction_id', auctionId).single();

    io.emit('bidding-reset', {
      playerId: state.current_player_id,
      basePrice: resetPlayer ? resetPlayer.base_price : 0
    });
    res.json({ success: true });
  } catch (err) {
    console.error('Error resetting bidding:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Reset unsold tag for a player
router.post('/reset-unsold-tag/:playerId', async (req, res) => {
  const { playerId } = req.params;
  const io = getAuctionIo(req);
  const auctionId = getAuctionId(req);

  try {
    // Check current status first to know if we need to change it
    const { data: player, error: fetchError } = await supabase
      .from('players')
      .select('status')
      .eq('id', playerId)
      .eq('auction_id', auctionId)
      .single();

    if (fetchError) throw fetchError;
    if (!player) return res.status(404).json({ error: 'Player not found' });

    const newStatus = player.status === 'UNSOLD' ? 'AVAILABLE' : player.status;

    const { error: updateError } = await supabase
      .from('players')
      .update({
        was_unsold: 0,
        status: newStatus
      })
      .eq('id', playerId)
      .eq('auction_id', auctionId);

    if (updateError) throw updateError;

    // Pending player eligibility / priority changed — clear pending cache
    clearPendingPlayersCache(auctionId);
    // Emit event to update UI for all clients (admin and owners)
    io.emit('player-marked', { playerId });
    res.json({ success: true, message: 'Unsold tag reset successfully' });
  } catch (err) {
    console.error('Error resetting unsold tag:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Get all players
router.get('/players', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);

    // Fetch players scoped to auction
    let playersQuery = supabase
      .from('players')
      .select('*')
      .order('id', { ascending: true });
    playersQuery = playersQuery.eq('auction_id', auctionId);

    const { data: players, error: playersError } = await playersQuery;
    if (playersError) throw playersError;

    // Fetch teams to map names scoped to auction
    let teamsQuery = supabase
      .from('teams')
      .select('id, name');
    teamsQuery = teamsQuery.eq('auction_id', auctionId);

    const { data: teams, error: teamsError } = await teamsQuery;

    if (teamsError) throw teamsError;

    // Create team map
    const teamMap = {};
    if (teams) {
      teams.forEach(t => {
        teamMap[t.id] = t.name;
      });
    }

    // Flatten logic / Manual Join
    const processedPlayers = players.map(p => ({
      ...p,
      team_name: p.sold_to_team ? teamMap[p.sold_to_team] : null
    }));

    res.json({ players: processedPlayers });
  } catch (err) {
    console.error('Error getting players:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Get auction history
router.get('/history', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    const { data: history, error } = await supabase
      .from('bids')
      .select('*')
      .eq('auction_id', auctionId)
      .order('timestamp', { ascending: false })
      .limit(100);

    if (error) throw error;

    // Fetch players and teams manually
    const playerIds = [...new Set(history.map(b => b.player_id))];
    const teamIds = [...new Set(history.map(b => b.team_id))];

    const playerMap = {};
    if (playerIds.length > 0) {
      const { data: players } = await supabase.from('players').select('id, name, base_price').in('id', playerIds).eq('auction_id', auctionId);
      if (players) players.forEach(p => playerMap[p.id] = p);
    }

    const teamMap = {};
    if (teamIds.length > 0) {
      const { data: teams } = await supabase.from('teams').select('id, name').in('id', teamIds).eq('auction_id', auctionId);
      if (teams) teams.forEach(t => teamMap[t.id] = t);
    }

    // Flatten
    const processedHistory = history.map(b => ({
      ...b,
      player_name: playerMap[b.player_id]?.name,
      base_price: playerMap[b.player_id]?.base_price,
      team_name: teamMap[b.team_id]?.name
    }));

    res.json({ history: processedHistory });
  } catch (err) {
    console.error('Error getting history:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Upload image endpoint
router.post('/upload-image', upload.single('image'), async (req, res) => {
  if (!req.file) {
    console.error('No file uploaded');
    return res.status(400).json({ error: 'No file uploaded' });
  }

  try {
    const auctionId = getAuctionId(req);
    console.log('File uploaded to memory:', req.file.originalname, req.file.size, 'bytes');

    const fileContent = req.file.buffer;
    const uniqueId = `${Date.now()}-${Math.round(Math.random() * 1E9)}`;
    const mainFilename = `${auctionId}/main/${uniqueId}.webp`;
    const thumbFilename = `${auctionId}/thumb/${uniqueId}.webp`;

    // Process main image (800x1000, WebP, 75 quality)
    const mainBuffer = await sharp(fileContent)
      .resize(800, 1000, { fit: 'cover' })
      .webp({ quality: 75 })
      .toBuffer();

    // Process thumbnail image (400x500, WebP, 70 quality)
    const thumbBuffer = await sharp(fileContent)
      .resize(400, 500, { fit: 'cover' })
      .webp({ quality: 70 })
      .toBuffer();

    // Convert WebP Buffer to ArrayBuffer using base64 due to Vercel dropping native NodeJS Buffers 
    const mainBase64 = mainBuffer.toString('base64');
    const mainArrayBuffer = decode(mainBase64);

    // Upload Main Image
    const { error: mainError } = await supabase
      .storage
      .from('auction-images')
      .upload(mainFilename, mainArrayBuffer, {
        contentType: 'image/webp',
        upsert: true
      });

    if (mainError) {
      console.error('Supabase storage main image upload error:', mainError);
      throw mainError;
    }

    // Convert WebP Buffer to ArrayBuffer using base64
    const thumbBase64 = thumbBuffer.toString('base64');
    const thumbArrayBuffer = decode(thumbBase64);

    // Upload Thumbnail Image
    const { error: thumbError } = await supabase
      .storage
      .from('auction-images')
      .upload(thumbFilename, thumbArrayBuffer, {
        contentType: 'image/webp',
        upsert: true
      });

    if (thumbError) {
      console.error('Supabase storage thumb image upload error:', thumbError);
      throw thumbError;
    }

    // Get public URLs
    const { data: mainUrlData } = supabase
      .storage
      .from('auction-images')
      .getPublicUrl(mainFilename);

    const { data: thumbUrlData } = supabase
      .storage
      .from('auction-images')
      .getPublicUrl(thumbFilename);

    const imageUrl = mainUrlData.publicUrl;
    const thumbUrl = thumbUrlData.publicUrl;

    console.log('Images uploaded to Supabase:', { imageUrl, thumbUrl });

    // Clean up local file (No longer needed for memoryStorage)

    res.json({ success: true, imageUrl, thumbUrl });
  } catch (error) {
    console.error('Upload error:', error);
    // Try to cleanup (No longer needed)
    res.status(500).json({ error: 'Failed to process upload: ' + error.message });
  }
});

// Add new player
router.post('/players', async (req, res) => {
  const { name, image, role, country, age, base_price, serial_number, category } = req.body;
  const io = getAuctionIo(req);
  const auctionId = getAuctionId(req);

  if (!name || !role || !base_price) {
    return res.status(400).json({ error: 'Name, role, and base_price are required' });
  }

  try {
    let finalSerialNum = null;

    if (serial_number !== undefined && serial_number !== null && serial_number !== '') {
      const serialNum = parseInt(serial_number);
      finalSerialNum = serialNum;

      // Check if serial number already exists
      let checkQuery = supabase.from('players').select('id').eq('serial_number', serialNum);
      checkQuery = checkQuery.eq('auction_id', auctionId);
      const { data: existing, error: checkError } = await checkQuery.maybeSingle();

      if (checkError) throw checkError;

      if (existing) {
        // Shift all players with serial_number >= serialNum up by 1
        // Fetch all affected rows
        let shiftQuery = supabase.from('players').select('id, serial_number').gte('serial_number', serialNum).order('serial_number', { ascending: false });
        shiftQuery = shiftQuery.eq('auction_id', auctionId);
        const { data: playersToShift, error: fetchError } = await shiftQuery; // Start from end to avoid constraint issues if unique? serial_number is not unique constraint in schema but implies order

        if (fetchError) throw fetchError;

        if (playersToShift && playersToShift.length > 0) {
          const updates = playersToShift.map(p => ({
            id: p.id,
            auction_id: auctionId,
            serial_number: p.serial_number + 1
          }));
          // Upsert
          const { error: upsertError } = await supabase
            .from('players')
            .upsert(updates);

          if (upsertError) throw upsertError;
        }
      }
    }

    // Insert new player
    const { data: newPlayer, error: insertError } = await supabase
      .from('players')
      .insert([{
        name,
        image: image || null,
        thumb_url: req.body.thumb_url || null,
        role,
        country: country || null,
        base_price: base_price,
        age: age ? parseInt(age) : null,
        status: 'AVAILABLE',
        category: category ? String(category).trim() : null,
        serial_number: finalSerialNum,
        auction_id: auctionId
      }])
      .select()
      .single();

    if (insertError) throw insertError;

    console.log('Player added:', newPlayer.name);
    io.emit('player-added', { player: newPlayer });
    // A new player was added — pending players cache is now stale; clear it
    clearPendingPlayersCache(auctionId);
    res.json({ success: true, player: newPlayer });

  } catch (err) {
    console.error('Error adding player:', err);
    res.status(500).json({ error: 'Database error: ' + err.message });
  }
});

// Bulk add players
router.post('/players-bulk', async (req, res) => {
  const { players } = req.body;
  const io = getAuctionIo(req);
  const auctionId = getAuctionId(req);

  if (!players || !Array.isArray(players) || players.length === 0) {
    return res.status(400).json({ error: 'Invalid players data' });
  }

  try {
    const validPlayers = [];
    const errors = [];

    // Pre-process and validate
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (!p.name || !p.role || p.base_price === undefined || p.base_price === null || String(p.base_price).trim() === '') {
        errors.push({ index: i, error: 'Missing required fields (Name, Role, Base Price)', data: p });
        continue;
      }
      const cleanPrice = String(p.base_price).replace(/[^0-9.]/g, '');
      const basePrice = parseFloat(cleanPrice);
      if (isNaN(basePrice)) {
        errors.push({ index: i, error: 'Invalid Base Price format: ' + p.base_price, data: p });
        continue;
      }
      validPlayers.push({
        name: String(p.name).trim(),
        role: String(p.role).trim(),
        base_price: basePrice,
        country: p.country ? String(p.country).trim() : null,
        age: p.age ? parseInt(p.age) || null : null,
        serial_number: p.serial_number ? parseInt(p.serial_number) || null : null,
        status: 'AVAILABLE',
        category: p.category ? String(p.category).trim() : null,
        image: p.image || null,
        thumb_url: p.thumb_url || null,
        auction_id: auctionId
      });
    }

    if (validPlayers.length === 0) {
      return res.status(400).json({ error: 'No valid players found to add', detailedErrors: errors });
    }

    // Bulk insert
    const { data: inserted, error: insertError } = await supabase
      .from('players')
      .insert(validPlayers)
      .select();

    if (insertError) throw insertError;

    console.log(`Bulk added ${inserted.length} players`);

    // Emit event for frontend update
    io.emit('player-added', { count: inserted.length });
    // Bulk import changed the player list — pending players cache is now stale
    clearPendingPlayersCache(auctionId);

    res.json({
      success: true,
      count: inserted.length,
      totalProcessed: players.length,
      errors: errors.length > 0 ? errors : undefined
    });

  } catch (err) {
    console.error('Error adding players bulk:', err);
    res.status(500).json({ error: 'Database error: ' + err.message });
  }
});

// Bulk add players with photos (multipart: playerFile + photoZip)
const bulkUploadDir = path.join(os.tmpdir(), 'auction_bulk_uploads');
if (!fs.existsSync(bulkUploadDir)) {
  try {
    fs.mkdirSync(bulkUploadDir, { recursive: true });
  } catch (_) {}
}

const bulkUpload = multer({
  dest: bulkUploadDir,
  limits: { fileSize: 100 * 1024 * 1024 } // 100MB limit for ZIP
});

router.post('/players-bulk-with-photos',
  (req, res, next) => {
    bulkUpload.fields([
      { name: 'playerFile', maxCount: 1 },
      { name: 'photoZip', maxCount: 1 }
    ])(req, res, (err) => {
      if (err) {
        console.error('Multer upload error in bulk upload:', err);
        return res.status(400).json({ error: err.message || 'File upload failed' });
      }
      next();
    });
  },
  async (req, res) => {
    const io = getAuctionIo(req);
    const auctionId = getAuctionId(req);
    let extractDir = null;

    if (!auctionId) {
      return res.status(400).json({ error: 'Auction ID is required for bulk player import' });
    }

    try {
      // 1. Parse the player file (xlsx, xls, or csv) using XLSX for robust quoted comma support
      const playerFileArr = req.files ? req.files['playerFile'] : null;
      if (!playerFileArr || playerFileArr.length === 0) {
        return res.status(400).json({ error: 'Player file (xlsx/csv) is required' });
      }
      const playerFile = playerFileArr[0];

      const fileBuffer = fs.readFileSync(playerFile.path);
      const workbook = XLSX.read(fileBuffer, { type: 'buffer' });
      const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
      const jsonData = XLSX.utils.sheet_to_json(firstSheet, { defval: '' });

      // Normalize headers to lowercase and remove spaces
      const playerRows = jsonData.map(row => {
        const normalized = {};
        Object.keys(row).forEach(key => {
          const cleanKey = key.replace(/[\r\n\s]+/g, '').toLowerCase();
          normalized[cleanKey] = row[key];
        });
        return normalized;
      });

      if (playerRows.length === 0) {
        return res.status(400).json({ error: 'No player data found in file' });
      }

      // Validate required fields
      const validPlayers = [];
      const errors = [];
      for (let i = 0; i < playerRows.length; i++) {
        const p = playerRows[i];
        if (!p.name || !p.role || p.base_price === undefined || p.base_price === null || String(p.base_price).trim() === '') {
          errors.push({ index: i, error: 'Missing required fields (name, role, base_price)', data: p });
          continue;
        }

        const cleanPrice = String(p.base_price).replace(/[^0-9.]/g, '');
        const basePrice = parseFloat(cleanPrice);
        if (isNaN(basePrice)) {
          errors.push({ index: i, error: 'Invalid base_price: ' + p.base_price, data: p });
          continue;
        }

        validPlayers.push({
          name: String(p.name).trim(),
          role: String(p.role).trim(),
          base_price: basePrice,
          country: p.country ? String(p.country).trim() : null,
          age: p.age ? parseInt(p.age) || null : null,
          serial_number: p.serial_number ? parseInt(p.serial_number) || null : null,
          status: 'AVAILABLE',
          category: p.category ? String(p.category).trim() : null,
          image: null,
          thumb_url: null,
          auction_id: auctionId
        });
      }

      if (validPlayers.length === 0) {
        return res.status(400).json({ error: 'No valid players found in file', detailedErrors: errors });
      }

      // 2. Extract photos from ZIP to disk if provided
      const photoZipArr = req.files ? req.files['photoZip'] : null;
      let imagePaths = [];

      if (photoZipArr && photoZipArr.length > 0) {
        try {
          extractDir = path.join(os.tmpdir(), `upload_${Date.now()}`);
          fs.mkdirSync(extractDir, { recursive: true });

          const zip = new AdmZip(photoZipArr[0].path);
          const entries = zip.getEntries();

          let validEntries = entries.filter(entry => {
            if (entry.isDirectory) return false;
            const name = entry.entryName.toLowerCase();
            if (name.startsWith('__macosx') || name.startsWith('.') || name.includes('/.')) return false;
            return /\.(jpg|jpeg|png|webp|gif|bmp)$/i.test(name);
          });

          validEntries.sort((a, b) => {
            const nameA = a.entryName.split('/').pop();
            const nameB = b.entryName.split('/').pop();
            return nameA.localeCompare(nameB, undefined, { numeric: true, sensitivity: 'base' });
          });

          const maxToExtract = Math.min(validEntries.length, validPlayers.length);
          for (let i = 0; i < maxToExtract; i++) {
            const entry = validEntries[i];
            const ext = path.extname(entry.entryName).toLowerCase() || '.jpg';
            const diskPath = path.join(extractDir, `img_${i}${ext}`);
            fs.writeFileSync(diskPath, entry.getData());
            imagePaths.push(diskPath);
            entry.setData(null);
          }

          console.log(`[Auction ${auctionId}] Extracted ${imagePaths.length} images for ${validPlayers.length} players`);
        } catch (zipErr) {
          console.error('Error parsing ZIP:', zipErr);
          return res.status(400).json({ error: 'Failed to extract photos.zip: ' + zipErr.message });
        }
      }

      // 3. Deduplicate: skip players already in this auction (prevents double-insert on network retry)
      const { data: existingPlayers } = await supabase
        .from('players')
        .select('name')
        .eq('auction_id', auctionId);
      const existingNames = new Set((existingPlayers || []).map(p => p.name.trim().toLowerCase()));
      const dedupedPlayers = validPlayers.filter(p => !existingNames.has(p.name.trim().toLowerCase()));

      if (dedupedPlayers.length === 0) {
        return res.status(409).json({
          error: 'All players already exist in this auction (possible duplicate upload). No players were added.'
        });
      }

      const { data: inserted, error: insertError } = await supabase
        .from('players')
        .insert(dedupedPlayers)
        .select();

      if (insertError) throw insertError;

      console.log(`[Auction ${auctionId}] Bulk added ${inserted.length} players`);
      io.emit('player-added', { count: inserted.length });

      // 4. Low-memory sequential photo processing:
      //    - sharp concurrency=1 prevents libvips memory spikes
      //    - .rotate() auto-corrects EXIF orientation (fixes sideways phone photos)
      //    - skip images >15 MB to protect Render free-tier memory
      //    - unlink each image immediately after upload
      const MAX_IMG_BYTES = 15 * 1024 * 1024;
      const photoErrors = [];
      sharp.cache(false);
      sharp.concurrency(1);

      for (let i = 0; i < inserted.length; i++) {
        if (i >= imagePaths.length) break;
        const player = inserted[i];
        const diskPath = imagePaths[i];

        try {
          const stat = fs.statSync(diskPath);
          if (stat.size > MAX_IMG_BYTES) {
            console.warn(`[Auction ${auctionId}] Skipping oversized image for ${player.name} (${(stat.size/1024/1024).toFixed(1)} MB)`);
            photoErrors.push({ player: player.name, error: `Image too large (${(stat.size/1024/1024).toFixed(1)} MB). Max 15 MB.` });
            continue;
          }

          const playerName = player.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
          const uniqueId = `${Date.now()}_${player.id}`;
          const mainFilename = `${auctionId}/main/${uniqueId}_${playerName}.webp`;
          const thumbFilename = `${auctionId}/thumb/${uniqueId}_${playerName}.webp`;

          // EXIF auto-rotate then resize
          const mainBuffer = await sharp(diskPath)
            .rotate()
            .resize(800, 1000, { fit: 'cover' })
            .webp({ quality: 75 })
            .toBuffer();

          const thumbBuffer = await sharp(mainBuffer)
            .resize(400, 500, { fit: 'cover' })
            .webp({ quality: 70 })
            .toBuffer();

          const { error: mainError } = await supabase.storage
            .from('auction-images')
            .upload(mainFilename, mainBuffer, { contentType: 'image/webp', upsert: true });
          if (mainError) throw mainError;

          const { error: thumbError } = await supabase.storage
            .from('auction-images')
            .upload(thumbFilename, thumbBuffer, { contentType: 'image/webp', upsert: true });
          if (thumbError) throw thumbError;

          const { data: mainUrlData } = supabase.storage.from('auction-images').getPublicUrl(mainFilename);
          const { data: thumbUrlData } = supabase.storage.from('auction-images').getPublicUrl(thumbFilename);

          const { error: updateImageError } = await supabase
            .from('players')
            .update({ image: mainUrlData.publicUrl, thumb_url: thumbUrlData.publicUrl })
            .eq('id', player.id)
            .eq('auction_id', auctionId);
          if (updateImageError) throw updateImageError;

          console.log(`[Auction ${auctionId}] Photo uploaded for ${player.name} (${i+1}/${Math.min(inserted.length, imagePaths.length)})`);
        } catch (imgErr) {
          console.error(`[Auction ${auctionId}] Image error for ${player.name}:`, imgErr);
          photoErrors.push({ player: player.name, error: imgErr.message });
        } finally {
          try { if (diskPath && fs.existsSync(diskPath)) fs.unlinkSync(diskPath); } catch (_) {}
        }
      }

      io.emit('photos-processed', { count: inserted.length, failed: photoErrors.length });
      // Bulk import changed the player list — pending players cache is now stale
      clearPendingPlayersCache(auctionId);
      res.json({
        success: true,
        count: inserted.length,
        totalProcessed: playerRows.length,
        photosMatched: Math.min(imagePaths.length, dedupedPlayers.length),
        errors: errors.length > 0 ? errors : undefined,
        photoErrors: photoErrors.length > 0 ? photoErrors : undefined,
        message: photoErrors.length
          ? 'Players were inserted, but some photos could not be processed.'
          : 'Players and photos were processed successfully.'
      });

    } catch (err) {
      console.error(`[Auction ${auctionId}] Error in bulk import with photos:`, err);
      res.status(500).json({ error: 'Server error: ' + err.message });
    } finally {
      if (extractDir) {
        try { fs.rmSync(extractDir, { recursive: true, force: true }); } catch (_) {}
      }
      const pfArr = req.files ? req.files['playerFile'] : null;
      if (pfArr && pfArr[0]?.path) { try { if (fs.existsSync(pfArr[0].path)) fs.unlinkSync(pfArr[0].path); } catch (_) {} }
      const pzArr = req.files ? req.files['photoZip'] : null;
      if (pzArr && pzArr[0]?.path) { try { if (fs.existsSync(pzArr[0].path)) fs.unlinkSync(pzArr[0].path); } catch (_) {} }
    }
  }
);

// Update player
router.put('/players/:id', async (req, res) => {
  const { id } = req.params;
  const { name, image, thumb_url, role, country, age, base_price, status, sold_price, sold_to_team, serial_number, category } = req.body;
  const io = getAuctionIo(req);
  const auctionId = getAuctionId(req);

  try {
    // Handle serial number logic if needed
    if (serial_number !== undefined) {
      // Get current player details
      const { data: currentPlayer, error: fetchError } = await supabase
        .from('players')
        .select('serial_number')
        .eq('id', id)
        .eq('auction_id', auctionId)
        .single();

      if (fetchError) throw fetchError;

      const oldSerial = currentPlayer?.serial_number;
      const newSerial = serial_number !== null && serial_number !== '' ? parseInt(serial_number) : null;

      if (newSerial !== oldSerial) {
        if (newSerial === null && oldSerial !== null) {
          // Shift > oldSerial down by 1
          // fetch p > oldSerial
          // p.serial - 1
          const { data: shiftDown, error: sErr } = await supabase.from('players').select('id, serial_number').gt('serial_number', oldSerial).eq('auction_id', auctionId);
          if (sErr) throw sErr;
          if (shiftDown.length > 0) {
            await supabase.from('players').upsert(shiftDown.map(p => ({ id: p.id, auction_id: auctionId, serial_number: p.serial_number - 1 })));
          }
        } else if (newSerial !== null) {
          // Check collision for newSerial
          const { data: conflict } = await supabase.from('players').select('id').eq('serial_number', newSerial).neq('id', id).eq('auction_id', auctionId).maybeSingle();

          if (oldSerial === null) {
            // Obtaining new number. If conflict, shift >= newSerial up
            if (conflict) {
              const { data: shiftUp } = await supabase.from('players').select('id, serial_number').gte('serial_number', newSerial).eq('auction_id', auctionId);
              if (shiftUp && shiftUp.length > 0) {
                await supabase.from('players').upsert(shiftUp.map(p => ({ id: p.id, auction_id: auctionId, serial_number: p.serial_number + 1 })));
              }
            }
          } else {
            // Moving number
            if (newSerial > oldSerial) {
              // Shift (oldSerial, newSerial] down by 1
              const { data: shiftDown } = await supabase.from('players').select('id, serial_number').gt('serial_number', oldSerial).lte('serial_number', newSerial).neq('id', id).eq('auction_id', auctionId);
              if (shiftDown && shiftDown.length > 0) {
                await supabase.from('players').upsert(shiftDown.map(p => ({ id: p.id, auction_id: auctionId, serial_number: p.serial_number - 1 })));
              }
            } else { // newSerial < oldSerial
              // Shift [newSerial, oldSerial) up by 1
              const { data: shiftUp } = await supabase.from('players').select('id, serial_number').gte('serial_number', newSerial).lt('serial_number', oldSerial).neq('id', id).eq('auction_id', auctionId);
              if (shiftUp && shiftUp.length > 0) {
                await supabase.from('players').upsert(shiftUp.map(p => ({ id: p.id, auction_id: auctionId, serial_number: p.serial_number + 1 })));
              }
            }
          }
        }
      }
    }

    // Now update the player fields
    const updates = {};
    if (name !== undefined) updates.name = name;
    if (image !== undefined) updates.image = image; // Supabase path or URL
    if (thumb_url !== undefined) updates.thumb_url = thumb_url;
    if (role !== undefined) updates.role = role;
    if (country !== undefined) updates.country = country;
    if (base_price !== undefined) updates.base_price = base_price;
    if (status !== undefined) updates.status = status;
    if (age !== undefined) updates.age = age !== null && age !== '' ? parseInt(age) : null;
    if (sold_price !== undefined) updates.sold_price = sold_price;
    if (sold_to_team !== undefined) updates.sold_to_team = sold_to_team;
    if (serial_number !== undefined) {
      updates.serial_number = serial_number !== null && serial_number !== '' ? parseInt(serial_number) : null;
    }
    if (category !== undefined) {
      updates.category = category ? String(category).trim() : null;
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    const { data: updatedPlayer, error: updateError } = await supabase
      .from('players')
      .update(updates)
      .eq('id', id)
      .eq('auction_id', auctionId)
      .select()
      .single();

    if (updateError) throw updateError;

    clearPendingPlayersCache(auctionId);
    const liveState = getAuctionState(auctionId);
    if (liveState && Number(liveState.current_player_id) === Number(id)) {
      clearCachedCurrentPlayer(auctionId);
    }

    io.emit('player-updated', { player: updatedPlayer });
    res.json({ success: true, player: updatedPlayer });
  } catch (err) {
    console.error('Error updating player:', err);
    res.status(500).json({ error: 'Database error: ' + err.message });
  }
});

// Delete player
router.delete('/players/:id', async (req, res) => {
  const { id } = req.params;
  const io = getAuctionIo(req);
  const auctionId = getAuctionId(req);

  try {
    // Check if current player
    const state = getAuctionState(getAuctionId(req));
    if (state && state.current_player_id === parseInt(id)) {
      return res.status(400).json({ error: 'Cannot delete player that is currently being auctioned' });
    }

    // Delete bids and trades referencing this player
    await supabase.from('bids').delete().eq('player_id', id).eq('auction_id', auctionId);
    await supabase.from('trades').delete().eq('player_id', id).eq('auction_id', auctionId);

    // Delete player image from storage if exists
    const { data: player } = await supabase.from('players').select('image, thumb_url').eq('id', id).eq('auction_id', auctionId).single();
    if (player && player.image) {
      const extractStoragePath = (url) => url?.match(/\/auction-images\/(.+)$/)?.[1] || null;
      const paths = [extractStoragePath(player.image), extractStoragePath(player.thumb_url)].filter(Boolean);
      if (paths.length) await supabase.storage.from('auction-images').remove(paths);
    }

    // Delete player
    const { error: deleteError } = await supabase.from('players').delete().eq('id', id).eq('auction_id', auctionId);
    if (deleteError) throw deleteError;

    io.emit('player-deleted', { playerId: parseInt(id) });
    // Player removed — pending players cache is now stale; clear it
    clearPendingPlayersCache(auctionId);
    res.json({ success: true });
  } catch (err) {
    console.error('Error deleting player:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Get all teams
router.get('/teams', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    let teamsQuery = supabase.from('teams').select('*').order('id', { ascending: true });
    teamsQuery = teamsQuery.eq('auction_id', auctionId);
    const { data: teams, error } = await teamsQuery;

    if (error) throw error;

    // Fetch owners manually
    const ownerIds = [...new Set(teams.map(t => t.owner_id).filter(id => id))];
    const ownerMap = {};
    if (ownerIds.length > 0) {
      const { data: users } = await supabase.from('users').select('id, username').in('id', ownerIds).eq('auction_id', auctionId);
      if (users) users.forEach(u => ownerMap[u.id] = u.username);
    }

    const teamsWithDetails = teams.map(t => ({
      ...t,
      owner_username: t.owner_id ? ownerMap[t.owner_id] : null,
      bidding_locked: t.bidding_locked === 1
    }));

    res.json(teamsWithDetails);
  } catch (err) {
    console.error('Error getting teams:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Add new team
router.post('/teams', upload.single('logo'), async (req, res) => {
  const { name, owner_name, budget } = req.body;
  const io = getAuctionIo(req);
  const auctionId = getAuctionId(req);

  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'Team name is required' });
  }

  try {
    // Upload logo if exists - smartly compress to WebP
    let logoPath = null;
    if (req.file) {
      const logoBuffer = await sharp(req.file.buffer)
        .resize(500, 500, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer();

      const logoBase64 = logoBuffer.toString('base64');
      const arrayBuffer = decode(logoBase64);
      const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E6);
      const filename = `${auctionId}/teams/team-${uniqueSuffix}.webp`;

      const { error: uploadError } = await supabase.storage.from('auction-images').upload(filename, arrayBuffer, { upsert: true, contentType: 'image/webp' });
      if (uploadError) console.error('Logo upload error:', uploadError);
      else {
        const { data: publicUrlData } = supabase.storage.from('auction-images').getPublicUrl(filename);
        logoPath = publicUrlData.publicUrl;
      }
    }

    const teamBudget = budget ? parseFloat(budget) : 1000000;

    // Check name uniqueness scoped to auction
    let checkTeamQuery = supabase.from('teams').select('id').eq('name', name.trim());
    checkTeamQuery = checkTeamQuery.eq('auction_id', auctionId);
    const { data: existing } = await checkTeamQuery.maybeSingle();
    if (existing) return res.status(400).json({ error: 'Team name already exists' });

    // Insert team first to get ID
    const { data: team, error: insertError } = await supabase
      .from('teams')
      .insert([{
        name: name.trim(),
        owner_name: owner_name || null,
        logo: logoPath,
        budget: teamBudget,
        bidding_locked: 0,
        auction_id: auctionId
      }])
      .select()
      .single();

    if (insertError) throw insertError;

    // Credentials generation
    let username = '';
    let password = '';
    let isUnique = false;
    let baseUsername = name.trim().toLowerCase().replace(/[^a-z0-9]/g, '').substring(0, 3);
    if (baseUsername.length < 3) baseUsername = (baseUsername + 'team').substring(0, 3);

    while (!isUnique) {
      const suffix = Math.floor(100 + Math.random() * 900);
      username = `${baseUsername}${suffix}`;
      const { count } = await supabase.from('users').select('id', { count: 'exact', head: true }).eq('username', username).eq('auction_id', auctionId);
      if (count === 0) isUnique = true;
    }
    password = username;
    const hashedPassword = await bcrypt.hash(password, 10);

    // Create User
    const { data: user, error: userError } = await supabase
      .from('users')
      .insert([{
        username,
        password: hashedPassword,
        role: 'owner',
        team_id: team.id,
        auction_id: auctionId
      }])
      .select()
      .single();

    if (userError) throw userError;

    // Update team with owner info
    const { data: finalTeam, error: finalUpdateError } = await supabase
      .from('teams')
      .update({
        owner_id: user.id,
        access_code: username,
        plain_password: password
      })
      .eq('id', team.id)
      .eq('auction_id', auctionId)
      .select()
      .single();

    if (finalUpdateError) throw finalUpdateError;

    io.emit('team-added', { team: finalTeam });
    res.json({
      success: true,
      team: finalTeam,
      credentials: { username, password }
    });

  } catch (err) {
    console.error('Error adding team:', err);
    res.status(500).json({ error: 'Server error: ' + err.message });
  }
});

// Update team
router.put('/teams/:id', upload.single('logo'), async (req, res) => {
  const { id } = req.params;
  const { name, owner_name, budget } = req.body;
  const io = getAuctionIo(req);
  const auctionId = getAuctionId(req);

  try {
    const updates = {};
    if (name) updates.name = name;
    if (owner_name !== undefined) updates.owner_name = owner_name;
    if (budget !== undefined) updates.budget = parseFloat(budget);

    if (req.file) {
      const logoBuffer = await sharp(req.file.buffer)
        .resize(500, 500, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer();

      const logoBase64 = logoBuffer.toString('base64');
      const arrayBuffer = decode(logoBase64);
      const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E6);
      const filename = `${auctionId}/teams/team-${uniqueSuffix}.webp`;

      const { error: uploadError } = await supabase.storage.from('auction-images').upload(filename, arrayBuffer, { upsert: true, contentType: 'image/webp' });
      if (uploadError) console.error('Logo upload error:', uploadError);
      else {
        const { data: publicUrlData } = supabase.storage.from('auction-images').getPublicUrl(filename);
        updates.logo = publicUrlData.publicUrl;
      }
    }

    if (Object.keys(updates).length === 0) return res.status(400).json({ error: 'No fields' });

    const { data: updatedTeam, error: updateError } = await supabase
      .from('teams')
      .update(updates)
      .eq('id', id)
      .eq('auction_id', auctionId)
      .select()
      .single();

    if (updateError) throw updateError;

    // Evict team from in-memory budget cache so any budget/name/logo edit via
    // Team Management is immediately respected by the next sell calculation.
    evictTeamFromCache(auctionId, id);
    if (updates.budget !== undefined) {
      io.emit('team-budget-updated', { teamId: updatedTeam.id, newBudget: parseFloat(updatedTeam.budget) });
    }

    io.emit('team-updated', { team: updatedTeam });
    res.json({ success: true, team: updatedTeam });
  } catch (err) {
    console.error('Error updating team:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Delete team
// Delete team
router.delete('/teams/:id', async (req, res) => {
  const { id } = req.params;
  const io = getAuctionIo(req);
  const auctionId = getAuctionId(req);

  try {
    // Check constraints - check for bids and sold players
    const { count: bidCount } = await supabase.from('bids').select('id', { count: 'exact', head: true }).eq('team_id', id).eq('auction_id', auctionId);
    const { count: playerCount } = await supabase.from('players').select('id', { count: 'exact', head: true }).eq('sold_to_team', id).eq('auction_id', auctionId);

    if (bidCount > 0 || playerCount > 0) {
      return res.status(400).json({ error: 'Cannot delete team with existing bids or sold players' });
    }

    // 1. Break likely circular dependency: Set owner_id to NULL on the team
    await supabase.from('teams').update({ owner_id: null }).eq('id', id).eq('auction_id', auctionId);

    // 2. Delete all users associated with this team (this should catch the owner)
    // Note: If multiple users exist for one team (shouldn't happen but good to be safe), this cleans them up.
    const { error: deleteUsersError } = await supabase.from('users').delete().eq('team_id', id).eq('auction_id', auctionId);
    if (deleteUsersError) {
      console.error('Error deleting team users:', deleteUsersError);
      // Continue anyway, as we want to delete the team
    }

    // 3. Delete team
    const { error: deleteTeamError } = await supabase.from('teams').delete().eq('id', id).eq('auction_id', auctionId);
    if (deleteTeamError) throw deleteTeamError;

    evictTeamFromCache(auctionId, id);
    io.emit('team-deleted', { teamId: parseInt(id) });
    res.json({ success: true });
  } catch (err) {
    console.error('Error deleting team:', err);
    res.status(500).json({ error: 'Server error: ' + err.message });
  }
});

// Update team budget
router.put('/teams/:id/budget', async (req, res) => {
  const { id } = req.params;
  const { budget } = req.body;
  const io = getAuctionIo(req);
  const auctionId = getAuctionId(req);

  try {
    const { error } = await supabase.from('teams').update({ budget }).eq('id', id).eq('auction_id', auctionId);
    if (error) throw error;

    // Evict this team from the in-memory cache so the next sell always reads
    // fresh budget from DB — prevents stale cache overwriting a manual edit.
    // The sell flow (mark-player) will re-cache the team after fetching from DB.
    evictTeamFromCache(auctionId, id);

    io.emit('team-budget-updated', { teamId: parseInt(id), newBudget: parseFloat(budget) });
    res.json({ success: true, budget });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

// Lock/unlock team bidding
router.put('/teams/:id/lock-bidding', async (req, res) => {
  const { id } = req.params;
  const { locked } = req.body;
  const io = getAuctionIo(req);
  const auctionId = getAuctionId(req);

  try {
    const { error } = await supabase.from('teams').update({ bidding_locked: locked ? 1 : 0 }).eq('id', id).eq('auction_id', auctionId);
    if (error) throw error;

    io.emit('team-bidding-locked', { teamId: parseInt(id), locked });
    res.json({ success: true, locked });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

// Update team credentials manually
router.put('/teams/:id/credentials', async (req, res) => {
  const { id } = req.params;
  const { username, password } = req.body;
  const io = getAuctionIo(req);
  const auctionId = getAuctionId(req);

  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password are required' });
  }

  try {
    const { data: team } = await supabase.from('teams').select('owner_id').eq('id', id).eq('auction_id', auctionId).single();
    if (!team) return res.status(404).json({ error: 'Team not found' });

    // Check conflict (username taken by someone else?)
    // We check if any user has this username, EXCLUDING the current owner_id (if it exists)
    let query = supabase.from('users').select('id').eq('username', username).eq('auction_id', auctionId);
    if (team.owner_id) {
      query = query.neq('id', team.owner_id);
    }
    const { data: existing } = await query.maybeSingle();

    if (existing) return res.status(400).json({ error: 'Username taken' });

    const hashedPassword = await bcrypt.hash(password, 10);
    let ownerId = team.owner_id;

    if (ownerId) {
      // Try to update existing user
      const { error: updateError } = await supabase.from('users').update({ username, password: hashedPassword }).eq('id', ownerId).eq('auction_id', auctionId);
      if (updateError) {
        console.error("Error updating user, might rely on recreating:", updateError);
      }
      // Verify if user actually exists still
      const { data: userCheck } = await supabase.from('users').select('id').eq('id', ownerId).eq('auction_id', auctionId).maybeSingle();
      if (!userCheck) {
        ownerId = null; // Valid user not found, recreate
      }
    }

    if (!ownerId) {
      // Create new user if no owner_id or user missing
      const { data: newUser, error: createError } = await supabase
        .from('users')
        .insert([{
          username,
          password: hashedPassword,
          role: 'owner',
          team_id: id,
          auction_id: auctionId
        }])
        .select()
        .single();

      if (createError) throw createError;
      ownerId = newUser.id;
    }

    // Update team
    const { data: updatedTeam, error: updateError } = await supabase
      .from('teams')
      .update({
        access_code: username,
        plain_password: password,
        owner_id: ownerId
      })
      .eq('id', id)
      .eq('auction_id', auctionId)
      .select()
      .single();

    if (updateError) throw updateError;

    const teamToSend = {
      ...updatedTeam,
      bidding_locked: updatedTeam.bidding_locked === 1
    };

    io.emit('team-updated', { team: teamToSend });
    res.json({ success: true, team: teamToSend });

  } catch (err) {
    console.error('Error updating creds:', err);
    res.status(500).json({ error: 'Server error: ' + err.message });
  }
});


// (Legacy SQLite routes removed for Supabase migration)


// Get players by status (for owner dashboard)
router.get('/players-by-status/:status', async (req, res) => {
  const { status } = req.params;
  const auctionId = getAuctionId(req);

  if (!['SOLD', 'AVAILABLE', 'UNSOLD'].includes(status)) {
    return res.status(400).json({ error: 'Invalid status' });
  }

  try {
    let playersQuery = supabase
      .from('players')
      .select('*')
      .eq('status', status)
      .order('name');
    playersQuery = playersQuery.eq('auction_id', auctionId);

    const { data: players, error } = await playersQuery;

    if (error) throw error;

    // Fetch teams map
    const teamIds = [...new Set(players.map(p => p.sold_to_team).filter(id => id))];
    const teamMap = {};

    if (teamIds.length > 0) {
      const { data: teams } = await supabase.from('teams').select('id, name').in('id', teamIds).eq('auction_id', auctionId);
      if (teams) teams.forEach(t => teamMap[t.id] = t.name);
    }

    const processedPlayers = players.map(p => ({
      ...p,
      team_name: p.sold_to_team ? teamMap[p.sold_to_team] : null
    }));

    res.json(processedPlayers);
  } catch (err) {
    console.error('Error getting players by status:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Get team squads (teams with their sold players)
router.get('/team-squads', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    // Fetch teams scoped to auction
    let teamsQuery = supabase.from('teams').select('*').order('name');
    teamsQuery = teamsQuery.eq('auction_id', auctionId);
    const { data: teams, error: teamsError } = await teamsQuery;
    if (teamsError) throw teamsError;

    // Fetch sold players scoped to auction
    let playersQuery = supabase.from('players').select('*').eq('status', 'SOLD').order('name');
    playersQuery = playersQuery.eq('auction_id', auctionId);
    const { data: players, error: playersError } = await playersQuery;

    if (playersError) throw playersError;

    // Combine them
    const teamSquads = teams.map(team => {
      const teamPlayers = players.filter(p => p.sold_to_team === team.id);
      return { team, players: teamPlayers };
    });

    res.json(teamSquads);
  } catch (err) {
    console.error('Error getting team squads:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Serialize team budget mutations to prevent concurrent read-modify-write races
const teamBudgetLocks = new Map();

// Remove player from team and return to auction
router.post('/remove-player-from-team/:playerId', async (req, res) => {
  const { playerId } = req.params;
  const io = getAuctionIo(req);
  const auctionId = getAuctionId(req);

  try {
    // Get player details
    const { data: player, error: fetchError } = await supabase
      .from('players')
      .select('*')
      .eq('id', playerId)
      .eq('auction_id', auctionId)
      .single();

    if (fetchError) throw fetchError;
    if (!player) return res.status(404).json({ error: 'Player not found' });

    if (player.status !== 'SOLD' || !player.sold_to_team) {
      return res.status(400).json({ error: 'Player is not sold to any team' });
    }

    const teamId = player.sold_to_team;
    const soldPrice = player.is_owner_pick ? 0 : (parseFloat(player.sold_price) || 0);

    // Acquire lock for this team to prevent concurrent refund read-modify-write races
    const lockKey = `${auctionId}_team_${teamId}`;
    let releaseLock;
    const nextLock = new Promise(resolve => { releaseLock = resolve; });
    const previousLock = teamBudgetLocks.get(lockKey) || Promise.resolve();
    teamBudgetLocks.set(lockKey, nextLock);

    let newBudget;
    let updatedPlayer;

    try {
      await previousLock;

      // Refund budget atomically from fresh DB value
      const { data: team, error: teamError } = await supabase
        .from('teams')
        .select('budget')
        .eq('id', teamId)
        .eq('auction_id', auctionId)
        .single();
      if (teamError) throw teamError;

      const currentBudget = parseFloat(team.budget) || 0;
      newBudget = currentBudget + soldPrice;

      // Update budget and player + delete stale bids
      const [updateBudgetRes, updatePlayerRes] = await Promise.all([
        supabase.from('teams').update({ budget: newBudget }).eq('id', teamId).eq('auction_id', auctionId),
        supabase
          .from('players')
          .update({
            status: 'AVAILABLE',
            sold_price: null,
            sold_to_team: null,
            is_owner_pick: false,
            was_unsold: 1
          })
          .eq('id', playerId)
          .eq('auction_id', auctionId)
          .select()
          .single(),
        supabase.from('bids').delete().eq('player_id', playerId).eq('auction_id', auctionId)
      ]);

      if (updateBudgetRes.error) throw updateBudgetRes.error;
      if (updatePlayerRes.error) throw updatePlayerRes.error;
      updatedPlayer = updatePlayerRes.data;
    } finally {
      releaseLock();
      if (teamBudgetLocks.get(lockKey) === nextLock) {
        teamBudgetLocks.delete(lockKey);
      }
    }

    // If this player is currently loaded, clear in-memory virtual bids too
    const liveState = getAuctionState(auctionId);
    if (liveState && Number(liveState.current_player_id) === Number(playerId)) {
      clearVirtualBids(auctionId);
      clearAdminAnonymousBid(auctionId);
    }

    io.emit('player-removed-from-team', {
      playerId: parseInt(playerId),
      teamId: teamId,
      player: updatedPlayer
    });
    // Keep in-memory team budget cache in sync after refund
    updateCachedTeamBudget(auctionId, teamId, newBudget);
    io.emit('team-budget-updated', { teamId: teamId, newBudget: newBudget });
    io.emit('player-updated', { player: updatedPlayer });
    // Player returned to auction — pending players cache is stale; clear it
    clearPendingPlayersCache(auctionId);

    res.json({
      success: true,
      message: 'Player removed from team and returned to auction',
      player: updatedPlayer
    });

  } catch (err) {
    console.error('Error removing player:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Admin place bid on behalf of team
router.post('/admin-bid', async (req, res) => {
  const { teamId, amount } = req.body;
  const io = getAuctionIo(req);

  if (!teamId || !amount || amount <= 0) {
    return res.status(400).json({ error: 'Invalid team ID or bid amount' });
  }

  try {
    // 1. Check auction state (in-memory — no DB hit)
    const auctionId = getAuctionId(req);
    const state = getAuctionState(auctionId);
    if (!state) throw new Error('Auction state error');

    if (state.status !== 'LIVE') return res.status(400).json({ error: 'Auction is not live' });
    if (!state.current_player_id) return res.status(400).json({ error: 'No player is currently being auctioned' });

    // 2. Run independent queries in parallel to cut latency
    const [
      { data: currentHighest },
      { data: player },
      { data: team },
      { count: playersBought }
    ] = await Promise.all([
      supabase.from('bids').select('*').eq('player_id', state.current_player_id).eq('auction_id', auctionId).order('amount', { ascending: false }).limit(1).maybeSingle(),
      supabase.from('players').select('base_price').eq('id', state.current_player_id).eq('auction_id', auctionId).single(),
      supabase.from('teams').select('budget, name').eq('id', teamId).eq('auction_id', auctionId).single(),
      supabase.from('players').select('id', { count: 'exact', head: true }).eq('sold_to_team', teamId).eq('status', 'SOLD').eq('auction_id', auctionId)
    ]);

    if (!player) return res.status(404).json({ error: 'Player not found' });
    if (!team) return res.status(400).json({ error: 'Team not found' });

    // Validations
    if (currentHighest && amount <= currentHighest.amount) {
      return res.status(400).json({ error: `Bid must be higher than current highest bid of ${currentHighest.amount}` });
    }
    if (amount < player.base_price) {
      return res.status(400).json({ error: `Bid must be at least the base price of ${player.base_price}` });
    }
    if (currentHighest && currentHighest.team_id === teamId) {
      return res.status(400).json({ error: 'This team is already the highest bidder' });
    }

    // Smart logic
    const maxPlayersPerTeam = state.max_players_per_team || 10;
    const enforceMaxBid = state.enforce_max_bid === 1;

    const remainingPlayers = maxPlayersPerTeam - (playersBought || 0);

    if (remainingPlayers <= 0) {
      return res.status(400).json({ error: `Team has reached the maximum of ${maxPlayersPerTeam} players` });
    }

    if (enforceMaxBid) {
      const reservedPlayersCount = Math.max(0, remainingPlayers - 1);
      const baseBidAmount = state.bid_increment_3 ?? 1000;
      const minimumAmountToKeep = reservedPlayersCount * baseBidAmount;
      const maxBidAllowed = Math.max(0, team.budget - minimumAmountToKeep);

      if (amount > maxBidAllowed) {
        return res.status(400).json({ error: `Bid exceeds maximum allowed (Smart Logic). Max: ${maxBidAllowed}` });
      }
    } else {
      if (amount > team.budget) {
        return res.status(400).json({ error: `Bid exceeds team budget of ${team.budget}` });
      }
    }

    // 5. Place bid
    const { data: newBid, error: bidError } = await supabase
      .from('bids')
      .insert([{
        auction_id: auctionId,
        player_id: state.current_player_id,
        team_id: teamId,
        amount: amount,
        timestamp: new Date()
      }])
      .select()
      .single();



    if (bidError) throw bidError;

    // Flatten for frontend
    const bidToSend = {
      ...newBid,
      team_name: team.name // Use team name fetched earlier
    };

    // Calculate increment for notification
    const previousBidAmount = currentHighest ? currentHighest.amount : player.base_price;
    const increment = amount - previousBidAmount;

    // Single combined emit — bid-placed carries all data needed by both admin and other dashboards
    io.emit('bid-placed', {
      bid: bidToSend,
      increment: increment,
      highestBid: bidToSend,
      playerId: state.current_player_id,
      previousBid: previousBidAmount
    });

    res.json({ success: true, bid: bidToSend });

  } catch (err) {
    console.error('Error in admin bid:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Export Team Squads
router.get('/export-teams', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    let teamsQuery = supabase.from('teams').select('id, name').order('name');
    teamsQuery = teamsQuery.eq('auction_id', auctionId);
    const { data: teams, error: teamsError } = await teamsQuery;
    if (teamsError) throw teamsError;

    let playersQuery = supabase.from('players').select('name, role, sold_price, is_owner_pick, serial_number, sold_to_team').eq('status', 'SOLD').order('serial_number');
    playersQuery = playersQuery.eq('auction_id', auctionId);
    const { data: players, error: playersError } = await playersQuery;
    if (playersError) throw playersError;

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Team Squads');

    const teamHeaders = [];
    const subHeaders = [];

    teams.forEach(team => {
      teamHeaders.push(team.name, '', '');
      subHeaders.push('Serial #', 'Player Name', 'Price');
    });

    sheet.addRow(teamHeaders);
    sheet.addRow(subHeaders);

    let startCol = 1;
    teams.forEach(team => {
      sheet.mergeCells(1, startCol, 1, startCol + 2);

      const cell = sheet.getCell(1, startCol);
      cell.font = { bold: true, size: 12 };
      cell.alignment = { horizontal: 'center' };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFD3D3D3' }
      };

      for (let i = 0; i < 3; i++) {
        const subCell = sheet.getCell(2, startCol + i);
        subCell.font = { bold: true };
        subCell.border = { bottom: { style: 'thin' } };
      }
      startCol += 3;
    });

    const playersByTeam = {};
    teams.forEach(t => { playersByTeam[t.id] = []; });

    players.forEach(p => {
      if (p.sold_to_team && playersByTeam[p.sold_to_team]) {
        playersByTeam[p.sold_to_team].push(p);
      }
    });

    let maxPlayers = 0;
    Object.values(playersByTeam).forEach(teamPlayers => {
      if (teamPlayers.length > maxPlayers) maxPlayers = teamPlayers.length;
    });

    for (let rowIdx = 0; rowIdx < maxPlayers; rowIdx++) {
      const rowData = [];
      teams.forEach(team => {
        const teamPlayers = playersByTeam[team.id];
        const player = teamPlayers[rowIdx];

        if (player) {
          rowData.push(
            player.serial_number || '',
            player.name || '',
            player.is_owner_pick ? 'Owner' : (player.sold_price || '')
          );
        } else {
          rowData.push('', '', '');
        }
      });
      sheet.addRow(rowData);
    }

    for (let i = 1; i <= teams.length * 3; i++) {
      let maxWidth = 10;
      sheet.getColumn(i).eachCell({ includeEmpty: false }, cell => {
        const value = cell.value ? cell.value.toString() : '';
        if (value.length > maxWidth) maxWidth = value.length;
      });
      sheet.getColumn(i).width = maxWidth + 2;
    }

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename=Team_Squads_Export.xlsx');

    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    console.error('Export failed:', error);
    res.status(500).json({ error: 'Failed to export teams' });
  }
});

// ═══════════════════════════════════════════════════════════════
// TRADING WINDOW ROUTES (completely separate from auction hot-path)
// ═══════════════════════════════════════════════════════════════

// Get trading window status
router.get('/trading-window/status', async (req, res) => {
  try {
    const state = getTradingWindowState(getAuctionId(req));
    res.json(state);
  } catch (err) {
    console.error('Error getting trading window status:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Open trading window
router.post('/trading-window/open', async (req, res) => {
  const io = getAuctionIo(req);
  try {
    setTradingWindowState(getAuctionId(req), { isOpen: true, trades: [] });
    const state = getTradingWindowState(getAuctionId(req));
    io.emit('trading-window-update', state);
    res.json({ success: true, ...state });
  } catch (err) {
    console.error('Error opening trading window:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Close trading window
router.post('/trading-window/close', async (req, res) => {
  const io = getAuctionIo(req);
  try {
    resetTradingWindowState(getAuctionId(req), );
    const state = getTradingWindowState(getAuctionId(req));
    io.emit('trading-window-update', state);
    res.json({ success: true, ...state });
  } catch (err) {
    console.error('Error closing trading window:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Execute a trade
router.post('/trading-window/execute', async (req, res) => {
  const { playerId, fromTeamId, toTeamId, amount } = req.body;
  const io = getAuctionIo(req);
  const auctionId = getAuctionId(req);

  try {
    // 1. Validate trading window is open
    const windowState = getTradingWindowState(auctionId);
    if (!windowState.isOpen) {
      return res.status(400).json({ error: 'Trading window is not open' });
    }

    // 2. Validate inputs
    if (!playerId || !fromTeamId || !toTeamId || amount === undefined || amount === null) {
      return res.status(400).json({ error: 'Missing required fields: playerId, fromTeamId, toTeamId, amount' });
    }
    if (fromTeamId === toTeamId) {
      return res.status(400).json({ error: 'Cannot trade a player to the same team' });
    }
    const tradeAmount = parseFloat(amount);
    if (isNaN(tradeAmount) || tradeAmount < 0) {
      return res.status(400).json({ error: 'Invalid trade amount' });
    }

    // 3. Validate player belongs to fromTeam and is SOLD
    const { data: player, error: playerError } = await supabase
      .from('players')
      .select('id, name, status, sold_to_team, sold_price, is_owner_pick')
      .eq('id', playerId)
      .eq('auction_id', auctionId)
      .single();

    if (playerError) throw playerError;
    if (!player) return res.status(404).json({ error: 'Player not found' });
    if (player.is_owner_pick) return res.status(400).json({ error: 'Owner pick players cannot be traded' });
    if (player.status !== 'SOLD') return res.status(400).json({ error: 'Player is not sold. Only sold players can be traded.' });
    if (player.sold_to_team !== fromTeamId) return res.status(400).json({ error: 'Player does not belong to the specified source team' });

    // 4. Get both teams
    const [fromTeamResult, toTeamResult] = await Promise.all([
      supabase.from('teams').select('id, name, budget').eq('id', fromTeamId).eq('auction_id', auctionId).single(),
      supabase.from('teams').select('id, name, budget').eq('id', toTeamId).eq('auction_id', auctionId).single()
    ]);

    if (fromTeamResult.error) throw fromTeamResult.error;
    if (toTeamResult.error) throw toTeamResult.error;
    const fromTeam = fromTeamResult.data;
    const toTeam = toTeamResult.data;
    if (!fromTeam) return res.status(404).json({ error: 'Source team not found' });
    if (!toTeam) return res.status(404).json({ error: 'Target team not found' });

    // 5. Check target team budget
    if (toTeam.budget < tradeAmount) {
      return res.status(400).json({ error: `Target team "${toTeam.name}" does not have enough budget (has ₹${toTeam.budget}, needs ₹${tradeAmount})` });
    }

    // 6. Execute trade: adjust budgets
    const newFromBudget = fromTeam.budget + tradeAmount;
    const newToBudget = toTeam.budget - tradeAmount;

    const [updateFromResult, updateToResult, updatePlayerResult] = await Promise.all([
      supabase.from('teams').update({ budget: newFromBudget }).eq('id', fromTeamId).eq('auction_id', auctionId),
      supabase.from('teams').update({ budget: newToBudget }).eq('id', toTeamId).eq('auction_id', auctionId),
      supabase.from('players').update({ sold_to_team: toTeamId, sold_price: tradeAmount }).eq('id', playerId).eq('auction_id', auctionId)
    ]);

    if (updateFromResult.error) throw updateFromResult.error;
    if (updateToResult.error) throw updateToResult.error;
    if (updatePlayerResult.error) throw updatePlayerResult.error;

    // Keep in-memory team budget cache in sync after trade
    updateCachedTeamBudget(auctionId, fromTeamId, newFromBudget);
    updateCachedTeamBudget(auctionId, toTeamId, newToBudget);

    // 7. Insert trade record
    const tradeRecord = {
      player_id: playerId,
      player_name: player.name,
      from_team_id: fromTeamId,
      from_team_name: fromTeam.name,
      to_team_id: toTeamId,
      to_team_name: toTeam.name,
      amount: tradeAmount,
      auction_id: auctionId
    };

    const { error: tradeInsertError } = await supabase
      .from('trades')
      .insert([tradeRecord]);

    if (tradeInsertError) {
      console.error('Error inserting trade record (non-fatal):', tradeInsertError);
      // Non-fatal: the trade itself succeeded, just the audit log failed
    }

    // 8. Update in-memory state
    const tradeForBanner = {
      ...tradeRecord,
      traded_at: new Date().toISOString()
    };
    addTradeToWindow(auctionId, tradeForBanner);

    // 9. Emit events
    io.emit('trading-window-update', getTradingWindowState(auctionId));
    io.emit('team-budget-updated', { teamId: fromTeamId, newBudget: newFromBudget });
    io.emit('team-budget-updated', { teamId: toTeamId, newBudget: newToBudget });
    io.emit('player-removed-from-team'); // Triggers squad refresh on listening clients

    res.json({
      success: true,
      trade: tradeForBanner,
      fromTeamNewBudget: newFromBudget,
      toTeamNewBudget: newToBudget
    });
  } catch (err) {
    console.error('Error executing trade:', err);
    res.status(500).json({ error: 'Database error executing trade' });
  }
});

// ═══════════════════════════════════════════════════════════════
// ADMIN BIDDING MODE 2.0 — Anonymous bidding on behalf of teams
// ═══════════════════════════════════════════════════════════════

// Admin anonymous bid increment (no team associated)
router.post('/admin-bid-v2', async (req, res) => {
  const { amount } = req.body; // amount = the INCREMENT (1000, 2000, 5000)
  const io = getAuctionIo(req);

  if (!amount && amount !== 'BASE') {
    return res.status(400).json({ error: 'Invalid increment amount' });
  }

  try {
    // 1. Check auction state
    const state = getAuctionState(getAuctionId(req));
    if (!state) return res.status(500).json({ error: 'Auction state error' });
    if (state.status !== 'LIVE') return res.status(400).json({ error: 'Auction is not live' });
    if (!state.current_player_id) return res.status(400).json({ error: 'No player is currently being auctioned' });

    // 2. Get current highest bid from DB
    const { data: currentHighest } = await supabase
      .from('bids')
      .select('*')
      .eq('player_id', state.current_player_id)
      .eq('auction_id', getAuctionId(req))
      .order('amount', { ascending: false })
      .limit(1)
      .maybeSingle();

    // 3. Get player info
    const auctionId = getAuctionId(req);
    const { data: player } = await supabase.from('players').select('base_price').eq('id', state.current_player_id).eq('auction_id', auctionId).single();
    if (!player) return res.status(404).json({ error: 'Player not found' });

    // 4. Calculate new bid amount
    // Use highest of: DB bid, in-memory anonymous bid, or base_price
    const anonBid = getAdminAnonymousBid(getAuctionId(req));
    const dbAmount = currentHighest ? currentHighest.amount : 0;
    const anonAmount = (anonBid.playerId === state.current_player_id) ? anonBid.amount : 0;
    const startAmount = Math.max(dbAmount, anonAmount, player.base_price);
    
    let newBidAmount;
    if (amount === 'BASE') {
      if (dbAmount > 0 || anonAmount > 0) {
        return res.status(400).json({ error: 'Bids already exist. Base price bid not allowed.' });
      }
      newBidAmount = player.base_price;
    } else {
      newBidAmount = startAmount + parseInt(amount);
    }

    // 5. Track in memory only (do NOT insert into bids table — team_id NOT NULL constraint)
    setAdminAnonymousBid(auctionId, newBidAmount, state.current_player_id);

    // 6. Emit with blank team_name so no dashboard shows a team
    const bidToSend = {
      id: Date.now(), // Virtual ID for frontend
      player_id: state.current_player_id,
      team_id: null,
      amount: newBidAmount,
      team_name: '',
      timestamp: new Date()
    };

    const increment = newBidAmount - startAmount;

    io.emit('bid-placed', {
      bid: bidToSend,
      increment: increment
    });
    io.emit('bid-updated', {
      highestBid: bidToSend,
      playerId: state.current_player_id,
      previousBid: startAmount
    });

    res.json({ success: true, bid: bidToSend });

  } catch (err) {
    console.error('Error in admin-bid-v2:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Assign team to the current anonymous bid — inserts real bid into DB
router.post('/admin-assign-team', async (req, res) => {
  const { teamId } = req.body;
  const io = getAuctionIo(req);

  if (!teamId) {
    return res.status(400).json({ error: 'Team ID is required' });
  }

  try {
    // 1. Check auction state
    const state = getAuctionState(getAuctionId(req));
    if (!state) return res.status(500).json({ error: 'Auction state error' });
    if (!state.current_player_id) return res.status(400).json({ error: 'No player is currently being auctioned' });

    // 2. Get the anonymous bid amount from memory
    const anonBid = getAdminAnonymousBid(getAuctionId(req));
    if (!anonBid.amount || anonBid.playerId !== state.current_player_id) {
      return res.status(400).json({ error: 'No anonymous admin bid active for the current player' });
    }

    // 3. Get team info and validate budget
    const auctionId = getAuctionId(req);
    const { data: team } = await supabase.from('teams').select('id, name, budget').eq('id', teamId).eq('auction_id', auctionId).single();
    if (!team) return res.status(400).json({ error: 'Team not found' });

    if (team.budget < anonBid.amount) {
      return res.status(400).json({ error: `Team "${team.name}" budget (₹${team.budget.toLocaleString('en-IN')}) is less than bid amount (₹${anonBid.amount.toLocaleString('en-IN')})` });
    }

    // 4. Insert the REAL bid into DB with team_id
    const { data: newBid, error: bidError } = await supabase
      .from('bids')
      .insert([{
        auction_id: auctionId,
        player_id: state.current_player_id,
        team_id: teamId,
        amount: anonBid.amount,
        timestamp: new Date()
      }])
      .select()
      .single();

    if (bidError) throw bidError;

    // 5. Clear the in-memory anonymous bid
    clearAdminAnonymousBid(getAuctionId(req));

    // 6. Emit bid-updated with real team name
    const updatedBid = {
      ...newBid,
      team_name: team.name
    };

    io.emit('bid-updated', {
      highestBid: updatedBid,
      playerId: state.current_player_id
    });

    res.json({ success: true, bid: updatedBid, teamName: team.name });

  } catch (err) {
    console.error('Error in admin-assign-team:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ─── Broadcast Config (Theme + Host Display Mode) ─────────────────────────────
// GET  /admin/broadcast-config  → returns current theme + display mode for this auction
router.get('/broadcast-config', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    const cachedState = getAuctionState(auctionId);
    let cfg = cachedState?.broadcast_config;

    if (!cfg) {
      const { data, error } = await supabase
        .from('auctions')
        .select('broadcast_config')
        .eq('id', auctionId)
        .maybeSingle();

      if (error) throw error;
      cfg = (data && data.broadcast_config) || {};
      if (cachedState) cachedState.broadcast_config = cfg;
    }

    res.json({
      theme: cfg.theme || 'black_gold',
      hostDisplayMode: cfg.hostDisplayMode || 'main',
      topPlayersCount: cfg.topPlayersCount || 10,
      uiToggles: cachedState?.ui_toggles || cfg.ui_toggles || null,
    });
  } catch (err) {
    console.error('Error getting broadcast-config:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// PATCH /admin/broadcast-config  → saves theme and/or display mode and topPlayersCount, then emits socket events
router.patch('/broadcast-config', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    const { theme, hostDisplayMode, topPlayersCount } = req.body;

    const VALID_THEMES = ['black_gold', 'navy_gold', 'blue_brush', 'dark_teal', 'midnight_yellow'];
    const VALID_MODES  = ['main', 'purse', 'teams', 'topplayers'];

    if (theme && !VALID_THEMES.includes(theme)) {
      return res.status(400).json({ error: 'Invalid theme key' });
    }
    if (hostDisplayMode && !VALID_MODES.includes(hostDisplayMode)) {
      return res.status(400).json({ error: 'Invalid hostDisplayMode' });
    }
    if (topPlayersCount !== undefined && ![5, 10].includes(Number(topPlayersCount))) {
      return res.status(400).json({ error: 'topPlayersCount must be 5 or 10' });
    }

    // Fetch existing config via serialized queue so category_queue / other keys are never clobbered
    const merged = await serializeBroadcastConfigWrite(auctionId, async () => {
      const { data: existing, error: fetchErr } = await supabase
        .from('auctions')
        .select('broadcast_config')
        .eq('id', auctionId)
        .maybeSingle();
      if (fetchErr) throw fetchErr;

      const current = (existing && existing.broadcast_config) || {};
      const nextCfg = {
        ...current,
        theme: theme || current.theme || 'black_gold',
        hostDisplayMode: hostDisplayMode || current.hostDisplayMode || 'main',
        topPlayersCount: topPlayersCount !== undefined ? Number(topPlayersCount) : (current.topPlayersCount || 10),
      };

      const { error: updateErr } = await supabase
        .from('auctions')
        .update({ broadcast_config: nextCfg })
        .eq('id', auctionId);
      if (updateErr) throw updateErr;
      return nextCfg;
    });

    // Keep in-memory cache in sync
    const cachedState = getAuctionState(auctionId);
    if (cachedState) {
      cachedState.broadcast_config = {
        ...(cachedState.broadcast_config || {}),
        ...merged
      };
    }

    // Emit to all clients on this auction's socket namespace
    const io = getAuctionIo(req);
    if (theme) {
      io.emit('theme-updated', { theme: merged.theme });
    }
    if (hostDisplayMode) {
      io.emit('host-display-mode', { mode: merged.hostDisplayMode, topPlayersCount: merged.topPlayersCount });
    }
    if (topPlayersCount !== undefined) {
      io.emit('top-players-count-updated', { count: merged.topPlayersCount });
    }

    res.json({ success: true, config: merged });
  } catch (err) {
    console.error('Error updating broadcast-config:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ─── Elite Leaderboard — Top N Sold Players ────────────────────────────────────
// GET /admin/top-sold-players?limit=10  → returns top N players by sold_price DESC
// Scoped strictly to this auction only (multi-tenant safe)
router.get('/top-sold-players', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 10, 1), 20);

    const { data: players, error: pErr } = await supabase
      .from('players')
      .select('id, name, age, role, image, thumb_url, sold_price, sold_to_team')
      .eq('auction_id', auctionId)
      .eq('status', 'SOLD')
      .not('sold_price', 'is', null)
      .order('sold_price', { ascending: false })
      .limit(limit);

    if (pErr) throw pErr;

    if (!players || players.length === 0) {
      return res.json({ players: [] });
    }

    const teamIds = [...new Set(players.map(p => p.sold_to_team).filter(Boolean))];
    const teamMap = {};

    if (teamIds.length > 0) {
      const { data: teams, error: tErr } = await supabase
        .from('teams')
        .select('id, name, logo')
        .in('id', teamIds)
        .eq('auction_id', auctionId);

      if (!tErr && teams) {
        teams.forEach(t => { teamMap[t.id] = t; });
      }
    }

    const enriched = players.map(p => ({
      ...p,
      teams: p.sold_to_team ? (teamMap[p.sold_to_team] || null) : null,
    }));

    res.json({ players: enriched });
  } catch (err) {
    console.error('Error fetching top-sold-players:', err);
    res.status(500).json({ error: 'Server error' });
  }
});
// ─────────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────

// ── Player Registration Requests Management ──────────────────────────────────

router.get('/requests', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    const data = await listAuctionRequestsWithDuplicates(auctionId);
    res.json(data);
  } catch (err) {
    console.error('Error fetching admin player requests:', err);
    res.status(500).json({ error: err.message || 'Server error' });
  }
});

router.post('/requests/accept-all', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    const result = await acceptAllPendingRequests({
      auctionId,
      io: getAuctionIo(req),
    });
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('Error accepting all requests:', err);
    res.status(err.status || 500).json({ error: err.message || 'Server error' });
  }
});

router.post('/requests/:requestId/accept', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    const requestId = parseInt(req.params.requestId, 10);
    const result = await acceptPlayerRequest({
      auctionId,
      requestId,
      overrides: req.body || {},
      io: getAuctionIo(req),
    });
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('Error accepting player request:', err);
    res.status(err.status || 500).json({ error: err.message || 'Server error' });
  }
});

router.post('/requests/:requestId/reject', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    const requestId = parseInt(req.params.requestId, 10);
    const updated = await rejectPlayerRequest({
      auctionId,
      requestId,
      io: getAuctionIo(req),
    });
    res.json({ success: true, request: updated });
  } catch (err) {
    console.error('Error rejecting player request:', err);
    res.status(err.status || 500).json({ error: err.message || 'Server error' });
  }
});

export default router;


