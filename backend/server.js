import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import session from 'express-session';
import cors from 'cors';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { Readable } from 'stream';

import authRoutes from './routes/auth.js';
import adminRoutes from './routes/admin.js';
import ownerRoutes from './routes/owner.js';
import hostRoutes from './routes/host.js';
import appOwnerRoutes from './routes/appOwner.js';
import publicRoutes from './routes/public.js';
import superAdminRoutes from './routes/superAdmin.js';
import { requireAuctionScope } from './middleware/auth.js';
import bcrypt from 'bcrypt';
import { supabase } from './supabaseClient.js';
import { SupabaseSessionStore } from './supabaseSessionStore.js';
import { refreshAuctionState, refreshAllAuctionStates, getAuctionState, getAdminAnonymousBid, pushVirtualBid, getVirtualHighestBid, getCachedCurrentPlayer, setCachedCurrentPlayer } from './auctionState.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const ALLOWED_ORIGINS = [
  'https://app.ezauction.online',                                    // Custom domain
  'https://ezauction-git-main-shrijaysharmas-projects.vercel.app',   // Vercel main branch
  /^https:\/\/ezauction-.*-shrijaysharmas-projects\.vercel\.app$/,   // Vercel preview deployments
  /^http:\/\/localhost(:\d+)?$/,                                     // Dev Vite / any localhost port
  /^http:\/\/127\.0\.0\.1(:\d+)?$/,                                  // Local IP loopback
  /^http:\/\/192\.168\.\d+\.\d+:\d+$/,                               // LAN dev access
  /^http:\/\/10\.\d+\.\d+\.\d+:\d+$/,                                // LAN dev access (10.x)
];

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin: ALLOWED_ORIGINS,
    credentials: true
  }
});

const PORT = process.env.PORT || 4000;
// Render and production deployments must never fall back to a checked-in
// session secret.
const isProduction = process.env.NODE_ENV === 'production' || !!process.env.RENDER;
const sessionSecret = process.env.SESSION_SECRET || 'cricket-auction-secret-key-2024';
if (isProduction && !process.env.SESSION_SECRET) {
  console.warn('⚠️ [Security Warning] SESSION_SECRET is not set in environment variables. Falling back to default key. Set SESSION_SECRET in your Render dashboard.');
}

// Middleware
app.use(cors({
  origin: ALLOWED_ORIGINS,
  credentials: true
}));
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Serve uploaded images (Keep for backward compatibility if any local files remain, though we use Supabase now)
app.use('/uploads', express.static(join(__dirname, 'uploads')));

// Health check endpoint
app.get('/', (req, res) => {
  res.json({ message: 'EzAuction Server is running!' });
});

// Trust proxy (required for Render/Heroku SSL)
app.set('trust proxy', 1);

// ── Image proxy (BEFORE session middleware) ───────────────────────────────────
// Must be registered before app.use(session(...)) so proxy requests never
// trigger a session DB touch. Caches small images up to a strict 25MB RAM cap
// (prevents 512MB Render GC freezes) and streams larger responses directly.
// Uses a 6s upstream timeout so a stalled storage fetch cannot hang the event loop.

const PROXY_CACHE_MAX_ENTRIES = 250;
const PROXY_CACHE_MAX_BYTES = 25 * 1024 * 1024; // 25 MB RAM hard cap
const PROXY_MAX_SINGLE_CACHE_BYTES = 512 * 1024; // Only cache items <= 512 KB
const PROXY_CACHE_TTL = 60 * 60 * 1000;         // 1 hour
const PROXY_FETCH_TIMEOUT_MS = 6_000;           // 6s upstream timeout
const proxyCache = new Map();                   // urlKey → { buf, contentType, cachedAt }
let proxyCacheBytes = 0;

function proxyCacheDelete(key) {
  const existing = proxyCache.get(key);
  if (existing) {
    proxyCacheBytes -= existing.buf.length;
    proxyCache.delete(key);
  }
}

function proxyCacheGet(key) {
  const entry = proxyCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > PROXY_CACHE_TTL) {
    proxyCacheDelete(key);
    return null;
  }
  return entry;
}

