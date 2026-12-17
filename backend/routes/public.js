import express from 'express';
import multer from 'multer';
import { supabase } from '../supabaseClient.js';
import { getAuctionState, getTradingWindowState } from '../auctionState.js';
import {
  normalizeMobile,
  processPlayerAvatarToWebp,
  processExtraImageToWebp,
  listAuctionRequestsWithDuplicates,
} from '../utils/registrationHelpers.js';

const router = express.Router({ mergeParams: true });

const IMAGE_EXT_REGEX = /\.(jpe?g|png|webp|heic|heif|avif|bmp|gif|tiff?)$/i;
const regUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 10 },
  fileFilter: (req, file, cb) => {
    if (
      (file.mimetype && file.mimetype.startsWith('image/')) ||
      IMAGE_EXT_REGEX.test(file.originalname || '')
    ) {
      cb(null, true);
    } else {
      cb(new Error('Only image files are supported'), false);
    }
  },
});

// Simple per-IP spam protection for public registration form (20 req / 10 min)
const regRateMap = new Map();
function checkRegistrationRateLimit(ip) {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const maxReqs = 20;
  if (regRateMap.size > 500) {
    for (const [k, v] of regRateMap.entries()) {
      if (now - v.start > windowMs) regRateMap.delete(k);
    }
  }
  const entry = regRateMap.get(ip);
  if (!entry || now - entry.start > windowMs) {
    regRateMap.set(ip, { start: now, count: 1 });
    return true;
  }
  if (entry.count >= maxReqs) return false;
  entry.count += 1;
  return true;
}

function getAuctionId(req) {
  return req.params.auctionId || req.headers['x-auction-id'] || null;
}

router.use((req, res, next) => {
  if (!getAuctionId(req)) {
    return res.status(400).json({ error: 'Auction ID is required' });
  }
  next();
});

