import sharp from 'sharp';
import { decode } from 'base64-arraybuffer';
import { supabase } from '../supabaseClient.js';
import { clearPendingPlayersCache } from '../auctionState.js';

const BUCKET = 'auction-images';

export const DEFAULT_STARTER_QUESTIONS = [
  {
    id: 'q_name',
    label: 'Full Name',
    type: 'short_text',
    required: true,
    options: [],
    mapTo: 'name',
  },
  {
    id: 'q_role',
    label: 'Role',
    type: 'multiple_choice',
    required: true,
    options: ['Batsman', 'Bowler', 'All-Rounder', 'Wicket-Keeper'],
    mapTo: 'role',
  },
  {
    id: 'q_age',
    label: 'Age',
    type: 'short_text',
    required: false,
    options: [],
    mapTo: 'age',
  },
  {
    id: 'q_mobile',
    label: 'Mobile Number',
    type: 'short_text',
    required: true,
    options: [],
    mapTo: 'mobile',
  },
  {
    id: 'q_photo',
    label: 'Player Photo',
    type: 'file_upload',
    required: true,
    options: [],
    mapTo: 'player_image',
  },
];

export function normalizeMobile(val) {
  if (val === undefined || val === null) return '';
  const digits = String(val).replace(/\D/g, '');
  if (!digits) return '';
  return digits.length > 10 ? digits.slice(-10) : digits;
}

export function extractStoragePathFromUrl(publicUrl) {
  if (!publicUrl || typeof publicUrl !== 'string') return null;
  const marker = `/storage/v1/object/public/${BUCKET}/`;
  const idx = publicUrl.indexOf(marker);
  if (idx === -1) return null;
  const rawPath = publicUrl.slice(idx + marker.length).split('?')[0];
  try {
    return decodeURIComponent(rawPath);
  } catch {
    return rawPath;
  }
}

export async function removeStorageUrls(urls) {
  const paths = Array.from(
    new Set((urls || []).map(extractStoragePathFromUrl).filter(Boolean))
  );
  if (paths.length === 0) return 0;

  let removedCount = 0;
  const CHUNK_SIZE = 100;
  for (let i = 0; i < paths.length; i += CHUNK_SIZE) {
    const chunk = paths.slice(i, i + CHUNK_SIZE);
    const { error } = await supabase.storage.from(BUCKET).remove(chunk);
    if (!error) {
      removedCount += chunk.length;
    } else {
      console.error('Supabase storage remove error:', error);
    }
  }
  return removedCount;
}

async function uploadWebpBuffer(storagePath, webpBuffer) {
  const arrayBuf = decode(webpBuffer.toString('base64'));
  const { error } = await supabase.storage
    .from(BUCKET)
    .upload(storagePath, arrayBuf, { contentType: 'image/webp', upsert: true });
  if (error) throw error;
  const { data } = supabase.storage.from(BUCKET).getPublicUrl(storagePath);
  return data.publicUrl;
}

/**
 * Compresses any supported image buffer into WebP main (800x1000) & thumb (400x500)
 * in the exact auction-images structure used by live dashboards.
 */
export async function processPlayerAvatarToWebp(buffer, auctionId) {
  const uniqueId = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
  const mainPath = `${auctionId}/main/${uniqueId}.webp`;
  const thumbPath = `${auctionId}/thumb/${uniqueId}.webp`;

  const [mainBuffer, thumbBuffer] = await Promise.all([
    sharp(buffer)
      .rotate()
      .resize(800, 1000, { fit: 'cover' })
      .webp({ quality: 75 })
      .toBuffer(),
    sharp(buffer)
      .rotate()
      .resize(400, 500, { fit: 'cover' })
      .webp({ quality: 70 })
      .toBuffer(),
  ]);

  const [image, thumb_url] = await Promise.all([
    uploadWebpBuffer(mainPath, mainBuffer),
    uploadWebpBuffer(thumbPath, thumbBuffer),
  ]);

  return { image, thumb_url };
}

/**
 * Compresses non-avatar form uploads (e.g. payment screenshots) to WebP without cropping text/IDs.
 */
export async function processExtraImageToWebp(buffer, auctionId, fieldId) {
  const uniqueId = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
  const safeField = String(fieldId || 'file').replace(/[^a-zA-Z0-9_-]/g, '');
  const storagePath = `${auctionId}/requests/${safeField}-${uniqueId}.webp`;

  const webpBuffer = await sharp(buffer)
    .rotate()
    .resize(1400, 1400, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 72 })
    .toBuffer();

  return uploadWebpBuffer(storagePath, webpBuffer);
}