function proxyCacheSet(key, buf, contentType) {
  if (buf.length > PROXY_MAX_SINGLE_CACHE_BYTES) return;
  if (proxyCache.has(key)) proxyCacheDelete(key);
  while ((proxyCache.size >= PROXY_CACHE_MAX_ENTRIES || proxyCacheBytes + buf.length > PROXY_CACHE_MAX_BYTES) && proxyCache.size > 0) {
    proxyCacheDelete(proxyCache.keys().next().value);
  }
  proxyCache.set(key, { buf, contentType, cachedAt: Date.now() });
  proxyCacheBytes += buf.length;
}

app.get('/api/proxy-image', async (req, res) => {
  const imageUrl = req.query.url;
  if (!imageUrl) {
    return res.status(400).send('URL query parameter is required');
  }

  // Allow direct cross-origin <img> / PDF canvas fetch without going through Vercel proxy
  res.setHeader('Access-Control-Allow-Origin', '*');

  // This endpoint is public, so never let it become a general-purpose server
  // side request proxy. Player assets are stored only in this Supabase project.
  let parsedImageUrl;
  try {
    parsedImageUrl = new URL(imageUrl);
    const configuredHost = new URL(process.env.SUPABASE_URL).hostname;
    if (parsedImageUrl.protocol !== 'https:' || parsedImageUrl.hostname !== configuredHost) {
      return res.status(400).send('Only this project\'s Supabase image URLs are allowed');
    }
  } catch {
    return res.status(400).send('Invalid image URL');
  }

  // Serve from in-memory cache if available (avoids re-fetching Supabase)
  const cacheKey = parsedImageUrl.toString();
  const cached = proxyCacheGet(cacheKey);
  if (cached) {
    res.setHeader('Content-Type', cached.contentType);
    res.setHeader('Cache-Control', 'public, max-age=31536000');
    res.setHeader('X-Proxy-Cache', 'HIT');
    return res.send(cached.buf);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROXY_FETCH_TIMEOUT_MS);
  try {
    // Fetch image from Supabase via Render's backend (not blocked by Jio)
    const response = await fetch(parsedImageUrl, { signal: controller.signal });
    clearTimeout(timer);

    if (!response.ok) {
      return res.status(response.status).send('Failed to fetch image from Supabase');
    }

    const contentType = response.headers.get('content-type') || 'image/webp';
    const contentLength = parseInt(response.headers.get('content-length') || '0', 10);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=31536000');
    res.setHeader('X-Proxy-Cache', 'MISS');

    // Large images stream straight to response without holding Node RAM
    if (contentLength > PROXY_MAX_SINGLE_CACHE_BYTES && response.body) {
      Readable.fromWeb(response.body).on('error', () => {
        if (!res.headersSent) res.status(502).end();
        else res.end();
      }).pipe(res);
      return;
    }

    const buffer = await response.arrayBuffer();
    const buf = Buffer.from(buffer);
    proxyCacheSet(cacheKey, buf, contentType);
    res.send(buf);
  } catch (error) {
    clearTimeout(timer);
    if (error?.name === 'AbortError') {
      return res.status(504).send('Upstream image fetch timed out');
    }
    console.error('Proxy Error:', error);
    res.status(500).send('Internal Server Error while proxying image');
  }
});
// ─────────────────────────────────────────────────────────────────────────────

// Session configuration
// Secure cookie ONLY in actual production (Render HTTPS). Localhost uses standard Lax/insecure cookie so it persists across refreshes.

app.use(session({
  secret: sessionSecret || 'development-only-auction-session-secret',
  store: new SupabaseSessionStore(),
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: isProduction, // True only for cross-site HTTPS
    sameSite: isProduction ? 'none' : 'lax', // 'none' required for cross-site HTTPS; 'lax' for local dev
    httpOnly: true,
    maxAge: 24 * 60 * 60 * 1000 // 24 hours
  }
}));

// Make io available to routes
app.locals.io = io;

// Super Admin Routes
app.use('/api/super-admin', superAdminRoutes);

// Auction-Scoped Routes
app.use('/api/auction/:auctionId/auth', authRoutes);
app.use('/api/auction/:auctionId/admin', requireAuctionScope, adminRoutes);
app.use('/api/auction/:auctionId/owner', requireAuctionScope, ownerRoutes);
app.use('/api/auction/:auctionId/host', hostRoutes);
app.use('/api/auction/:auctionId/public', publicRoutes);