// Get all players (public)
router.get('/players', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    let query = supabase
      .from('players')
      .select('*')
      .order('serial_number', { ascending: true })
      .order('id', { ascending: true });

    query = query.eq('auction_id', auctionId);

    const { data: players, error } = await query;
    if (error) throw error;
    res.json(players);
  } catch (err) {
    console.error('Error getting players (public):', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Get all teams (public)
router.get('/teams', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    let query = supabase
      .from('teams')
      .select('id, name, logo, budget, owner_name');

    query = query.eq('auction_id', auctionId);

    const { data: teams, error } = await query;
    if (error) throw error;
    res.json(teams);
  } catch (err) {
    console.error('Error getting teams (public):', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Get current auction state (public)
router.get('/auction-state', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    const state = getAuctionState(auctionId);
    res.json(state || { status: 'STOPPED', current_player_id: null });
  } catch (err) {
    console.error('Error getting auction state (public):', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Get current highest bid for the active player (public)
router.get('/current-bid', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    const state = getAuctionState(auctionId);

    if (!state || !state.current_player_id) {
      return res.json({ highestBid: null });
    }

    let query = supabase
      .from('bids')
      .select('*')
      .eq('player_id', state.current_player_id)
      .order('amount', { ascending: false })
      .limit(1);

    query = query.eq('auction_id', auctionId);

    const { data: bid, error: bidError } = await query.maybeSingle();
    if (bidError) throw bidError;

    let processedBid = null;
    if (bid) {
      const { data: team } = await supabase
        .from('teams')
        .select('name')
        .eq('id', bid.team_id)
        .eq('auction_id', auctionId)
        .maybeSingle();

      processedBid = {
        ...bid,
        team_name: team ? team.name : null
      };
    }

    res.json({ highestBid: processedBid });
  } catch (err) {
    console.error('Error getting current bid (public):', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Get trading window status (public, no auth)
router.get('/trading-window', (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    const state = getTradingWindowState(auctionId);
    res.json(state);
  } catch (err) {
    console.error('Error getting trading window status (public):', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Get broadcast config (public, no auth) — used by Overlay and HostDashboard on mount
router.get('/broadcast-config', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    const { data, error } = await supabase
      .from('auctions')
      .select('broadcast_config')
      .eq('id', auctionId)
      .maybeSingle();

    if (error) throw error;
    const cfg = (data && data.broadcast_config) || {};
    const state = getAuctionState(auctionId);
    res.json({
      theme: cfg.theme || 'black_gold',
      hostDisplayMode: cfg.hostDisplayMode || 'main',
      topPlayersCount: cfg.topPlayersCount || 10,
      uiToggles: state?.ui_toggles || cfg.ui_toggles || null,
    });
  } catch (err) {
    console.error('Error getting broadcast-config (public):', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ── Public Player Registration Form Endpoints (Strictly Auction-Scoped) ─────

router.get('/registration-form', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    const { data: auction, error: aucErr } = await supabase
      .from('auctions')
      .select('id, name, status')
      .eq('id', auctionId)
      .maybeSingle();

    if (aucErr) throw aucErr;
    if (!auction) return res.status(404).json({ error: 'Auction not found' });

    const { data: form, error: formErr } = await supabase
      .from('registration_forms')
      .select('id, auction_id, title, description, logo_url, is_open, questions')
      .eq('auction_id', auctionId)
      .maybeSingle();

    if (formErr) throw formErr;
    if (!form) {
      return res.json({ auction, form: null, isOpen: false });
    }

    res.json({
      auction,
      form,
      isOpen: auction.status === 'active' && Boolean(form.is_open),
    });
  } catch (err) {
    console.error('Error loading public registration form:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

router.get('/registration-responses', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    const { data: auction, error: aucErr } = await supabase
      .from('auctions')
      .select('id, name, status')
      .eq('id', auctionId)
      .maybeSingle();

    if (aucErr) throw aucErr;
    if (!auction) return res.status(404).json({ error: 'Auction not found' });

    const data = await listAuctionRequestsWithDuplicates(auctionId);
    res.set('Cache-Control', 'no-store');
    res.json({
      auction,
      form: data.form,
      requests: data.requests || [],
    });
  } catch (err) {
    console.error('Error loading public registration responses:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

router.post('/registration-check-duplicate', async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    const norm = normalizeMobile(req.body?.mobile);
    if (!norm) return res.json({ duplicate: false, count: 0 });

    const { count, error } = await supabase
      .from('player_requests')
      .select('id', { count: 'exact', head: true })
      .eq('auction_id', auctionId)
      .eq('mapped_mobile', norm)
      .in('status', ['PENDING', 'ACCEPTED']);

    if (error) throw error;
    res.json({ duplicate: (count || 0) > 0, count: count || 0 });
  } catch (err) {
    console.error('Error checking duplicate registration:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/register', regUpload.any(), async (req, res) => {
  try {
    const auctionId = getAuctionId(req);
    const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.ip || 'unknown';
    if (!checkRegistrationRateLimit(ip)) {
      return res.status(429).json({ error: 'Too many submissions. Please wait a few minutes.' });
    }

    // Honeypot bot guard
    if (req.body?._hp && String(req.body._hp).trim() !== '') {
      return res.json({ success: true });
    }

    const [{ data: auction }, { data: form }] = await Promise.all([
      supabase.from('auctions').select('id, status').eq('id', auctionId).maybeSingle(),
      supabase.from('registration_forms').select('*').eq('auction_id', auctionId).maybeSingle(),
    ]);

    if (!auction) return res.status(404).json({ error: 'Auction not found' });
    if (!form) return res.status(404).json({ error: 'Registration form not configured' });
    if (auction.status !== 'active' || !form.is_open) {
      return res.status(403).json({ error: 'Registrations are currently closed for this auction' });
    }

    let rawAnswers = {};
    try {
      rawAnswers = typeof req.body?.answers === 'string'
        ? JSON.parse(req.body.answers)
        : (req.body?.answers || {});
    } catch {
      return res.status(400).json({ error: 'Invalid form submission format' });
    }

    const questions = Array.isArray(form.questions) ? form.questions : [];
    const filesByField = new Map();
    (req.files || []).forEach(f => {
      if (f.fieldname?.startsWith('file_')) {
        filesByField.set(f.fieldname.slice(5), f);
      }
    });

    const structuredAnswers = {};
    const extraFiles = [];
    let mappedName = '';
    let mappedRole = '';
    let mappedAge = null;
    let mappedCategory = String(form.default_category || 'A').trim() || 'A';
    let mappedCountry = null;
    let mappedMobile = '';
    let playerImage = null;
    let playerThumb = null;

    for (const q of questions) {
      const qId = String(q.id);
      if (q.type === 'image_display') {
        continue;
      }
      const uploadedFile = filesByField.get(qId);

      if (q.type === 'file_upload') {
        if (uploadedFile) {
          if (q.mapTo === 'player_image') {
            const processed = await processPlayerAvatarToWebp(uploadedFile.buffer, auctionId);
            playerImage = processed.image;
            playerThumb = processed.thumb_url;
            structuredAnswers[qId] = { label: q.label, type: q.type, mapTo: q.mapTo || 'none', value: processed.image };
          } else {
            const fileUrl = await processExtraImageToWebp(uploadedFile.buffer, auctionId, qId);
            structuredAnswers[qId] = { label: q.label, type: q.type, mapTo: q.mapTo || 'none', value: fileUrl };
            extraFiles.push({ fieldId: qId, label: q.label, url: fileUrl });
          }
        } else if (q.required) {
          return res.status(400).json({ error: `${q.label} is required` });
        }
        continue;
      }

      const rawVal = rawAnswers[qId];
      if (q.type === 'checkbox') {
        const arrVal = Array.isArray(rawVal)
          ? rawVal.map(v => String(v || '').trim()).filter(Boolean)
          : [];
        if (q.required && arrVal.length === 0) {
          return res.status(400).json({ error: `${q.label} is required` });
        }
        structuredAnswers[qId] = { label: q.label, type: q.type, mapTo: q.mapTo || 'none', value: arrVal };
        continue;
      }

      const strVal = rawVal !== undefined && rawVal !== null ? String(rawVal).trim() : '';
      if (q.required && !strVal) {
        return res.status(400).json({ error: `${q.label} is required` });
      }
      structuredAnswers[qId] = { label: q.label, type: q.type, mapTo: q.mapTo || 'none', value: strVal };

      if (q.mapTo === 'name' && strVal) mappedName = strVal;
      else if (q.mapTo === 'role' && strVal) mappedRole = strVal;
      else if (q.mapTo === 'age' && strVal) {
        const parsedAge = parseInt(strVal, 10);
        if (Number.isFinite(parsedAge) && parsedAge > 0 && parsedAge < 120) mappedAge = parsedAge;
      } else if (q.mapTo === 'category' && strVal) mappedCategory = strVal;
      else if (q.mapTo === 'country' && strVal) mappedCountry = strVal;
      else if (q.mapTo === 'mobile' && strVal) mappedMobile = normalizeMobile(strVal);
    }

    if (!mappedName) {
      // Fallback: pick first non-empty short_text answer if user renamed/unmapped name
      const firstText = questions.find(q => q.type === 'short_text' && structuredAnswers[q.id]?.value);
      mappedName = firstText ? String(structuredAnswers[firstText.id].value).trim() : 'Unnamed Player';
    }

    const { data: created, error: insErr } = await supabase
      .from('player_requests')
      .insert([{
        auction_id: auctionId,
        form_id: form.id,
        status: 'PENDING',
        mapped_name: mappedName,
        mapped_role: mappedRole || 'Batsman',
        mapped_age: mappedAge,
        mapped_category: mappedCategory || 'A',
        mapped_country: mappedCountry,
        mapped_mobile: mappedMobile || null,
        image: playerImage,
        thumb_url: playerThumb,
        answers: structuredAnswers,
        extra_files: extraFiles,
      }])
      .select()
      .single();

    if (insErr) throw insErr;

    const io = req.app.locals.io;
    if (io) {
      io.of(`/auction/${auctionId}`).emit('player-request-added', { request: created });
    }

    res.status(201).json({ success: true, requestId: created.id });
  } catch (err) {
    console.error('Public registration submit error:', err);
    res.status(500).json({ error: err.message || 'Failed to submit registration' });
  }
});

export default router;

