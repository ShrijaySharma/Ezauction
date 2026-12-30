import express from 'express';
import bcrypt from 'bcrypt';
import multer from 'multer';
import { supabase } from '../supabaseClient.js';
import { requireSuperAdmin } from '../middleware/auth.js';
import { refreshAuctionState, resetTradingWindowState, clearCachedCurrentPlayer, clearTeamBudgetCache, clearPendingPlayersCache } from '../auctionState.js';
import { resetBidLedger } from '../bidLedger.js';
import { loginRateLimit } from '../utils/loginRateLimit.js';
import {
  getDefaultFormConfig,
  sanitizeQuestions,
  processFormLogoToWebp,
  processFormQuestionImageToWebp,
  removeStorageUrls,
  listAuctionRequestsWithDuplicates,
  acceptPlayerRequest,
  acceptAllPendingRequests,
  rejectPlayerRequest,
  purgeFormFields,
  cleanupAuctionRequestsOnReset,
} from '../utils/registrationHelpers.js';

const router = express.Router();

const LOGO_EXT_REGEX = /\.(jpe?g|png|webp|heic|heif|avif|bmp|gif|tiff?)$/i;
const logoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if ((file.mimetype && file.mimetype.startsWith('image/')) || LOGO_EXT_REGEX.test(file.originalname || '')) {
      cb(null, true);
    } else {
      cb(new Error('Only image files are supported'), false);
    }
  },
});

function getSuperAdminAuctionIo(req, auctionId) {
  const baseIo = req.app.locals.io;
  if (!baseIo) return null;
  return {
    emit: (event, ...args) => baseIo.of(`/auction/${auctionId}`).emit(event, ...args),
  };
}

// Helper: generate a random alphanumeric password
function generatePassword(len = 10) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  let pass = '';
  for (let i = 0; i < len; i++) pass += chars[Math.floor(Math.random() * chars.length)];
  return pass;
}