/**
 * Compresses form header logo to WebP preserving transparency.
 */
export async function processFormLogoToWebp(buffer, auctionId) {
  const uniqueId = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
  const storagePath = `${auctionId}/forms/logo-${uniqueId}.webp`;

  const webpBuffer = await sharp(buffer)
    .rotate()
    .resize(600, 600, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 82 })
    .toBuffer();

  return uploadWebpBuffer(storagePath, webpBuffer);
}

/**
 * Compresses question attachment images (e.g. QR codes, posters) to crisp WebP without cropping.
 */
export async function processFormQuestionImageToWebp(buffer, auctionId, questionId) {
  const uniqueId = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
  const safeField = String(questionId || 'q').replace(/[^a-zA-Z0-9_-]/g, '');
  const storagePath = `${auctionId}/forms/q-${safeField}-${uniqueId}.webp`;

  const webpBuffer = await sharp(buffer)
    .rotate()
    .resize(1200, 1200, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 88 })
    .toBuffer();

  return uploadWebpBuffer(storagePath, webpBuffer);
}

export function sanitizeQuestions(questions) {
  if (!Array.isArray(questions)) return [];
  const validTypes = new Set([
    'short_text',
    'multiple_choice',
    'checkbox',
    'dropdown',
    'file_upload',
    'image_display',
  ]);
  const validMapTo = new Set(['name', 'role', 'age', 'category', 'country', 'mobile', 'player_image', 'none']);

  return questions
    .filter(q => q && typeof q === 'object' && (String(q.label || '').trim() || q.type === 'image_display'))
    .map((q, idx) => {
      const type = validTypes.has(q.type) ? q.type : 'short_text';
      const isDisplay = type === 'image_display';
      return {
        id: String(q.id || `q_${Date.now()}_${idx}`).trim(),
        label: String(q.label || '').trim(),
        type,
        required: isDisplay ? false : Boolean(q.required),
        options: isDisplay
          ? []
          : Array.isArray(q.options)
            ? q.options.map(o => String(o || '').trim()).filter(Boolean)
            : [],
        mapTo: isDisplay ? 'none' : (validMapTo.has(q.mapTo) ? q.mapTo : 'none'),
        imageUrl: isDisplay && q.imageUrl ? String(q.imageUrl).trim() : null,
      };
    });
}