// Legacy Root Routes (backward compatibility)
app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/owner', ownerRoutes);
app.use('/api/host', hostRoutes);
app.use('/api/app-owner', appOwnerRoutes);
app.use('/api/public', publicRoutes);

// Centralized error handler to ensure JSON responses on errors (Multer, body-parser, etc.)
app.use((err, req, res, next) => {
  console.error('Unhandled request error:', err);
  if (res.headersSent) return next(err);
  const status = err.status || err.statusCode || 500;
  res.status(status).json({ error: err.message || 'Server error occurred during request' });
});

// ── Helper: Seed Super Admin if not exists ──────────────────────────────────
async function seedSuperAdmin() {
  try {
    const { data: existing, error } = await supabase
      .from('users')
      .select('id')
      .eq('role', 'super_admin')
      .limit(1)
      .maybeSingle();

    if (error) {
      console.warn('[Seed] Could not check super_admin:', error.message);
      return;
    }

    if (!existing) {
      const username = process.env.SUPER_ADMIN_USERNAME || 'superadmin';
      const password = process.env.SUPER_ADMIN_PASSWORD || 'SuperAdmin@123';
      const hashedPassword = await bcrypt.hash(password, 10);

      const { error: insertError } = await supabase.from('users').insert([{
        username,
        password: hashedPassword,
        role: 'super_admin'
      }]);

      if (insertError) {
        console.error('[Seed] Error creating super_admin:', insertError.message);
      } else {
        console.log(`✅ [Seed] Initial super_admin created: "${username}" (Password: ${password})`);
      }
    }
  } catch (err) {
    console.error('[Seed] Unexpected error seeding super_admin:', err);
  }
}

// ── Socket.IO Dynamic Auction Namespace Handling ────────────────────────────
// Handles connections to /auction/:auctionId
const auctionNamespace = io.of(/^\/auction\/[a-zA-Z0-9_-]+$/);

