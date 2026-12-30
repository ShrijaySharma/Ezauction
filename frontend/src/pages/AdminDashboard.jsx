import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { io } from 'socket.io-client';
import { logout } from '../services/auth';
import * as adminService from '../services/admin';
import { getImageUrl } from '../utils/imageUtils';
import BidNotification from '../components/BidNotification';
import BulkUploadModal from '../components/BulkUploadModal';
import CategoryQueueModal from '../components/CategoryQueueModal';
import TradingWindowBanner from '../components/TradingWindowBanner';
import ImageModal from '../components/ImageModal';
import PlayerRequestsModal from '../components/PlayerRequestsModal';
import { getSocketUrl, getAuctionApiUrl, setCurrentAuctionId, getCurrentAuctionId } from '../config';
import { THEMES, getTheme, DEFAULT_THEME } from '../utils/themeEngine';
import { generateTeamPDF } from '../utils/generateTeamPDF';
import { generateProfessionalTeamPDF } from '../utils/generateProfessionalPDF';
import { generatePlayerListPDF } from '../utils/generatePlayerListPDF';

// Auto-detect API URL based on current host
const getApiUrl = () => {
  if (import.meta.env.VITE_API_URL) {
    return import.meta.env.VITE_API_URL;
  }
  // Use relative /api path for Vercel/proxies compatibility
  return '/api';
};

const API_URL = getApiUrl();