export async function getNextSerialNumber(auctionId) {
  const { data } = await supabase
    .from('players')
    .select('serial_number')
    .eq('auction_id', auctionId)
    .not('serial_number', 'is', null)
    .order('serial_number', { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data?.serial_number || 0) + 1;
}

export async function getDefaultFormConfig(auctionId) {
  const { data: auction } = await supabase
    .from('auctions')
    .select('id, name, status')
    .eq('id', auctionId)
    .maybeSingle();

  return {
    auction_id: auctionId,
    title: auction?.name || auctionId,
    description: '',
    logo_url: null,
    is_open: true,
    default_base_price: 1000,
    default_category: 'A',
    questions: DEFAULT_STARTER_QUESTIONS,
  };
}

export async function acceptPlayerRequest({ auctionId, requestId, overrides = {}, io = null }) {
  const { data: reqRow, error: fetchErr } = await supabase
    .from('player_requests')
    .select('*')
    .eq('id', requestId)
    .eq('auction_id', auctionId)
    .maybeSingle();

  if (fetchErr) throw fetchErr;
  if (!reqRow) {
    const err = new Error('Request not found');
    err.status = 404;
    throw err;
  }
  if (reqRow.status === 'ACCEPTED' || reqRow.added_player_id) {
    const err = new Error('Request has already been accepted');
    err.status = 409;
    throw err;
  }
  if (reqRow.status === 'REJECTED') {
    const err = new Error('Rejected request cannot be accepted');
    err.status = 400;
    throw err;
  }

  const { data: formRow } = await supabase
    .from('registration_forms')
    .select('default_base_price, default_category')
    .eq('auction_id', auctionId)
    .maybeSingle();

  const basePrice = Number(
    overrides.base_price !== undefined && overrides.base_price !== '' && overrides.base_price !== null
      ? overrides.base_price
      : (formRow?.default_base_price ?? 1000)
  );
  const category = String(
    overrides.category !== undefined && overrides.category !== null && String(overrides.category).trim() !== ''
      ? overrides.category
      : (reqRow.mapped_category || formRow?.default_category || 'A')
  ).trim();
  const name = String(overrides.name || reqRow.mapped_name || 'Player').trim();
  const role = String(overrides.role || reqRow.mapped_role || 'Batsman').trim();
  const rawAge = overrides.age !== undefined && overrides.age !== '' && overrides.age !== null
    ? parseInt(overrides.age, 10)
    : reqRow.mapped_age;
  const age = Number.isFinite(rawAge) ? rawAge : null;
  const country = overrides.country !== undefined ? (String(overrides.country || '').trim() || null) : (reqRow.mapped_country || null);

  // Atomically claim PENDING -> ACCEPTED before inserting player to block concurrent double-accepts
  const { data: claimed, error: claimErr } = await supabase
    .from('player_requests')
    .update({ status: 'ACCEPTED', reviewed_at: new Date().toISOString() })
    .eq('id', requestId)
    .eq('auction_id', auctionId)
    .eq('status', 'PENDING')
    .select('id')
    .maybeSingle();

  if (claimErr) throw claimErr;
  if (!claimed) {
    const err = new Error('Request is already processed');
    err.status = 409;
    throw err;
  }

  const nextSerial = await getNextSerialNumber(auctionId);

  const { data: newPlayer, error: insertErr } = await supabase
    .from('players')
    .insert([{
      auction_id: auctionId,
      name,
      role,
      age,
      country,
      category,
      base_price: Number.isFinite(basePrice) && basePrice >= 0 ? basePrice : 1000,
      serial_number: nextSerial,
      status: 'AVAILABLE',
      image: reqRow.image || null,
      thumb_url: reqRow.thumb_url || null,
    }])
    .select()
    .single();

  if (insertErr) {
    // Roll back request claim if player insert failed
    await supabase
      .from('player_requests')
      .update({ status: 'PENDING', reviewed_at: null })
      .eq('id', requestId)
      .eq('auction_id', auctionId);
    throw insertErr;
  }

  const { data: updatedRequest } = await supabase
    .from('player_requests')
    .update({ added_player_id: newPlayer.id })
    .eq('id', requestId)
    .eq('auction_id', auctionId)
    .select()
    .single();

  clearPendingPlayersCache(auctionId);
  if (io) {
    io.emit('player-added', { player: newPlayer });
    io.emit('player-request-updated', { action: 'accepted', requestId: reqRow.id, player: newPlayer });
  }

  return { player: newPlayer, request: updatedRequest };
}

export async function acceptAllPendingRequests({ auctionId, io = null }) {
  const { data: pendingRows, error: fetchErr } = await supabase
    .from('player_requests')
    .select('*')
    .eq('auction_id', auctionId)
    .eq('status', 'PENDING')
    .order('id', { ascending: true });

  if (fetchErr) throw fetchErr;
  if (!pendingRows || pendingRows.length === 0) {
    return { acceptedCount: 0, players: [] };
  }

  const { data: formRow } = await supabase
    .from('registration_forms')
    .select('default_base_price, default_category')
    .eq('auction_id', auctionId)
    .maybeSingle();

  const defaultBasePrice = Number(formRow?.default_base_price ?? 1000);
  const defaultCategory = String(formRow?.default_category || 'A').trim() || 'A';

  // Claim pending IDs atomically first
  const pendingIds = pendingRows.map(r => r.id);
  const { data: claimedRows, error: claimErr } = await supabase
    .from('player_requests')
    .update({ status: 'ACCEPTED', reviewed_at: new Date().toISOString() })
    .in('id', pendingIds)
    .eq('auction_id', auctionId)
    .eq('status', 'PENDING')
    .select('*')
    .order('id', { ascending: true });

  if (claimErr) throw claimErr;
  if (!claimedRows || claimedRows.length === 0) {
    return { acceptedCount: 0, players: [] };
  }

  let nextSerial = await getNextSerialNumber(auctionId);
  const playersToInsert = claimedRows.map(reqRow => {
    const serialNum = nextSerial++;
    return {
      auction_id: auctionId,
      name: String(reqRow.mapped_name || 'Player').trim(),
      role: String(reqRow.mapped_role || 'Batsman').trim(),
      age: Number.isFinite(reqRow.mapped_age) ? reqRow.mapped_age : null,
      country: reqRow.mapped_country || null,
      category: String(reqRow.mapped_category || defaultCategory).trim() || 'A',
      base_price: Number.isFinite(defaultBasePrice) && defaultBasePrice >= 0 ? defaultBasePrice : 1000,
      serial_number: serialNum,
      status: 'AVAILABLE',
      image: reqRow.image || null,
      thumb_url: reqRow.thumb_url || null,
    };
  });

  const { data: insertedPlayers, error: insertErr } = await supabase
    .from('players')
    .insert(playersToInsert)
    .select();

  if (insertErr) {
    await supabase
      .from('player_requests')
      .update({ status: 'PENDING', reviewed_at: null })
      .in('id', claimedRows.map(r => r.id))
      .eq('auction_id', auctionId);
    throw insertErr;
  }

  // Link added_player_id back to each request row cleanly
  await Promise.all(
    claimedRows.map((reqRow, idx) => {
      const created = insertedPlayers?.[idx];
      if (!created) return Promise.resolve();
      return supabase
        .from('player_requests')
        .update({ added_player_id: created.id })
        .eq('id', reqRow.id)
        .eq('auction_id', auctionId);
    })
  );

  clearPendingPlayersCache(auctionId);
  if (io) {
    (insertedPlayers || []).forEach(player => io.emit('player-added', { player }));
    io.emit('player-request-updated', { action: 'accepted_all', count: (insertedPlayers || []).length });
  }

  return { acceptedCount: (insertedPlayers || []).length, players: insertedPlayers || [] };
}

export async function rejectPlayerRequest({ auctionId, requestId, io = null }) {
  const { data: reqRow, error: fetchErr } = await supabase
    .from('player_requests')
    .select('*')
    .eq('id', requestId)
    .eq('auction_id', auctionId)
    .maybeSingle();

  if (fetchErr) throw fetchErr;
  if (!reqRow) {
    const err = new Error('Request not found');
    err.status = 404;
    throw err;
  }
  if (reqRow.status === 'ACCEPTED') {
    const err = new Error('Accepted request cannot be rejected');
    err.status = 400;
    throw err;
  }

  const { data: updated, error: updErr } = await supabase
    .from('player_requests')
    .update({ status: 'REJECTED', reviewed_at: new Date().toISOString() })
    .eq('id', requestId)
    .eq('auction_id', auctionId)
    .select()
    .single();

  if (updErr) throw updErr;

  // Delete unused uploaded images for rejected submissions to save storage
  const urlsToRemove = [
    reqRow.image,
    reqRow.thumb_url,
    ...(Array.isArray(reqRow.extra_files) ? reqRow.extra_files.map(f => f?.url || f) : []),
  ].filter(Boolean);
  await removeStorageUrls(urlsToRemove);

  // Clear image URLs from DB row once storage is deleted
  if (urlsToRemove.length > 0) {
    await supabase
      .from('player_requests')
      .update({ image: null, thumb_url: null, extra_files: [] })
      .eq('id', requestId)
      .eq('auction_id', auctionId);
  }

  if (io) {
    io.emit('player-request-updated', { action: 'rejected', requestId: reqRow.id });
  }

  return updated;
}

/**
 * Permanently purges selected form fields from all player_requests in DB
 * and deletes any files/screenshots stored inside those fields from Supabase Storage.
 * Never deletes player avatar files that are linked to an existing player in public.players.
 */
export async function purgeFormFields({ auctionId, fieldIds = [], removeFromForm = true }) {
  const targetIds = new Set((fieldIds || []).map(String).filter(Boolean));
  if (targetIds.size === 0) {
    return { cleanedSubmissions: 0, deletedStorageFiles: 0, removedQuestions: 0 };
  }

  const { data: rows, error: rowsErr } = await supabase
    .from('player_requests')
    .select('id, answers, extra_files, image, thumb_url, added_player_id')
    .eq('auction_id', auctionId);

  if (rowsErr) throw rowsErr;

  const { data: formRow } = await supabase
    .from('registration_forms')
    .select('id, questions')
    .eq('auction_id', auctionId)
    .maybeSingle();

  const playerImageFieldIds = new Set(
    (formRow?.questions || [])
      .filter(q => q.mapTo === 'player_image')
      .map(q => String(q.id))
  );

  const storageUrlsToDelete = [];
  let cleanedSubmissions = 0;

  for (const row of rows || []) {
    const answers = row.answers && typeof row.answers === 'object' ? { ...row.answers } : {};
    let modified = false;

    for (const fid of targetIds) {
      if (Object.prototype.hasOwnProperty.call(answers, fid)) {
        const entry = answers[fid];
        const val = entry?.value;
        const isLinkedAvatar = playerImageFieldIds.has(fid) && Boolean(row.added_player_id);

        if (!isLinkedAvatar && typeof val === 'string' && val.includes('/storage/v1/object/public/')) {
          storageUrlsToDelete.push(val);
        }
        delete answers[fid];
        modified = true;
      }
    }

    let nextExtraFiles = Array.isArray(row.extra_files) ? row.extra_files : [];
    const filteredExtras = nextExtraFiles.filter(f => {
      const fId = String(f?.fieldId || '');
      if (targetIds.has(fId)) {
        if (f?.url) storageUrlsToDelete.push(f.url);
        modified = true;
        return false;
      }
      return true;
    });

    const rowUpdates = { answers, extra_files: filteredExtras };

    // If unlinked request had its avatar field purged, also clean image/thumb_url
    const purgingAvatar = [...targetIds].some(id => playerImageFieldIds.has(id));
    if (purgingAvatar && !row.added_player_id) {
      if (row.image) storageUrlsToDelete.push(row.image);
      if (row.thumb_url) storageUrlsToDelete.push(row.thumb_url);
      rowUpdates.image = null;
      rowUpdates.thumb_url = null;
      modified = true;
    }

    if (modified) {
      const { error: updErr } = await supabase
        .from('player_requests')
        .update(rowUpdates)
        .eq('id', row.id)
        .eq('auction_id', auctionId);
      if (updErr) throw updErr;
      cleanedSubmissions += 1;
    }
  }

  const deletedStorageFiles = await removeStorageUrls(storageUrlsToDelete);

  let removedQuestions = 0;
  const questionImagesToDelete = [];
  if (removeFromForm && formRow && Array.isArray(formRow.questions)) {
    const beforeCount = formRow.questions.length;
    const filteredQuestions = formRow.questions.filter(q => {
      if (targetIds.has(String(q.id))) {
        if (q.imageUrl) questionImagesToDelete.push(q.imageUrl);
        return false;
      }
      return true;
    });
    removedQuestions = beforeCount - filteredQuestions.length;
    if (removedQuestions > 0) {
      await supabase
        .from('registration_forms')
        .update({ questions: filteredQuestions, updated_at: new Date().toISOString() })
        .eq('id', formRow.id);
    }
  }

  const deletedQuestionImages = questionImagesToDelete.length > 0
    ? await removeStorageUrls(questionImagesToDelete)
    : 0;

  return { cleanedSubmissions, deletedStorageFiles: deletedStorageFiles + deletedQuestionImages, removedQuestions };
}

export async function listAuctionRequestsWithDuplicates(auctionId) {
  const [{ data: requests, error: reqErr }, { data: formRow }] = await Promise.all([
    supabase
      .from('player_requests')
      .select('*')
      .eq('auction_id', auctionId)
      .order('submitted_at', { ascending: false })
      .order('id', { ascending: false }),
    supabase
      .from('registration_forms')
      .select('id, title, description, logo_url, is_open, default_base_price, default_category, questions')
      .eq('auction_id', auctionId)
      .maybeSingle(),
  ]);

  if (reqErr) throw reqErr;

  const mobileCounts = new Map();
  (requests || []).forEach(r => {
    if (r.status === 'REJECTED') return;
    const norm = normalizeMobile(r.mapped_mobile);
    if (norm) mobileCounts.set(norm, (mobileCounts.get(norm) || 0) + 1);
  });

  const enriched = (requests || []).map(r => {
    const norm = normalizeMobile(r.mapped_mobile);
    return {
      ...r,
      is_duplicate_mobile: Boolean(norm && (mobileCounts.get(norm) || 0) > 1),
    };
  });

  return {
    requests: enriched,
    form: formRow || null,
  };
}

export async function cleanupAuctionRequestsOnReset(auctionId, { includeForm = false } = {}) {
  const { data: rows } = await supabase
    .from('player_requests')
    .select('image, thumb_url, extra_files')
    .eq('auction_id', auctionId);

  const urls = [];
  (rows || []).forEach(r => {
    if (r.image) urls.push(r.image);
    if (r.thumb_url) urls.push(r.thumb_url);
    if (Array.isArray(r.extra_files)) {
      r.extra_files.forEach(f => {
        if (f?.url) urls.push(f.url);
      });
    }
  });

  if (includeForm) {
    const { data: formRow } = await supabase
      .from('registration_forms')
      .select('logo_url, questions')
      .eq('auction_id', auctionId)
      .maybeSingle();
    if (formRow?.logo_url) urls.push(formRow.logo_url);
    if (Array.isArray(formRow?.questions)) {
      formRow.questions.forEach(q => {
        if (q?.imageUrl) urls.push(q.imageUrl);
      });
    }
  }

  await removeStorageUrls(urls);
  await supabase.from('player_requests').delete().eq('auction_id', auctionId);
  if (includeForm) {
    await supabase.from('registration_forms').delete().eq('auction_id', auctionId);
  }
}