// ── Super Admin Login ──────────────────────────────────────────────────────────
router.post('/login', loginRateLimit, async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'Username and password required' });

  try {
    const { data: user, error } = await supabase
      .from('users')
      .select('*')
      .eq('username', username)
      .eq('role', 'super_admin')
      .maybeSingle();

    if (error) throw error;
    if (!user) return res.status(401).json({ error: 'Invalid credentials' });

    const valid = await bcrypt.compare(password, user.password);
    if (!valid) return res.status(401).json({ error: 'Invalid credentials' });

    req.session.userId = user.id;
    req.session.username = user.username;
    req.session.role = 'super_admin';

    res.json({ success: true, user: { id: user.id, username: user.username, role: 'super_admin' } });
  } catch (err) {
    console.error('Super admin login error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// All routes below require super_admin session
router.use(requireSuperAdmin);

// ── Create Auction ─────────────────────────────────────────────────────────────
router.post('/auctions', async (req, res) => {
  const { id, name } = req.body;

  if (!id || !name) return res.status(400).json({ error: 'Auction ID and name are required' });

  // Validate slug: lowercase alphanumeric + hyphens only, 3-30 chars
  if (!/^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/.test(id)) {
    return res.status(400).json({ error: 'Auction ID must be 3-30 chars, lowercase letters, numbers, and hyphens only (no leading/trailing hyphens)' });
  }

  try {
    // Check uniqueness
    const { data: existing } = await supabase.from('auctions').select('id').eq('id', id).maybeSingle();
    if (existing) return res.status(409).json({ error: 'Auction ID already exists. Choose a different one.' });

    // Generate admin credentials
    const adminUsername = `admin_${id}`;
    const plainPassword = generatePassword(10);
    const hashedPassword = await bcrypt.hash(plainPassword, 10);

    // Insert auction
    const { error: auctionError } = await supabase.from('auctions').insert([{
      id,
      name,
      admin_username: adminUsername,
      admin_password: hashedPassword,
      status: 'active'
    }]);
    if (auctionError) throw auctionError;

    // Insert admin user for this auction
    const { error: userError } = await supabase.from('users').insert([{
      username: adminUsername,
      password: hashedPassword,
      role: 'admin',
      auction_id: id
    }]);
    if (userError) {
      await supabase.from('auctions').delete().eq('id', id);
      throw userError;
    }

    // Initialize auction_state row for this auction
    const { error: stateError } = await supabase.from('auction_state').insert([{
      auction_id: id,
      status: 'STOPPED',
      current_player_id: null,
      bidding_locked: 0,
      bid_increment_1: 500,
      bid_increment_2: 1000,
      bid_increment_3: 5000,
      max_players_per_team: 10,
      enforce_max_bid: 0,
      sequential_mode: 0,
      sequential_last_serial: null
    }]);
    if (stateError) {
      // Clean up orphaned auction and user records if auction_state failed
      await supabase.from('users').delete().eq('username', adminUsername).eq('auction_id', id);
      await supabase.from('auctions').delete().eq('id', id);
      throw stateError;
    }

    res.json({
      success: true,
      auction: { id, name, status: 'active' },
      credentials: {
        adminUsername,
        adminPassword: plainPassword // Shown ONCE, not stored in plain text
      }
    });
  } catch (err) {
    console.error('Error creating auction:', err);
    res.status(500).json({ error: err.message || 'Server error' });
  }
});

// ── List All Auctions ──────────────────────────────────────────────────────────
router.get('/auctions', async (req, res) => {
  try {
    const { data: auctions, error } = await supabase
      .from('auctions')
      .select('id, name, status, created_at')
      .order('created_at', { ascending: false });

    if (error) throw error;
    res.json(auctions);
  } catch (err) {
    console.error('Error listing auctions:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ── Get Single Auction (for links panel) ──────────────────────────────────────
router.get('/auctions/:auctionId', async (req, res) => {
  try {
    const { data: auction, error } = await supabase
      .from('auctions')
      .select('id, name, status, admin_username, created_at')
      .eq('id', req.params.auctionId)
      .single();

    if (error || !auction) return res.status(404).json({ error: 'Auction not found' });
    res.json(auction);
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

// ── Archive / Restore Auction ──────────────────────────────────────────────────
router.patch('/auctions/:auctionId/status', async (req, res) => {
  const { status } = req.body;
  if (!['active', 'archived'].includes(status)) return res.status(400).json({ error: 'Status must be active or archived' });

  try {
    const { error } = await supabase
      .from('auctions')
      .update({ status })
      .eq('id', req.params.auctionId);

    if (error) throw error;
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

// ── Reset Auction Data (wipe players/teams/bids, keep auction + creds) ─────────
router.post('/auctions/:auctionId/reset', async (req, res) => {
  const auctionId = req.params.auctionId;
  try {
    // Clean up in FK-safe order:
    // 1. Decouple current player from auction_state first to satisfy FK constraints
    await supabase.from('auction_state').update({
      status: 'STOPPED',
      current_player_id: null,
      bidding_locked: 0,
      sequential_last_serial: null
    }).eq('auction_id', auctionId);

    // 2. Detach owners from teams to break circular dependency
    await supabase.from('teams').update({ owner_id: null }).eq('auction_id', auctionId);

    // 3. Delete dependent child records
    await supabase.from('bids').delete().eq('auction_id', auctionId);
    await supabase.from('trades').delete().eq('auction_id', auctionId);
    await supabase.from('users').delete().eq('auction_id', auctionId).eq('role', 'owner');

    // 4. Delete players and teams
    await supabase.from('players').delete().eq('auction_id', auctionId);
    await supabase.from('teams').delete().eq('auction_id', auctionId);
    await cleanupAuctionRequestsOnReset(auctionId, { includeForm: false });

    // 5. Clear stale category queue progress while keeping broadcast theme config
    const { data: aucCfgRow } = await supabase
      .from('auctions')
      .select('broadcast_config')
      .eq('id', auctionId)
      .maybeSingle();
    if (aucCfgRow?.broadcast_config) {
      await supabase
        .from('auctions')
        .update({
          broadcast_config: {
            ...aucCfgRow.broadcast_config,
            category_queue: null,
            category_slot_index: 0,
            category_slot_served: 0,
          },
        })
        .eq('id', auctionId);
    }

    resetBidLedger(auctionId);
    resetTradingWindowState(auctionId);
    clearCachedCurrentPlayer(auctionId);
    clearTeamBudgetCache(auctionId);
    clearPendingPlayersCache(auctionId);
    await refreshAuctionState(auctionId);

    res.json({ success: true, message: 'Auction data reset. Credentials preserved.' });
  } catch (err) {
    console.error('Reset error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ── Regenerate Admin Credentials ───────────────────────────────────────────────
router.post('/auctions/:auctionId/regen-creds', async (req, res) => {
  const auctionId = req.params.auctionId;
  try {
    const { data: auction } = await supabase.from('auctions').select('admin_username').eq('id', auctionId).single();
    if (!auction) return res.status(404).json({ error: 'Auction not found' });

    const plainPassword = generatePassword(10);
    const hashedPassword = await bcrypt.hash(plainPassword, 10);

    await supabase.from('auctions').update({ admin_password: hashedPassword }).eq('id', auctionId);
    await supabase
      .from('users')
      .update({ password: hashedPassword })
      .eq('username', auction.admin_username)
      .eq('auction_id', auctionId);

    res.json({
      success: true,
      credentials: { adminUsername: auction.admin_username, adminPassword: plainPassword }
    });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

// ── Delete Auction (Direct delete with complete cleanup) ───────────────────────
router.delete('/auctions/:auctionId', async (req, res) => {
  const auctionId = req.params.auctionId;
  try {
    const { data: auction } = await supabase.from('auctions').select('id, admin_username').eq('id', auctionId).maybeSingle();
    if (!auction) return res.status(404).json({ error: 'Auction not found' });

    // Clean up all related tables in foreign-key safe order:
    // 1. Delete auction_state (removes FK reference to players)
    await supabase.from('auction_state').delete().eq('auction_id', auctionId);
    // 2. Break circular FK between teams and users
    await supabase.from('teams').update({ owner_id: null }).eq('auction_id', auctionId);
    // 3. Delete dependent rows
    await supabase.from('bids').delete().eq('auction_id', auctionId);
    await supabase.from('trades').delete().eq('auction_id', auctionId);
    await supabase.from('users').delete().eq('auction_id', auctionId);
    // 4. Delete players and teams and registration forms/requests + storage files
    await cleanupAuctionRequestsOnReset(auctionId, { includeForm: true });
    await supabase.from('players').delete().eq('auction_id', auctionId);
    await supabase.from('teams').delete().eq('auction_id', auctionId);

    const { error } = await supabase.from('auctions').delete().eq('id', auctionId);
    if (error) throw error;
    resetBidLedger(auctionId);
    resetTradingWindowState(auctionId);
    clearCachedCurrentPlayer(auctionId);
    clearTeamBudgetCache(auctionId);
    clearPendingPlayersCache(auctionId);
    res.json({ success: true, message: `Auction ${auctionId} deleted successfully.` });
  } catch (err) {
    console.error('Delete auction error:', err);
    res.status(500).json({ error: 'Server error: ' + err.message });
  }
});

// ── Auction-Specific Registration Form Builder & Requests (Super Admin) ───────

router.get('/auctions/:auctionId/form', async (req, res) => {
  const auctionId = req.params.auctionId;
  try {
    const { data: auction } = await supabase.from('auctions').select('id, name, status').eq('id', auctionId).maybeSingle();
    if (!auction) return res.status(404).json({ error: 'Auction not found' });

    const [{ data: existingForm, error: formErr }, { count: pendingCount }, { data: allReqs }] = await Promise.all([
      supabase.from('registration_forms').select('*').eq('auction_id', auctionId).maybeSingle(),
      supabase.from('player_requests').select('id', { count: 'exact', head: true }).eq('auction_id', auctionId).eq('status', 'PENDING'),
      supabase.from('player_requests').select('answers, extra_files').eq('auction_id', auctionId),
    ]);

    if (formErr) throw formErr;

    const form = existingForm || (await getDefaultFormConfig(auctionId));
    const storedFieldStats = {};
    (allReqs || []).forEach(r => {
      const answers = r.answers && typeof r.answers === 'object' ? r.answers : {};
      Object.entries(answers).forEach(([fid, entry]) => {
        if (!storedFieldStats[fid]) {
          storedFieldStats[fid] = {
            id: fid,
            label: entry?.label || fid,
            type: entry?.type || 'short_text',
            mapTo: entry?.mapTo || 'none',
            responseCount: 0,
            fileCount: 0,
          };
        }
        if (entry?.value !== undefined && entry?.value !== null && entry?.value !== '') {
          storedFieldStats[fid].responseCount += 1;
          if (entry?.type === 'file_upload') storedFieldStats[fid].fileCount += 1;
        }
      });
    });

    res.json({
      auction,
      form,
      isSaved: Boolean(existingForm),
      pendingCount: pendingCount || 0,
      storedFields: Object.values(storedFieldStats),
    });
  } catch (err) {
    console.error('Error getting Super Admin auction form:', err);
    res.status(500).json({ error: err.message || 'Server error' });
  }
});

router.put('/auctions/:auctionId/form', logoUpload.any(), async (req, res) => {
  const auctionId = req.params.auctionId;
  try {
    const { data: auction } = await supabase.from('auctions').select('id, name').eq('id', auctionId).maybeSingle();
    if (!auction) return res.status(404).json({ error: 'Auction not found' });

    const { data: existingForm } = await supabase
      .from('registration_forms')
      .select('id, logo_url, questions')
      .eq('auction_id', auctionId)
      .maybeSingle();

    let questions = [];
    try {
      questions = typeof req.body?.questions === 'string'
        ? JSON.parse(req.body.questions)
        : (req.body?.questions || []);
    } catch {
      return res.status(400).json({ error: 'Invalid questions payload' });
    }

    const uploadedFiles = Array.isArray(req.files) ? req.files : [];
    const logoUploadFile = uploadedFiles.find(f => f.fieldname === 'logo') || null;
    const questionImageFiles = new Map();
    uploadedFiles.forEach(f => {
      if (f.fieldname?.startsWith('q_image_')) {
        questionImageFiles.set(f.fieldname.slice(8), f);
      }
    });

    const sanitizedQuestions = sanitizeQuestions(questions);
    for (const q of sanitizedQuestions) {
      if (q.type === 'image_display' && questionImageFiles.has(q.id)) {
        const imgFile = questionImageFiles.get(q.id);
        q.imageUrl = await processFormQuestionImageToWebp(imgFile.buffer, auctionId, q.id);
      }
    }
    const finalQuestions = sanitizedQuestions.filter(
      q => q.type !== 'image_display' || q.imageUrl || q.label
    );

    const activeQuestionImgUrls = new Set(finalQuestions.map(q => q.imageUrl).filter(Boolean));
    const obsoleteQuestionImgUrls = (Array.isArray(existingForm?.questions) ? existingForm.questions : [])
      .map(q => q?.imageUrl)
      .filter(url => url && !activeQuestionImgUrls.has(url));
    if (obsoleteQuestionImgUrls.length > 0) {
      await removeStorageUrls(obsoleteQuestionImgUrls);
    }

    const title = String(req.body?.title || auction.name || auctionId).trim();
    const description = req.body?.description !== undefined ? String(req.body.description).trim() : '';
    const isOpen = req.body?.is_open === undefined ? true : String(req.body.is_open) === 'true' || req.body.is_open === true;
    const defaultBasePrice = Number(req.body?.default_base_price ?? 1000);
    const defaultCategory = String(req.body?.default_category || 'A').trim() || 'A';

    let logoUrl = existingForm?.logo_url || null;
    if (req.body?.removeLogo === 'true' || req.body?.removeLogo === true) {
      if (logoUrl) await removeStorageUrls([logoUrl]);
      logoUrl = null;
    } else if (logoUploadFile) {
      const uploadedLogoUrl = await processFormLogoToWebp(logoUploadFile.buffer, auctionId);
      if (logoUrl && logoUrl !== uploadedLogoUrl) {
        await removeStorageUrls([logoUrl]);
      }
      logoUrl = uploadedLogoUrl;
    }

    const payload = {
      auction_id: auctionId,
      title,
      description,
      logo_url: logoUrl,
      is_open: isOpen,
      default_base_price: Number.isFinite(defaultBasePrice) && defaultBasePrice >= 0 ? defaultBasePrice : 1000,
      default_category: defaultCategory,
      questions: finalQuestions,
      updated_at: new Date().toISOString(),
    };

    const { data: saved, error: saveErr } = await supabase
      .from('registration_forms')
      .upsert(payload, { onConflict: 'auction_id' })
      .select()
      .single();

    if (saveErr) throw saveErr;
    res.json({ success: true, form: saved });
  } catch (err) {
    console.error('Error saving registration form:', err);
    res.status(500).json({ error: err.message || 'Failed to save form' });
  }
});

router.delete('/auctions/:auctionId/form/fields', async (req, res) => {
  const auctionId = req.params.auctionId;
  try {
    const fieldIds = req.body?.fieldIds;
    const removeFromForm = req.body?.removeFromForm !== false;
    if (!Array.isArray(fieldIds) || fieldIds.length === 0) {
      return res.status(400).json({ error: 'Select at least one field to delete' });
    }
    const result = await purgeFormFields({ auctionId, fieldIds, removeFromForm });
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('Error purging form fields:', err);
    res.status(500).json({ error: err.message || 'Failed to purge fields' });
  }
});

router.get('/auctions/:auctionId/requests', async (req, res) => {
  try {
    const data = await listAuctionRequestsWithDuplicates(req.params.auctionId);
    res.json(data);
  } catch (err) {
    console.error('Error fetching Super Admin requests:', err);
    res.status(500).json({ error: err.message || 'Server error' });
  }
});

router.post('/auctions/:auctionId/requests/accept-all', async (req, res) => {
  const auctionId = req.params.auctionId;
  try {
    const result = await acceptAllPendingRequests({
      auctionId,
      io: getSuperAdminAuctionIo(req, auctionId),
    });
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('Error accepting all Super Admin requests:', err);
    res.status(err.status || 500).json({ error: err.message || 'Server error' });
  }
});

router.post('/auctions/:auctionId/requests/:requestId/accept', async (req, res) => {
  const auctionId = req.params.auctionId;
  try {
    const result = await acceptPlayerRequest({
      auctionId,
      requestId: parseInt(req.params.requestId, 10),
      overrides: req.body || {},
      io: getSuperAdminAuctionIo(req, auctionId),
    });
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('Error accepting Super Admin request:', err);
    res.status(err.status || 500).json({ error: err.message || 'Server error' });
  }
});

router.post('/auctions/:auctionId/requests/:requestId/reject', async (req, res) => {
  const auctionId = req.params.auctionId;
  try {
    const updated = await rejectPlayerRequest({
      auctionId,
      requestId: parseInt(req.params.requestId, 10),
      io: getSuperAdminAuctionIo(req, auctionId),
    });
    res.json({ success: true, request: updated });
  } catch (err) {
    console.error('Error rejecting Super Admin request:', err);
    res.status(err.status || 500).json({ error: err.message || 'Server error' });
  }
});

export default router;