function AdminDashboard({ user }) {
  const { auctionId: routeAuctionId } = useParams();
  const auctionId = routeAuctionId || user?.auctionId || getCurrentAuctionId();
  const navigate = useNavigate();
  const [socket, setSocket] = useState(null);
  const [auctionState, setAuctionState] = useState({ status: 'STOPPED', biddingLocked: false, baseBidAmount: 1000 });
  const [currentPlayer, setCurrentPlayer] = useState(null);
  const [highestBid, setHighestBid] = useState(null);
  const [allBids, setAllBids] = useState([]);
  const [players, setPlayers] = useState([]);
  const [bidIncrements, setBidIncrements] = useState({ increment1: 500, increment2: 1000 });
  const [newIncrements, setNewIncrements] = useState({ increment1: 500, increment2: 1000 });
  const [maxPlayersPerTeam, setMaxPlayersPerTeam] = useState(10);
  const [newMaxPlayersPerTeam, setNewMaxPlayersPerTeam] = useState(10);
  const [selectedPlayerId, setSelectedPlayerId] = useState('');
  const [showHistory, setShowHistory] = useState(false);
  const [history, setHistory] = useState([]);
  const [showPlayerModal, setShowPlayerModal] = useState(false);
  const [editingPlayer, setEditingPlayer] = useState(null);
  const [playerForm, setPlayerForm] = useState({
    name: '',
    image: '',
    role: 'Batsman',
    category: '',
    country: '',
    age: '',
    base_price: '',
    serial_number: ''
  });
  const [showCategoryModal, setShowCategoryModal] = useState(false);
  const [categoryQueue, setCategoryQueue] = useState([]);
  const [categorySlotIndex, setCategorySlotIndex] = useState(0);
  const [categorySlotServed, setCategorySlotServed] = useState(0);
  const [availableCategories, setAvailableCategories] = useState([]);
  const [categoryCounts, setCategoryCounts] = useState({});
  const [categoryModeActive, setCategoryModeActive] = useState(false);
  const [imageFile, setImageFile] = useState(null);
  const [imagePreview, setImagePreview] = useState(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [showBulkModal, setShowBulkModal] = useState(false);
  const [previousBid, setPreviousBid] = useState(0);
  const [teams, setTeams] = useState([]);
  const [editingTeamBudget, setEditingTeamBudget] = useState(null);
  const [newBudget, setNewBudget] = useState('');
  const [showSidebar, setShowSidebar] = useState(false);
  const [showTeamManagement, setShowTeamManagement] = useState(false);
  const [showTeamModal, setShowTeamModal] = useState(false);
  const [editingTeam, setEditingTeam] = useState(null);
  const [teamForm, setTeamForm] = useState({
    name: '',
    owner_name: '',
    budget: '',
    logo: null
  });
  const [editingCredentials, setEditingCredentials] = useState(null);
  const [credentialForm, setCredentialForm] = useState({ username: '', password: '' });
  const [teamLogoPreview, setTeamLogoPreview] = useState(null);
  const [showTeamSquads, setShowTeamSquads] = useState(false);
  const [teamSquads, setTeamSquads] = useState([]);
  const [enforceMaxBid, setEnforceMaxBid] = useState(false);
  const [sequentialMode, setSequentialMode] = useState(false);
  const [showPurseMonitoring, setShowPurseMonitoring] = useState(false);
  const [showBiddingLogicModal, setShowBiddingLogicModal] = useState(false);
  const [playerSearch, setPlayerSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('All');
  const [statusFilter, setStatusFilter] = useState('All');
  const [showCredentialsModal, setShowCredentialsModal] = useState(false);
  const [showAdminBidding, setShowAdminBidding] = useState(false);
  const [customBidIncrement, setCustomBidIncrement] = useState(1000);
  const [customBidIncrement2, setCustomBidIncrement2] = useState(2000);
  const [newBaseBidAmount, setNewBaseBidAmount] = useState(1000);
  const [adminBidTeamId, setAdminBidTeamId] = useState('');
  const [showOwnerSellModal, setShowOwnerSellModal] = useState(false);
  const [isMarkingPlayer, setIsMarkingPlayer] = useState(false);
  const [saleToast, setSaleToast] = useState(null);
  const [loadPlayerSearch, setLoadPlayerSearch] = useState('');
  const [consolePlayerSearch, setConsolePlayerSearch] = useState('');

  // Trading Window State
  const [showTradingModal, setShowTradingModal] = useState(false);
  const [tradingWindowOpen, setTradingWindowOpen] = useState(false);
  const [tradingTrades, setTradingTrades] = useState([]);
  const [tradeSelectedTeam, setTradeSelectedTeam] = useState('');
  const [tradeSelectedPlayer, setTradeSelectedPlayer] = useState('');
  const [tradeTargetTeam, setTradeTargetTeam] = useState('');
  const [tradeAmount, setTradeAmount] = useState('');
  const [executingTrade, setExecutingTrade] = useState(false);

  // Notification State
  const [notification, setNotification] = useState(null);
  const [notificationKey, setNotificationKey] = useState(0);
  const [audioEnabled, setAudioEnabled] = useState(false);
  const audioElementRef = useRef(null);
  const [connectionError, setConnectionError] = useState(false);
  const [previewImage, setPreviewImage] = useState(null);

  // ── Memoized team player counts & auction progress stats ──
  const playersBoughtByTeam = useMemo(() => {
    const map = {};
    players.forEach(p => {
      if (p.status === 'SOLD' && p.sold_to_team) {
        map[p.sold_to_team] = (map[p.sold_to_team] || 0) + 1;
      }
    });
    return map;
  }, [players]);

  const playerStats = useMemo(() => {
    let sold = 0;
    let unsold = 0;
    let remaining = 0;
    players.forEach(p => {
      if (p.status === 'SOLD') sold += 1;
      else if (p.status === 'UNSOLD') unsold += 1;
      else remaining += 1;
    });
    return { sold, unsold, remaining };
  }, [players]);

  // ── Keyboard Bidding Shortcuts (Admin Console) ──
  const [keyboardShortcutsEnabled, setKeyboardShortcutsEnabled] = useState(false);

  const sortedTeamsWithShortcuts = useMemo(() => {
    const sorted = [...teams].sort((a, b) =>
      (a.name || '').trim().localeCompare((b.name || '').trim(), undefined, { sensitivity: 'base' })
    );
    // Reserve 'U' for Unsold shortcut and '0' excluded
    const teamLetters = 'ABCDEFGHIJKLMNOPQRSTVWXYZ';
    return sorted.map((team, idx) => {
      let shortcutKey = null;
      if (idx < 9) {
        shortcutKey = String(idx + 1); // 1-9
      } else {
        const letterIdx = idx - 9;
        if (letterIdx < teamLetters.length) shortcutKey = teamLetters[letterIdx];
      }
      return { team, shortcutKey };
    });
  }, [teams]);

  // ── Display Settings (A/C/S toggles — server-side, global across all portals) ────────────
  const [showAge, setShowAge] = useState(true);
  const [showCategory, setShowCategory] = useState(true);
  const [showSerialNo, setShowSerialNo] = useState(true);

  // ── Broadcast Control State ────────────────────────────────────────────
  const [showBroadcastControl, setShowBroadcastControl] = useState(false);
  const [broadcastTheme, setBroadcastTheme] = useState(DEFAULT_THEME);
  const [broadcastDisplayMode, setBroadcastDisplayMode] = useState('main');
  const [broadcastTopCount, setBroadcastTopCount] = useState(10);
  const [broadcastSaving, setBroadcastSaving] = useState(false);
  const [broadcastSaveMsg, setBroadcastSaveMsg] = useState('');
  // ── PDF Export State ───────────────────────────────────────────────────
  const [showPdfModal, setShowPdfModal] = useState(false);
  const [pdfTournamentName, setPdfTournamentName] = useState('');
  const [pdfIncludePrice, setPdfIncludePrice] = useState(true);
  const [pdfExporting, setPdfExporting] = useState(false);
  const [pdfMode, setPdfMode] = useState('normal'); // 'normal' | 'professional'
  // ── Player List PDF Export State ───────────────────────────────────────
  const [showPlayerListPdfModal, setShowPlayerListPdfModal] = useState(false);
  const [playerListTournamentName, setPlayerListTournamentName] = useState('');
  const [playerListLeftLogo, setPlayerListLeftLogo] = useState(null);
  const [playerListRightLogo, setPlayerListRightLogo] = useState(null);
  const [playerListSortBy, setPlayerListSortBy] = useState('serial'); // 'serial' | 'alphabetical'
  const [playerListPdfExporting, setPlayerListPdfExporting] = useState(false);

  // ── Player Registration Requests State ──────────────────────────────────
  const [showPlayerRequests, setShowPlayerRequests] = useState(false);
  const [pendingRequestsCount, setPendingRequestsCount] = useState(0);
  const [requestsRefreshKey, setRequestsRefreshKey] = useState(0);

  const handlePlayerListLogoUpload = (e, setter) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setter(reader.result);
    reader.readAsDataURL(file);
  };
  // ───────────────────────────────────────────────────────────

  const enableAudio = () => {
    if (audioElementRef.current) {
      audioElementRef.current.play().then(() => {
        setAudioEnabled(true);
        audioElementRef.current.pause();
        audioElementRef.current.currentTime = 0;
      }).catch(err => console.error('Audio enable failed:', err));
    }
  };

  // Disable body scroll when any modal is open
  useEffect(() => {
    if (showHistory || showPlayerModal || showTeamManagement || showTeamModal || showTeamSquads || showPurseMonitoring || showBiddingLogicModal || showCredentialsModal || showAdminBidding || showTradingModal || showBroadcastControl || showPlayerRequests) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = 'unset';
    }
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [showHistory, showPlayerModal, showTeamManagement, showTeamModal, showTeamSquads, showPurseMonitoring, showBiddingLogicModal, showCredentialsModal, showAdminBidding, showTradingModal, showBroadcastControl, showPlayerRequests]);

  useEffect(() => {
    // Initialize Audio
    const audio = new Audio('/notification_sound.wav');
    audio.preload = 'auto';
    audioElementRef.current = audio;

    if (auctionId) {
      setCurrentAuctionId(auctionId);
    }

    console.log('AdminDashboard mounted');
    const newSocket = io(getSocketUrl(auctionId), {
      // Proves this socket belongs to a logged-in admin; fetched again on every reconnect
      auth: (cb) => {
        adminService.getSocketToken()
          .then(token => cb({ token }))
          .catch(() => cb({}));
      },
      // Start with polling (always works through proxies/firewalls), then upgrade
      // to WebSocket automatically. This prevents the "stuck" state that happens
      // when WebSocket is tried first and silently fails on Render.com under load.
      transports: ['polling', 'websocket'],
      upgrade: true,
      withCredentials: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      timeout: 20000,
    });
    setSocket(newSocket);

    newSocket.on('connect', () => {
      console.log('[Socket:Admin] Connected');
      setConnectionError(false);
      loadData(); // loads auction state, current bid, all bids, players, category queue
      loadTeams();
      newSocket.emit('request-info');
    });

    newSocket.on('reconnect', () => {
      console.log('[Socket:Admin] Reconnected — re-syncing latest state');
      setConnectionError(false);
      loadData();
      loadTeams();
      newSocket.emit('request-info');
    });

    newSocket.on('disconnect', () => {
      console.log('[Socket:Admin] Disconnected');
    });

    newSocket.on('reconnect_failed', () => {
      console.error('[Socket:Admin] All reconnection attempts failed');
      setConnectionError(true);
    });

    newSocket.on('error', (error) => {
      console.error('[Socket:Admin] Error:', error);
    });

    // Sync display toggle state from server (persisted in broadcast_config.ui_toggles)
    newSocket.on('ui-toggles-updated', (data) => {
      if (!data) return;
      if (data.showAge !== undefined) setShowAge(data.showAge);
      if (data.showCategory !== undefined) setShowCategory(data.showCategory);
      if (data.showSerialNo !== undefined) setShowSerialNo(data.showSerialNo);
    });

    // Load initial data
    loadData();
    loadTeams();
    adminService.getBroadcastConfig().then(cfg => {
      if (cfg && cfg.uiToggles) {
        if (cfg.uiToggles.showAge !== undefined) setShowAge(cfg.uiToggles.showAge);
        if (cfg.uiToggles.showCategory !== undefined) setShowCategory(cfg.uiToggles.showCategory);
        if (cfg.uiToggles.showSerialNo !== undefined) setShowSerialNo(cfg.uiToggles.showSerialNo);
      }
    }).catch(() => {});

    // Socket event listeners
    newSocket.on('player-loaded', (data) => {
      setCurrentPlayer(data.player);
      setHighestBid(null);
      setAllBids([]);
      if (data.player) {
        setSelectedPlayerId(data.player.id.toString());
      } else {
        setSelectedPlayerId('');
      }
      if (showTeamSquads) {
        loadTeamSquads(); // Refresh team squads if modal is open
      }
    });

    newSocket.on('bid-placed', (data) => {
      if (data && data.bid) {
        setHighestBid(data.bid);
        setAllBids(prev => [data.bid, ...prev.slice(0, 49)]); // cap at 50
        setPreviousBid(prev => data.previousBid || prev);

        // Show Notification
        setNotification({
          id: Date.now(),
          teamName: data.bid.team_name || 'Unknown Team',
          increment: data.increment || 0
        });
        setNotificationKey(prev => prev + 1);

        // Play Sound
        if (audioElementRef.current) {
          audioElementRef.current.currentTime = 0;
          audioElementRef.current.play().catch(err => console.error('Audio play failed:', err));
        }
      }
    });

    newSocket.on('bid-updated', (data) => {
      if (data && data.highestBid) {
        setHighestBid(data.highestBid);
        setPreviousBid(prev => data.previousBid || prev);
        // Note: audio is played by bid-placed; no duplicate play here
      } else {
        // Bid undone — reset directly without API call
        setHighestBid(null);
      }
    });
    newSocket.on('auction-status-changed', (data) => {
      setAuctionState(prev => ({ ...prev, status: data.status }));
    });

    newSocket.on('bidding-locked', (data) => {
      setAuctionState(prev => ({ ...prev, biddingLocked: data.locked }));
    });

    newSocket.on('bid-increments-changed', (data) => {
      setBidIncrements({
        increment1: data.increment1,
        increment2: data.increment2
      });
      setNewIncrements({
        increment1: data.increment1,
        increment2: data.increment2
      });
    });

    newSocket.on('max-players-changed', (data) => {
      setMaxPlayersPerTeam(data.maxPlayersPerTeam);
      setNewMaxPlayersPerTeam(data.maxPlayersPerTeam);
    });

    newSocket.on('player-marked', (data) => {
      console.log('[Socket:Admin] player-marked', data);
      if (data && data.status && data.playerId != null) {
        // Patch the marked player inline instead of re-downloading the full players table
        setPlayers(prev => prev.map(p => {
          if (Number(p.id) !== Number(data.playerId)) return p;
          if (data.status === 'SOLD') {
            return {
              ...p,
              status: 'SOLD',
              sold_price: data.soldPrice ?? null,
              sold_to_team: data.soldToTeam ?? null,
              team_name: data.soldToTeamName || p.team_name || null,
              was_unsold: 0,
              is_owner_pick: data.isOwnerPick ? true : p.is_owner_pick
            };
          }
          return {
            ...p,
            status: 'UNSOLD',
            sold_price: null,
            sold_to_team: null,
            team_name: null,
            was_unsold: 1
          };
        }));
      } else {
        // Fallback for reset-unsold-tag or partial payloads
        loadPlayers();
      }
      if (showTeamSquads) {
        loadTeamSquads();
      }
    });

    newSocket.on('bidding-reset', (data) => {
      setHighestBid(null);
      setAllBids([]);
      // Use base price from payload — no API call
      console.log('[Socket:Admin] bidding-reset', data);
    });

    // Management events (not hot-path, acceptable to re-fetch)
    newSocket.on('player-added', () => {
      loadPlayers();
    });

    newSocket.on('player-updated', () => {
      loadPlayers();
    });

    newSocket.on('player-deleted', () => {
      loadPlayers();
    });

    newSocket.on('team-budget-updated', (data) => {
      // Update team budget in-place from payload
      if (data && data.teamId != null && data.newBudget !== undefined) {
        setTeams(prev => prev.map(t =>
          (String(t.id) === String(data.teamId) || t.name === data.teamId) ? { ...t, budget: data.newBudget } : t
        ));
      } else {
        loadTeams(); // Fallback if no payload data
      }
    });

    newSocket.on('team-bidding-locked', (data) => {
      if (data && data.teamId != null && data.locked !== undefined) {
        setTeams(prev => prev.map(t =>
          (String(t.id) === String(data.teamId) || t.name === data.teamId) ? { ...t, bidding_locked: data.locked ? 1 : 0 } : t
        ));
      } else {
        loadTeams();
      }
    });

    newSocket.on('team-added', () => {
      loadTeams();
    });

    newSocket.on('team-updated', () => {
      loadTeams();
    });

    newSocket.on('team-deleted', () => {
      loadTeams();
    });

    newSocket.on('player-removed-from-team', () => {
      // Reload team squads and players if modal is open
      if (showTeamSquads) {
        loadTeamSquads();
      }
      loadPlayers();
      loadTeams();
    });

    newSocket.on('enforce-max-bid-changed', (data) => {
      setEnforceMaxBid(data.enforceMaxBid);
      if (data.baseBidAmount !== undefined) {
        setNewBaseBidAmount(data.baseBidAmount);
        setAuctionState(prev => ({ ...prev, enforceMaxBid: data.enforceMaxBid, baseBidAmount: data.baseBidAmount }));
      }
    });

    newSocket.on('sequential-mode-changed', (data) => {
      if (data && data.enabled !== undefined) {
        setSequentialMode(data.enabled);
      }
    });

    newSocket.on('category-slot-changed', () => {
      loadCategoryQueue();
    });

    newSocket.on('category-queue-updated', () => {
      loadCategoryQueue();
    });

    newSocket.on('trading-window-update', (data) => {
      if (data) {
        setTradingWindowOpen(data.isOpen);
        setTradingTrades(data.trades || []);
      }
    });

    newSocket.on('all-players-deleted', () => {
      loadPlayers();
      setCurrentPlayer(null);
      setHighestBid(null);
      setAllBids([]);
      alert('All players and bids have been cleared by an admin');
    });

    newSocket.on('player-request-added', () => {
      loadPendingRequestsCount();
      setRequestsRefreshKey(k => k + 1);
    });

    newSocket.on('player-request-updated', () => {
      loadPendingRequestsCount();
      setRequestsRefreshKey(k => k + 1);
    });

    return () => {
      newSocket.close();
    };
  }, []);

  const loadPendingRequestsCount = async () => {
    try {
      const data = await adminService.getPlayerRequests();
      const pending = (data?.requests || []).filter(r => r.status === 'PENDING').length;
      setPendingRequestsCount(pending);
    } catch {
      // Migration might not have been applied yet; keep count safely at 0
    }
  };

  const loadData = async () => {
    await Promise.all([
      loadAuctionState(),
      loadCurrentBid(),
      loadAllBids(),
      loadPlayers(),
      loadCategoryQueue(),
      loadPendingRequestsCount()
    ]);
  };

  const loadCategoryQueue = async () => {
    try {
      const data = await adminService.getCategoryQueue();
      setCategoryQueue(data.queue || []);
      setCategorySlotIndex(data.slotIndex ?? 0);
      setCategorySlotServed(data.slotServed ?? 0);
      setAvailableCategories(data.categories || []);
      setCategoryCounts(data.categoryCounts || {});
      setCategoryModeActive((data.queue || []).length > 0);
    } catch (e) {
      console.error('Error loading category queue:', e);
    }
  };

  const loadAuctionState = async () => {
    try {
      // Run auction-state and current-bid fetches in parallel when possible
      const [data, playerData] = await Promise.all([
        adminService.getAuctionState(),
        adminService.getCurrentBid()
      ]);

      if (JSON.stringify(data) !== JSON.stringify(auctionState)) {
        setAuctionState(prev => {
          // If canonical max players changed on server, update its input field
          if (data.maxPlayersPerTeam !== prev.maxPlayersPerTeam) {
            setNewMaxPlayersPerTeam(data.maxPlayersPerTeam || 10);
          }
          // If canonical base bid amount changed on server, update its input field
          if (data.baseBidAmount !== prev.baseBidAmount) {
            setNewBaseBidAmount(data.baseBidAmount || 1000);
          }
          // Sync independent state for consistency
          if (data.enforceMaxBid !== undefined) {
            setEnforceMaxBid(data.enforceMaxBid);
          }
          if (data.sequentialMode !== undefined) {
            setSequentialMode(data.sequentialMode);
          }
          return data;
        });
      }

      setBidIncrements(prev => {
        if (JSON.stringify(data.bidIncrements) !== JSON.stringify(prev)) {
          setNewIncrements(data.bidIncrements);
          return data.bidIncrements;
        }
        return prev;
      });

      // Use the already-fetched player data (no second round-trip)
      if (data.currentPlayerId) {
        if (JSON.stringify(playerData.player) !== JSON.stringify(currentPlayer)) {
          setCurrentPlayer(playerData.player);
        }
        if (playerData.highestBid !== undefined) {
          setHighestBid(playerData.highestBid);
        }
      } else if (currentPlayer !== null) {
        setCurrentPlayer(null);
      }
    } catch (error) {
      console.error('Error loading auction state:', error);
    }
  };

  const loadCurrentBid = async () => {
    try {
      const data = await adminService.getCurrentBid();
      setHighestBid(data.highestBid);
      // Guard: Only update currentPlayer if null (initial load / reconnect)
      // or if data.player matches the active player. Never revert to an older/stale player.
      setCurrentPlayer(prev => {
        if (!prev) return data.player || null;
        if (data.player && data.player.id === prev.id) return data.player;
        return prev;
      });
    } catch (error) {
      console.error('Error loading current bid:', error);
    }
  };

  const loadAllBids = async () => {
    try {
      const data = await adminService.getAllBids();
      setAllBids(data.bids || []);
    } catch (error) {
      console.error('Error loading bids:', error);
    }
  };

  const loadPlayers = async () => {
    try {
      const data = await adminService.getAllPlayers();
      setPlayers(data.players || []);
    } catch (error) {
      console.error('Error loading players:', error);
    }
  };

  const handleStatusChange = async (status) => {
    try {
      await adminService.updateAuctionStatus(status);
      setAuctionState(prev => ({ ...prev, status }));
    } catch (error) {
      alert('Error updating status: ' + (error.response?.data?.error || error.message));
    }
  };

  const handleLoadPlayer = async (targetPlayerId = null) => {
    // If targetPlayerId is an event object (e.g. from onClick={handleLoadPlayer}) or non-primitive, ignore it
    const idToUse = (typeof targetPlayerId === 'number' || typeof targetPlayerId === 'string')
      ? targetPlayerId
      : selectedPlayerId;

    if (!idToUse) {
      alert('Please select a player to load');
      return;
    }

    const parsedId = parseInt(idToUse);
    if (isNaN(parsedId) || parsedId <= 0) {
      alert('Please select a valid player');
      return;
    }

    try {
      const res = await adminService.loadPlayer(parsedId);
      if (res && res.player) {
        setCurrentPlayer(res.player);
        setHighestBid(null);
        setAllBids([]);
        setSelectedPlayerId(res.player.id.toString());
        setLoadPlayerSearch('');
        setConsolePlayerSearch('');
        if (showTeamSquads) loadTeamSquads();
      }
    } catch (error) {
      alert('Error loading player: ' + (error.response?.data?.error || error.message));
    }
  };

  const availablePlayersToLoad = useMemo(() => {
    return players.filter(p => p.status === 'AVAILABLE' || p.status === 'UNSOLD' || !p.status);
  }, [players]);

  const getFilteredPlayersForLoad = useCallback((searchTerm) => {
    if (!searchTerm || !searchTerm.trim()) return availablePlayersToLoad;
    const term = searchTerm.toLowerCase().trim();
    const cleanNum = term.replace(/^#/, '');
    return availablePlayersToLoad.filter(p => {
      const name = (p.name || '').toLowerCase();
      const role = (p.role || '').toLowerCase();
      const serial = p.serial_number != null ? String(p.serial_number) : '';
      return name.includes(term) ||
        role.includes(term) ||
        (cleanNum && serial === cleanNum) ||
        (serial && serial.includes(term));
    });
  }, [availablePlayersToLoad]);

  const handleUndoBid = async () => {
    if (!confirm('Undo last bid?')) return;
    try {
      await adminService.undoBid();
      loadCurrentBid();
      loadAllBids();
    } catch (error) {
      alert('Error undoing bid: ' + (error.response?.data?.error || error.message));
    }
  };

  const handleLockBidding = async (locked) => {
    try {
      await adminService.lockBidding(locked);
      setAuctionState(prev => prev ? ({ ...prev, biddingLocked: locked }) : prev);
    } catch (error) {
      alert('Error locking bidding: ' + (error.response?.data?.error || error.message));
    }
  };

  const handleUpdateIncrements = async () => {
    try {
      await adminService.updateBidIncrements(
        newIncrements.increment1,
        newIncrements.increment2
      );
      alert('Bid increments updated!');
    } catch (error) {
      alert('Error updating increments: ' + error.response?.data?.error);
    }
  };

  const handleUpdateMaxPlayers = async () => {
    try {
      await adminService.updateMaxPlayersPerTeam(parseInt(newMaxPlayersPerTeam));
      alert('Team size updated!');
    } catch (error) {
      alert('Error updating team size: ' + error.response?.data?.error);
    }
  };

  const handleUpdateEnforceMaxBid = async (val, newBaseBid) => {
    try {
      const amountToSave = newBaseBid !== undefined ? newBaseBid : auctionState.baseBidAmount;
      const data = await adminService.updateEnforceMaxBid(val, amountToSave);
      setAuctionState({ ...auctionState, enforceMaxBid: data.enforceMaxBid, baseBidAmount: data.baseBidAmount });
      alert(`Bidding logic updated!`);
    } catch (error) {
      alert('Error updating bidding logic: ' + error.response?.data?.error);
    }
  };

  const handleUpdateBaseBidAmount = async (amount) => {
    try {
      const data = await adminService.updateEnforceMaxBid(auctionState.enforceMaxBid, amount);
      setAuctionState({ ...auctionState, enforceMaxBid: data.enforceMaxBid, baseBidAmount: data.baseBidAmount });
      alert('Reserve per player amount updated!');
    } catch (error) {
      alert('Error updating reserve amount: ' + error.response?.data?.error);
    }
  };

  const handleToggleSequentialMode = async (val) => {
    try {
      await adminService.updateSequentialMode(val);
      // Socket event 'sequential-mode-changed' updates state for all connected tabs
    } catch (error) {
      alert('Error updating sequential mode: ' + (error.response?.data?.error || error.message));
    }
  };

  // ── Display Settings toggle — emits via socket → server persists → all clients updated ──
  const handleUiToggle = (key, value) => {
    socket?.emit('ui-toggles-changed', { [key]: value }, (res) => {
      if (res && !res.ok) alert('Could not change display setting. Please refresh the page and try again.');
    });
    // State update is handled by the 'ui-toggles-updated' socket listener (server echoes back to all)
  };

  const handleDeleteAllPlayers = async () => {
    if (!confirm('CRITICAL: Are you sure you want to delete ALL data (players, bids, teams, images, users) permanently? This action cannot be undone.')) {
      return;
    }
    const doubleCheck = prompt('Type "DELETE" to confirm permanent deletion:');

    if (doubleCheck !== 'DELETE') return;

    try {
      await adminService.deleteAllPlayers();
      alert('All data deleted successfully');
      loadData();
      loadTeams();
    } catch (error) {
      alert('Error deleting data: ' + error.response?.data?.error);
    }
  };

  const loadTeams = async () => {
    try {
      const teamsData = await adminService.getAllTeams();
      if (JSON.stringify(teamsData) !== JSON.stringify(teams)) {
        setTeams(teamsData);
      }
    } catch (error) {
      console.error('Error loading teams:', error);
    }
  };

  const handleMarkPlayer = async (status) => {
    if (!currentPlayer || isMarkingPlayer) {
      if (!currentPlayer) alert('No player selected');
      return;
    }

    if (status === 'SOLD' && highestBid && !highestBid.team_id && !highestBid.team_name) {
      alert('Please assign a team to the current bid before marking as SOLD');
      return;
    }

    const playerToMark = currentPlayer;
    const winningBid = highestBid;
    setIsMarkingPlayer(true);

    try {
      const soldPrice = status === 'SOLD' ? (winningBid ? winningBid.amount : null) : null;
      const soldToTeam = status === 'SOLD' ? (winningBid ? winningBid.team_id : null) : null;
      const markRes = await adminService.markPlayer(playerToMark.id, status, soldPrice, soldToTeam);

      // Optimistic update from HTTP response — fast UI feedback before socket event arrives.
      // The socket 'player-loaded' event will also arrive shortly and confirm/correct this.
      if (markRes && markRes.nextPlayer) {
        setCurrentPlayer(markRes.nextPlayer);
        setHighestBid(null);
        setAllBids([]);
        setSelectedPlayerId(markRes.nextPlayer.id.toString());
      } else if (markRes && markRes.nextPlayerLoaded === false && !markRes.nextPlayer) {
        // No more players — auction ended
        setCurrentPlayer(null);
        setHighestBid(null);
        setAllBids([]);
        setSelectedPlayerId('');
      } else {
        // nextPlayer is null but nextPlayerLoaded=true — backend is loading next player
        // asynchronously. Clear bids but keep current player visible until player-loaded fires.
        setHighestBid(null);
        setAllBids([]);
      }

      if (status === 'SOLD') {
        const teamName = winningBid ? (winningBid.team_name || 'leading team') : 'team';
        setSaleToast(`✓ ${playerToMark.name} SOLD to ${teamName}`);
        // No loadTeams() needed — 'team-budget-updated' socket event updates budget inline
      } else {
        setSaleToast(`ℹ ${playerToMark.name} marked as ${status}`);
      }
      setTimeout(() => setSaleToast(null), 3500);

      // 'player-loaded' socket event triggers loadPlayers() + loadCurrentBid() automatically
    } catch (error) {
      alert('Error marking player: ' + (error.response?.data?.error || error.message));
    } finally {
      setIsMarkingPlayer(false);
    }
  };

  const handleResetUnsoldTag = async (playerId) => {
    if (!confirm('Reset unsold tag for this player? This will remove the "PREVIOUSLY UNSOLD" indicator.')) {
      return;
    }

    try {
      await adminService.resetUnsoldTag(playerId);
      alert('Unsold tag reset successfully');
      loadPlayers();
      // If this is the current player, reload current bid to refresh the UI
      if (currentPlayer && currentPlayer.id === playerId) {
        loadCurrentBid();
      }
    } catch (error) {
      alert('Error resetting unsold tag: ' + (error.response?.data?.error || error.message));
    }
  };

  const handleUpdateTeamBudget = async (teamId) => {
    if (!newBudget || parseFloat(newBudget) < 0) {
      alert('Invalid budget amount');
      return;
    }

    try {
      await adminService.updateTeamBudget(teamId, parseFloat(newBudget));
      alert('Budget updated successfully');
      setEditingTeamBudget(null);
      setNewBudget('');
      loadTeams();
    } catch (error) {
      alert('Error updating budget: ' + (error.response?.data?.error || error.message));
    }
  };

  const handleLockTeamBidding = async (teamId, locked) => {
    try {
      await adminService.lockTeamBidding(teamId, locked);
      loadTeams();
    } catch (error) {
      alert('Error updating team lock status: ' + (error.response?.data?.error || error.message));
    }
  };

  const handleAddTeam = () => {
    setEditingTeam(null);
    setTeamForm({ name: '', owner_name: '', budget: '', logo: null });
    setTeamLogoPreview(null);
    setShowTeamModal(true);
  };

  const handleEditTeam = (team) => {
    setEditingTeam(team);
    setTeamForm({
      name: team.name || '',
      owner_name: team.owner_name || '',
      budget: team.budget?.toString() || '',
      logo: null
    });
    setTeamLogoPreview(team.logo ? getImageUrl(team.logo) : null);
    setShowTeamModal(true);
  };

  const handleDeleteTeam = async (teamId) => {
    if (!confirm('Are you sure you want to delete this team? This action cannot be undone.')) {
      return;
    }

    try {
      await adminService.deleteTeam(teamId);
      alert('Team deleted successfully');
      loadTeams();
    } catch (error) {
      alert('Error deleting team: ' + (error.response?.data?.error || error.message));
    }
  };

  const handleTeamLogoChange = (e) => {
    const file = e.target.files[0];
    if (file) {
      if (file.size > 5 * 1024 * 1024) {
        alert('Logo file size must be less than 5MB');
        return;
      }
      if (!file.type.startsWith('image/')) {
        alert('Please select an image file');
        return;
      }
      setTeamForm({ ...teamForm, logo: file });
      const reader = new FileReader();
      reader.onloadend = () => {
        setTeamLogoPreview(reader.result);
      };
      reader.readAsDataURL(file);
    }
  };

  const handleSaveTeam = async () => {
    if (!teamForm.name || !teamForm.name.trim()) {
      alert('Team name is required');
      return;
    }

    try {
      console.log('Saving team:', teamForm);
      if (editingTeam) {
        await adminService.updateTeam(editingTeam.id, teamForm);
        alert('Team updated successfully');
      } else {
        await adminService.addTeam(teamForm);
        alert('Team added successfully');
      }
      setShowTeamModal(false);
      setEditingTeam(null);
      setTeamForm({ name: '', owner_name: '', budget: '', logo: null });
      setTeamLogoPreview(null);
      loadTeams();
    } catch (error) {
      console.error('Error saving team:', error);
      const errorMessage = error.message || 'Unknown error';
      alert('Error saving team: ' + errorMessage);
    }
  };

  const loadTeamSquads = async () => {
    try {
      const data = await adminService.getTeamSquads();
      setTeamSquads(data);
    } catch (error) {
      console.error('Error loading team squads:', error);
      alert('Error loading team squads: ' + (error.message || 'Unknown error'));
    }
  };

  const handleRemovePlayerFromTeam = async (playerId, playerName) => {
    if (!confirm(`Are you sure you want to remove ${playerName} from the team and return them to auction?`)) {
      return;
    }

    try {
      await adminService.removePlayerFromTeam(playerId);
      alert(`${playerName} has been removed from the team and returned to auction`);
      loadTeamSquads();
      loadPlayers();
      loadTeams();
    } catch (error) {
      alert('Error removing player: ' + (error.response?.data?.error || error.message));
    }
  };

  const handleResetBidding = async () => {
    if (!confirm('Reset bidding for current player?')) return;
    try {
      await adminService.resetBidding();
      setHighestBid(null);
      setAllBids([]);
      loadCurrentBid();
    } catch (error) {
      alert('Error resetting bidding: ' + (error.response?.data?.error || error.message));
    }
  };

  const handleLogout = async () => {
    try {
      await logout();
      // Force full page reload to clear all state
      window.location.href = '/login';
    } catch (error) {
      console.error('Logout error:', error);
      // Still redirect even if logout fails
      window.location.href = '/login';
    }
  };

  const loadHistory = async () => {
    try {
      const data = await adminService.getAuctionHistory();
      setHistory(data.history || []);
      setShowHistory(true);
    } catch (error) {
      console.error('Error loading history:', error);
    }
  };

  const handleAddPlayer = () => {
    setEditingPlayer(null);
    setPlayerForm({
      name: '',
      image: '',
      thumb_url: '',
      role: 'Batsman',
      category: '',
      country: '',
      age: '',
      base_price: '',
      serial_number: ''
    });
    setShowPlayerModal(true);
  };

  const handleEditPlayer = (player) => {
    setEditingPlayer(player);
    setPlayerForm({
      name: player.name || '',
      image: player.image || '',
      thumb_url: player.thumb_url || '',
      role: player.role || 'Batsman',
      category: player.category || '',
      country: player.country || '',
      age: player.age || '',
      base_price: player.base_price || '',
      serial_number: player.serial_number || ''
    });
    setImageFile(null);
    setImagePreview(player.thumb_url || player.image || null);
    setShowPlayerModal(true);
  };

  const handleDeletePlayer = async (playerId) => {
    if (!confirm('Are you sure you want to delete this player? This will also delete all associated bids.')) {
      return;
    }
    try {
      await adminService.deletePlayer(playerId);
      alert('Player deleted successfully');
      loadPlayers();
    } catch (error) {
      alert('Error deleting player: ' + (error.response?.data?.error || error.message));
    }
  };

  const handleImageChange = (e) => {
    const file = e.target.files[0];
    if (file) {
      // Validate file type
      if (!file.type.startsWith('image/')) {
        alert('Please select an image file');
        e.target.value = ''; // Clear the input
        return;
      }

      // Validate file size (5MB)
      if (file.size > 5 * 1024 * 1024) {
        alert('Image size must be less than 5MB');
        e.target.value = ''; // Clear the input
        return;
      }

      setImageFile(file);
      // Create preview
      const reader = new FileReader();
      reader.onloadend = () => {
        setImagePreview(reader.result);
      };
      reader.onerror = () => {
        alert('Error reading image file');
        setImageFile(null);
        setImagePreview(null);
      };
      reader.readAsDataURL(file);
    } else {
      // Clear preview if no file selected
      setImageFile(null);
      if (!playerForm.image) {
        setImagePreview(null);
      }
    }
  };

  const handleSavePlayer = async () => {
    if (!playerForm.name || !playerForm.role || !playerForm.base_price) {
      alert('Please fill in all required fields (Name, Role, Base Price)');
      return;
    }

    try {
      let imageUrl = playerForm.image;
      let thumbUrl = playerForm.thumb_url;

      // Upload image if file is selected
      if (imageFile) {
        setUploadingImage(true);
        try {
          console.log('Uploading image:', imageFile.name);
          const uploadResult = await adminService.uploadImage(imageFile);
          imageUrl = uploadResult.imageUrl;
          thumbUrl = uploadResult.thumbUrl;
          console.log('Image uploaded successfully:', { imageUrl, thumbUrl });
          setUploadingImage(false);
        } catch (error) {
          console.error('Image upload error:', error);
          setUploadingImage(false);
          alert('Error uploading image: ' + (error.message || 'Upload failed. Please try again.'));
          return;
        }
      } else if (!playerForm.image && !playerForm.thumb_url) {
        // No image file and no URL provided
        imageUrl = null;
        thumbUrl = null;
      }

      if (editingPlayer) {
        const result = await adminService.updatePlayer(editingPlayer.id, {
          name: playerForm.name,
          image: imageUrl || null,
          thumb_url: thumbUrl || null,
          role: playerForm.role,
          category: playerForm.category ? playerForm.category.trim() : null,
          country: playerForm.country || null,
          age: playerForm.age ? parseInt(playerForm.age) : null,
          base_price: parseFloat(playerForm.base_price),
          serial_number: playerForm.serial_number ? parseInt(playerForm.serial_number) : null
        });
        console.log('Player updated:', result);
        setShowPlayerModal(false);
        setImageFile(null);
        setImagePreview(null);
        // loadPlayers will be called by Socket.IO event
        setTimeout(() => loadPlayers(), 500);
      } else {
        const result = await adminService.addPlayer({
          name: playerForm.name,
          image: imageUrl || null,
          thumb_url: thumbUrl || null,
          role: playerForm.role,
          category: playerForm.category ? playerForm.category.trim() : null,
          country: playerForm.country || null,
          age: playerForm.age ? parseInt(playerForm.age) : null,
          base_price: parseFloat(playerForm.base_price),
          serial_number: playerForm.serial_number ? parseInt(playerForm.serial_number) : null
        });
        console.log('Player added:', result);
        setShowPlayerModal(false);
        setImageFile(null);
        setImagePreview(null);
        // loadPlayers will be called by Socket.IO event
        setTimeout(() => loadPlayers(), 500);
      }
    } catch (error) {
      console.error('Error saving player:', error);
      alert('Error saving player: ' + (error.response?.data?.error || error.message));
    }
  };

  const handleAdminPlaceBid = async (teamId, type, incrementValue) => {
    if (!currentPlayer) return;

    let bidAmount = 0;
    if (type === 'BASE') {
      bidAmount = currentPlayer.base_price;
    } else {
      const startAmount = highestBid ? highestBid.amount : currentPlayer.base_price;
      bidAmount = startAmount + parseInt(incrementValue ?? customBidIncrement);
    }

    const team = teams.find(t => t.id === teamId);
    const teamName = team ? team.name : '';
    const prevAmount = highestBid ? highestBid.amount : currentPlayer.base_price;
    const increment = bidAmount - prevAmount;

    const placeOverHttp = async () => {
      try {
        await adminService.adminPlaceBid(teamId, bidAmount);
      } catch (error) {
        alert('Error placing bid: ' + (error.response?.data?.error || error.message));
      }
    };

    // Fast path: emit via socket (0ms, zero DB latency, instant broadcast to all dashboards)
    if (socket && socket.connected) {
      socket.emit('place-admin-bid', {
        teamId,
        teamName,
        amount: bidAmount,
        playerId: currentPlayer.id,
        previousBid: prevAmount,
        increment
      }, (res) => {
        if (!res || res.ok) return;
        if (res.code === 'UNAUTHORIZED') {
          placeOverHttp(); // socket connected without its token — use the logged-in request instead
        } else {
          setSaleToast(`⚠ Bid not placed: ${res.error}`);
          setTimeout(() => setSaleToast(null), 3500);
        }
      });
    } else {
      // Fallback if socket is temporarily reconnecting
      await placeOverHttp();
    }
  };

  const currentBid = highestBid ? highestBid.amount : (currentPlayer ? currentPlayer.base_price : 0);

  const getTeamBidEligibility = (team) => {
    const playersBought = playersBoughtByTeam[team.id] || 0;
    const maxAllowed = auctionState?.maxPlayersPerTeam || 10;
    const remainingPlayers = maxAllowed - playersBought;
    const isLogicOn = auctionState?.enforceMaxBid === 1 || auctionState?.enforceMaxBid === true || enforceMaxBid;
    const baseAmount = auctionState?.baseBidAmount !== undefined ? auctionState.baseBidAmount : (newBaseBidAmount || 1000);
    const reservedPlayersCount = Math.max(0, remainingPlayers - 1);
    const minimumAmountToKeep = isLogicOn ? (reservedPlayersCount * baseAmount) : 0;
    const maxBidAllowed = isLogicOn
      ? (remainingPlayers <= 0 ? 0 : Math.max(0, (team.budget || 0) - minimumAmountToKeep))
      : (team.budget || 0);

    const baseBidPrice = currentPlayer?.base_price || 0;
    const inc1 = parseInt(customBidIncrement) || 0;
    const inc2 = parseInt(customBidIncrement2) || 0;
    const nextBid1 = currentBid + inc1;
    const nextBid2 = currentBid + inc2;

    const isSquadFull = isLogicOn && remainingPlayers <= 0;
    const canAffordBase = !isSquadFull && maxBidAllowed >= baseBidPrice;
    const canAfford1 = !isSquadFull && maxBidAllowed >= nextBid1;
    const canAfford2 = !isSquadFull && maxBidAllowed >= nextBid2;

    return {
      playersBought,
      maxAllowed,
      maxBidAllowed,
      baseBidPrice,
      isSquadFull,
      canAffordBase,
      canAfford1,
      canAfford2,
    };
  };

  // Ref keeps latest keyboard bidding context without re-attaching listeners on every bid
  const shortcutBiddingContextRef = useRef(null);
  shortcutBiddingContextRef.current = {
    active:
      showAdminBidding &&
      keyboardShortcutsEnabled &&
      !showSidebar &&
      !showTeamManagement &&
      !showTeamModal &&
      !showTeamSquads &&
      !showPurseMonitoring &&
      !showBiddingLogicModal &&
      !showCredentialsModal &&
      !showTradingModal &&
      !showBroadcastControl &&
      !showPdfModal &&
      !showPlayerListPdfModal &&
      !showHistory &&
      !showPlayerModal &&
      !showCategoryModal &&
      !showBulkModal &&
      !showOwnerSellModal &&
      !showPlayerRequests &&
      !previewImage,
    currentPlayer,
    highestBid,
    auctionState,
    isMarkingPlayer,
    customBidIncrement,
    customBidIncrement2,
    sortedTeamsWithShortcuts,
    getTeamBidEligibility,
    handleAdminPlaceBid,
    handleMarkPlayer,
    handleUndoBid,
  };

  useEffect(() => {
    if (!showAdminBidding || !keyboardShortcutsEnabled) return;

    const resolvePressedKey = (e) => {
      const code = e.code || '';
      if (/^Digit[1-9]$/.test(code)) return code.slice(5);
      if (/^Numpad[1-9]$/.test(code)) return code.slice(6);
      if (/^Key[A-Z]$/.test(code)) return code.slice(3);
      const raw = (e.key || '').toUpperCase();
      return /^[1-9A-Z]$/.test(raw) ? raw : null;
    };

    const handleKeyDown = (e) => {
      const ctx = shortcutBiddingContextRef.current;
      if (!ctx || !ctx.active) return;
      if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;

      const el = document.activeElement;
      if (
        el &&
        (el.tagName === 'INPUT' ||
          el.tagName === 'TEXTAREA' ||
          el.tagName === 'SELECT' ||
          el.isContentEditable)
      ) {
        return;
      }

      if (e.key === 'Enter' || e.code === 'Enter' || e.code === 'NumpadEnter') {
        e.preventDefault();
        if (!ctx.currentPlayer || ctx.isMarkingPlayer) return;
        if (!ctx.highestBid) {
          if (!confirm('No bid has been placed yet. Are you sure you want to mark as SOLD?')) return;
        }
        ctx.handleMarkPlayer('SOLD');
        return;
      }

      if (e.key === 'Backspace' || e.code === 'Backspace') {
        e.preventDefault();
        if (!ctx.currentPlayer || !ctx.highestBid) return;
        ctx.handleUndoBid();
        return;
      }

      const key = resolvePressedKey(e);
      if (!key) return;

      if (key === 'U') {
        e.preventDefault();
        if (!ctx.currentPlayer || ctx.isMarkingPlayer) return;
        ctx.handleMarkPlayer('UNSOLD');
        return;
      }

      const match = ctx.sortedTeamsWithShortcuts.find(item => item.shortcutKey === key);
      if (!match) return;

      e.preventDefault();

      const { team } = match;
      const { currentPlayer: player, highestBid: topBid, auctionState: state } = ctx;
      if (!player || state.status !== 'LIVE' || state.biddingLocked) return;

      const elig = ctx.getTeamBidEligibility(team);
      if (elig.isSquadFull) return;

      if (!topBid) {
        if (elig.canAffordBase) {
          ctx.handleAdminPlaceBid(team.id, 'BASE');
        }
        return;
      }

      if (topBid.team_id === team.id) return;

      if (e.shiftKey) {
        if (elig.canAfford2) {
          ctx.handleAdminPlaceBid(team.id, 'INCREMENT', ctx.customBidIncrement2);
        }
      } else if (elig.canAfford1) {
        ctx.handleAdminPlaceBid(team.id, 'INCREMENT', ctx.customBidIncrement);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showAdminBidding, keyboardShortcutsEnabled]);

  // Admin Bidding Mode 2.0 handlers
  const handleAdminBidV2 = async (increment) => {
    if (!currentPlayer) {
      alert('No player loaded');
      return;
    }
    try {
      const res = await adminService.adminBidV2(increment);
      if (res && res.bid) {
        setHighestBid(res.bid);
        setAllBids(prev => [res.bid, ...prev]);
      }
    } catch (error) {
      alert('Error placing admin bid: ' + (error.response?.data?.error || error.message));
    }
  };

  const handleSellAsOwner = async (teamId) => {
    if (!currentPlayer) return;
    const team = teams.find(t => String(t.id) === String(teamId));
    if (!confirm(`Sell "${currentPlayer.name}" to "${team?.name}" as OWNER (₹0 — no budget deducted)?`)) return;
    try {
      setIsMarkingPlayer(true);
      await adminService.sellAsOwner(currentPlayer.id, teamId);
      setShowOwnerSellModal(false);
    } catch (err) {
      alert('Error: ' + (err.response?.data?.error || err.message));
    } finally {
      setIsMarkingPlayer(false);
    }
  };

  const handleAdminAssignTeam = async () => {
    if (!adminBidTeamId) {
      alert('Please select a team first');
      return;
    }
    try {
      const result = await adminService.adminAssignTeam(parseInt(adminBidTeamId));
      if (result && result.bid) {
        setHighestBid(result.bid);
        setAllBids(prev => [result.bid, ...prev]);
      }
      alert(`Team "${result.teamName}" assigned to current bid successfully!`);
    } catch (error) {
      alert('Error assigning team: ' + (error.response?.data?.error || error.message));
    }
  };

  // Trading Window handlers
  const handleOpenTradingWindow = async () => {
    try {
      await adminService.openTradingWindow();
    } catch (error) {
      alert('Error opening trading window: ' + (error.response?.data?.error || error.message));
    }
  };

  const handleCloseTradingWindow = async () => {
    if (!confirm('Close the trading window? All viewers will stop seeing the trading banner.')) return;
    try {
      await adminService.closeTradingWindow();
      setTradeSelectedTeam('');
      setTradeSelectedPlayer('');
      setTradeTargetTeam('');
      setTradeAmount('');
    } catch (error) {
      alert('Error closing trading window: ' + (error.response?.data?.error || error.message));
    }
  };

  const handleExecuteTrade = async () => {
    if (!tradeSelectedPlayer || !tradeSelectedTeam || !tradeTargetTeam || !tradeAmount) {
      alert('Please fill all trade fields');
      return;
    }
    if (!confirm(`Execute trade?\n\nPlayer will be moved from current team to target team for ₹${parseInt(tradeAmount).toLocaleString('en-IN')}`)) return;
    setExecutingTrade(true);
    try {
      await adminService.executeTrade(
        parseInt(tradeSelectedPlayer),
        parseInt(tradeSelectedTeam),
        parseInt(tradeTargetTeam),
        parseFloat(tradeAmount)
      );
      alert('Trade executed successfully!');
      setTradeSelectedPlayer('');
      setTradeTargetTeam('');
      setTradeAmount('');
      loadTeams();
      loadPlayers();
    } catch (error) {
      alert('Error executing trade: ' + (error.response?.data?.error || error.message));
    } finally {
      setExecutingTrade(false);
    }
  };

  // Derived trading data
  const soldPlayersForTeam = tradeSelectedTeam
    ? players.filter(p => p.status === 'SOLD' && p.sold_to_team === parseInt(tradeSelectedTeam))
    : [];
  const availableTargetTeams = tradeSelectedTeam
    ? teams.filter(t => t.id !== parseInt(tradeSelectedTeam))
    : [];

  return (
    <div className="min-h-screen bg-gradient-to-br from-gray-900 via-gray-800 to-black p-2.5 sm:p-4">
      <TradingWindowBanner socket={socket} />
      {/* Connection Error Banner */}
      {connectionError && (
        <div className="fixed top-0 left-0 right-0 z-[100] bg-red-600 text-white text-center py-2 text-sm font-bold">
          Connection lost. Please refresh the page.
        </div>
      )}
      <div className="max-w-7xl mx-auto">
        {/* Header */}
        <div className="bg-gray-800 rounded-lg p-3 sm:p-4 mb-4 flex flex-wrap justify-between items-center gap-3 border border-gray-700">
          <div className="flex items-center gap-3 sm:gap-4 min-w-0">
            {/* Hamburger Menu Button */}
            <button
              onClick={() => setShowSidebar(!showSidebar)}
              className="flex flex-col gap-1.5 p-2 hover:bg-gray-700 rounded-lg transition-colors shrink-0"
              aria-label="Menu"
            >
              <div className="w-6 h-0.5 bg-white"></div>
              <div className="w-6 h-0.5 bg-white"></div>
              <div className="w-6 h-0.5 bg-white"></div>
            </button>
            <div className="min-w-0">
              <h1 className="text-lg sm:text-2xl font-bold text-white truncate">Admin Dashboard</h1>
              <p className="text-gray-400 text-xs sm:text-sm truncate">Welcome, {user.username}</p>
            </div>
          </div>
          <div className="flex gap-2 shrink-0 ml-auto">

            <button
              onClick={() => setShowHistory(true)}
              className="px-3 py-1.5 sm:px-4 sm:py-2 bg-purple-600 hover:bg-purple-700 text-white rounded-lg transition-colors text-xs sm:text-sm font-medium"
            >
              History
            </button>
            <button
              onClick={handleLogout}
              className="px-3 py-1.5 sm:px-4 sm:py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg transition-colors text-xs sm:text-sm font-medium"
            >
              Logout
            </button>
          </div>
        </div>

        {/* Sidebar Menu */}
        {showSidebar && (
          <div className="fixed inset-0 z-[55] bg-black/50" onClick={() => setShowSidebar(false)}>
            <div
              className="fixed left-0 top-0 h-full w-[85vw] max-w-80 bg-gray-800 border-r border-gray-700 shadow-xl flex flex-col justify-between"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="p-4 border-b border-gray-700 flex justify-between items-center shrink-0">
                <h2 className="text-xl font-bold text-white">Menu</h2>
                <button
                  onClick={() => setShowSidebar(false)}
                  className="text-white hover:text-gray-400 text-2xl font-bold"
                >
                  ×
                </button>
              </div>
              <div className="p-4 space-y-2 flex-1 overflow-y-auto">
                <button
                  onClick={() => {
                    setShowTeamManagement(true);
                    setShowSidebar(false);
                  }}
                  className="w-full px-4 py-3 bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors text-left"
                >
                  <div className="font-semibold">Team Management</div>
                  <div className="text-sm text-blue-200">Add, edit, or remove teams</div>
                </button>
                <button
                  onClick={() => {
                    setShowTeamSquads(true);
                    setShowSidebar(false);
                    loadTeamSquads();
                  }}
                  className="w-full px-4 py-3 bg-purple-600 hover:bg-purple-700 text-white rounded-lg transition-colors text-left"
                >
                  <div className="font-semibold">Team Squads</div>
                  <div className="text-sm text-purple-200">View players sold to each team</div>
                </button>
                <button
                  onClick={() => {
                    setShowPurseMonitoring(true);
                    setShowSidebar(false);
                  }}
                  className="w-full px-4 py-3 bg-green-600 hover:bg-green-700 text-white rounded-lg transition-colors text-left"
                >
                  <div className="font-semibold">Team Purses</div>
                  <div className="text-sm text-green-200">Monitor all team remaining amounts</div>
                </button>
                <div className="pt-4 border-t border-gray-700 mt-4">
                  <button
                    onClick={() => {
                      setShowCredentialsModal(true);
                      setShowSidebar(false);
                    }}
                    className="w-full px-4 py-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg transition-colors text-left"
                  >
                    <div className="font-semibold">🔑 Team Credentials</div>
                    <div className="text-sm text-indigo-200">View & Edit logins</div>
                  </button>
                </div>
                <button
                  onClick={() => {
                    setShowBiddingLogicModal(true);
                    setShowSidebar(false);
                  }}
                  className="w-full px-4 py-3 bg-yellow-600 hover:bg-yellow-700 text-white rounded-lg transition-colors text-left"
                >
                  <div className="font-semibold">Bidding Logic</div>
                  <div className="text-sm text-yellow-100">Manage max bid constraints</div>
                </button>

                {/* Sequential Auction sidebar toggle */}
                <button
                  onClick={() => {
                    handleToggleSequentialMode(!sequentialMode);
                    setShowSidebar(false);
                  }}
                  className={`w-full px-4 py-3 rounded-lg transition-colors text-left border ${sequentialMode
                      ? 'bg-teal-600 hover:bg-teal-700 border-teal-400 text-white'
                      : 'bg-gray-700 hover:bg-gray-600 border-gray-500 text-gray-200'
                    }`}
                >
                  <div className="font-semibold flex items-center gap-2">
                    <span>🔢</span>
                    Sequential Auction
                    <span className={`ml-auto text-xs px-2 py-0.5 rounded-full font-bold ${sequentialMode ? 'bg-teal-300 text-teal-900' : 'bg-gray-600 text-gray-300'
                      }`}>
                      {sequentialMode ? 'ON' : 'OFF'}
                    </span>
                  </div>
                  <div className={`text-sm mt-0.5 ${sequentialMode ? 'text-teal-100' : 'text-gray-400'}`}>
                    {sequentialMode ? 'Players follow serial number order' : 'Players picked randomly'}
                  </div>
                </button>

                {!showAdminBidding && (
                  <div className="pt-4 border-t border-gray-700 mt-4">
                    <button
                      onClick={() => {
                        setShowAdminBidding(true);
                        setShowSidebar(false);
                      }}
                      className="w-full px-4 py-3 bg-gradient-to-r from-orange-600 to-red-600 hover:from-orange-700 hover:to-red-700 text-white rounded-lg transition-colors text-left shadow-lg border border-orange-500"
                    >
                      <div className="font-bold flex items-center gap-2">
                        <span>⚡</span> Admin Bidding Mode
                      </div>
                      <div className="text-sm text-orange-100">Bid on behalf of teams (Hybrid)</div>
                    </button>
                  </div>
                )}

                <button
                  onClick={() => {
                    setShowPlayerRequests(true);
                    setShowSidebar(false);
                  }}
                  className="w-full px-4 py-3 bg-emerald-700/80 hover:bg-emerald-600/80 text-white rounded-lg transition-colors text-left shadow-lg border border-emerald-500/60"
                >
                  <div className="font-bold flex items-center justify-between gap-2">
                    <span>Player Requests</span>
                    {pendingRequestsCount > 0 && (
                      <span className="px-2 py-0.5 text-xs font-black rounded-full bg-amber-400 text-gray-950">
                        {pendingRequestsCount}
                      </span>
                    )}
                  </div>
                  <div className="text-sm text-emerald-100">Registration form submissions</div>
                </button>

                <button
                  onClick={() => {
                    setShowTradingModal(true);
                    setShowSidebar(false);
                    // Load initial trading window status
                    adminService.getTradingWindowStatus().then(data => {
                      if (data) {
                        setTradingWindowOpen(data.isOpen);
                        setTradingTrades(data.trades || []);
                      }
                    }).catch(console.error);
                  }}
                  className="w-full px-4 py-3 bg-gradient-to-r from-amber-600 to-orange-600 hover:from-amber-700 hover:to-orange-700 text-white rounded-lg transition-colors text-left shadow-lg border border-amber-500"
                >
                  <div className="font-bold flex items-center gap-2">
                    <span>🔄</span> Trading Window
                  </div>
                  <div className="text-sm text-amber-100">Trade sold players between teams</div>
                </button>

                {/* ── Broadcast Control ── */}
                <div className="pt-4 border-t border-gray-700 mt-2">
                  <button
                    onClick={() => {
                      setShowBroadcastControl(true);
                      setShowSidebar(false);
                      adminService.getBroadcastConfig().then(cfg => {
                        if (cfg && cfg.theme) setBroadcastTheme(cfg.theme);
                        if (cfg && cfg.hostDisplayMode) setBroadcastDisplayMode(cfg.hostDisplayMode);
                        if (cfg && cfg.topPlayersCount) setBroadcastTopCount(cfg.topPlayersCount);
                        if (cfg && cfg.uiToggles) {
                          if (cfg.uiToggles.showAge !== undefined) setShowAge(cfg.uiToggles.showAge);
                          if (cfg.uiToggles.showCategory !== undefined) setShowCategory(cfg.uiToggles.showCategory);
                          if (cfg.uiToggles.showSerialNo !== undefined) setShowSerialNo(cfg.uiToggles.showSerialNo);
                        }
                      }).catch(() => {});
                    }}
                    className="w-full px-4 py-3 bg-gradient-to-r from-violet-700 to-purple-700 hover:from-violet-600 hover:to-purple-600 text-white rounded-lg transition-colors text-left shadow-lg border border-violet-500"
                  >
                    <div className="font-bold flex items-center gap-2">
                      <span>🎨</span> Broadcast Control
                    </div>
                    <div className="text-sm text-violet-200">Theme, display mode &amp; screen toggles</div>
                  </button>
                </div>
              </div>

              {/* Discrete Footer with Small Delete All Data */}
              {!showAdminBidding && (
                <div className="p-3 border-t border-gray-700/80 bg-gray-900/70 shrink-0">
                  <button
                    onClick={() => {
                      setShowSidebar(false);
                      handleDeleteAllPlayers();
                    }}
                    className="w-full py-2 px-3 bg-red-950/40 hover:bg-red-900/60 text-red-400 hover:text-red-300 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 border border-red-900/50 hover:border-red-700"
                  >
                    <span className="text-xs">⚠️</span>
                    <span>Delete All Data</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Main Player Card */}
          <div className="lg:col-span-2 space-y-4">
            {/* Auction Status */}
            <div className="bg-gradient-to-br from-gray-800 to-gray-900 rounded-lg p-3 sm:p-4 border border-gray-700 shadow-lg">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 sm:gap-4">
                  <div className={`px-3 sm:px-4 py-1.5 sm:py-2 rounded-lg text-sm sm:text-base font-semibold shadow-md ${auctionState.status === 'LIVE' ? 'bg-gradient-to-r from-green-600 to-green-700 text-white animate-pulse' :
                    auctionState.status === 'PAUSED' ? 'bg-gradient-to-r from-yellow-600 to-yellow-700 text-white' :
                      'bg-gradient-to-r from-gray-600 to-gray-700 text-white'
                    }`}>
                    {auctionState.status === 'LIVE' && '🟢 '}{auctionState.status}
                  </div>
                  {auctionState.biddingLocked && (
                    <div className="px-3 sm:px-4 py-1.5 sm:py-2 bg-gradient-to-r from-red-600 to-red-700 text-white rounded-lg text-xs sm:text-base font-semibold shadow-md">
                      🔒 BIDDING LOCKED
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                    <span className="px-2.5 py-1 bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 rounded-lg text-xs sm:text-sm font-bold">
                      Sold: {playerStats.sold}
                    </span>
                    <span className="px-2.5 py-1 bg-amber-500/15 border border-amber-500/35 text-amber-300 rounded-lg text-xs sm:text-sm font-bold">
                      Unsold: {playerStats.unsold}
                    </span>
                    <span className="px-2.5 py-1 bg-sky-500/15 border border-sky-500/35 text-sky-300 rounded-lg text-xs sm:text-sm font-bold">
                      Remaining: {playerStats.remaining}
                    </span>
                  </div>
                </div>
                <div className="grid grid-cols-3 sm:flex gap-2 w-full sm:w-auto">
                  <button
                    onClick={() => handleStatusChange('LIVE')}
                    className="px-2 sm:px-4 py-2 bg-gradient-to-r from-green-600 to-green-700 hover:from-green-700 hover:to-green-800 text-white rounded-lg transition-all shadow-md hover:shadow-lg sm:transform sm:hover:scale-105 text-xs sm:text-base font-semibold"
                  >
                    ▶ START
                  </button>
                  <button
                    onClick={() => handleStatusChange('PAUSED')}
                    className="px-2 sm:px-4 py-2 bg-gradient-to-r from-yellow-600 to-yellow-700 hover:from-yellow-700 hover:to-yellow-800 text-white rounded-lg transition-all shadow-md hover:shadow-lg sm:transform sm:hover:scale-105 text-xs sm:text-base font-semibold"
                  >
                    ⏸ PAUSE
                  </button>
                  <button
                    onClick={() => handleStatusChange('STOPPED')}
                    className="px-2 sm:px-4 py-2 bg-gradient-to-r from-red-600 to-red-700 hover:from-red-700 hover:to-red-800 text-white rounded-lg transition-all shadow-md hover:shadow-lg sm:transform sm:hover:scale-105 text-xs sm:text-base font-semibold"
                  >
                    ⏹ STOP
                  </button>
                </div>
              </div>
            </div>

            {/* Player Card */}
            {currentPlayer ? (
              <div className={`bg-gradient-to-br from-gray-800 to-gray-900 rounded-xl p-4 sm:p-6 border-2 shadow-xl hover:shadow-2xl transition-shadow ${currentPlayer.was_unsold ? 'border-orange-500 shadow-orange-500/50' : 'border-gray-700'
                }`}>
                {!!currentPlayer.was_unsold && (
                  <div className="mb-4 px-3 sm:px-4 py-2 bg-gradient-to-r from-orange-500 to-orange-600 text-white rounded-lg text-xs sm:text-base font-bold text-center shadow-md">
                    ⚠️ PREVIOUSLY UNSOLD - BACK IN AUCTION
                  </div>
                )}
                <div className="flex flex-col sm:flex-row gap-4 sm:gap-6 items-center sm:items-start">
                  <div className="relative shrink-0">
                    <div className="w-40 h-48 sm:w-48 sm:h-64 rounded-lg overflow-hidden shadow-lg ring-2 ring-gray-700">
                      <img
                        src={getImageUrl(currentPlayer.thumb_url || currentPlayer.image)}
                        alt={currentPlayer.name}
                        className="w-full h-full object-contain bg-gray-900 hover:scale-105 transition-transform duration-300 cursor-pointer"
                        onClick={() => setPreviewImage(getImageUrl(currentPlayer.image || currentPlayer.thumb_url))}
                        onError={(e) => {
                          e.target.src = '/deafult_player.png';
                        }}
                      />
                    </div>
                    {showSerialNo && currentPlayer.serial_number && (
                      <div className="absolute -top-2.5 -right-2.5 sm:-top-3 sm:-right-3 bg-gradient-to-br from-yellow-400 to-yellow-500 text-blue-900 font-bold text-lg sm:text-3xl px-3.5 py-1 sm:px-6 sm:py-2 rounded-full shadow-xl ring-4 ring-blue-900/50">
                        {currentPlayer.serial_number}
                      </div>
                    )}
                  </div>
                  <div className="flex-1 w-full min-w-0 text-center sm:text-left">
                    <h2 className="text-2xl sm:text-4xl font-bold text-white mb-3 sm:mb-4 bg-gradient-to-r from-blue-400 to-green-400 bg-clip-text text-transparent break-words">{currentPlayer.name}</h2>
                    <div className="space-y-1.5 sm:space-y-3 mb-2 sm:mb-4">
                      {showCategory && currentPlayer.category && (
                        <p className="text-gray-200 text-sm sm:text-lg"><span className="font-semibold text-purple-400">Category:</span> <span className="px-2 py-0.5 bg-purple-600/25 text-purple-300 rounded text-xs sm:text-sm font-bold border border-purple-500/30">{currentPlayer.category}</span></p>
                      )}
                      <p className="text-gray-200 text-sm sm:text-lg"><span className="font-semibold text-blue-400">🏏 Role:</span> {currentPlayer.role}</p>
                      {showAge && (
                        <p className="text-gray-200 text-sm sm:text-lg"><span className="font-semibold text-blue-400">👤 Age:</span> {currentPlayer.age || 'N/A'}</p>
                      )}
                      <p className="text-gray-200 text-sm sm:text-lg"><span className="font-semibold text-blue-400">🌍 Country:</span> {currentPlayer.country || 'N/A'}</p>
                      <p className="text-gray-200 text-sm sm:text-lg"><span className="font-semibold text-blue-400">💰 Base Price:</span> ₹{currentPlayer.base_price?.toLocaleString('en-IN')}</p>
                      <p className="text-gray-200 text-sm sm:text-lg"><span className="font-semibold text-blue-400">📊 Status:</span> <span className="px-2 py-0.5 sm:py-1 bg-blue-600/30 rounded text-xs sm:text-base">{currentPlayer.status}</span></p>
                    </div>
                  </div>
                </div>

                {/* Current Bid Display */}
                <div className="mt-4 sm:mt-6 p-4 sm:p-6 bg-gradient-to-br from-green-900/30 to-blue-900/30 rounded-xl border-2 border-green-500/30 shadow-lg">
                  <div className="text-center">
                    <p className="text-gray-400 text-xs sm:text-sm mb-1 sm:mb-2 uppercase tracking-wider">Current Bid</p>
                    <p className="text-3xl sm:text-5xl font-bold text-green-400 mb-2 sm:mb-3 animate-pulse">₹{currentBid.toLocaleString('en-IN')}</p>
                    {highestBid && (
                      <p className="text-base sm:text-xl text-white">
                        Leading: <span className="font-semibold text-green-400">{highestBid.team_name}</span>
                      </p>
                    )}
                  </div>
                </div>

                {/* Action Bar */}
                <div className="flex flex-wrap gap-3 mb-4 sm:mb-6 mt-4 sm:mt-6">
                  <button
                    onClick={() => {
                      const url = `${window.location.origin}/overlay`;
                      navigator.clipboard.writeText(url);
                      alert('Overlay link copied to clipboard: ' + url);
                    }}
                    className="w-full sm:w-auto justify-center px-4 sm:px-6 py-2.5 sm:py-3 bg-indigo-600 hover:bg-indigo-700 text-white text-sm sm:text-base font-bold rounded-lg shadow-lg flex items-center gap-2 transition-all"
                  >
                    📺 Copy Overlay Link
                  </button>
                </div>

                {/* Player Actions */}
                <div className="mt-4 sm:mt-6 flex flex-wrap gap-2 sm:gap-3">
                  <button
                    onClick={() => {
                      // Guard: if highest bid has no team assigned, block SOLD
                      if (highestBid && !highestBid.team_name) {
                        alert('Please assign a team from Admin Bidding Mode 2.0 before marking as SOLD');
                        return;
                      }
                      handleMarkPlayer('SOLD');
                    }}
                    disabled={isMarkingPlayer}
                    className="flex-1 sm:flex-initial px-3.5 sm:px-5 py-2.5 sm:py-3 bg-gradient-to-r from-green-600 to-green-700 hover:from-green-700 hover:to-green-800 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-lg transition-all text-sm sm:text-base font-semibold shadow-md hover:shadow-lg sm:transform sm:hover:scale-105 whitespace-nowrap"
                  >
                    {isMarkingPlayer ? '⏳ Processing...' : '✓ Mark as SOLD'}
                  </button>
                  <button
                    onClick={() => handleMarkPlayer('UNSOLD')}
                    disabled={isMarkingPlayer}
                    className="flex-1 sm:flex-initial px-3.5 sm:px-5 py-2.5 sm:py-3 bg-gradient-to-r from-gray-600 to-gray-700 hover:from-gray-700 hover:to-gray-800 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-lg transition-all text-sm sm:text-base font-semibold shadow-md hover:shadow-lg sm:transform sm:hover:scale-105 whitespace-nowrap"
                  >
                    {isMarkingPlayer ? '⏳ Processing...' : '✗ Mark as UNSOLD'}
                  </button>
                  {!!currentPlayer.was_unsold && (
                    <button
                      onClick={() => handleResetUnsoldTag(currentPlayer.id)}
                      className="flex-1 sm:flex-initial px-3.5 sm:px-5 py-2.5 sm:py-3 bg-gradient-to-r from-purple-600 to-purple-700 hover:from-purple-700 hover:to-purple-800 text-white rounded-lg transition-all text-sm sm:text-base font-semibold shadow-md hover:shadow-lg sm:transform sm:hover:scale-105 whitespace-nowrap"
                      title="Reset unsold tag"
                    >
                      ↺ Reset Unsold Tag
                    </button>
                  )}
                  <button
                    onClick={handleResetBidding}
                    className="flex-1 sm:flex-initial px-3.5 sm:px-5 py-2.5 sm:py-3 bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 text-white rounded-lg transition-all text-sm sm:text-base font-semibold shadow-md hover:shadow-lg sm:transform sm:hover:scale-105 whitespace-nowrap"
                  >
                    🔄 Reset Bidding
                  </button>
                  <button
                    onClick={handleUndoBid}
                    className="flex-1 sm:flex-initial px-3.5 sm:px-5 py-2.5 sm:py-3 bg-gradient-to-r from-orange-600 to-orange-700 hover:from-orange-700 hover:to-orange-800 text-white rounded-lg transition-all text-sm sm:text-base font-semibold shadow-md hover:shadow-lg sm:transform sm:hover:scale-105 whitespace-nowrap"
                  >
                    ← Undo Last Bid
                  </button>
                </div>
              </div>
            ) : (
              <div className="bg-gradient-to-br from-gray-800 to-gray-900 rounded-xl p-8 border-2 border-dashed border-gray-600 text-center shadow-lg">
                <div className="text-gray-400 text-lg">🎭 No player loaded</div>
                <p className="text-gray-500 text-sm mt-2">Select a player from below to start the auction</p>
              </div>
            )}

            {/* Admin Bidding Mode 2.0 */}
            {currentPlayer && (
              <div className="bg-gradient-to-br from-gray-800 to-gray-900 rounded-lg p-3 sm:p-4 border border-orange-500/50 shadow-lg shadow-orange-500/10">
                <h3 className="text-white font-semibold mb-3 flex flex-wrap items-center gap-2 text-sm sm:text-base">
                  <span className="text-xl">⚡</span>
                  Admin Bidding Mode 2.0
                  <span className="text-xs text-orange-400 ml-auto font-normal">Anonymous bidding</span>
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={() => handleAdminBidV2('BASE')}
                    disabled={!currentPlayer || auctionState.status !== 'LIVE' || auctionState.biddingLocked || highestBid?.amount >= (currentPlayer?.base_price || 0)}
                    className="px-3 sm:px-4 py-2 bg-gradient-to-r from-red-600 to-red-700 hover:from-red-700 hover:to-red-800 disabled:from-gray-600 disabled:to-gray-700 text-white rounded-lg transition-all font-bold shadow-md hover:shadow-lg sm:transform sm:hover:scale-105 disabled:hover:scale-100 disabled:cursor-not-allowed text-xs sm:text-sm"
                  >
                    Base Price
                  </button>
                  <button
                    onClick={() => handleAdminBidV2(bidIncrements.increment1)}
                    className="px-3 sm:px-4 py-2 bg-gradient-to-r from-emerald-600 to-emerald-700 hover:from-emerald-700 hover:to-emerald-800 text-white rounded-lg transition-all font-bold shadow-md hover:shadow-lg sm:transform sm:hover:scale-105 text-xs sm:text-sm"
                  >
                    +₹{bidIncrements.increment1.toLocaleString('en-IN')}
                  </button>
                  <button
                    onClick={() => handleAdminBidV2(bidIncrements.increment2)}
                    className="px-3 sm:px-4 py-2 bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 text-white rounded-lg transition-all font-bold shadow-md hover:shadow-lg sm:transform sm:hover:scale-105 text-xs sm:text-sm"
                  >
                    +₹{bidIncrements.increment2.toLocaleString('en-IN')}
                  </button>
                  <div className="w-full sm:w-auto sm:flex-1 sm:min-w-[240px] flex flex-col sm:flex-row gap-2 sm:ml-auto mt-1 sm:mt-0">
                    <select
                      value={adminBidTeamId}
                      onChange={(e) => setAdminBidTeamId(e.target.value)}
                      className="w-full sm:flex-1 px-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white text-sm focus:ring-2 focus:ring-orange-500 focus:border-transparent transition-all"
                    >
                      <option value="">Select Team</option>
                      {teams.map(team => (
                        <option key={team.id} value={team.id}>
                          {team.name} (₹{team.budget?.toLocaleString('en-IN') || '0'})
                        </option>
                      ))}
                    </select>
                    <div className="grid grid-cols-2 sm:flex gap-2">
                      <button
                        onClick={handleAdminAssignTeam}
                        disabled={!adminBidTeamId}
                        className={`px-3 sm:px-4 py-2 rounded-lg transition-all font-semibold text-xs sm:text-sm shadow-md whitespace-nowrap ${adminBidTeamId
                            ? 'bg-gradient-to-r from-orange-600 to-red-600 hover:from-orange-700 hover:to-red-700 text-white hover:shadow-lg sm:transform sm:hover:scale-105'
                            : 'bg-gray-700 text-gray-500 cursor-not-allowed'
                          }`}
                      >
                        Assign Team
                      </button>
                      <button
                        onClick={() => setShowOwnerSellModal(true)}
                        disabled={isMarkingPlayer}
                        className="px-3 sm:px-4 py-2 rounded-lg bg-gradient-to-r from-purple-700 to-purple-900 hover:from-purple-800 hover:to-purple-950 text-white font-semibold text-xs sm:text-sm shadow-md hover:shadow-lg transition-all whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        Sell as Owner
                      </button>
                    </div>
                  </div>
                </div>

                {/* Sell as Owner Modal */}
                {showOwnerSellModal && (
                  <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
                    <div className="bg-gray-900 border border-purple-600 rounded-xl p-6 w-full max-w-sm shadow-2xl">
                      <h3 className="text-white font-bold text-lg mb-1">Sell as Owner</h3>
                      <p className="text-gray-400 text-sm mb-4">
                        Select a team to receive <span className="text-white font-semibold">{currentPlayer?.name}</span> as an owner pick — no budget deducted.
                      </p>
                      <div className="flex flex-col gap-2 max-h-64 overflow-y-auto pr-1">
                        {teams.map(team => (
                          <button
                            key={team.id}
                            onClick={() => handleSellAsOwner(team.id)}
                            disabled={isMarkingPlayer}
                            className="flex items-center gap-3 px-4 py-3 bg-gray-800 hover:bg-purple-900/50 border border-gray-700 hover:border-purple-500 rounded-lg text-left transition-all disabled:opacity-50"
                          >
                            {team.logo && (
                              <img src={team.logo} alt="" className="w-8 h-8 rounded-full object-cover flex-shrink-0" />
                            )}
                            <div className="flex-1 min-w-0">
                              <div className="text-white font-semibold text-sm truncate">{team.name}</div>
                              <div className="text-gray-400 text-xs">₹{team.budget?.toLocaleString('en-IN') || '0'} remaining</div>
                            </div>
                          </button>
                        ))}
                      </div>
                      <button
                        onClick={() => setShowOwnerSellModal(false)}
                        className="mt-4 w-full px-4 py-2 bg-gray-700 hover:bg-gray-600 text-gray-300 rounded-lg text-sm font-semibold transition-colors"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Load Player with Search */}
            <div className="bg-gradient-to-br from-gray-800 to-gray-900 rounded-lg p-4 border border-gray-700 shadow-lg">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-white font-semibold flex items-center gap-2">
                  <span className="text-xl">🎯</span>
                  Load Player
                </h3>
                <span className="text-xs text-gray-400 bg-gray-700/60 px-2 py-0.5 rounded-full border border-gray-600">
                  {availablePlayersToLoad.length} available
                </span>
              </div>

              {/* Real-time Search Input */}
              <div className="relative mb-2.5">
                <span className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-gray-400 text-sm">
                  🔍
                </span>
                <input
                  type="text"
                  value={loadPlayerSearch}
                  onChange={(e) => {
                    const val = e.target.value;
                    setLoadPlayerSearch(val);
                    const matches = getFilteredPlayersForLoad(val);
                    if (matches.length === 1) {
                      setSelectedPlayerId(matches[0].id.toString());
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      const matches = getFilteredPlayersForLoad(loadPlayerSearch);
                      if (matches.length === 1) {
                        handleLoadPlayer(matches[0].id);
                      } else if (selectedPlayerId) {
                        handleLoadPlayer(selectedPlayerId);
                      }
                    }
                  }}
                  placeholder="Search player by name, #serial no, or role..."
                  className="w-full pl-9 pr-8 py-2 bg-gray-700/80 border border-gray-600 rounded-lg text-white placeholder-gray-400 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all"
                />
                {loadPlayerSearch && (
                  <button
                    onClick={() => setLoadPlayerSearch('')}
                    className="absolute inset-y-0 right-0 pr-2.5 flex items-center text-gray-400 hover:text-white text-xs"
                    title="Clear search"
                  >
                    ✕
                  </button>
                )}
              </div>

              {/* Dropdown + Load Button */}
              <div className="flex gap-2">
                <select
                  value={selectedPlayerId}
                  onChange={(e) => setSelectedPlayerId(e.target.value)}
                  className="flex-1 px-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all"
                >
                  <option value="">
                    {loadPlayerSearch
                      ? `Select from ${getFilteredPlayersForLoad(loadPlayerSearch).length} matches...`
                      : 'Select a player from list...'}
                  </option>
                  {getFilteredPlayersForLoad(loadPlayerSearch).map(player => (
                    <option key={player.id} value={player.id}>
                      {player.status === 'UNSOLD' ? '🔄 ' : ''}{player.was_unsold ? '⚠️ ' : ''}{player.serial_number ? `#${player.serial_number} ` : ''}{player.name} - {player.role} (₹{player.base_price?.toLocaleString('en-IN')})
                    </option>
                  ))}
                </select>
                <button
                  onClick={() => handleLoadPlayer(selectedPlayerId)}
                  disabled={!selectedPlayerId}
                  className="px-5 py-2 bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 disabled:opacity-40 disabled:cursor-not-allowed text-white rounded-lg transition-all font-semibold shadow-md hover:shadow-lg transform hover:scale-105 active:scale-95 text-sm flex items-center gap-1.5 flex-shrink-0"
                >
                  <span>▶</span> Load
                </button>
              </div>

              {/* Instant Match Quick Chips when searching */}
              {loadPlayerSearch.trim() && (
                <div className="mt-2.5 pt-2 border-t border-gray-700/60">
                  <div className="text-[11px] text-gray-400 mb-1.5 flex justify-between items-center">
                    <span>
                      {getFilteredPlayersForLoad(loadPlayerSearch).length === 0
                        ? 'No matching players found'
                        : `Matching Players (${getFilteredPlayersForLoad(loadPlayerSearch).length}):`}
                    </span>
                    <span className="text-[10px] text-gray-500">Click any player to load instantly</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto custom-scrollbar">
                    {getFilteredPlayersForLoad(loadPlayerSearch).slice(0, 8).map(player => (
                      <button
                        key={player.id}
                        onClick={() => {
                          setSelectedPlayerId(player.id.toString());
                          handleLoadPlayer(player.id);
                        }}
                        className={`text-xs px-2.5 py-1 rounded-md border flex items-center gap-1.5 transition-all text-left ${String(selectedPlayerId) === String(player.id)
                            ? 'bg-blue-600 border-blue-400 text-white font-semibold'
                            : 'bg-gray-700/70 border-gray-600 text-gray-200 hover:bg-gray-600 hover:text-white'
                          }`}
                      >
                        {player.status === 'UNSOLD' && <span className="text-orange-400">🔄</span>}
                        {player.serial_number && <span className="text-blue-400 font-mono text-[11px]">#{player.serial_number}</span>}
                        <span className="font-medium truncate max-w-[120px]">{player.name}</span>
                        <span className="text-[10px] text-gray-400">({player.role?.slice(0, 3)})</span>
                        <span className="text-[11px] text-green-400 font-bold ml-0.5">▶</span>
                      </button>
                    ))}
                    {getFilteredPlayersForLoad(loadPlayerSearch).length > 8 && (
                      <span className="text-[11px] text-gray-400 self-center px-1">
                        +{getFilteredPlayersForLoad(loadPlayerSearch).length - 8} more in dropdown
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Sidebar */}
          <div className="space-y-4">
            {/* Bidding Control - Most frequently used */}
            <div className="bg-gradient-to-br from-gray-800 to-gray-900 rounded-lg p-4 border border-gray-700 shadow-lg hover:shadow-xl transition-shadow">
              <h3 className="text-white font-semibold mb-3 flex items-center gap-2">
                <span className="text-xl">🔒</span>
                Bidding Control
              </h3>
              <button
                onClick={() => handleLockBidding(!auctionState.biddingLocked)}
                className={`w-full px-4 py-3 rounded-lg transition-all font-semibold shadow-md hover:shadow-lg transform hover:scale-105 ${auctionState.biddingLocked
                  ? 'bg-gradient-to-r from-green-600 to-green-700 hover:from-green-700 hover:to-green-800 text-white'
                  : 'bg-gradient-to-r from-red-600 to-red-700 hover:from-red-700 hover:to-red-800 text-white'
                  }`}
              >
                {auctionState.biddingLocked ? '🔓 Unlock Bidding' : '🔒 Lock Bidding'}
              </button>
              <p className="mt-2 text-xs text-gray-400 text-center">
                {auctionState.biddingLocked ? 'All teams are blocked from bidding' : 'All teams can place bids'}
              </p>
            </div>

            {/* All Bids - Frequently referenced */}
            <div className="bg-gradient-to-br from-gray-800 to-gray-900 rounded-lg p-4 border border-gray-700 shadow-lg hover:shadow-xl transition-shadow">
              <h3 className="text-white font-semibold mb-3 flex items-center gap-2">
                <span className="text-xl">💰</span>
                All Bids
              </h3>
              <div className="space-y-2 max-h-64 overflow-y-auto custom-scrollbar">
                {allBids.length > 0 ? (
                  allBids.map((bid, index) => (
                    <div key={bid.id} className="p-3 bg-gray-700/60 rounded-lg hover:bg-gray-700 transition-colors border border-gray-600">
                      <div className="flex items-center justify-between">
                        <div className="flex-1 min-w-0">
                          <div className="text-white font-semibold text-sm truncate">{bid.team_name}</div>
                          <div className="text-xs text-gray-400">{new Date(bid.timestamp).toLocaleTimeString()}</div>
                        </div>
                        <div className="text-green-400 font-bold text-lg ml-2">₹{bid.amount.toLocaleString('en-IN')}</div>
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="text-gray-400 text-sm text-center py-8">
                    No bids yet
                  </div>
                )}
              </div>
            </div>

            {/* ── Category-Wise Auction Rounds ── */}
            <div className="bg-gradient-to-br from-gray-800 to-gray-900 rounded-lg p-4 border border-purple-500/30 shadow-lg shadow-purple-950/20">
              <div className="flex justify-between items-center mb-3">
                <h3 className="text-white font-semibold flex items-center gap-2">
                  <span className="text-xl">🏷️</span>
                  Category Rounds
                  {categoryModeActive && (
                    <span className="text-[10px] font-black bg-purple-600 text-white px-2 py-0.5 rounded-full uppercase tracking-wider animate-pulse">
                      ACTIVE
                    </span>
                  )}
                </h3>
                <div className="flex gap-1.5">
                  <button
                    onClick={() => { loadCategoryQueue(); setShowCategoryModal(true); }}
                    className="px-2.5 py-1 bg-purple-600 hover:bg-purple-500 text-white rounded-lg text-xs font-semibold transition-all shadow-sm"
                  >
                    {categoryModeActive ? 'Edit Queue' : 'Set Up Queue'}
                  </button>
                  {categoryModeActive && (
                    <button
                      onClick={async () => {
                        if (!confirm('Clear the category queue? The auction will return to normal random mode.')) return;
                        await adminService.clearCategoryQueue();
                        loadCategoryQueue();
                      }}
                      className="px-2 py-1 bg-gray-700 hover:bg-gray-600 text-gray-300 hover:text-white rounded-lg text-xs transition-colors"
                      title="Clear queue and return to normal mode"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              {!categoryModeActive ? (
                <div className="text-xs text-gray-400 bg-gray-900/60 p-3 rounded-lg border border-gray-800">
                  <p>No category queue active. Players load in normal mode.</p>
                  <p className="mt-1 text-purple-300/80">Click <strong>Set Up Queue</strong> to auction Diamond, Gold, Silver players in order.</p>
                </div>
              ) : (
                <div className="space-y-2">
                  {/* Status overview */}
                  <div className="flex items-center justify-between text-xs bg-purple-950/30 border border-purple-500/20 px-3 py-2 rounded-lg">
                    <div>
                      <span className="text-gray-400">Current Round: </span>
                      <strong className="text-purple-300 text-sm">
                        {categoryQueue[categorySlotIndex]?.category || 'Completed'}
                      </strong>
                    </div>
                    {categoryQueue[categorySlotIndex] && (
                      <span className="text-gray-400 font-mono text-[11px]">
                        {categoryQueue[categorySlotIndex].count > 0
                          ? `Served ${categorySlotServed} of ${categoryQueue[categorySlotIndex].count}`
                          : `All (${categoryCounts[categoryQueue[categorySlotIndex].category] ?? 0} left)`}
                      </span>
                    )}
                  </div>

                  {/* Slot progress bar */}
                  <div className="space-y-1.5 max-h-36 overflow-y-auto custom-scrollbar pr-1">
                    {categoryQueue.map((slot, idx) => {
                      const isActive = idx === categorySlotIndex;
                      const isDone = idx < categorySlotIndex;
                      return (
                        <div
                          key={idx}
                          className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs transition-all ${
                            isActive
                              ? 'border-purple-500/70 bg-purple-900/40 text-white font-medium shadow-sm shadow-purple-900/30'
                              : isDone
                              ? 'border-gray-800 bg-gray-900/40 text-gray-500 line-through'
                              : 'border-gray-800 bg-gray-900/60 text-gray-300'
                          }`}
                        >
                          <span className="w-4 text-center font-bold text-gray-500">{idx + 1}</span>
                          <span className={`font-semibold flex-1 truncate ${isActive ? 'text-purple-200' : ''}`}>
                            {slot.category}
                          </span>
                          <span className="text-[11px] text-gray-400 font-mono">
                            {slot.count > 0 ? `${slot.count} players` : 'All'}
                          </span>
                          {isActive && (
                            <span className="text-[10px] font-bold text-purple-400 bg-purple-950 px-1.5 py-0.5 rounded border border-purple-500/40 shrink-0">
                              LIVE
                            </span>
                          )}
                          {isDone && <span className="text-[10px] text-gray-600 shrink-0">✓</span>}
                        </div>
                      );
                    })}
                  </div>

                  {/* Advance button */}
                  {categorySlotIndex < categoryQueue.length && (
                    <button
                      onClick={async () => {
                        const currentCat = categoryQueue[categorySlotIndex]?.category;
                        const nextCat = categoryQueue[categorySlotIndex + 1]?.category;
                        const msg = nextCat
                          ? `Advance category from "${currentCat}" to "${nextCat}"?`
                          : `Advance and finish category queue?`;
                        if (!confirm(msg)) return;
                        await adminService.advanceCategory();
                        loadCategoryQueue();
                      }}
                      className="w-full mt-1 px-3 py-2 bg-gradient-to-r from-purple-700 to-indigo-700 hover:from-purple-600 hover:to-indigo-600 text-white rounded-lg text-xs font-bold transition-all shadow-md flex items-center justify-center gap-1.5"
                    >
                      <span>→</span>
                      <span>Advance to Next Category</span>
                      {categoryQueue[categorySlotIndex + 1] && (
                        <span className="font-normal opacity-80">
                          ({categoryQueue[categorySlotIndex + 1].category})
                        </span>
                      )}
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Sequential Auction Mode compact toggle — always visible */}
            <div className="bg-gradient-to-br from-gray-800 to-gray-900 rounded-lg p-4 border border-gray-700 shadow-lg hover:shadow-xl transition-shadow">
              <h3 className="text-white font-semibold mb-3 flex items-center gap-2">
                <span className="text-xl">🔢</span>
                Sequential Auction
              </h3>
              <button
                id="sequential-mode-toggle"
                onClick={() => handleToggleSequentialMode(!sequentialMode)}
                className={`w-full px-4 py-3 rounded-lg transition-all font-semibold shadow-md hover:shadow-lg transform hover:scale-105 ${sequentialMode
                    ? 'bg-gradient-to-r from-teal-600 to-cyan-600 hover:from-teal-700 hover:to-cyan-700 text-white'
                    : 'bg-gradient-to-r from-gray-600 to-gray-700 hover:from-gray-700 hover:to-gray-800 text-white'
                  }`}
              >
                {sequentialMode ? '🔢 Sequential: ON' : '🔀 Sequential: OFF'}
              </button>
              <p className="mt-2 text-xs text-gray-400 text-center">
                {sequentialMode
                  ? 'Players load in serial number order'
                  : 'Players are picked randomly'}
              </p>
            </div>

            {/* Team Size Configuration - Less frequently changed */}
            <div className="bg-gradient-to-br from-gray-800 to-gray-900 rounded-lg p-4 border border-gray-700 shadow-lg hover:shadow-xl transition-shadow">
              <h3 className="text-white font-semibold mb-3 flex items-center gap-2">
                <span className="text-xl">👥</span>
                Team Size Limit
              </h3>
              <div className="space-y-3">
                <input
                  type="number"
                  value={newMaxPlayersPerTeam}
                  onChange={(e) => setNewMaxPlayersPerTeam(e.target.value)}
                  className="w-full px-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all"
                  placeholder="Max players per team"
                  min="1"
                  max="50"
                />
                <button
                  onClick={handleUpdateMaxPlayers}
                  className="w-full px-4 py-2 bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 text-white rounded-lg transition-all font-semibold shadow-md hover:shadow-lg transform hover:scale-105"
                >
                  Update Team Size
                </button>
                <div className="text-sm text-gray-400 text-center bg-gray-700/30 py-2 rounded">
                  Current: <span className="text-blue-400 font-semibold">{maxPlayersPerTeam} Players</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Player Management */}
        <div className="bg-gray-800 rounded-lg p-3 sm:p-4 border border-gray-700 mt-4">
          {/* Player Management Header */}
          <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3 mb-4 sm:mb-6">
            <h2 className="text-lg sm:text-xl font-bold text-white flex items-center gap-2">
              <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 sm:h-6 sm:w-6 text-orange-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0z" />
              </svg>
              Manage Players ({players.length})
            </h2>
            <div className="flex gap-2 w-full sm:w-auto">
              <button
                onClick={() => setShowBulkModal(true)}
                className="flex-1 sm:flex-initial justify-center px-3 sm:px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg transition-colors shadow-lg shadow-green-900/50 flex items-center gap-1.5 sm:gap-2 text-xs sm:text-sm font-medium"
              >
                <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                </svg>
                Bulk Add
              </button>
              <button
                onClick={handleAddPlayer}
                className="flex-1 sm:flex-initial justify-center px-3 sm:px-4 py-2 bg-gradient-to-r from-orange-500 to-pink-500 hover:from-orange-600 hover:to-pink-600 text-white rounded-lg transition-all shadow-lg shadow-orange-900/50 flex items-center gap-1.5 sm:gap-2 text-xs sm:text-sm font-medium"
              >
                <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                </svg>
                Add Player
              </button>
            </div>
          </div>

          {/* Search and Filters */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 mb-3">
            <input
              type="text"
              placeholder="Search players..."
              value={playerSearch}
              onChange={(e) => setPlayerSearch(e.target.value)}
              className="w-full px-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white text-sm focus:ring-2 focus:ring-blue-500"
            />
            <div className="flex gap-2">
              <select
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value)}
                className="flex-1 px-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white text-sm"
              >
                <option value="All">All Roles</option>
                <option value="Batsman">Batsman</option>
                <option value="Bowler">Bowler</option>
                <option value="All-Rounder">All-Rounder</option>
                <option value="WK">WK</option>
              </select>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="flex-1 px-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white text-sm"
              >
                <option value="All">All Status</option>
                <option value="Available">Available</option>
                <option value="Sold">Sold</option>
                <option value="Unsold">Unsold</option>
              </select>
            </div>
          </div>

          <button
            onClick={handleAddPlayer}
            className="w-full px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors mb-3 font-semibold text-sm"
          >
            + Add New Player
          </button>

          <div className="space-y-2 max-h-[400px] overflow-y-auto overflow-x-hidden custom-scrollbar pr-1">
            {players.filter(player => {
              const matchesSearch = player.name.toLowerCase().includes(playerSearch.toLowerCase());
              const matchesRole = roleFilter === 'All' || player.role === roleFilter;
              const matchesStatus = statusFilter === 'All' ||
                (statusFilter === 'Sold' && player.status === 'SOLD') ||
                (statusFilter === 'Unsold' && player.status === 'UNSOLD') ||
                (statusFilter === 'Available' && (player.status === 'AVAILABLE' || !player.status));
              return matchesSearch && matchesRole && matchesStatus;
            }).length > 0 ? (
              players
                .filter(player => {
                  const matchesSearch = player.name.toLowerCase().includes(playerSearch.toLowerCase());
                  const matchesRole = roleFilter === 'All' || player.role === roleFilter;
                  const matchesStatus = statusFilter === 'All' ||
                    (statusFilter === 'Sold' && player.status === 'SOLD') ||
                    (statusFilter === 'Unsold' && player.status === 'UNSOLD') ||
                    (statusFilter === 'Available' && (player.status === 'AVAILABLE' || !player.status));
                  return matchesSearch && matchesRole && matchesStatus;
                })
                .map((player) => (
                  <div key={player.id} className="p-3 bg-gray-700/50 hover:bg-gray-700 rounded-lg text-sm flex flex-col sm:flex-row sm:justify-between sm:items-center gap-2.5 sm:gap-3 min-w-0 border border-gray-600/50 transition-colors">
                    <div className="flex-1 min-w-0">
                      <div className="text-white font-semibold truncate flex items-center gap-2">
                        {!!player.was_unsold && <span title="Previously Unsold">⚠️</span>}
                        <span className="truncate">{player.name}</span>
                        <span className={`text-[10px] px-1.5 py-0.5 rounded shrink-0 ${player.status === 'SOLD' ? 'bg-green-900 text-green-300' :
                          player.status === 'UNSOLD' ? 'bg-red-900 text-red-300' :
                            'bg-blue-900 text-blue-300'
                          }`}>
                          {player.status || 'AVAIL'}
                        </span>
                      </div>
                      <div className="text-gray-400 text-xs mt-0.5">{player.role} • {player.age ? `${player.age} yrs • ` : ''}₹{player.base_price?.toLocaleString('en-IN')}</div>
                    </div>
                    <div className="flex flex-wrap gap-1.5 sm:gap-2 flex-shrink-0">
                      {player.status !== 'SOLD' && (
                        <button
                          onClick={() => {
                            setSelectedPlayerId(player.id.toString());
                            handleLoadPlayer(player.id);
                          }}
                          className="px-2 py-1.5 bg-blue-600/90 hover:bg-blue-600 text-white rounded text-xs whitespace-nowrap transition-colors font-semibold flex items-center gap-1 shadow-sm"
                          title="Load this player for live bidding"
                        >
                          ▶ Load
                        </button>
                      )}
                      {!!player.was_unsold && (
                        <button
                          onClick={() => handleResetUnsoldTag(player.id)}
                          className="px-2 py-1.5 bg-purple-600/80 hover:bg-purple-600 text-white rounded text-xs whitespace-nowrap transition-colors"
                          title="Reset unsold tag"
                        >
                          Reset
                        </button>
                      )}
                      <button
                        onClick={() => handleEditPlayer(player)}
                        className="px-2 py-1.5 bg-yellow-600/80 hover:bg-yellow-600 text-white rounded text-xs whitespace-nowrap transition-colors"
                      >
                        Edit
                      </button>
                      <button
                        onClick={() => handleDeletePlayer(player.id)}
                        className="px-2 py-1.5 bg-red-600/80 hover:bg-red-600 text-white rounded text-xs whitespace-nowrap transition-colors"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                ))
            ) : (
              <p className="text-gray-400 text-sm text-center py-8">
                {players.length === 0 ? "No players added yet" : "No players match filters"}
              </p>
            )}
          </div>
        </div >

        {/* Team Budget Management */}
        < div className="bg-gray-800 rounded-lg p-4 border border-gray-700" >
          <h3 className="text-white font-semibold mb-3">Team Bidding Allowance</h3>
          <div className="space-y-3">
            {teams.length > 0 ? (
              teams.map((team) => (
                <div key={team.id} className="bg-gray-700 rounded-lg p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <div className="text-white font-semibold">{team.name}</div>
                        {team.bidding_locked && (
                          <span className="px-2 py-0.5 bg-red-600 text-white text-xs rounded font-semibold">
                            🔒 LOCKED
                          </span>
                        )}
                      </div>
                      <div className="text-gray-400 text-sm">Current Budget: ₹{team.budget?.toLocaleString('en-IN') || '0'}</div>
                    </div>
                  </div>
                  <div className="flex gap-2 flex-wrap">
                    {editingTeamBudget === team.id ? (
                      <>
                        <input
                          type="number"
                          value={newBudget}
                          onChange={(e) => setNewBudget(e.target.value)}
                          className="px-3 py-2 bg-gray-600 border border-gray-500 rounded text-white w-32"
                          placeholder="New budget"
                          min="0"
                          step="1000"
                        />
                        <button
                          onClick={() => handleUpdateTeamBudget(team.id)}
                          className="px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded transition-colors text-sm"
                        >
                          Save
                        </button>
                        <button
                          onClick={() => {
                            setEditingTeamBudget(null);
                            setNewBudget('');
                          }}
                          className="px-4 py-2 bg-gray-600 hover:bg-gray-700 text-white rounded transition-colors text-sm"
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          onClick={() => handleLockTeamBidding(team.id, !team.bidding_locked)}
                          className={`px-3 py-1.5 rounded transition-colors text-sm ${team.bidding_locked
                            ? 'bg-green-600 hover:bg-green-700 text-white'
                            : 'bg-red-600 hover:bg-red-700 text-white'
                            }`}
                        >
                          {team.bidding_locked ? '🔓 Unlock Bidding' : '🔒 Lock Bidding'}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))
            ) : (
              <p className="text-gray-400 text-sm text-center py-2">Loading teams...</p>
            )}
          </div>
        </div >

        {/* Old Admin Bidding modal removed — replaced by inline Admin Bidding Mode 2.0 card */}

        {showBulkModal && (
          <BulkUploadModal
            auctionId={auctionId}
            onClose={() => setShowBulkModal(false)}
            onSuccess={() => {
              loadPlayers();
              // Don't need to do much else as socket will trigger updates too
            }}
          />
        )}

        {showCategoryModal && (
          <CategoryQueueModal
            queue={categoryQueue}
            availableCategories={availableCategories}
            categoryCounts={categoryCounts}
            isActive={categoryModeActive}
            onSave={async (newQueue, resetProgress) => {
              try {
                await adminService.saveCategoryQueue(newQueue, resetProgress);
                await loadCategoryQueue();
                setShowCategoryModal(false);
              } catch (err) {
                alert('Error saving queue: ' + (err.response?.data?.error || err.message));
              }
            }}
            onClose={() => setShowCategoryModal(false)}
          />
        )}

        {/* History Modal */}
        {
          showHistory && (
            <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
              <div className="bg-gray-800 rounded-lg max-w-4xl w-full max-h-[80vh] flex flex-col border border-gray-700">
                <div className="flex justify-between items-center p-6 border-b border-gray-700 bg-gray-800 rounded-t-lg sticky top-0 z-10">
                  <h2 className="text-2xl font-bold text-white">Auction History</h2>
                  <button
                    onClick={() => setShowHistory(false)}
                    className="text-white hover:text-gray-400 text-2xl font-bold px-2"
                  >
                    ×
                  </button>
                </div>

                <div className="p-6 overflow-y-auto custom-scrollbar">
                  <div className="space-y-2">
                    {history.map((item) => (
                      <div key={item.id} className="p-3 bg-gray-700 rounded">
                        <div className="flex justify-between">
                          <span className="text-white font-semibold">{item.player_name}</span>
                          <span className="text-green-400">₹{item.amount.toLocaleString('en-IN')}</span>
                        </div>
                        <div className="text-gray-400 text-sm">{item.team_name} • {new Date(item.timestamp).toLocaleString('en-IN')}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )
        }

        {/* Player Add/Edit Modal */}
        {
          showPlayerModal && (
            <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
              <div className="bg-gray-800 rounded-lg max-w-md w-full max-h-[90vh] flex flex-col border border-gray-700">
                <div className="flex justify-between items-center p-6 border-b border-gray-700 bg-gray-800 rounded-t-lg sticky top-0 z-10">
                  <h2 className="text-2xl font-bold text-white">
                    {editingPlayer ? 'Edit Player' : 'Add New Player'}
                  </h2>
                  <button
                    onClick={() => {
                      setShowPlayerModal(false);
                      // Reset form after a delay to allow modal to close
                      setTimeout(() => {
                        setImageFile(null);
                        setImagePreview(null);
                      }, 300);
                    }}
                    className="text-white hover:text-gray-400 text-2xl font-bold px-2"
                  >
                    ×
                  </button>
                </div>
                <div className="p-6 overflow-y-auto custom-scrollbar">
                  <div className="space-y-4">
                    <div>
                      <label className="block text-gray-300 text-sm font-medium mb-2">Name *</label>
                      <input
                        type="text"
                        value={playerForm.name}
                        onChange={(e) => setPlayerForm({ ...playerForm, name: e.target.value })}
                        className="w-full px-4 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white"
                        placeholder="Player name"
                      />
                    </div>
                    <div>
                      <label className="block text-gray-300 text-sm font-medium mb-2">Serial Number</label>
                      <input
                        type="number"
                        value={playerForm.serial_number}
                        onChange={(e) => setPlayerForm({ ...playerForm, serial_number: e.target.value })}
                        className="w-full px-4 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white"
                        placeholder="Auto-adjusts other numbers"
                        min="1"
                      />
                      <p className="text-gray-400 text-xs mt-1">If a number is inserted, others will adjust automatically</p>
                    </div>
                    <div>
                      <label className="block text-gray-300 text-sm font-medium mb-2">Player Image</label>

                      {/* Image Preview */}
                      {imagePreview && (
                        <div className="mb-3">
                          <img
                            src={getImageUrl(imagePreview)}
                            alt="Preview"
                            className="w-32 h-32 object-contain bg-gray-900 rounded-lg border border-gray-600"
                          />
                        </div>
                      )}

                      {/* File Upload */}
                      <div className="mb-3">
                        <label className="block text-gray-300 text-xs mb-1">Upload from PC:</label>
                        <input
                          type="file"
                          accept="image/*"
                          onChange={handleImageChange}
                          className="w-full px-4 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white text-sm file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-sm file:font-semibold file:bg-blue-600 file:text-white hover:file:bg-blue-700 cursor-pointer"
                        />
                      </div>

                      {/* URL Input (Alternative) */}
                      <div>
                        <label className="block text-gray-300 text-xs mb-1">Or enter Image URL:</label>
                        <input
                          type="text"
                          value={playerForm.image}
                          onChange={(e) => {
                            setPlayerForm({ ...playerForm, image: e.target.value });
                            if (e.target.value) {
                              setImagePreview(e.target.value);
                            }
                          }}
                          className="w-full px-4 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white"
                          placeholder="https://example.com/image.jpg"
                        />
                      </div>

                      {uploadingImage && (
                        <p className="text-yellow-400 text-xs mt-2">Uploading image...</p>
                      )}
                    </div>
                    <div>
                      <label className="block text-gray-300 text-sm font-medium mb-2">Role *</label>
                      <select
                        value={playerForm.role}
                        onChange={(e) => setPlayerForm({ ...playerForm, role: e.target.value })}
                        className="w-full px-4 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white"
                      >
                        <option value="Batsman">Batsman</option>
                        <option value="Bowler">Bowler</option>
                        <option value="All-Rounder">All-Rounder</option>
                        <option value="WK">WK (Wicket-Keeper)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-gray-300 text-sm font-medium mb-2">
                        Category <span className="text-gray-400 text-xs font-normal">(optional — e.g. Diamond, Gold, Silver)</span>
                      </label>
                      <input
                        type="text"
                        value={playerForm.category || ''}
                        onChange={(e) => setPlayerForm({ ...playerForm, category: e.target.value })}
                        className="w-full px-4 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white"
                        placeholder="e.g. Diamond, Gold, Silver (leave blank to skip)"
                      />
                      <p className="text-gray-400 text-xs mt-1">Used for category-wise rounds. Leave blank if not using categories.</p>
                    </div>
                    <div>
                      <label className="block text-gray-300 text-sm font-medium mb-2">Age</label>
                      <input
                        type="number"
                        value={playerForm.age}
                        onChange={(e) => setPlayerForm({ ...playerForm, age: e.target.value })}
                        className="w-full px-4 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white"
                        placeholder="Age"
                        min="1"
                      />
                    </div>
                    <div>
                      <label className="block text-gray-300 text-sm font-medium mb-2">Base Price (₹) *</label>
                      <input
                        type="number"
                        value={playerForm.base_price}
                        onChange={(e) => setPlayerForm({ ...playerForm, base_price: e.target.value })}
                        className="w-full px-4 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white"
                        placeholder="100000"
                        min="0"
                        step="1000"
                      />
                    </div>
                    <div className="flex gap-2">
                      <button
                        onClick={handleSavePlayer}
                        className="flex-1 px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg transition-colors"
                      >
                        {editingPlayer ? 'Update Player' : 'Add Player'}
                      </button>
                      <button
                        onClick={() => setShowPlayerModal(false)}
                        className="px-4 py-2 bg-gray-600 hover:bg-gray-700 text-white rounded-lg transition-colors"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )
        }

        {/* Team Management Modal */}
        {
          showTeamManagement && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-2.5 sm:p-4">
              <div className="bg-gray-800 rounded-xl max-w-4xl w-full max-h-[90vh] flex flex-col border-2 border-blue-500">
                <div className="flex flex-wrap justify-between items-center gap-2 p-4 sm:p-6 border-b border-gray-700 bg-gray-800 rounded-t-lg sticky top-0 z-10">
                  <h2 className="text-lg sm:text-2xl font-bold text-white">Team Management</h2>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={handleAddTeam}
                      className="px-3 py-1.5 sm:px-4 sm:py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg transition-colors text-xs sm:text-base font-medium"
                    >
                      + Add Team
                    </button>
                    <button
                      onClick={() => setShowTeamManagement(false)}
                      className="text-white hover:text-gray-400 text-2xl font-bold px-2"
                    >
                      ×
                    </button>
                  </div>
                </div>
                <div className="p-4 sm:p-6 overflow-y-auto custom-scrollbar">
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {teams.map((team) => (
                      <div key={team.id} className="bg-gray-700 rounded-lg p-4 border border-gray-600">
                        <div className="flex items-center gap-3 mb-3">
                          {team.logo ? (
                            <img
                              src={getImageUrl(team.logo)}
                              alt={team.name}
                              className="w-12 h-12 object-cover rounded-full"
                              onError={(e) => {
                                e.target.src = 'https://via.placeholder.com/48?text=Team';
                              }}
                            />
                          ) : (
                            <div className="w-12 h-12 bg-gray-600 rounded-full flex items-center justify-center text-white font-bold">
                              {team.name.charAt(0)}
                            </div>
                          )}
                          <div className="flex-1 min-w-0">
                            <div className="text-white font-semibold truncate">{team.name}</div>
                            {team.owner_name && (
                              <div className="text-gray-400 text-sm truncate">Owner: {team.owner_name}</div>
                            )}
                          </div>
                        </div>
                        <div className="text-yellow-400 text-sm mb-3">
                          Budget: ₹{team.budget?.toLocaleString('en-IN') || '0'}
                        </div>
                        <div className="flex gap-2">
                          <button
                            onClick={() => handleEditTeam(team)}
                            className="flex-1 px-3 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded transition-colors text-sm"
                          >
                            Edit
                          </button>
                          <button
                            onClick={() => handleDeleteTeam(team.id)}
                            className="flex-1 px-3 py-2 bg-red-600 hover:bg-red-700 text-white rounded transition-colors text-sm"
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    ))}
                    {teams.length === 0 && (
                      <div className="col-span-full text-center text-gray-400 py-8">
                        No teams found. Click "Add Team" to create one.
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )
        }


        {/* Add/Edit Team Modal */}
        {
          showTeamModal && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
              <div className="bg-gray-800 rounded-xl max-w-md w-full max-h-[90vh] flex flex-col border-2 border-blue-500">
                <div className="flex justify-between items-center p-6 border-b border-gray-700 bg-gray-800 rounded-t-lg sticky top-0 z-10">
                  <h2 className="text-2xl font-bold text-white">
                    {editingTeam ? 'Edit Team' : 'Add New Team'}
                  </h2>
                  <button
                    onClick={() => {
                      setShowTeamModal(false);
                      setEditingTeam(null);
                      setTeamForm({ name: '', owner_name: '', budget: '', logo: null });
                      setTeamLogoPreview(null);
                    }}
                    className="text-white hover:text-gray-400 text-2xl font-bold px-2"
                  >
                    ×
                  </button>
                </div>
                <div className="p-6 overflow-y-auto custom-scrollbar">
                  <div className="space-y-4">
                    <div>
                      <label className="block text-gray-300 text-sm font-medium mb-2">Team Name *</label>
                      <input
                        type="text"
                        value={teamForm.name}
                        onChange={(e) => setTeamForm({ ...teamForm, name: e.target.value })}
                        className="w-full px-4 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white"
                        placeholder="Team name"
                      />
                    </div>
                    <div>
                      <label className="block text-gray-300 text-sm font-medium mb-2">Owner Name <span className="text-gray-500 text-xs">(Optional)</span></label>
                      <input
                        type="text"
                        value={teamForm.owner_name}
                        onChange={(e) => setTeamForm({ ...teamForm, owner_name: e.target.value })}
                        className="w-full px-4 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white"
                        placeholder="Owner name (optional)"
                      />
                    </div>
                    <div>
                      <label className="block text-gray-300 text-sm font-medium mb-2">Budget (₹) <span className="text-gray-500 text-xs">(Optional)</span></label>
                      <input
                        type="number"
                        value={teamForm.budget}
                        onChange={(e) => setTeamForm({ ...teamForm, budget: e.target.value })}
                        className="w-full px-4 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white"
                        placeholder="100000 (default)"
                        min="0"
                        step="1000"
                      />
                    </div>
                    <div>
                      <label className="block text-gray-300 text-sm font-medium mb-2">Team Logo <span className="text-gray-500 text-xs">(Optional)</span></label>
                      {teamLogoPreview && (
                        <div className="mb-3">
                          <img
                            src={teamLogoPreview}
                            alt="Logo preview"
                            className="w-24 h-24 object-contain bg-gray-900 rounded-lg border border-gray-600"
                          />
                        </div>
                      )}
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleTeamLogoChange}
                        className="w-full px-4 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white text-sm"
                      />
                      <p className="text-gray-400 text-xs mt-1">Max size: 5MB</p>
                    </div>
                    <div className="flex gap-2">
                      <button
                        onClick={handleSaveTeam}
                        className="flex-1 px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg transition-colors"
                      >
                        {editingTeam ? 'Update Team' : 'Add Team'}
                      </button>
                      <button
                        onClick={() => {
                          setShowTeamModal(false);
                          setEditingTeam(null);
                          setTeamForm({ name: '', owner_name: '', budget: '', logo: null });
                          setTeamLogoPreview(null);
                        }}
                        className="px-4 py-2 bg-gray-600 hover:bg-gray-700 text-white rounded-lg transition-colors"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )
        }

        {/* Team Squads Modal */}
        {
          showTeamSquads && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-2.5 sm:p-4">
              <div className="bg-gray-800 rounded-xl max-w-6xl w-full max-h-[90vh] flex flex-col border-2 border-purple-500">
                <div className="flex justify-between items-center gap-2 p-4 sm:p-6 border-b border-gray-700 bg-gray-800 rounded-t-lg sticky top-0 z-10">
                  <div className="flex flex-wrap items-center gap-2 sm:gap-4 min-w-0">
                    <h2 className="text-lg sm:text-2xl font-bold text-white">Team Squads</h2>
                    <button
                      onClick={() => window.open(getAuctionApiUrl('/admin/export-teams'), '_blank')}
                      className="px-3 py-1.5 sm:px-4 sm:py-2 bg-green-600 hover:bg-green-700 text-white text-xs sm:text-sm font-bold rounded flex items-center gap-1.5 sm:gap-2 transition-colors shadow-lg"
                      title="Export all data to an Excel file"
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4 sm:h-5 sm:w-5" viewBox="0 0 20 20" fill="currentColor">
                        <path fillRule="evenodd" d="M3 17a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zm3.293-7.707a1 1 0 011.414 0L9 10.586V3a1 1 0 112 0v7.586l1.293-1.293a1 1 0 111.414 1.414l-3 3a1 1 0 01-1.414 0l-3-3a1 1 0 010-1.414z" clipRule="evenodd" />
                      </svg>
                      Export to Excel
                    </button>
                  </div>
                  <button
                    onClick={() => setShowTeamSquads(false)}
                    className="text-white hover:text-gray-400 text-2xl font-bold px-2 shrink-0"
                  >
                    ×
                  </button>
                </div>
                <div className="p-4 sm:p-6 overflow-y-auto custom-scrollbar">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {teamSquads.map((squad) => (
                      <div key={squad.team.id} className="bg-gray-700 rounded-lg p-4 border border-gray-600">
                        <div className="flex items-center gap-3 mb-3">
                          {squad.team.logo ? (
                            <img
                              src={getImageUrl(squad.team.logo)}
                              alt={squad.team.name}
                              className="w-12 h-12 object-cover rounded-full"
                              onError={(e) => {
                                e.target.src = 'https://via.placeholder.com/48?text=Team';
                              }}
                            />
                          ) : (
                            <div className="w-12 h-12 bg-gray-600 rounded-full flex items-center justify-center text-white font-bold">
                              {squad.team.name.charAt(0)}
                            </div>
                          )}
                          <div className="flex-1">
                            <div className="text-white font-bold text-lg">{squad.team.name}</div>
                            {squad.team.owner_name && (
                              <div className="text-gray-400 text-sm">Owner: {squad.team.owner_name}</div>
                            )}
                            <div className="text-yellow-400 text-sm">Players: {squad.players.length}</div>
                          </div>
                        </div>
                        <div className="space-y-2 max-h-64 overflow-y-auto">
                          {squad.players.length > 0 ? (
                            squad.players.map((player) => (
                              <div key={player.id} className="bg-gray-800 rounded p-2 flex items-center gap-2">
                                {player.image && (
                                  <img
                                    src={getImageUrl(player.image)}
                                    alt={player.name}
                                    className="w-10 h-10 object-contain bg-gray-900 rounded"
                                    onError={(e) => {
                                      e.target.src = 'https://via.placeholder.com/40?text=P';
                                    }}
                                  />
                                )}
                                <div className="flex-1 min-w-0">
                                  <div className="text-white font-semibold text-sm truncate">{player.name}</div>
                                  <div className="text-gray-400 text-xs">{player.role}</div>
                                </div>
                                <div className="text-green-400 font-semibold text-sm">
                                  {player.is_owner_pick
                                    ? <span className="text-purple-400 font-bold text-xs">OWNER</span>
                                    : `₹${player.sold_price?.toLocaleString('en-IN') || '0'}`
                                  }
                                </div>
                                <button
                                  onClick={() => handleRemovePlayerFromTeam(player.id, player.name)}
                                  className="px-2 py-1 bg-red-600 hover:bg-red-700 text-white rounded text-xs whitespace-nowrap transition-colors"
                                  title="Remove from team and return to auction"
                                >
                                  Remove
                                </button>
                              </div>
                            ))
                          ) : (
                            <div className="text-gray-400 text-sm text-center py-4">No players sold yet</div>
                          )}
                        </div>
                      </div>
                    ))}
                    {teamSquads.length === 0 && (
                      <div className="col-span-full text-center text-gray-400 py-8">
                        No teams found
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )
        }

        {/* Purse Monitoring Modal */}
        {
          showPurseMonitoring && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
              <div className="bg-gray-800 rounded-xl max-w-4xl w-full max-h-[90vh] flex flex-col border-2 border-green-500">
                <div className="flex justify-between items-center p-6 border-b border-gray-700 bg-gray-800 rounded-t-lg sticky top-0 z-10">
                  <h2 className="text-2xl font-bold text-white">Team Purse Monitoring</h2>
                  <button
                    onClick={() => setShowPurseMonitoring(false)}
                    className="text-white hover:text-gray-400 text-2xl font-bold px-2"
                  >
                    ×
                  </button>
                </div>
                <div className="p-6 overflow-y-auto custom-scrollbar">
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {teams.map((team) => {
                      const playersBought = players.filter(p => p.sold_to_team === team.id && p.status === 'SOLD').length;
                      const maxAllowed = auctionState?.maxPlayersPerTeam || 10;
                      const remainingPlayers = maxAllowed - playersBought;
                      const isLogicOn = auctionState?.enforceMaxBid === 1 || auctionState?.enforceMaxBid === true || enforceMaxBid;
                      const baseAmount = auctionState?.baseBidAmount !== undefined ? auctionState.baseBidAmount : (newBaseBidAmount || 1000);
                      const reservedPlayersCount = Math.max(0, remainingPlayers - 1);
                      const minimumAmountToKeep = isLogicOn ? (reservedPlayersCount * baseAmount) : 0;
                      const maxBidAllowed = isLogicOn
                        ? (remainingPlayers <= 0 ? 0 : Math.max(0, (team.budget || 0) - minimumAmountToKeep))
                        : (team.budget || 0);

                      return (
                        <div key={team.id} className="bg-gray-700 rounded-lg p-4 border border-gray-600">
                          <div className="flex items-center gap-3 mb-3">
                            {team.logo ? (
                              <img
                                src={getImageUrl(team.logo)}
                                alt={team.name}
                                className="w-12 h-12 object-cover rounded-full"
                                onError={(e) => {
                                  e.target.src = 'https://via.placeholder.com/48?text=Team';
                                }}
                              />
                            ) : (
                              <div className="w-12 h-12 bg-gray-600 rounded-full flex items-center justify-center text-white font-bold">
                                {team.name.charAt(0)}
                              </div>
                            )}
                            <div className="flex-1">
                              <div className="text-white font-bold truncate">{team.name}</div>
                              <div className="text-gray-400 text-sm">Owner: {team.owner_name || 'N/A'}</div>
                              <div className="text-blue-400 text-xs font-bold mt-1">Players: {playersBought}/{maxAllowed}</div>
                              <div className="text-red-400 text-xs font-bold mt-0.5">
                                {isLogicOn && remainingPlayers <= 0 ? (
                                  <span className="text-red-500 font-extrabold">Squad Full (Max: ₹0)</span>
                                ) : (
                                  <span>Max Bid: ₹{maxBidAllowed.toLocaleString('en-IN')}</span>
                                )}
                              </div>
                            </div>
                          </div>
                          <div className="bg-gray-800 p-3 rounded-lg border border-gray-600">
                            <div className="text-xs text-gray-400 uppercase tracking-wider mb-1">REMAINING PURSE</div>
                            <div className="text-2xl font-bold text-green-400">₹{team.budget?.toLocaleString('en-IN') || '0'}</div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          )
        }

        {/* Bidding Logic Modal */}
        {
          showBiddingLogicModal && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
              <div className="bg-gray-800 rounded-xl max-w-lg w-full max-h-[90vh] flex flex-col border-2 border-yellow-500">
                <div className="flex justify-between items-center p-6 border-b border-gray-700 bg-gray-800 rounded-t-lg sticky top-0 z-10">
                  <h2 className="text-2xl font-bold text-white">Bidding Logic Settings</h2>
                  <button
                    onClick={() => setShowBiddingLogicModal(false)}
                    className="text-white hover:text-gray-400 text-2xl font-bold px-2"
                  >
                    ×
                  </button>
                </div>
                <div className="p-6 overflow-y-auto custom-scrollbar">
                  <div className="space-y-6">
                    <div className="bg-gray-700/50 p-4 rounded-lg border border-gray-600">
                      <h3 className="text-white font-bold mb-4">Bid Increment Settings</h3>
                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <label className="block text-gray-400 text-xs mb-1">INCREMENT 1 (₹)</label>
                          <input
                            type="number"
                            value={newIncrements.increment1}
                            onChange={(e) => setNewIncrements({ ...newIncrements, increment1: parseInt(e.target.value) || 0 })}
                            className="w-full px-3 py-2 bg-gray-800 border border-gray-600 rounded text-white"
                          />
                        </div>
                        <div>
                          <label className="block text-gray-400 text-xs mb-1">INCREMENT 2 (₹)</label>
                          <input
                            type="number"
                            value={newIncrements.increment2}
                            onChange={(e) => setNewIncrements({ ...newIncrements, increment2: parseInt(e.target.value) || 0 })}
                            className="w-full px-3 py-2 bg-gray-800 border border-gray-600 rounded text-white"
                          />
                        </div>
                      </div>
                      <button
                        onClick={handleUpdateIncrements}
                        className="w-full mt-4 py-2 bg-yellow-600 hover:bg-yellow-700 text-white rounded font-bold transition-colors"
                      >
                        Save Bid Increments
                      </button>
                    </div>

                    <div className="bg-gray-700/50 p-4 rounded-lg border border-gray-600">
                      <div className="flex flex-col gap-4">
                        <div className="flex items-center justify-between">
                          <label className="text-white font-semibold">Enforce Max Bid Logic</label>
                          <button
                            onClick={() => handleUpdateEnforceMaxBid(!auctionState.enforceMaxBid)}
                            className={`px-4 py-2 rounded-lg font-bold transition-colors ${auctionState.enforceMaxBid ? 'bg-green-600 text-white' : 'bg-gray-600 text-gray-400'}`}
                          >
                            {auctionState.enforceMaxBid ? 'ON' : 'OFF'}
                          </button>
                        </div>

                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-t border-gray-600 pt-3">
                          <label className="text-white font-semibold text-sm">Reserve Amount per Remaining Player (₹)</label>
                          <div className="flex gap-2">
                            <input
                              type="number"
                              value={newBaseBidAmount}
                              onChange={(e) => setNewBaseBidAmount(parseInt(e.target.value) || 0)}
                              className="w-24 px-2 py-1 bg-gray-800 border border-gray-600 rounded text-white text-sm"
                            />
                            <button
                              onClick={() => handleUpdateBaseBidAmount(newBaseBidAmount)}
                              className="px-3 py-1 bg-blue-600 hover:bg-blue-700 text-white text-xs rounded transition-colors"
                            >
                              Save
                            </button>
                          </div>
                        </div>

                        <p className="text-sm text-gray-400 mt-2">
                          If <strong>ON</strong>, owners MUST keep enough money for their remaining player slots (Current: ₹{newBaseBidAmount} per player).<br />
                          If <strong>OFF</strong>, owners can bid their entire purse on any single player.
                        </p>
                      </div>
                    </div>

                    <div className="bg-blue-900/20 p-4 rounded-lg border border-blue-500/30">
                      <h4 className="text-blue-200 font-bold text-sm uppercase tracking-wider mb-2">Theoretical Team Limits</h4>
                      <div className="space-y-2 max-h-48 overflow-y-auto pr-2">
                        {teams.map(team => (
                          <div key={team.id} className="flex justify-between text-xs border-b border-gray-700 pb-1">
                            <span className="text-white truncate mr-2">{team.name}</span>
                            <span className="text-blue-300 font-mono">Max: ₹{team.budget?.toLocaleString('en-IN')}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )
        }
      </div>

      {/* Team Credentials Modal */}
      {
        showCredentialsModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
            <div className="bg-gray-800 rounded-xl max-w-4xl w-full max-h-[90vh] flex flex-col border-2 border-indigo-500">
              <div className="flex justify-between items-center p-6 border-b border-gray-700 bg-gray-800 rounded-t-lg sticky top-0 z-10">
                <h2 className="text-2xl font-bold text-white">Team Credentials</h2>
                <button
                  onClick={() => setShowCredentialsModal(false)}
                  className="text-white hover:text-gray-400 text-2xl font-bold px-2"
                >
                  ×
                </button>
              </div>
              <div className="p-6 overflow-y-auto custom-scrollbar">
                <div className="mb-4 bg-indigo-900/30 p-4 rounded-lg border border-indigo-500/50 text-indigo-200 text-sm">
                  <p><strong>Note:</strong> These credentials are automatically generated when a team is created. Share these with Team Owners to allow them to log in.</p>
                  <p className="mt-1">For security, the generated ID is used as both the <strong>Username</strong> and <strong>Password</strong> initially.</p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[520px] bg-gray-700 rounded-lg overflow-hidden">
                    <thead className="bg-gray-900 text-gray-300">
                      <tr>
                        <th className="px-4 py-3 text-left">Team Name</th>
                        <th className="px-4 py-3 text-left">Username</th>
                        <th className="px-4 py-3 text-left">Password</th>
                        <th className="px-4 py-3 text-center">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-600">
                      {teams.map((team) => (
                        <tr key={team.id} className="hover:bg-gray-600/50 transition-colors">
                          <td className="px-4 py-3 text-white font-medium flex items-center gap-3">
                            {team.logo ? (
                              <img
                                src={getImageUrl(team.logo)}
                                alt={team.name}
                                className="w-8 h-8 rounded-full object-cover"
                                onError={(e) => e.target.src = 'https://via.placeholder.com/32?text=T'}
                              />
                            ) : (
                              <div className="w-8 h-8 bg-gray-600 rounded-full flex items-center justify-center text-xs">
                                {team.name.charAt(0)}
                              </div>
                            )}
                            {team.name}
                          </td>

                          {/* Editing Mode */}
                          {editingCredentials === team.id ? (
                            <>
                              <td className="px-4 py-3">
                                <input
                                  type="text"
                                  value={credentialForm.username}
                                  onChange={(e) => setCredentialForm({ ...credentialForm, username: e.target.value })}
                                  className="w-full p-2 bg-gray-700 border border-indigo-500 rounded text-white text-sm focus:outline-none"
                                  placeholder="Username"
                                />
                              </td>
                              <td className="px-4 py-3">
                                <input
                                  type="text"
                                  value={credentialForm.password}
                                  onChange={(e) => setCredentialForm({ ...credentialForm, password: e.target.value })}
                                  className="w-full p-2 bg-gray-700 border border-indigo-500 rounded text-white text-sm focus:outline-none"
                                  placeholder="Password"
                                />
                              </td>
                              <td className="px-4 py-3 text-center flex justify-center gap-2">
                                <button
                                  onClick={() => {
                                    if (!credentialForm.username || !credentialForm.password) return alert("Both fields required");

                                    // Call API to update via service
                                    adminService.updateTeamCredentials(team.id, credentialForm)
                                      .then(data => {
                                        if (data.success) {
                                          setEditingCredentials(null);
                                          // Update local state
                                          setTeams(teams.map(t => t.id === team.id ? data.team : t));
                                        } else {
                                          alert(data.error || "Update failed");
                                        }
                                      })
                                      .catch(err => alert("Error updating: " + (err.response?.data?.error || err.message)));
                                  }}
                                  className="p-2 bg-green-600 hover:bg-green-500 text-white rounded shadow"
                                  title="Save"
                                >
                                  ✓
                                </button>
                                <button
                                  onClick={() => setEditingCredentials(null)}
                                  className="p-2 bg-red-600 hover:bg-red-500 text-white rounded shadow"
                                  title="Cancel"
                                >
                                  ✕
                                </button>
                              </td>
                            </>
                          ) : (
                            /* View Mode */
                            <>
                              <td className="px-4 py-3 font-mono text-yellow-400">
                                {team.access_code || <span className="text-gray-500 text-sm italic">N/A</span>}
                              </td>
                              <td className="px-4 py-3 font-mono text-blue-300">
                                {team.plain_password || team.access_code || <span className="text-gray-500 text-sm italic">N/A</span>}
                              </td>
                              <td className="px-4 py-3 text-center flex justify-center gap-2">
                                <button
                                  onClick={() => {
                                    setEditingCredentials(team.id);
                                    setCredentialForm({
                                      username: team.access_code || '',
                                      password: team.plain_password || team.access_code || ''
                                    });
                                  }}
                                  className="p-2 bg-gray-600 hover:bg-gray-500 text-white rounded transition-colors"
                                  title="Edit"
                                >
                                  ✏️
                                </button>
                                {(team.access_code || team.plain_password) && (
                                  <button
                                    onClick={() => {
                                      const user = team.access_code;
                                      const pass = team.plain_password || team.access_code;
                                      navigator.clipboard.writeText(`Username: ${user}\nPassword: ${pass}`);
                                      alert(`Copied credentials for ${team.name}`);
                                    }}
                                    className="p-2 bg-gray-600 hover:bg-gray-500 text-white rounded transition-colors"
                                    title="Copy"
                                  >
                                    📋
                                  </button>
                                )}
                              </td>
                            </>
                          )}
                        </tr>
                      ))}
                      {teams.length === 0 && (
                        <tr>
                          <td colSpan="3" className="px-4 py-8 text-center text-gray-400">
                            No teams found.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        )
      }

      {/* Admin Bidding Full Screen Mode */}
      {showAdminBidding && (
        <div className="fixed inset-0 z-40 bg-gray-900 overflow-y-auto lg:overflow-hidden flex flex-col">
          {/* Top Bar */}
          <div className="bg-gray-800 border-b border-gray-700 p-3 sm:p-4 flex flex-col xl:flex-row xl:justify-between xl:items-center gap-3 shadow-lg shrink-0">
            <div className="flex flex-wrap items-center gap-2.5 sm:gap-4">
              {/* Hamburger Menu Button (direct access to Admin modules inside Bidding Console) */}
              <button
                onClick={() => setShowSidebar(!showSidebar)}
                className="flex flex-col gap-1.5 p-2 hover:bg-gray-700 rounded-lg transition-colors shrink-0"
                aria-label="Menu"
              >
                <div className="w-6 h-0.5 bg-white"></div>
                <div className="w-6 h-0.5 bg-white"></div>
                <div className="w-6 h-0.5 bg-white"></div>
              </button>
              <h2 className="text-lg sm:text-2xl font-bold text-white flex items-center gap-2">
                <span>⚡</span> Admin Bidding Console
              </h2>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="px-2 py-0.5 bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 rounded text-[11px] sm:text-xs font-bold">
                  Sold: {playerStats.sold}
                </span>
                <span className="px-2 py-0.5 bg-amber-500/15 border border-amber-500/35 text-amber-300 rounded text-[11px] sm:text-xs font-bold">
                  Unsold: {playerStats.unsold}
                </span>
                <span className="px-2 py-0.5 bg-sky-500/15 border border-sky-500/35 text-sky-300 rounded text-[11px] sm:text-xs font-bold">
                  Remaining: {playerStats.remaining}
                </span>
              </div>
              <div className="hidden sm:block h-8 w-px bg-gray-600 mx-1"></div>
              <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                <span className="text-gray-300 text-xs sm:text-sm font-semibold shrink-0">BID Increments:</span>
                <div className="flex items-center gap-1.5">
                  <span className="text-emerald-400 text-xs font-bold">B1</span>
                  <div className="relative">
                    <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400 text-xs sm:text-sm">₹</span>
                    <input
                      type="number"
                      value={customBidIncrement}
                      onChange={(e) => setCustomBidIncrement(e.target.value)}
                      className="w-20 sm:w-28 py-1.5 pl-5 sm:pl-6 pr-1.5 sm:pr-2 bg-gray-700 border border-emerald-600 rounded text-white font-bold focus:ring-2 focus:ring-emerald-500 outline-none text-xs sm:text-sm"
                    />
                  </div>
                </div>
                <div className="hidden sm:block h-6 w-px bg-gray-600"></div>
                <div className="flex items-center gap-1.5">
                  <span className="text-blue-400 text-xs font-bold">B2</span>
                  <div className="relative">
                    <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400 text-xs sm:text-sm">₹</span>
                    <input
                      type="number"
                      value={customBidIncrement2}
                      onChange={(e) => setCustomBidIncrement2(e.target.value)}
                      className="w-20 sm:w-28 py-1.5 pl-5 sm:pl-6 pr-1.5 sm:pr-2 bg-gray-700 border border-blue-600 rounded text-white font-bold focus:ring-2 focus:ring-blue-500 outline-none text-xs sm:text-sm"
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 sm:gap-3">
              {/* Quick search and load next player inside console top bar */}
              <div className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 bg-gray-700/60 p-1 rounded-lg border border-gray-600 w-full sm:w-auto">
                <div className="relative flex-1 sm:flex-initial">
                  <input
                    type="text"
                    value={consolePlayerSearch}
                    onChange={(e) => {
                      const val = e.target.value;
                      setConsolePlayerSearch(val);
                      const matches = getFilteredPlayersForLoad(val);
                      if (matches.length === 1) {
                        setSelectedPlayerId(matches[0].id.toString());
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        const matches = getFilteredPlayersForLoad(consolePlayerSearch);
                        if (matches.length === 1) {
                          handleLoadPlayer(matches[0].id);
                        } else if (selectedPlayerId) {
                          handleLoadPlayer(selectedPlayerId);
                        }
                      }
                    }}
                    placeholder="🔍 Search name / #..."
                    className="w-full sm:w-36 py-1 pl-2 pr-5 bg-gray-800 border border-gray-600 rounded text-white text-xs outline-none focus:ring-1 focus:ring-blue-500 placeholder-gray-400"
                  />
                  {consolePlayerSearch && (
                    <button
                      onClick={() => setConsolePlayerSearch('')}
                      className="absolute inset-y-0 right-0 pr-1.5 flex items-center text-gray-400 hover:text-white text-[10px]"
                      title="Clear search"
                    >
                      ✕
                    </button>
                  )}
                </div>
                <select
                  value={selectedPlayerId}
                  onChange={(e) => setSelectedPlayerId(e.target.value)}
                  className="flex-1 sm:w-44 py-1 px-2 bg-gray-800 border border-gray-600 rounded text-white text-xs outline-none focus:ring-1 focus:ring-blue-500 min-w-0"
                >
                  <option value="">
                    {consolePlayerSearch
                      ? `(${getFilteredPlayersForLoad(consolePlayerSearch).length}) Matches...`
                      : 'Switch / Load Player...'}
                  </option>
                  {getFilteredPlayersForLoad(consolePlayerSearch).map(p => (
                    <option key={p.id} value={p.id}>
                      {p.status === 'UNSOLD' ? '🔄 ' : ''}{p.serial_number ? `#${p.serial_number} ` : ''}{p.name}
                    </option>
                  ))}
                </select>
                <button
                  onClick={() => handleLoadPlayer(selectedPlayerId)}
                  disabled={!selectedPlayerId}
                  className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed text-white rounded text-xs font-bold transition-colors flex items-center gap-1 shrink-0"
                  title="Load selected player"
                >
                  <span>▶</span> Load
                </button>
              </div>

              {auctionState.status === 'LIVE' ? (
                <div className="px-2.5 py-1 bg-green-600 text-white rounded text-xs sm:text-sm font-bold animate-pulse">
                  LIVE
                </div>
              ) : (
                <div className="px-2.5 py-1 bg-red-600 text-white rounded text-xs sm:text-sm font-bold">
                  {auctionState.status}
                </div>
              )}

              <button
                onClick={handleResetBidding}
                disabled={!currentPlayer || auctionState.status !== 'LIVE'}
                className="px-2.5 sm:px-4 py-1.5 sm:py-2 bg-yellow-600 hover:bg-yellow-500 disabled:bg-gray-700 disabled:text-gray-500 disabled:cursor-not-allowed text-white rounded border border-yellow-500 disabled:border-gray-600 text-xs sm:text-sm font-semibold transition-colors"
                title="Reset all bids for the current player"
              >
                🔄 Reset Bids
              </button>

              <button
                onClick={() => handleUndoBid()}
                disabled={!currentPlayer || !highestBid}
                className="px-2.5 sm:px-4 py-1.5 sm:py-2 bg-gray-700 hover:bg-gray-600 disabled:bg-gray-800 disabled:text-gray-500 disabled:cursor-not-allowed text-white rounded border border-gray-500 disabled:border-gray-700 text-xs sm:text-sm font-semibold transition-colors"
              >
                ↩ Undo Last Bid
              </button>

              <button
                type="button"
                onClick={(e) => {
                  setKeyboardShortcutsEnabled(prev => !prev);
                  e.currentTarget.blur();
                }}
                className={`px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded text-xs sm:text-sm font-bold border transition-colors ${keyboardShortcutsEnabled
                  ? 'bg-emerald-600 hover:bg-emerald-500 text-white border-emerald-400 shadow-lg shadow-emerald-900/40'
                  : 'bg-gray-700 hover:bg-gray-600 text-gray-300 border-gray-600'
                  }`}
                title="Toggle keyboard shortcuts (1-9/A-Z bid, Enter=Sold, Backspace=Undo, U=Unsold)"
              >
                ⌨️ Keys: {keyboardShortcutsEnabled ? 'ON' : 'OFF'}
              </button>

              <button
                onClick={() => setShowAdminBidding(false)}
                className="px-3 sm:px-4 py-1.5 sm:py-2 bg-red-600 hover:bg-red-700 text-white rounded text-xs sm:text-sm font-bold ml-auto sm:ml-0"
              >
                Exit Console
              </button>
            </div>
          </div>

          {keyboardShortcutsEnabled && (
            <div className="bg-emerald-950/70 border-b border-emerald-500/40 px-4 py-1.5 text-center text-[11px] sm:text-xs font-semibold text-emerald-200 shrink-0">
              ⌨️ Keyboard Bidding ON — <span className="font-mono font-black text-white">[1–9 / A–Z]</span> Base / <span className="font-mono font-black text-white">+B1</span> · <span className="font-mono font-black text-white">Shift + Key</span> <span className="font-mono font-black text-white">+B2</span> · <span className="font-mono font-black text-white">Enter</span> Sold · <span className="font-mono font-black text-white">Backspace</span> Undo Bid · <span className="font-mono font-black text-white">U</span> Unsold
            </div>
          )}

          <div className="flex-1 flex flex-col lg:flex-row lg:overflow-hidden">
            {/* Left Column: Player Info */}
            <div className="w-full lg:w-1/4 bg-gray-800 border-b lg:border-b-0 lg:border-r border-gray-700 p-4 sm:p-6 flex flex-col lg:overflow-y-auto shrink-0 shadow-xl z-10">
              {currentPlayer ? (
                <div className="flex flex-col items-center text-center h-full">
                  <div className="relative mb-4 sm:mb-6">
                    <div className="w-28 h-28 sm:w-40 sm:h-40 lg:w-48 lg:h-48 rounded-full border-4 border-yellow-400 p-1 bg-gradient-to-br from-yellow-300 to-orange-500 shadow-2xl">
                      <img
                        src={getImageUrl(currentPlayer.image)}
                        alt={currentPlayer.name}
                        className="w-full h-full rounded-full object-contain cursor-pointer"
                        onClick={() => setPreviewImage(getImageUrl(currentPlayer.image))}
                        onError={(e) => { e.target.src = 'https://via.placeholder.com/200x200?text=Player'; }}
                      />
                    </div>
                    {currentPlayer.serial_number && (
                      <div className="absolute -top-2 -right-2 bg-blue-900 text-white font-bold text-sm sm:text-xl px-2.5 sm:px-3 py-0.5 sm:py-1 rounded-full border-2 border-white shadow-lg">
                        #{currentPlayer.serial_number}
                      </div>
                    )}
                  </div>

                  <h2 className="text-2xl sm:text-3xl font-bold text-white mb-2 leading-tight">{currentPlayer.name}</h2>
                  <div className="flex flex-wrap justify-center gap-1.5 sm:gap-2 mb-4 sm:mb-6">
                    <span className="px-2.5 sm:px-3 py-0.5 sm:py-1 bg-gray-700 text-gray-300 rounded-full text-xs sm:text-sm font-semibold">{currentPlayer.role}</span>
                    {currentPlayer.country && <span className="px-2.5 sm:px-3 py-0.5 sm:py-1 bg-gray-700 text-gray-300 rounded-full text-xs sm:text-sm font-semibold">{currentPlayer.country}</span>}
                    {currentPlayer.category && <span className="px-2.5 sm:px-3 py-0.5 sm:py-1 bg-purple-900/50 text-purple-300 rounded-full text-xs sm:text-sm font-bold border border-purple-500/40">{currentPlayer.category}</span>}
                  </div>

                  <div className="w-full bg-gray-700/50 rounded-xl p-3 sm:p-4 mb-4 sm:mb-6 border border-gray-600">
                    <div className="text-gray-400 text-xs sm:text-sm uppercase tracking-wider mb-1">Current Bid</div>
                    <div className="text-3xl sm:text-4xl font-bold text-green-400">₹{currentBid.toLocaleString('en-IN')}</div>
                    {highestBid && (
                      <div className="mt-1.5 sm:mt-2 text-white text-base sm:text-lg">
                        Leading: <span className="text-yellow-400 font-bold">{highestBid.team_name}</span>
                      </div>
                    )}
                    <div className="mt-2.5 sm:mt-3 pt-2.5 sm:pt-3 border-t border-gray-600 flex justify-between text-xs sm:text-sm">
                      <span className="text-gray-400">Base Price:</span>
                      <span className="text-white">₹{currentPlayer.base_price?.toLocaleString('en-IN')}</span>
                    </div>
                  </div>

                  <div className="mt-auto w-full grid grid-cols-2 lg:grid-cols-1 gap-2">
                    {/* SOLD — warns if no bid placed yet */}
                    <button
                      onClick={() => {
                        if (!highestBid) {
                          if (!confirm('No bid has been placed yet. Are you sure you want to mark as SOLD?')) return;
                        }
                        handleMarkPlayer('SOLD');
                      }}
                      disabled={isMarkingPlayer}
                      className={`w-full py-2.5 sm:py-3 rounded-lg font-bold text-sm sm:text-lg shadow-lg sm:transform sm:hover:scale-105 transition-all disabled:opacity-50 disabled:cursor-not-allowed truncate px-2 ${highestBid
                          ? 'bg-green-600 hover:bg-green-700 text-white'
                          : 'bg-orange-600 hover:bg-orange-700 text-white'
                        }`}
                      title={highestBid ? `Sell to ${highestBid.team_name}` : 'No bid placed yet — click to force SOLD'}
                    >
                      {isMarkingPlayer ? '⏳ Selling...' : (highestBid ? `SOLD → ${highestBid.team_name}` : '⚠ SOLD (no bid)')}
                    </button>
                    <button
                      onClick={() => handleMarkPlayer('UNSOLD')}
                      disabled={isMarkingPlayer}
                      className="w-full py-2.5 sm:py-3 bg-red-600 hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-lg font-bold text-sm sm:text-lg shadow-lg sm:transform sm:hover:scale-105 transition-transform"
                    >
                      {isMarkingPlayer ? '⏳ Processing...' : 'UNSOLD'}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-start h-full text-gray-400 p-4 text-center overflow-y-auto custom-scrollbar">
                  <div className="flex items-center gap-3 mb-3">
                    <span className="text-4xl">🏏</span>
                    <div className="text-left">
                      <p className="text-lg font-bold text-white">No Player Loaded</p>
                      <p className="text-xs text-gray-400">Search or select a player below to start live bidding</p>
                    </div>
                  </div>

                  <div className="w-full max-w-md flex flex-col gap-2.5">
                    {/* Search Input */}
                    <div className="relative">
                      <span className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-gray-400 text-sm">
                        🔍
                      </span>
                      <input
                        type="text"
                        value={consolePlayerSearch}
                        onChange={(e) => {
                          const val = e.target.value;
                          setConsolePlayerSearch(val);
                          const matches = getFilteredPlayersForLoad(val);
                          if (matches.length === 1) {
                            setSelectedPlayerId(matches[0].id.toString());
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            const matches = getFilteredPlayersForLoad(consolePlayerSearch);
                            if (matches.length === 1) {
                              handleLoadPlayer(matches[0].id);
                            } else if (selectedPlayerId) {
                              handleLoadPlayer(selectedPlayerId);
                            }
                          }
                        }}
                        placeholder="Search player by name, #serial, or role..."
                        className="w-full pl-9 pr-8 py-2 bg-gray-700/90 border border-gray-600 rounded-lg text-white placeholder-gray-400 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 transition-all"
                      />
                      {consolePlayerSearch && (
                        <button
                          onClick={() => setConsolePlayerSearch('')}
                          className="absolute inset-y-0 right-0 pr-2.5 flex items-center text-gray-400 hover:text-white text-xs"
                          title="Clear search"
                        >
                          ✕
                        </button>
                      )}
                    </div>

                    {/* Filtered Players Scrollable List */}
                    <div className="bg-gray-800/80 rounded-lg border border-gray-700 p-2 max-h-64 overflow-y-auto custom-scrollbar text-left space-y-1.5">
                      <div className="text-[11px] text-gray-400 px-1 pb-1 border-b border-gray-700/60 flex justify-between items-center">
                        <span>
                          {getFilteredPlayersForLoad(consolePlayerSearch).length === 0
                            ? 'No matching players'
                            : `Available Players (${getFilteredPlayersForLoad(consolePlayerSearch).length} of ${availablePlayersToLoad.length})`}
                        </span>
                        <span className="text-[10px] text-gray-500">1-click to load</span>
                      </div>

                      {getFilteredPlayersForLoad(consolePlayerSearch).length > 0 ? (
                        getFilteredPlayersForLoad(consolePlayerSearch).map((player) => (
                          <div
                            key={player.id}
                            className={`p-2 rounded-lg border flex items-center justify-between gap-2 transition-all ${String(selectedPlayerId) === String(player.id)
                                ? 'bg-blue-900/40 border-blue-500'
                                : 'bg-gray-700/40 border-gray-700 hover:bg-gray-700/80'
                              }`}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              {player.serial_number ? (
                                <span className="px-1.5 py-0.5 bg-blue-600/30 text-blue-300 font-mono text-xs rounded border border-blue-500/30 flex-shrink-0">
                                  #{player.serial_number}
                                </span>
                              ) : (
                                <span className="text-gray-500 text-xs">#—</span>
                              )}
                              <div className="min-w-0">
                                <div className="text-white text-xs font-semibold truncate flex items-center gap-1">
                                  {player.status === 'UNSOLD' && <span title="Unsold">🔄</span>}
                                  {player.was_unsold && <span title="Previously Unsold">⚠️</span>}
                                  <span className="truncate">{player.name}</span>
                                </div>
                                <div className="text-[11px] text-gray-400">
                                  {player.role} • ₹{player.base_price?.toLocaleString('en-IN')}
                                </div>
                              </div>
                            </div>

                            <button
                              onClick={() => {
                                setSelectedPlayerId(player.id.toString());
                                handleLoadPlayer(player.id);
                              }}
                              className="px-3 py-1 bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 text-white rounded text-xs font-bold shadow transition-all flex items-center gap-1 flex-shrink-0"
                            >
                              <span>▶</span> Load
                            </button>
                          </div>
                        ))
                      ) : (
                        <div className="py-6 text-center text-xs text-gray-500">
                          No players match "{consolePlayerSearch}"
                        </div>
                      )}
                    </div>

                    {/* Quick Dropdown Fallback */}
                    <div className="flex gap-2">
                      <select
                        value={selectedPlayerId}
                        onChange={(e) => setSelectedPlayerId(e.target.value)}
                        className="flex-1 px-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white text-xs focus:ring-2 focus:ring-blue-500 outline-none"
                      >
                        <option value="">Or pick from dropdown...</option>
                        {getFilteredPlayersForLoad(consolePlayerSearch).map(player => (
                          <option key={player.id} value={player.id}>
                            {player.status === 'UNSOLD' ? '🔄 ' : ''}{player.was_unsold ? '⚠️ ' : ''}{player.serial_number ? `#${player.serial_number} ` : ''}{player.name} - {player.role}
                          </option>
                        ))}
                      </select>
                      <button
                        onClick={() => handleLoadPlayer(selectedPlayerId)}
                        disabled={!selectedPlayerId}
                        className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed text-white rounded-lg text-xs font-bold transition-all"
                      >
                        Load
                      </button>
                    </div>

                    <button
                      onClick={() => setShowAdminBidding(false)}
                      className="w-full py-1.5 bg-gray-700 hover:bg-gray-600 text-gray-300 rounded-lg text-xs font-semibold transition-colors mt-1"
                    >
                      Back to Dashboard
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Right Column: Teams Grid */}
            <div className="flex-1 bg-gray-900 p-3 sm:p-6 lg:overflow-y-auto">
              {sortedTeamsWithShortcuts.length > 0 ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-4 gap-4">
                  {sortedTeamsWithShortcuts.map(({ team, shortcutKey }) => {
                    const {
                      playersBought,
                      maxAllowed,
                      maxBidAllowed,
                      baseBidPrice,
                      isSquadFull,
                      canAffordBase,
                      canAfford1,
                      canAfford2,
                    } = getTeamBidEligibility(team);

                    return (
                      <div key={team.id} className={`relative bg-gray-800 rounded-xl border-2 p-4 flex flex-col shadow-lg transition-all ${highestBid?.team_id === team.id ? 'border-green-500 shadow-green-500/20 ring-1 ring-green-500' : 'border-gray-700 hover:border-gray-500'
                        }`}>
                        {keyboardShortcutsEnabled && shortcutKey && (
                          <div
                            className={`absolute top-2.5 right-2.5 min-w-[26px] h-6 px-1.5 rounded-md font-mono text-xs font-black flex items-center justify-center border shadow-sm ${highestBid?.team_id === team.id
                              ? 'bg-green-500 text-gray-950 border-green-300'
                              : 'bg-emerald-500/20 text-emerald-300 border-emerald-400/50'
                              }`}
                            title={`Press '${shortcutKey}' for Base / +B1, Shift+'${shortcutKey}' for +B2`}
                          >
                            {shortcutKey}
                          </div>
                        )}
                        <div className="flex items-center gap-3 mb-3">
                          <div className="w-12 h-12 rounded-full bg-gray-700 flex items-center justify-center overflow-hidden border border-gray-600 shrink-0">
                            {team.logo ? (
                              <img src={getImageUrl(team.logo)} alt={team.name} className="w-full h-full object-cover" />
                            ) : (
                              <span className="text-xl font-bold text-gray-400">{team.name.charAt(0)}</span>
                            )}
                          </div>
                          <div className={`min-w-0 flex-1 ${keyboardShortcutsEnabled && shortcutKey ? 'pr-7' : ''}`}>
                            <div className="font-bold text-white text-lg truncate leading-tight" title={team.name}>{team.name}</div>
                            <div className="text-green-400 font-mono font-semibold">₹{team.budget?.toLocaleString('en-IN')}</div>
                            <div className="text-blue-400 text-xs font-bold mt-0.5">Players: {playersBought}/{maxAllowed}</div>
                            <div className="text-red-400 text-xs font-bold mt-0.5">
                              {isSquadFull ? (
                                <span className="text-red-500 font-extrabold">Squad Full (Max: ₹0)</span>
                              ) : (
                                <span>Max Bid: ₹{maxBidAllowed.toLocaleString('en-IN')}</span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="mt-auto grid grid-cols-3 gap-1.5">
                          <button
                            onClick={() => handleAdminPlaceBid(team.id, 'BASE')}
                            disabled={!currentPlayer || auctionState.status !== 'LIVE' || auctionState.biddingLocked || highestBid?.amount >= baseBidPrice || !canAffordBase}
                            className="px-2 py-2 bg-gray-700 hover:bg-gray-600 disabled:bg-gray-800 disabled:text-gray-600 disabled:cursor-not-allowed text-white rounded text-sm font-semibold transition-colors"
                            title={isSquadFull ? 'Squad is full' : !canAffordBase ? 'Exceeds max allowed bid' : 'Place base bid'}
                          >
                            Base
                          </button>
                          <button
                            onClick={() => handleAdminPlaceBid(team.id, 'INCREMENT', customBidIncrement)}
                            disabled={!currentPlayer || auctionState.status !== 'LIVE' || auctionState.biddingLocked || highestBid?.team_id === team.id || !canAfford1}
                            className={`px-2 py-2 rounded text-sm font-bold shadow-md transition-all transform active:scale-95 ${highestBid?.team_id === team.id
                                ? 'bg-green-600 text-white cursor-default'
                                : canAfford1
                                  ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                                  : 'bg-gray-700 text-gray-500 cursor-not-allowed'
                              }`}
                            title={highestBid?.team_id === team.id ? 'Leading bidder' : isSquadFull ? 'Squad full' : !canAfford1 ? 'Exceeds max allowed bid' : `+₹${parseInt(customBidIncrement).toLocaleString('en-IN')}`}
                          >
                            {highestBid?.team_id === team.id ? '✓ B1' : `+${(parseInt(customBidIncrement) / 1000).toFixed(parseInt(customBidIncrement) % 1000 === 0 ? 0 : 1)}k`}
                          </button>
                          <button
                            onClick={() => handleAdminPlaceBid(team.id, 'INCREMENT', customBidIncrement2)}
                            disabled={!currentPlayer || auctionState.status !== 'LIVE' || auctionState.biddingLocked || highestBid?.team_id === team.id || !canAfford2}
                            className={`px-2 py-2 rounded text-sm font-bold shadow-md transition-all transform active:scale-95 ${canAfford2 && highestBid?.team_id !== team.id
                                ? 'bg-blue-600 hover:bg-blue-500 text-white'
                                : 'bg-gray-700 text-gray-500 cursor-not-allowed'
                              }`}
                            title={isSquadFull ? 'Squad full' : !canAfford2 ? 'Exceeds max allowed bid' : `+₹${parseInt(customBidIncrement2).toLocaleString('en-IN')}`}
                          >
                            +{(parseInt(customBidIncrement2) / 1000).toFixed(parseInt(customBidIncrement2) % 1000 === 0 ? 0 : 1)}k
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="flex items-center justify-center h-full text-gray-500">
                  Loading teams...
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Trading Window Modal */}
      {showTradingModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="bg-gradient-to-br from-gray-800 to-gray-900 rounded-2xl p-6 max-w-3xl w-full max-h-[90vh] overflow-y-auto border-2 border-amber-500/50 shadow-2xl shadow-amber-500/10">
            <div className="flex justify-between items-center mb-6">
              <h2 className="text-2xl font-bold text-amber-400 flex items-center gap-2">🔄 Trading Window</h2>
              <button
                onClick={() => setShowTradingModal(false)}
                className="text-white hover:text-red-400 text-2xl font-bold"
              >
                ×
              </button>
            </div>

            {/* Window Status Toggle */}
            <div className="mb-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-gray-700/50 rounded-xl p-4 border border-gray-600">
              <div>
                <div className="text-white font-semibold">Trading Window Status</div>
                <div className={`text-sm font-bold ${tradingWindowOpen ? 'text-green-400' : 'text-gray-400'}`}>
                  {tradingWindowOpen ? '🟢 OPEN — Visible to all viewers' : '⚫ CLOSED'}
                </div>
              </div>
              <button
                onClick={tradingWindowOpen ? handleCloseTradingWindow : handleOpenTradingWindow}
                className={`px-6 py-2.5 rounded-lg font-bold text-sm transition-all shadow-md ${tradingWindowOpen
                  ? 'bg-red-600 hover:bg-red-700 text-white'
                  : 'bg-green-600 hover:bg-green-700 text-white'
                  }`}
              >
                {tradingWindowOpen ? 'Close Window' : 'Open Window'}
              </button>
            </div>

            {/* Trade Form (only when window is open) */}
            {tradingWindowOpen && (
              <div className="space-y-4">
                <div className="bg-gray-700/30 rounded-xl p-5 border border-gray-600 space-y-4">
                  <h3 className="text-lg font-bold text-white">Execute Trade</h3>

                  {/* Step 1: Select source team */}
                  <div>
                    <label className="block text-sm font-semibold text-gray-300 mb-1">Source Team (trading FROM)</label>
                    <select
                      value={tradeSelectedTeam}
                      onChange={(e) => {
                        setTradeSelectedTeam(e.target.value);
                        setTradeSelectedPlayer('');
                        setTradeTargetTeam('');
                        setTradeAmount('');
                      }}
                      className="w-full bg-gray-800 border border-gray-600 rounded-lg px-4 py-2.5 text-white focus:outline-none focus:border-amber-500"
                    >
                      <option value="">— Select Source Team —</option>
                      {teams.filter(t => players.some(p => p.status === 'SOLD' && p.sold_to_team === t.id)).map(t => (
                        <option key={t.id} value={t.id}>{t.name}</option>
                      ))}
                    </select>
                  </div>

                  {/* Step 2: Select player from that team */}
                  {tradeSelectedTeam && (
                    <div>
                      <label className="block text-sm font-semibold text-gray-300 mb-1">Player to Trade</label>
                      <select
                        value={tradeSelectedPlayer}
                        onChange={(e) => {
                          setTradeSelectedPlayer(e.target.value);
                          const p = players.find(pl => pl.id === parseInt(e.target.value));
                          if (p) setTradeAmount(p.sold_price?.toString() || '0');
                        }}
                        className="w-full bg-gray-800 border border-gray-600 rounded-lg px-4 py-2.5 text-white focus:outline-none focus:border-amber-500"
                      >
                        <option value="">— Select Player —</option>
                        {soldPlayersForTeam.map(p => (
                          <option key={p.id} value={p.id}>{p.name} ({p.role}) — Sold ₹{p.sold_price?.toLocaleString('en-IN')}</option>
                        ))}
                      </select>
                    </div>
                  )}

                  {/* Step 3: Select target team */}
                  {tradeSelectedPlayer && (
                    <div>
                      <label className="block text-sm font-semibold text-gray-300 mb-1">Target Team (trading TO)</label>
                      <select
                        value={tradeTargetTeam}
                        onChange={(e) => setTradeTargetTeam(e.target.value)}
                        className="w-full bg-gray-800 border border-gray-600 rounded-lg px-4 py-2.5 text-white focus:outline-none focus:border-amber-500"
                      >
                        <option value="">— Select Target Team —</option>
                        {availableTargetTeams.map(t => (
                          <option key={t.id} value={t.id}>{t.name} (Purse: ₹{t.budget?.toLocaleString('en-IN')})</option>
                        ))}
                      </select>
                    </div>
                  )}

                  {/* Step 4: Trade amount */}
                  {tradeTargetTeam && (
                    <div>
                      <label className="block text-sm font-semibold text-gray-300 mb-1">Trade Amount (₹)</label>
                      <input
                        type="number"
                        value={tradeAmount}
                        onChange={(e) => setTradeAmount(e.target.value)}
                        className="w-full bg-gray-800 border border-gray-600 rounded-lg px-4 py-2.5 text-white focus:outline-none focus:border-amber-500"
                        placeholder="Amount to deduct from target purse"
                      />
                      <p className="text-xs text-gray-400 mt-1">This amount will be deducted from the target team's purse and added to the source team's purse.</p>
                    </div>
                  )}

                  {/* Execute Button */}
                  {tradeTargetTeam && tradeAmount && (
                    <button
                      onClick={handleExecuteTrade}
                      disabled={executingTrade}
                      className="w-full py-3 bg-gradient-to-r from-amber-500 to-orange-600 hover:from-amber-600 hover:to-orange-700 text-white rounded-xl font-bold text-lg transition-all shadow-lg disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {executingTrade ? 'Executing...' : '⚡ Execute Trade'}
                    </button>
                  )}
                </div>

                {/* Recent Trades */}
                {tradingTrades.length > 0 && (
                  <div className="bg-gray-700/30 rounded-xl p-5 border border-gray-600">
                    <h3 className="text-lg font-bold text-white mb-3">Recent Trades</h3>
                    <div className="space-y-2 max-h-60 overflow-y-auto">
                      {tradingTrades.map((trade, idx) => (
                        <div key={idx} className="flex items-center justify-between bg-gray-800/50 rounded-lg px-4 py-3 border border-gray-700">
                          <div className="flex items-center gap-3">
                            <span className="text-amber-400 font-bold">{trade.player_name}</span>
                            <span className="text-red-400 line-through text-sm">{trade.from_team_name}</span>
                            <span className="text-gray-500">→</span>
                            <span className="text-green-400 font-semibold">{trade.to_team_name}</span>
                          </div>
                          <span className="text-yellow-300 font-mono font-bold">₹{parseFloat(trade.amount).toLocaleString('en-IN')}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Broadcast Control Modal ───────────────────────────────────────── */}
      {showBroadcastControl && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={() => setShowBroadcastControl(false)} />
          <div className="relative w-full max-w-lg bg-gray-900 border border-violet-500/40 rounded-2xl shadow-2xl overflow-hidden">
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-5 border-b border-white/10 bg-gradient-to-r from-violet-900/40 to-transparent">
              <div>
                <h3 className="text-white font-black text-xl flex items-center gap-2">🎨 Broadcast Control</h3>
                <p className="text-violet-300 text-xs mt-0.5 font-semibold uppercase tracking-widest">Theme & Host Screen Display</p>
              </div>
              <button onClick={() => setShowBroadcastControl(false)}
                className="p-2 hover:bg-white/10 rounded-xl text-white/60 hover:text-white transition-all">
                ✕
              </button>
            </div>

            <div className="p-6 space-y-6 max-h-[75vh] overflow-y-auto">

              {/* ── Section A: Theme ── */}
              <div>
                <p className="text-white/50 text-xs font-black uppercase tracking-[0.3em] mb-3">Theme</p>
                <div className="grid grid-cols-2 gap-3">
                  {Object.values(THEMES).map(t => {
                    const isActive = broadcastTheme === t.key;
                    return (
                      <button
                        key={t.key}
                        onClick={() => setBroadcastTheme(t.key)}
                        className={`relative flex items-center gap-3 px-4 py-3 rounded-xl border-2 transition-all text-left ${isActive
                            ? 'border-violet-400 bg-violet-500/20 scale-[1.02]'
                            : 'border-white/10 bg-white/5 hover:border-white/30 hover:bg-white/8'
                          }`}
                      >
                        {/* Colour swatch */}
                        <span
                          className="w-6 h-6 rounded-full border-2 border-white/20 shrink-0 shadow-lg"
                          style={{ background: t.accent }}
                        />
                        <div className="min-w-0">
                          <div className="text-white font-bold text-sm truncate">{t.name}</div>
                          <div className="text-white/40 text-[10px]">{t.description}</div>
                        </div>
                        {isActive && (
                          <span className="absolute top-2 right-2 text-violet-300 text-xs">✓</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* ── Section B: Host Display Mode ── */}
              <div>
                <p className="text-white/50 text-xs font-black uppercase tracking-[0.3em] mb-3">Host Screen Display</p>
                <div className="flex flex-col gap-2">
                  {[
                    { mode: 'main', icon: '🎬', label: 'Main', desc: 'Player card, image & live bids' },
                    { mode: 'purse', icon: '💰', label: 'Purse', desc: 'All team budgets & spending' },
                    { mode: 'teams', icon: '🏆', label: 'Teams', desc: 'Team squads with bought players' },
                    { mode: 'topplayers', icon: '🥇', label: 'Elite Leaderboard', desc: 'Top sold players ranked by price' },
                  ].map(({ mode, icon, label, desc }) => {
                    const isActive = broadcastDisplayMode === mode;
                    return (
                      <button
                        key={mode}
                        onClick={() => setBroadcastDisplayMode(mode)}
                        className={`flex items-center gap-4 px-4 py-3 rounded-xl border-2 transition-all text-left ${isActive
                            ? 'border-violet-400 bg-violet-500/20'
                            : 'border-white/10 bg-white/5 hover:border-white/30'
                          }`}
                      >
                        <span className="text-2xl">{icon}</span>
                        <div className="flex-1">
                          <div className="text-white font-bold">{label}</div>
                          <div className="text-white/40 text-xs">{desc}</div>
                        </div>
                        {isActive && <span className="text-violet-300 font-bold">✓</span>}
                      </button>
                    );
                  })}
                </div>

                {/* Top 5 / Top 10 toggle — only visible when Elite Leaderboard is selected */}
                {broadcastDisplayMode === 'topplayers' && (
                  <div className="mt-3 p-3 bg-white/5 border border-white/10 rounded-xl">
                    <p className="text-white/50 text-[10px] font-black uppercase tracking-widest mb-2">Show Top</p>
                    <div className="flex gap-2">
                      {[5, 10].map(n => (
                        <button
                          key={n}
                          onClick={() => setBroadcastTopCount(n)}
                          className={`flex-1 py-2 rounded-lg font-black text-sm border-2 transition-all ${broadcastTopCount === n
                              ? 'border-yellow-400 bg-yellow-400/20 text-yellow-300'
                              : 'border-white/10 bg-white/5 text-white/50 hover:border-white/30'
                            }`}
                        >
                          Top {n}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* ── Section C: Player Card Details (A / C / S) ── */}
              <div className="pt-4 border-t border-white/10">
                <div className="flex items-center justify-between mb-1">
                  <p className="text-white/50 text-xs font-black uppercase tracking-[0.3em]">Player Card Details</p>
                  <span className="text-[10px] font-bold text-violet-400 uppercase tracking-widest bg-violet-500/10 px-2.5 py-0.5 rounded-full border border-violet-500/30">
                    Global Sync
                  </span>
                </div>
                <p className="text-white/40 text-xs mb-3">Controls what attributes are visible on Host (all themes), Overlay, Live &amp; Owner screens</p>
                <div className="grid grid-cols-3 gap-2.5">
                  {[
                    { key: 'showAge', letter: 'A', label: 'Age', icon: '🎂', value: showAge },
                    { key: 'showCategory', letter: 'C', label: 'Category', icon: '🏷️', value: showCategory },
                    { key: 'showSerialNo', letter: 'S', label: 'Serial No', icon: '#️⃣', value: showSerialNo },
                  ].map(({ key, letter, label, icon, value }) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => handleUiToggle(key, !value)}
                      className={`relative flex flex-col items-center justify-between p-3.5 rounded-xl border-2 transition-all ${
                        value
                          ? 'border-yellow-400 bg-yellow-400/15 text-white shadow-[0_0_15px_rgba(250,204,21,0.2)]'
                          : 'border-white/10 bg-white/5 text-white/40 hover:border-white/25 hover:bg-white/8'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 mb-1.5">
                        <span className="text-base">{icon}</span>
                        <span className={`text-[11px] font-black px-1.5 py-0.5 rounded font-mono ${value ? 'bg-yellow-400 text-black font-extrabold' : 'bg-white/10 text-white/50'}`}>
                          {letter}
                        </span>
                      </div>
                      <span className="text-xs font-bold truncate mb-2.5">{label}</span>
                      <div className={`w-11 h-6 rounded-full relative transition-colors duration-200 ${value ? 'bg-yellow-400' : 'bg-white/20'}`}>
                        <div className={`absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-all duration-200 ${value ? 'left-[22px]' : 'left-0.5'}`} />
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              {/* ── Section D: Export Team PDF ── */}
              <div className="pt-4 border-t border-white/10">
                <p className="text-white/50 text-xs font-black uppercase tracking-[0.3em] mb-3">Export</p>
                <button
                  onClick={() => { setShowPdfModal(true); }}
                  className="w-full flex items-center gap-3 px-4 py-3 rounded-xl border-2 border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 hover:border-emerald-400/60 transition-all text-left"
                >
                  <span className="text-2xl">📄</span>
                  <div className="flex-1">
                    <div className="text-white font-bold">Export Team PDF</div>
                    <div className="text-white/40 text-xs">Beautiful team-wise player list PDF</div>
                  </div>
                  <span className="text-emerald-400 text-xs font-bold">↗</span>
                </button>
                <button
                  onClick={() => { setShowPlayerListPdfModal(true); }}
                  className="mt-2.5 w-full flex items-center gap-3 px-4 py-3 rounded-xl border-2 border-blue-500/40 bg-blue-500/10 hover:bg-blue-500/20 hover:border-blue-400/60 transition-all text-left"
                >
                  <span className="text-2xl">📋</span>
                  <div className="flex-1">
                    <div className="text-white font-bold">Player List</div>
                    <div className="text-white/40 text-xs">Auction player list PDF</div>
                  </div>
                  <span className="text-blue-400 text-xs font-bold">↗</span>
                </button>
              </div>

              {/* ── Save message ── */}
              {broadcastSaveMsg && (
                <div className={`text-center text-sm font-bold px-4 py-2 rounded-lg ${broadcastSaveMsg.startsWith('✓') ? 'bg-green-500/20 text-green-400 border border-green-500/30' : 'bg-red-500/20 text-red-400'
                  }`}>
                  {broadcastSaveMsg}
                </div>
              )}

              {/* ── Save Button ── */}
              <div className="flex gap-3 pt-2 border-t border-white/10">
                <button
                  onClick={async () => {
                    setBroadcastSaving(true);
                    setBroadcastSaveMsg('');
                    try {
                      await adminService.updateBroadcastConfig({
                        theme: broadcastTheme,
                        hostDisplayMode: broadcastDisplayMode,
                        topPlayersCount: broadcastTopCount,
                      });
                      setBroadcastSaveMsg('✓ Applied live to host screen & overlay!');
                      setTimeout(() => setBroadcastSaveMsg(''), 3000);
                    } catch (err) {
                      setBroadcastSaveMsg('⚠ Failed to save. Try again.');
                    } finally {
                      setBroadcastSaving(false);
                    }
                  }}
                  disabled={broadcastSaving}
                  className="flex-1 bg-gradient-to-r from-violet-600 to-purple-600 hover:from-violet-500 hover:to-purple-500 disabled:opacity-50 text-white font-black uppercase tracking-widest py-3 rounded-xl transition-all shadow-lg"
                >
                  {broadcastSaving ? 'Applying…' : '⚡ Apply Live'}
                </button>
                <button
                  onClick={() => setShowBroadcastControl(false)}
                  className="px-5 bg-white/5 text-white/70 font-bold rounded-xl hover:bg-white/10 transition-colors border border-white/10"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* ─────────────────────────────────────────────────────────────────────── */}

      {/* Silent Image Preloader */}
      <div style={{ display: 'none' }}>
        {players.filter(p => (p.status === 'AVAILABLE' || p.status === 'UNSOLD') && (p.thumb_url || p.image)).map(player => (
          <img key={`preload-${player.id}`} src={getImageUrl(player.thumb_url || player.image)} alt="" />
        ))}
      </div>

      {/* Non-blocking Sale Toast Notification */}
      {saleToast && (
        <div className="fixed top-4 left-4 right-4 sm:top-6 sm:left-auto sm:right-6 sm:max-w-md z-50 bg-gradient-to-r from-emerald-600 to-green-700 text-white px-4 sm:px-6 py-3 sm:py-3.5 rounded-xl shadow-2xl text-sm sm:text-base font-bold border-2 border-emerald-400 flex items-center justify-center sm:justify-start gap-2 transform transition-all animate-bounce">
          <span>🏏</span>
          <span>{saleToast}</span>
        </div>
      )}

      {/* Image Preview Modal */}
      {previewImage && (
        <ImageModal src={previewImage} alt="Player" onClose={() => setPreviewImage(null)} />
      )}

      {/* ── PDF Export Modal ─────────────────────────────────────────────── */}
      {showPdfModal && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/85 backdrop-blur-sm" onClick={() => { if (!pdfExporting) setShowPdfModal(false); }} />
          <div className="relative w-full max-w-md bg-gray-900 border border-emerald-500/40 rounded-2xl shadow-2xl overflow-hidden">
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-5 border-b border-white/10 bg-gradient-to-r from-emerald-900/40 to-transparent">
              <div>
                <h3 className="text-white font-black text-xl flex items-center gap-2">📄 Export Team PDF</h3>
                <p className="text-emerald-300 text-xs mt-0.5 font-semibold uppercase tracking-widest">Beautiful Team-wise Player List</p>
              </div>
              <button
                onClick={() => { if (!pdfExporting) setShowPdfModal(false); }}
                className="p-2 hover:bg-white/10 rounded-xl text-white/60 hover:text-white transition-all"
              >✕</button>
            </div>

            <div className="p-6 space-y-5">
              {/* Tournament Name */}
              <div>
                <label className="block text-white/60 text-xs font-black uppercase tracking-widest mb-2">
                  Tournament Name
                </label>
                <input
                  type="text"
                  value={pdfTournamentName}
                  onChange={e => setPdfTournamentName(e.target.value)}
                  placeholder="e.g. IPL 2025 Mini Auction"
                  className="w-full bg-white/5 border border-white/15 rounded-xl px-4 py-3 text-white placeholder-white/30 text-sm focus:outline-none focus:border-emerald-400/60 transition-colors"
                />
              </div>

              {/* PDF Style */}
              <div>
                <label className="block text-white/60 text-xs font-black uppercase tracking-widest mb-3">
                  PDF Style
                </label>
                <div className="flex gap-3">
                  <button
                    onClick={() => setPdfMode('normal')}
                    className={`flex-1 flex items-center gap-2 px-4 py-3 rounded-xl border-2 transition-all text-left ${pdfMode === 'normal'
                        ? 'border-emerald-400 bg-emerald-500/20 text-emerald-300'
                        : 'border-white/10 bg-white/5 text-white/50 hover:border-white/30'
                      }`}
                  >
                    <span className="text-lg">📋</span>
                    <div>
                      <div className="font-bold text-sm">Normal</div>
                      <div className="text-[10px] opacity-60">Table-style dossier</div>
                    </div>
                    {pdfMode === 'normal' && <span className="ml-auto text-emerald-300 font-bold">✓</span>}
                  </button>
                  <button
                    onClick={() => setPdfMode('professional')}
                    className={`flex-1 flex items-center gap-2 px-4 py-3 rounded-xl border-2 transition-all text-left ${pdfMode === 'professional'
                        ? 'border-yellow-400 bg-yellow-500/20 text-yellow-300'
                        : 'border-white/10 bg-white/5 text-white/50 hover:border-white/30'
                      }`}
                  >
                    <span className="text-lg">🏆</span>
                    <div>
                      <div className="font-bold text-sm">Professional</div>
                      <div className="text-[10px] opacity-60">IPL-style photo cards</div>
                    </div>
                    {pdfMode === 'professional' && <span className="ml-auto text-yellow-300 font-bold">✓</span>}
                  </button>
                </div>
              </div>

              {/* Include Bid Price — only shown for Normal mode */}
              {pdfMode === 'normal' && (
                <div>
                  <label className="block text-white/60 text-xs font-black uppercase tracking-widest mb-3">
                    Bid Price
                  </label>
                  <div className="flex gap-3">
                    <button
                      onClick={() => setPdfIncludePrice(true)}
                      className={`flex-1 flex items-center gap-2 px-4 py-3 rounded-xl border-2 transition-all text-left ${pdfIncludePrice
                          ? 'border-emerald-400 bg-emerald-500/20 text-emerald-300'
                          : 'border-white/10 bg-white/5 text-white/50 hover:border-white/30'
                        }`}
                    >
                      <span className="text-lg">💰</span>
                      <div>
                        <div className="font-bold text-sm">Include</div>
                        <div className="text-[10px] opacity-60">Show sold price</div>
                      </div>
                      {pdfIncludePrice && <span className="ml-auto text-emerald-300 font-bold">✓</span>}
                    </button>
                    <button
                      onClick={() => setPdfIncludePrice(false)}
                      className={`flex-1 flex items-center gap-2 px-4 py-3 rounded-xl border-2 transition-all text-left ${!pdfIncludePrice
                          ? 'border-rose-400 bg-rose-500/20 text-rose-300'
                          : 'border-white/10 bg-white/5 text-white/50 hover:border-white/30'
                        }`}
                    >
                      <span className="text-lg">🚫</span>
                      <div>
                        <div className="font-bold text-sm">Exclude</div>
                        <div className="text-[10px] opacity-60">Hide sold price</div>
                      </div>
                      {!pdfIncludePrice && <span className="ml-auto text-rose-300 font-bold">✓</span>}
                    </button>
                  </div>
                </div>
              )}

              {/* Professional note */}
              {pdfMode === 'professional' && (
                <p className="text-yellow-400/60 text-xs text-center bg-yellow-400/5 border border-yellow-400/20 rounded-xl px-4 py-2.5">
                  🏆 IPL-style portrait cards · Cover page · Photo grid · EzAuction branding
                </p>
              )}

              {/* Normal mode theme note */}
              {pdfMode === 'normal' && (
                <p className="text-white/30 text-xs text-center">
                  PDF theme will match the currently selected broadcast theme ({THEMES[broadcastTheme]?.name || broadcastTheme})
                </p>
              )}

              {/* Action buttons */}
              <div className="flex gap-3 pt-2 border-t border-white/10">
                <button
                  disabled={pdfExporting}
                  onClick={async () => {
                    setPdfExporting(true);
                    try {
                      const teamSquads = await adminService.getTeamSquads();

                      if (pdfMode === 'professional') {
                        await generateProfessionalTeamPDF({
                          tournamentName: pdfTournamentName.trim(),
                          teamSquads: teamSquads || [],
                          getImageUrl,
                        });
                      } else {
                        await generateTeamPDF({
                          tournamentName: pdfTournamentName.trim(),
                          includeBidPrice: pdfIncludePrice,
                          themeKey: broadcastTheme,
                          teamSquads: teamSquads || [],
                          getImageUrl,
                        });
                      }

                      setShowPdfModal(false);
                      setPdfTournamentName('');
                    } catch (err) {
                      console.error('PDF export failed:', err);
                      alert('PDF export failed. Please try again.');
                    } finally {
                      setPdfExporting(false);
                    }
                  }}
                  className={`flex-1 disabled:opacity-50 text-white font-black uppercase tracking-widest py-3 rounded-xl transition-all shadow-lg flex items-center justify-center gap-2 ${
                    pdfMode === 'professional'
                      ? 'bg-gradient-to-r from-yellow-600 to-amber-600 hover:from-yellow-500 hover:to-amber-500'
                      : 'bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500'
                  }`}
                >
                  {pdfExporting ? (
                    <><span className="animate-spin">⏳</span> Generating…</>
                  ) : (
                    <><span>{pdfMode === 'professional' ? '🏆' : '📥'}</span> Export {pdfMode === 'professional' ? 'IPL PDF' : 'PDF'}</>
                  )}
                </button>
                <button
                  onClick={() => { if (!pdfExporting) setShowPdfModal(false); }}
                  disabled={pdfExporting}
                  className="px-5 bg-white/5 text-white/70 font-bold rounded-xl hover:bg-white/10 transition-colors border border-white/10 disabled:opacity-40"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* ─────────────────────────────────────────────────────────────────────── */}

      {/* ── Player List PDF Export Modal ───────────────────────────────────────── */}
      {showPlayerListPdfModal && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/85 backdrop-blur-sm" onClick={() => { if (!playerListPdfExporting) setShowPlayerListPdfModal(false); }} />
          <div className="relative w-full max-w-md max-h-[90vh] overflow-y-auto bg-gray-900 border border-blue-500/40 rounded-2xl shadow-2xl">
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-white/10 bg-white/5 sticky top-0 z-10 backdrop-blur-md">
              <div>
                <h3 className="text-white font-black text-xl flex items-center gap-2">📋 Player List PDF</h3>
                <p className="text-white/40 text-xs mt-0.5">{players.length} Players</p>
              </div>
              <button
                onClick={() => { if (!playerListPdfExporting) setShowPlayerListPdfModal(false); }}
                className="w-8 h-8 rounded-lg bg-white/10 hover:bg-white/20 text-white/70 flex items-center justify-center text-sm font-bold transition-colors"
              >✕</button>
            </div>

            <div className="p-6 space-y-5">
              {/* Tournament Name */}
              <div>
                <label className="text-white/60 text-xs font-bold uppercase tracking-wider block mb-2">
                  Tournament Name
                </label>
                <input
                  type="text"
                  value={playerListTournamentName}
                  onChange={e => setPlayerListTournamentName(e.target.value)}
                  placeholder="Tournament Name"
                  className="w-full px-4 py-3 bg-white/5 border border-white/15 rounded-xl text-white text-sm placeholder-white/25 focus:outline-none focus:border-blue-400 transition-colors"
                />
              </div>

              {/* Left & Right Logos */}
              <div className="grid grid-cols-2 gap-3">
                {/* Left Logo */}
                <div className="p-3 rounded-xl bg-white/5 border border-white/10">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-white/60 text-xs font-bold uppercase tracking-wider">Left Logo</span>
                    {playerListLeftLogo && (
                      <button
                        type="button"
                        onClick={() => setPlayerListLeftLogo(null)}
                        className="text-rose-400 hover:text-rose-300 text-xs font-bold"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                  <label className="block cursor-pointer">
                    <div className="h-20 rounded-lg border border-dashed border-white/20 bg-black/30 hover:border-blue-400/60 transition-colors flex items-center justify-center overflow-hidden p-2">
                      {playerListLeftLogo ? (
                        <img src={playerListLeftLogo} alt="Left Logo" className="max-h-full max-w-full object-contain" />
                      ) : (
                        <span className="text-white/40 text-xs text-center">+ Upload</span>
                      )}
                    </div>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={e => { handlePlayerListLogoUpload(e, setPlayerListLeftLogo); e.target.value = ''; }}
                      className="hidden"
                    />
                  </label>
                </div>

                {/* Right Logo */}
                <div className="p-3 rounded-xl bg-white/5 border border-white/10">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-white/60 text-xs font-bold uppercase tracking-wider">Right Logo</span>
                    {playerListRightLogo && (
                      <button
                        type="button"
                        onClick={() => setPlayerListRightLogo(null)}
                        className="text-rose-400 hover:text-rose-300 text-xs font-bold"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                  <label className="block cursor-pointer">
                    <div className="h-20 rounded-lg border border-dashed border-white/20 bg-black/30 hover:border-blue-400/60 transition-colors flex items-center justify-center overflow-hidden p-2">
                      {playerListRightLogo ? (
                        <img src={playerListRightLogo} alt="Right Logo" className="max-h-full max-w-full object-contain" />
                      ) : (
                        <span className="text-white/40 text-xs text-center">+ Upload</span>
                      )}
                    </div>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={e => { handlePlayerListLogoUpload(e, setPlayerListRightLogo); e.target.value = ''; }}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>

              {/* Sorting Option */}
              <div>
                <label className="text-white/60 text-xs font-bold uppercase tracking-wider block mb-2">
                  Sort By
                </label>
                <div className="flex gap-3">
                  <button
                    type="button"
                    onClick={() => setPlayerListSortBy('serial')}
                    className={`flex-1 flex items-center gap-2 px-4 py-3 rounded-xl border-2 transition-all text-left ${playerListSortBy === 'serial'
                      ? 'border-blue-400 bg-blue-500/15 text-white'
                      : 'border-white/10 bg-white/5 text-white/50 hover:border-white/25'
                      }`}
                  >
                    <span className="text-lg">🔢</span>
                    <div className="font-bold text-sm">Serial No.</div>
                    {playerListSortBy === 'serial' && <span className="ml-auto text-blue-300 font-bold">✓</span>}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPlayerListSortBy('alphabetical')}
                    className={`flex-1 flex items-center gap-2 px-4 py-3 rounded-xl border-2 transition-all text-left ${playerListSortBy === 'alphabetical'
                      ? 'border-blue-400 bg-blue-500/15 text-white'
                      : 'border-white/10 bg-white/5 text-white/50 hover:border-white/25'
                      }`}
                  >
                    <span className="text-lg">🔤</span>
                    <div className="font-bold text-sm">Alphabetical</div>
                    {playerListSortBy === 'alphabetical' && <span className="ml-auto text-blue-300 font-bold">✓</span>}
                  </button>
                </div>
              </div>

              {/* Actions */}
              <div className="flex gap-3 pt-1">
                <button
                  disabled={playerListPdfExporting}
                  onClick={async () => {
                    setPlayerListPdfExporting(true);
                    try {
                      await generatePlayerListPDF({
                        tournamentName: playerListTournamentName.trim(),
                        leftLogoDataUrl: playerListLeftLogo,
                        rightLogoDataUrl: playerListRightLogo,
                        sortBy: playerListSortBy,
                        themeKey: broadcastTheme,
                        players,
                        getImageUrl,
                      });
                      setShowPlayerListPdfModal(false);
                    } catch (err) {
                      console.error('Player List PDF export failed:', err);
                      alert('Player List PDF export failed. Please try again.');
                    } finally {
                      setPlayerListPdfExporting(false);
                    }
                  }}
                  className="flex-1 py-3 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white font-black rounded-xl transition-all shadow-lg flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {playerListPdfExporting ? (
                    <><span className="animate-spin inline-block">⏳</span> Generating PDF...</>
                  ) : (
                    <><span>📥</span> Generate Player List</>
                  )}
                </button>
                <button
                  onClick={() => { if (!playerListPdfExporting) setShowPlayerListPdfModal(false); }}
                  disabled={playerListPdfExporting}
                  className="px-5 bg-white/5 text-white/70 font-bold rounded-xl hover:bg-white/10 transition-colors border border-white/10 disabled:opacity-40"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* ─────────────────────────────────────────────────────────────────────── */}

      {/* ── Player Registration Requests Modal ─────────────────────────────── */}
      <PlayerRequestsModal
        isOpen={showPlayerRequests}
        onClose={() => setShowPlayerRequests(false)}
        auctionName={auctionId}
        fetchRequests={() => adminService.getPlayerRequests()}
        onAcceptRequest={async (reqId, overrides) => {
          await adminService.acceptPlayerRequest(reqId, overrides);
          loadPlayers();
        }}
        onAcceptAll={async () => {
          await adminService.acceptAllPlayerRequests();
          loadPlayers();
        }}
        onRejectRequest={(reqId) => adminService.rejectPlayerRequest(reqId)}
        onCountsChange={(cnt) => setPendingRequestsCount(cnt)}
        socketRefreshTrigger={requestsRefreshKey}
      />

    </div>
  );
}

export default AdminDashboard;