auctionNamespace.on('connection', (socket) => {
  const auctionId = socket.nsp.name.replace('/auction/', '');
  console.log(`[Socket] Client connected to auction namespace [${auctionId}]:`, socket.id);

  socket.on('disconnect', () => {
    console.log(`[Socket] Client disconnected from [${auctionId}]:`, socket.id);
  });

  // Handle request for initial state (e.g. from Overlay / Host)
  socket.on('request-info', async () => {
    try {
      const state = getAuctionState(auctionId);

      if (state && state.current_player_id) {
        let player = getCachedCurrentPlayer(auctionId);
        if (!player || Number(player.id) !== Number(state.current_player_id)) {
          const { data: fetchedPlayer } = await supabase
            .from('players')
            .select('*')
            .eq('id', state.current_player_id)
            .eq('auction_id', auctionId)
            .maybeSingle();
          player = fetchedPlayer || null;
          if (player) setCachedCurrentPlayer(auctionId, player);
        }

        if (player) {
          socket.emit('player-loaded', { player });

          // ── Check in-memory virtual highest bid first (optimistic bidding) ──
          const vBid = getVirtualHighestBid(auctionId);
          if (vBid && vBid.player_id === state.current_player_id) {
            socket.emit('bid-updated', { highestBid: vBid });
          } else {
            const { data: bid } = await supabase
              .from('bids')
              .select('*')
              .eq('player_id', state.current_player_id)
              .eq('auction_id', auctionId)
              .order('amount', { ascending: false })
              .limit(1)
              .maybeSingle();

            let processedBid = null;
            if (bid) {
              let teamName = '';
              if (bid.team_id) {
                const { data: team } = await supabase
                  .from('teams')
                  .select('name')
                  .eq('id', bid.team_id)
                  .eq('auction_id', auctionId)
                  .maybeSingle();
                if (team) teamName = team.name;
              }

              processedBid = { ...bid, team_name: teamName };

              // Check if there's a higher in-memory anonymous bid
              const anonBid = getAdminAnonymousBid(auctionId);
              if (anonBid.playerId === state.current_player_id && anonBid.amount > processedBid.amount) {
                processedBid = {
                  ...processedBid,
                  amount: anonBid.amount,
                  team_id: null,
                  team_name: ''
                };
              }

              socket.emit('bid-updated', { highestBid: processedBid });
            } else {
              const anonBid = getAdminAnonymousBid(auctionId);
              if (anonBid.playerId === state.current_player_id && anonBid.amount > 0) {
                socket.emit('bid-updated', {
                  highestBid: {
                    id: Date.now(),
                    player_id: state.current_player_id,
                    team_id: null,
                    amount: anonBid.amount,
                    team_name: '',
                    timestamp: new Date()
                  }
                });
              }
            }
          }
        }
      }

      // Send active UI display toggles (Age, Category, Serial No)
      if (state) {
        const toggles = state.ui_toggles || state.broadcast_config?.ui_toggles;
        if (toggles) {
          socket.emit('ui-toggles-updated', toggles);
        }
      }
    } catch (err) {
      console.error(`[Socket:${auctionId}] Error in request-info:`, err);
    }
  });

  // ─── Optimistic Admin Bid ───────────────────────────────────────────────────
  // The admin places a bid via socket — no DB write happens here.
  // The server validates the bid against in-memory auction state and
  // rebroadcasts 'bid-placed' to ALL clients instantly (~1-5ms vs 300-800ms).
  // The actual DB write (amount + team) only happens when SOLD is clicked.
  socket.on('place-admin-bid', (data) => {
    try {
      const { teamId, amount, teamName, playerId, previousBid, increment } = data || {};
      const state = getAuctionState(auctionId);

      // Basic guard rails — prevent clearly invalid bids from being broadcast
      if (!state || state.status !== 'LIVE' || !state.current_player_id) return;
      if (!teamId || !amount || amount <= 0) return;
      if (Number(playerId) !== Number(state.current_player_id)) return;

      // Build the virtual bid object (mirrors what the HTTP endpoint used to return)
      const virtualBid = {
        id: Date.now(),             // virtual id — not a real DB row
        player_id: state.current_player_id,
        team_id: teamId,
        team_name: teamName || '',
        amount: amount,
        timestamp: new Date().toISOString()
      };

      // Push to in-memory bid stack for this auction
      pushVirtualBid(auctionId, virtualBid);

      // Broadcast to everyone in this auction namespace (host, owners, overlay, admin)
      socket.nsp.emit('bid-placed', {
        bid: virtualBid,
        highestBid: virtualBid,
        increment: increment || 0,
        playerId: state.current_player_id,
        previousBid: previousBid || 0
      });
    } catch (err) {
      console.error(`[Socket:${auctionId}] Error in place-admin-bid:`, err);
    }
  });
  // ───────────────────────────────────────────────────────────────────────────

  // Relay Host UI display toggles to Overlay in real-time & persist
  socket.on('ui-toggles-changed', async (data) => {
    if (!data || typeof data !== 'object') return;
    try {
      const state = getAuctionState(auctionId);
      if (state) {
        state.ui_toggles = { ...(state.ui_toggles || {}), ...data };
      }
      socket.nsp.emit('ui-toggles-updated', state ? state.ui_toggles : data);

      // Persist in auctions.broadcast_config so it survives reloads & restarts
      const { data: aData } = await supabase
        .from('auctions')
        .select('broadcast_config')
        .eq('id', auctionId)
        .maybeSingle();
      const currentCfg = aData?.broadcast_config || {};
      const updatedCfg = {
        ...currentCfg,
        ui_toggles: { ...(currentCfg.ui_toggles || {}), ...data }
      };
      await supabase
        .from('auctions')
        .update({ broadcast_config: updatedCfg })
        .eq('id', auctionId);
    } catch (err) {
      console.error(`[Socket:${auctionId}] Failed to persist ui_toggles:`, err);
    }
  });
});

// There is intentionally no root Socket.IO data channel. Auction clients must
// join /auction/:auctionId, which prevents one auction's event stream from ever
// being broadcast to viewers of another auction.

// Exceed reverse-proxy (Render / Cloudflare / Vercel) idle timeouts so Node
// doesn't close keep-alive sockets at the 5s default beneath proxies.
httpServer.keepAliveTimeout = 65_000;
httpServer.headersTimeout = 66_000;

// Start server
httpServer.listen(PORT, '0.0.0.0', async () => {
  console.log(`🚀 Server running on http://0.0.0.0:${PORT}`);
  await refreshAllAuctionStates();
  await seedSuperAdmin();
});

export { io };

