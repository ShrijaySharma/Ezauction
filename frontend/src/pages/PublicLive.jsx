import React, { useState, useEffect, useRef } from 'react';
import { useParams } from 'react-router-dom';
import { io } from 'socket.io-client';
import { getSocketUrl, setCurrentAuctionId, getCurrentAuctionId } from '../config';
import { getPublicPlayers, getPublicTeams, getPublicBroadcastConfig } from '../services/public';
import { getImageUrl } from '../utils/imageUtils';
import TradingWindowBanner from '../components/TradingWindowBanner';
import ImageModal from '../components/ImageModal';

function PublicLive() {
    const { auctionId: routeAuctionId } = useParams();
    const auctionId = routeAuctionId || getCurrentAuctionId();

    const [viewMode, setViewMode] = useState('live'); // 'live' or 'catalog'

    // Live Auction State
    const [socket, setSocket] = useState(null);
    const [currentPlayer, setCurrentPlayer] = useState(null);
    const [highestBid, setHighestBid] = useState(null);
    const [currentBid, setCurrentBid] = useState(0);
    const [bidFlash, setBidFlash] = useState(false);
    const [leadingTeam, setLeadingTeam] = useState(null);
    const [auctionStatus, setAuctionStatus] = useState('STOPPED');

    // Catalog State
    const [players, setPlayers] = useState([]);
    const [teams, setTeams] = useState([]);
    const [filterRole, setFilterRole] = useState('All');
    const [filterStatus, setFilterStatus] = useState('All');
    const [searchQuery, setSearchQuery] = useState('');
    const [sortBy, setSortBy] = useState('name'); // 'name' or 'number'
    const [showSortMenu, setShowSortMenu] = useState(false);
    const sortMenuRef = useRef(null);
    const [loadingCatalog, setLoadingCatalog] = useState(true);
    const [previewImage, setPreviewImage] = useState(null);
    const [selectedSquadTeamId, setSelectedSquadTeamId] = useState(null);

    useEffect(() => {
        const handleClickOutside = (event) => {
            if (sortMenuRef.current && !sortMenuRef.current.contains(event.target)) {
                setShowSortMenu(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
        };
    }, []);

    // Global display toggles synced from Admin
    const [showAge, setShowAge] = useState(true);
    const [showCategory, setShowCategory] = useState(true);
    const [showSerialNo, setShowSerialNo] = useState(true);

    useEffect(() => {
        if (auctionId) {
            setCurrentAuctionId(auctionId);
        }

        // --- WEBSOCKET CONNECTION ---
        const newSocket = io(getSocketUrl(auctionId), {
            transports: ['websocket', 'polling'],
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
            console.log('[Public Portal] Connected to live feed');
            newSocket.emit('request-info');
        });

        newSocket.on('reconnect', () => {
            newSocket.emit('request-info');
        });

        newSocket.on('player-loaded', (data) => {
            setCurrentPlayer(data.player);
            setHighestBid(null);
            setCurrentBid(data.player ? data.player.base_price : 0);
            setLeadingTeam(null);
            setAuctionStatus(data.player ? 'LIVE' : 'STOPPED');

            // Also update the local catalog if player loaded
            if (data.player) {
                setPlayers(prev => prev.map(p => p.id === data.player.id ? { ...p, status: 'AVAILABLE' } : p));
            }
        });

        newSocket.on('bid-placed', (data) => {
            if (data.bid) {
                setHighestBid(data.bid);
                setCurrentBid(data.bid.amount);
                setLeadingTeam(data.bid.team_name);
                flashBid();
            }
        });

        newSocket.on('bid-updated', (data) => {
            if (data.highestBid) {
                setHighestBid(data.highestBid);
                setCurrentBid(data.highestBid.amount);
                setLeadingTeam(data.highestBid.team_name);
                flashBid();
            } else {
                // Last bid undone — back to base price
                setHighestBid(null);
                setLeadingTeam(null);
                setCurrentPlayer(prev => {
                    setCurrentBid(prev?.base_price || 0);
                    return prev;
                });
            }
        });

        newSocket.on('player-marked', (data) => {
            // Update the live overlay state using functional update
            setCurrentPlayer(prev => {
                if (prev && prev.id === data.playerId) {
                    return {
                        ...prev,
                        status: data.status,
                        sold_price: data.soldPrice,
                        sold_to_team: data.soldToTeam
                    };
                }
                return prev;
            });

            // Update the catalog in real-time
            setPlayers(prev => prev.map(p => {
                if (p.id === data.playerId) {
                    return {
                        ...p,
                        status: data.status,
                        sold_price: data.soldPrice,
                        sold_to_team: data.soldToTeam
                    };
                }
                return p;
            }));
        });

        newSocket.on('team-budget-updated', (data) => {
            if (data && data.teamId != null && data.newBudget !== undefined) {
                setTeams(prev => prev.map(t => (String(t.id) === String(data.teamId) || t.name === data.teamId) ? { ...t, budget: data.newBudget } : t));
            }
        });

        newSocket.on('player-removed-from-team', (data) => {
            if (data && data.playerId) {
                setPlayers(prev => prev.map(p => {
                    if (p.id === data.playerId) {
                        return {
                            ...p,
                            status: 'AVAILABLE',
                            sold_price: null,
                            sold_to_team: null,
                        };
                    }
                    return p;
                }));
            }
        });

        newSocket.on('auction-status-changed', (data) => {
            setAuctionStatus(data.status);
        });

        // ── Catalog real-time sync ─────────────────────────────────────────
        newSocket.on('player-added', (data) => {
            if (data && data.player) {
                // Single player added — append if not already present
                setPlayers(prev => {
                    if (prev.some(p => p.id === data.player.id)) return prev;
                    return [...prev, data.player];
                });
            } else {
                // Bulk add (count only) — refetch full list
                getPublicPlayers().then(list => { if (Array.isArray(list)) setPlayers(list); }).catch(() => { });
            }
        });

        newSocket.on('player-updated', (data) => {
            if (data && data.player) {
                setPlayers(prev => prev.map(p => p.id === data.player.id ? { ...p, ...data.player } : p));
            }
        });

        newSocket.on('player-deleted', (data) => {
            if (data && data.playerId != null) {
                setPlayers(prev => prev.filter(p => p.id !== data.playerId));
            }
        });

        newSocket.on('all-players-deleted', () => {
            setPlayers([]);
        });

        newSocket.on('ui-toggles-updated', (data) => {
            if (!data) return;
            if (data.showAge !== undefined) setShowAge(data.showAge);
            if (data.showCategory !== undefined) setShowCategory(data.showCategory);
            if (data.showSerialNo !== undefined) setShowSerialNo(data.showSerialNo);
        });

        return () => {
            newSocket.close();
        };
    }, []);

    // Load Catalog Data on mount or when switching to catalog view
    useEffect(() => {
        const loadInitialData = async () => {
            try {
                const [playersData, teamsData] = await Promise.all([
                    getPublicPlayers(),
                    getPublicTeams()
                ]);
                setPlayers(playersData);
                setTeams(teamsData);

                getPublicBroadcastConfig().then(cfg => {
                    if (cfg && cfg.uiToggles) {
                        if (cfg.uiToggles.showAge !== undefined) setShowAge(cfg.uiToggles.showAge);
                        if (cfg.uiToggles.showCategory !== undefined) setShowCategory(cfg.uiToggles.showCategory);
                        if (cfg.uiToggles.showSerialNo !== undefined) setShowSerialNo(cfg.uiToggles.showSerialNo);
                    }
                }).catch(() => { });

                // Preload player thumbnails (falling back to main image if no thumbnail)
                // into browser cache cleanly in throttled batches.
                // Full-res images load naturally only for the active stage player or zoom click,
                // saving ~70-85% outbound Render bandwidth per spectator.
                if (Array.isArray(playersData)) {
                    const BATCH_SIZE = 5;
                    const BATCH_DELAY_MS = 150;
                    const urls = [];
                    playersData.forEach(p => {
                        const catalogImg = p.thumb_url || p.image;
                        if (catalogImg) urls.push(getImageUrl(catalogImg));
                    });
                    for (let i = 0; i < urls.length; i += BATCH_SIZE) {
                        const batch = urls.slice(i, i + BATCH_SIZE);
                        setTimeout(() => {
                            batch.forEach(src => { const img = new Image(); img.src = src; });
                        }, (i / BATCH_SIZE) * BATCH_DELAY_MS);
                    }
                }
            } catch (err) {
                console.error("Failed to load catalog data", err);
            } finally {
                setLoadingCatalog(false);
            }
        };
        loadInitialData();
    }, []);

    const flashBid = () => {
        setBidFlash(true);
        setTimeout(() => setBidFlash(false), 500);
    };

    const formatIndianNumber = (num) => {
        if (num === null || num === undefined) return '0';
        return Number(num).toLocaleString('en-IN');
    };

    const selectedSquadTeam = selectedSquadTeamId != null
        ? teams.find(t => t.id === selectedSquadTeamId) || null
        : null;
    const selectedSquadPlayers = selectedSquadTeam
        ? players.filter(p => p.sold_to_team === selectedSquadTeam.id)
        : [];

    useEffect(() => {
        if (!selectedSquadTeamId) return;
        const onKeyDown = (e) => {
            if (e.key === 'Escape') setSelectedSquadTeamId(null);
        };
        document.body.style.overflow = 'hidden';
        window.addEventListener('keydown', onKeyDown);
        return () => {
            document.body.style.overflow = '';
            window.removeEventListener('keydown', onKeyDown);
        };
    }, [selectedSquadTeamId]);

    const roles = ['All', ...Array.from(new Set(players.map(p => p.role)))];
    const statuses = ['All', 'AVAILABLE', 'SOLD', 'UNSOLD'];

    const sortPlayers = (arr) => {
        return [...arr].sort((a, b) => {
            const cleanNameA = (a.name || '').trim();
            const cleanNameB = (b.name || '').trim();

            if (sortBy === 'name') {
                return cleanNameA.localeCompare(cleanNameB, undefined, { sensitivity: 'base' });
            }
            const toSerial = (p) => {
                const v = p.serial_number;
                if (v === null || v === undefined || v === '') return null;
                const n = Number(v);
                return isNaN(n) ? null : n;
            };
            const numA = toSerial(a);
            const numB = toSerial(b);
            if (numA !== null && numB !== null) {
                return numA !== numB ? numA - numB : cleanNameA.localeCompare(cleanNameB, undefined, { sensitivity: 'base' });
            }
            if (numA !== null) return -1;
            if (numB !== null) return 1;
            return cleanNameA.localeCompare(cleanNameB, undefined, { sensitivity: 'base' });
        });
    };

    const filteredPlayers = sortPlayers(
        players.filter(p => {
            const matchesRole = filterRole === 'All' || p.role === filterRole;
            const matchesStatus = filterStatus === 'All' || p.status === filterStatus;
            const matchesSearch = (p.name || '').toLowerCase().includes(searchQuery.toLowerCase());
            return matchesRole && matchesStatus && matchesSearch;
        })
    );

    const getTeamName = (teamId) => {
        const team = teams.find(t => t.id === teamId);
        return team ? team.name : 'Unknown Team';
    };

    const getTeamLogo = (teamId) => {
        const team = teams.find(t => t.id === teamId);
        return team ? team.logo : null;
    };

    return (
        <div className="min-h-screen bg-gray-900 text-white font-sans flex flex-col">
            <TradingWindowBanner socket={socket} />
            {/* Top Navigation Bar */}
            <nav className="bg-gray-800/95 backdrop-blur-md border-b border-gray-700 shadow-lg px-3 sm:px-6 py-2.5 sm:py-4 flex flex-col sm:flex-row justify-between items-center gap-2.5 sm:gap-4 sticky top-0 z-50">
                <div className="w-full sm:w-auto flex items-center justify-between sm:justify-start gap-3">
                    <div className="flex items-center gap-2.5 sm:gap-4">
                        <img src="/ezauction.png" alt="Logo" className="h-7 sm:h-8 object-contain" onError={(e) => { e.target.style.display = 'none'; }} />
                        <h1 className="text-lg sm:text-xl font-bold bg-gradient-to-r from-blue-400 to-indigo-400 bg-clip-text text-transparent">
                            Audience Portal
                        </h1>
                    </div>
                </div>
                <div className="w-full sm:w-auto grid grid-cols-3 sm:flex bg-gray-900 rounded-lg p-1 border border-gray-700 gap-1 sm:gap-0">
                    <button
                        onClick={() => setViewMode('live')}
                        className={`px-2 sm:px-4 py-2 rounded-md text-xs sm:text-sm font-semibold transition-all flex items-center justify-center ${viewMode === 'live' ? 'bg-red-600 text-white shadow-md' : 'text-gray-400 hover:text-white'}`}
                    >
                        <span className="flex items-center gap-1.5 sm:gap-2 truncate">
                            <span className={`w-2 h-2 rounded-full shrink-0 ${viewMode === 'live' && auctionStatus === 'LIVE' ? 'bg-white animate-pulse' : 'bg-red-400'}`}></span>
                            <span className="truncate">Live Auction</span>
                        </span>
                    </button>
                    <button
                        onClick={() => setViewMode('catalog')}
                        className={`px-2 sm:px-4 py-2 rounded-md text-xs sm:text-sm font-semibold transition-all truncate ${viewMode === 'catalog' ? 'bg-indigo-600 text-white shadow-md' : 'text-gray-400 hover:text-white'}`}
                    >
                        Player Catalog
                    </button>
                    <button
                        onClick={() => setViewMode('teams')}
                        className={`px-2 sm:px-4 py-2 rounded-md text-xs sm:text-sm font-semibold transition-all truncate ${viewMode === 'teams' ? 'bg-green-600 text-white shadow-md' : 'text-gray-400 hover:text-white'}`}
                    >
                        Teams List
                    </button>
                </div>
            </nav>

            {/* Main Content Area */}
            <div className="flex-1 w-full relative flex flex-col">

                {/* 🔴 LIVE AUCTION VIEW */}
                {viewMode === 'live' && (
                    <div className="flex-1 flex items-center justify-center p-3 sm:p-6 lg:p-10 bg-gradient-to-br from-gray-900 to-black">
                        {!currentPlayer || auctionStatus === 'STOPPED' ? (
                            <div className="text-center animate-fade-in px-4 py-12">
                                <div className="text-5xl sm:text-6xl mb-4">⏳</div>
                                <h2 className="text-2xl sm:text-3xl font-bold text-gray-400 tracking-widest uppercase">Waiting for Auction...</h2>
                                <p className="text-gray-500 mt-2 text-sm sm:text-base">The auctioneer has not loaded a player yet.</p>
                            </div>
                        ) : (
                            <div className="w-full max-w-5xl flex flex-col md:flex-row bg-gray-800 rounded-2xl sm:rounded-3xl shadow-2xl overflow-hidden border border-gray-700/50">
                                {/* Left side - Image (full uncropped visibility on mobile & desktop) */}
                                <div className="md:w-2/5 bg-gray-700/40 p-4 sm:p-6 md:p-8 flex items-center justify-center relative overflow-hidden">
                                    <div className={`absolute inset-0 bg-yellow-500/10 blur-3xl rounded-full transition-opacity duration-500 ${bidFlash ? 'opacity-100 scale-150' : 'opacity-0'}`}></div>
                                    <div className="w-52 h-56 sm:w-64 sm:h-72 md:w-full md:max-w-[22rem] md:aspect-square rounded-2xl md:rounded-full border-2 sm:border-4 border-gray-600 shadow-2xl relative z-10 bg-gray-900/90 flex items-center justify-center overflow-hidden p-2 sm:p-3">
                                        <img
                                            src={getImageUrl(currentPlayer.image || currentPlayer.thumb_url)}
                                            alt={currentPlayer.name}
                                            className="w-full h-full object-contain object-bottom cursor-pointer"
                                            onClick={() => setPreviewImage(getImageUrl(currentPlayer.image || currentPlayer.thumb_url))}
                                            onError={(e) => { e.target.src = '/default_player.png'; }}
                                        />
                                    </div>
                                    {currentPlayer.status === 'SOLD' && (
                                        <div className="absolute inset-0 z-20 flex items-center justify-center bg-green-900/65 backdrop-blur-sm p-4">
                                            <div className="transform rotate-12 flex flex-col items-center">
                                                <span className="text-4xl sm:text-6xl font-black text-white px-5 py-1.5 sm:px-6 sm:py-2 border-4 border-white rounded-xl shadow-2xl tracking-widest bg-green-600">SOLD</span>
                                                <div className="mt-3 sm:mt-4 flex items-center gap-2 sm:gap-3 bg-black/80 px-4 py-2 sm:px-6 sm:py-3 rounded-full border border-gray-700">
                                                    {currentPlayer.sold_to_team && getTeamLogo(currentPlayer.sold_to_team) && (
                                                        <img src={getImageUrl(getTeamLogo(currentPlayer.sold_to_team))} className="h-6 w-6 sm:h-8 sm:w-8 object-contain rounded-full" alt="Team Logo" />
                                                    )}
                                                    <span className="text-white font-bold text-base sm:text-xl">₹{formatIndianNumber(currentPlayer.sold_price)}</span>
                                                </div>
                                            </div>
                                        </div>
                                    )}
                                    {currentPlayer.status === 'UNSOLD' && (
                                        <div className="absolute inset-0 z-20 flex items-center justify-center bg-red-900/65 backdrop-blur-sm">
                                            <span className="text-4xl sm:text-6xl font-black text-white px-5 py-1.5 sm:px-6 sm:py-2 border-4 border-white rounded-xl shadow-2xl tracking-widest bg-red-600 transform -rotate-12">UNSOLD</span>
                                        </div>
                                    )}
                                </div>

                                {/* Right side - Details */}
                                <div className="md:w-3/5 p-4 sm:p-8 lg:p-12 flex flex-col justify-between">
                                    <div>
                                        <div className="flex justify-between items-start gap-3">
                                            <div className="min-w-0">
                                                <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                                                    <span className="px-2.5 sm:px-3 py-1 bg-blue-500/20 text-blue-400 text-[11px] sm:text-xs font-bold uppercase tracking-wider rounded-md border border-blue-500/30">{currentPlayer.role}</span>
                                                    {showCategory && currentPlayer.category && (
                                                        <span className="px-2.5 sm:px-3 py-1 bg-purple-500/20 text-purple-300 text-[11px] sm:text-xs font-bold uppercase tracking-wider rounded-md border border-purple-500/30">{currentPlayer.category}</span>
                                                    )}
                                                </div>
                                                <h1 className="text-2xl sm:text-4xl md:text-5xl lg:text-6xl font-black text-white mt-2.5 sm:mt-4 uppercase tracking-tight break-words">{currentPlayer.name}</h1>
                                            </div>
                                            <div className="text-right shrink-0">
                                                {showSerialNo && currentPlayer.serial_number && (
                                                    <span className="text-lg sm:text-2xl font-bold text-gray-400">#{currentPlayer.serial_number}</span>
                                                )}
                                                <div className="text-xs sm:text-base text-gray-400 font-medium mt-0.5 sm:mt-1 uppercase">{currentPlayer.country || 'N/A'}</div>
                                            </div>
                                        </div>

                                        <div className="mt-4 sm:mt-8 flex flex-wrap items-center gap-6 sm:gap-8">
                                            <div>
                                                <p className="text-gray-500 text-xs sm:text-sm uppercase tracking-wider mb-0.5 sm:mb-1">Base Price</p>
                                                <p className="text-lg sm:text-2xl font-bold text-gray-300">₹{formatIndianNumber(currentPlayer.base_price)}</p>
                                            </div>
                                            {showAge && currentPlayer.age && (
                                                <div>
                                                    <p className="text-gray-500 text-xs sm:text-sm uppercase tracking-wider mb-0.5 sm:mb-1">Age</p>
                                                    <p className="text-lg sm:text-2xl font-bold text-gray-300">{currentPlayer.age} Yrs</p>
                                                </div>
                                            )}
                                        </div>
                                    </div>

                                    {/* Bidding Section */}
                                    <div className={`mt-5 sm:mt-10 p-4 sm:p-6 rounded-xl sm:rounded-2xl transition-all duration-300 ${bidFlash ? 'bg-yellow-400/20 border-yellow-400 sm:scale-105' : 'bg-gray-900/50 border-gray-700/50'} border-2`}>
                                        <p className="text-green-400 text-xs sm:text-sm uppercase tracking-widest font-bold mb-1 sm:mb-2">Current Bid</p>
                                        <div className={`text-3xl sm:text-5xl md:text-6xl lg:text-7xl font-mono font-black tracking-tighter ${bidFlash ? 'text-yellow-400' : 'text-white'}`}>
                                            ₹{formatIndianNumber(currentPlayer.status === 'SOLD' ? currentPlayer.sold_price : currentBid)}
                                        </div>
                                        {currentPlayer.status === 'AVAILABLE' && leadingTeam && (
                                            <div className="mt-2.5 sm:mt-4 flex flex-wrap items-center gap-1.5 sm:gap-2">
                                                <span className="text-gray-400 text-xs sm:text-sm uppercase">Leading:</span>
                                                <span className="text-base sm:text-xl font-bold text-yellow-500">{leadingTeam}</span>
                                            </div>
                                        )}
                                        {currentPlayer.status === 'AVAILABLE' && !leadingTeam && (
                                            <div className="mt-2.5 sm:mt-4 text-xs sm:text-base text-gray-500 italic">Awaiting first bid...</div>
                                        )}
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>
                )}

                {/* 📋 CATALOG VIEW */}
                {viewMode === 'catalog' && (
                    <div className="p-3 sm:p-6 max-w-7xl mx-auto w-full h-full flex flex-col">
                        {/* Filters & Sorting */}
                        <div className="mb-4 sm:mb-8 grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4 bg-gray-800 p-3 sm:p-4 rounded-xl border border-gray-700 shadow-lg">
                            <div className="col-span-2 lg:col-span-1">
                                <label className="block text-[11px] sm:text-xs font-semibold text-gray-400 uppercase tracking-wider mb-1.5 sm:mb-2">Search Players</label>
                                <input
                                    type="text"
                                    placeholder="Search by name..."
                                    value={searchQuery}
                                    onChange={e => setSearchQuery(e.target.value)}
                                    className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 sm:px-4 py-2 sm:py-2.5 text-sm text-white focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
                                />
                            </div>
                            <div>
                                <label className="block text-[11px] sm:text-xs font-semibold text-gray-400 uppercase tracking-wider mb-1.5 sm:mb-2">Role</label>
                                <select
                                    value={filterRole}
                                    onChange={e => setFilterRole(e.target.value)}
                                    className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 sm:px-4 py-2 sm:py-2.5 text-sm text-white focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 appearance-none"
                                >
                                    {roles.map(r => <option key={r} value={r}>{r}</option>)}
                                </select>
                            </div>
                            <div>
                                <label className="block text-[11px] sm:text-xs font-semibold text-gray-400 uppercase tracking-wider mb-1.5 sm:mb-2">Status</label>
                                <select
                                    value={filterStatus}
                                    onChange={e => setFilterStatus(e.target.value)}
                                    className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 sm:px-4 py-2 sm:py-2.5 text-sm text-white focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 appearance-none"
                                >
                                    {statuses.map(s => <option key={s} value={s}>{s}</option>)}
                                </select>
                            </div>
                            <div className="relative col-span-2 lg:col-span-1" ref={sortMenuRef}>
                                <label className="block text-[11px] sm:text-xs font-semibold text-gray-400 uppercase tracking-wider mb-1.5 sm:mb-2">Sort</label>
                                <button
                                    type="button"
                                    onClick={() => setShowSortMenu(prev => !prev)}
                                    className="w-full bg-gray-900 border border-gray-700 hover:border-indigo-500 rounded-lg px-3 sm:px-4 py-2 sm:py-2.5 text-white flex items-center justify-between transition-colors focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
                                >
                                    <span className="flex items-center gap-2 text-sm">
                                        <svg className="w-4 h-4 text-indigo-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 4h13M3 8h9m-9 4h6m4 0l4-4m0 0l4 4m-4-4v12" />
                                        </svg>
                                        <span className="font-medium text-gray-200">
                                            {sortBy === 'name' ? 'Sort by Name' : 'Sort by Number'}
                                        </span>
                                    </span>
                                    <svg className={`w-4 h-4 text-gray-400 transition-transform duration-200 ${showSortMenu ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7" />
                                    </svg>
                                </button>

                                {showSortMenu && (
                                    <div className="absolute right-0 left-0 mt-2 bg-gray-900 border border-gray-700 rounded-xl shadow-2xl z-30 py-1 overflow-hidden backdrop-blur-md">
                                        <button
                                            type="button"
                                            onClick={() => { setSortBy('number'); setShowSortMenu(false); }}
                                            className={`w-full px-4 py-2.5 text-left text-sm flex items-center justify-between transition-colors ${sortBy === 'number'
                                                    ? 'bg-indigo-600/20 text-indigo-300 font-semibold border-l-2 border-indigo-500'
                                                    : 'text-gray-300 hover:bg-gray-800 hover:text-white'
                                                }`}
                                        >
                                            <div className="flex flex-col">
                                                <span>Sort by Number</span>
                                                <span className="text-xs text-gray-500 font-normal">Serial number wise</span>
                                            </div>
                                            {sortBy === 'number' && (
                                                <span className="text-indigo-400 font-bold ml-2">✓</span>
                                            )}
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => { setSortBy('name'); setShowSortMenu(false); }}
                                            className={`w-full px-4 py-2.5 text-left text-sm flex items-center justify-between transition-colors ${sortBy === 'name'
                                                    ? 'bg-indigo-600/20 text-indigo-300 font-semibold border-l-2 border-indigo-500'
                                                    : 'text-gray-300 hover:bg-gray-800 hover:text-white'
                                                }`}
                                        >
                                            <div className="flex flex-col">
                                                <span>Sort by Name</span>
                                                <span className="text-xs text-gray-500 font-normal">Alphabetically (A to Z)</span>
                                            </div>
                                            {sortBy === 'name' && (
                                                <span className="text-indigo-400 font-bold ml-2">✓</span>
                                            )}
                                        </button>
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Player Grid (2 columns on mobile, scales up on desktop) */}
                        <div className="flex-1 min-h-[50vh]">
                            {loadingCatalog ? (
                                <div className="h-40 flex items-center justify-center">
                                    <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-indigo-500"></div>
                                </div>
                            ) : filteredPlayers.length === 0 ? (
                                <div className="text-center text-gray-500 py-20 flex flex-col items-center">
                                    <span className="text-5xl mb-4">🔍</span>
                                    <p className="text-xl">No players found matching your filters.</p>
                                </div>
                            ) : (
                                <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 sm:gap-5 lg:gap-6 p-0.5 sm:p-1">
                                    {filteredPlayers.map(player => (
                                        <div key={player.id} className="bg-gray-800 rounded-xl overflow-hidden border border-gray-700 hover:border-gray-500 transition-all hover:shadow-xl hover:-translate-y-1 group flex flex-col">
                                            {/* Image Header */}
                                            <div className="h-36 sm:h-52 md:h-56 bg-gray-900 relative p-1.5 sm:p-2 flex items-end justify-center overflow-hidden">
                                                <img
                                                    src={getImageUrl(player.thumb_url || player.image)}
                                                    alt={player.name}
                                                    className="w-full h-full object-contain object-bottom opacity-95 group-hover:opacity-100 transition-opacity cursor-pointer"
                                                    onClick={() => setPreviewImage(getImageUrl(player.image || player.thumb_url))}
                                                    onError={(e) => { e.target.src = '/default_player.png'; }}
                                                />
                                                <div className="absolute top-1.5 right-1.5 sm:top-2 sm:right-2">
                                                    {player.status === 'AVAILABLE' && <span className="px-1.5 sm:px-2 py-0.5 sm:py-1 bg-gray-800/85 text-gray-300 text-[10px] sm:text-xs font-bold rounded shadow backdrop-blur uppercase">Available</span>}
                                                    {player.status === 'SOLD' && <span className="px-1.5 sm:px-2 py-0.5 sm:py-1 bg-green-500 text-white text-[10px] sm:text-xs font-bold rounded shadow uppercase">Sold</span>}
                                                    {player.status === 'UNSOLD' && <span className="px-1.5 sm:px-2 py-0.5 sm:py-1 bg-red-500 text-white text-[10px] sm:text-xs font-bold rounded shadow uppercase">Unsold</span>}
                                                </div>
                                            </div>

                                            {/* Content */}
                                            <div className="p-2.5 sm:p-4 flex-1 flex flex-col">
                                                <div className="flex justify-between items-start gap-1 mb-1 sm:mb-2">
                                                    <h3 className="font-bold text-white text-sm sm:text-base leading-tight truncate">{player.name}</h3>
                                                    {player.serial_number && <span className="text-[10px] sm:text-xs text-gray-500 font-mono shrink-0">#{player.serial_number}</span>}
                                                </div>
                                                <p className="text-[10px] sm:text-xs text-indigo-400 uppercase font-semibold mb-2 sm:mb-3 truncate">{player.role}</p>

                                                <div className="space-y-1 sm:space-y-1.5 mt-auto pt-1">
                                                    <div className="flex justify-between text-xs sm:text-sm">
                                                        <span className="text-gray-500">Base</span>
                                                        <span className="text-gray-300 font-mono">₹{formatIndianNumber(player.base_price)}</span>
                                                    </div>

                                                    {player.status === 'SOLD' && (
                                                        <div className="flex justify-between text-xs sm:text-sm items-center pt-1.5 sm:pt-2 border-t border-gray-700 mt-1.5 sm:mt-2 gap-1">
                                                            <div className="flex items-center gap-1 min-w-0">
                                                                {getTeamLogo(player.sold_to_team) && (
                                                                    <img src={getImageUrl(getTeamLogo(player.sold_to_team))} className="w-3.5 h-3.5 sm:w-4 sm:h-4 rounded-full shrink-0" />
                                                                )}
                                                                <span className="text-gray-400 text-[10px] sm:text-xs truncate" title={getTeamName(player.sold_to_team)}>{getTeamName(player.sold_to_team)}</span>
                                                            </div>
                                                            <span className="text-green-400 font-bold font-mono text-xs sm:text-sm shrink-0">₹{formatIndianNumber(player.sold_price)}</span>
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {/* 🛡️ TEAMS CATALOG VIEW */}
                {viewMode === 'teams' && (
                    <div className="p-3 sm:p-6 max-w-7xl mx-auto w-full h-full flex flex-col">
                        <div className="mb-5 sm:mb-8 flex items-center justify-between gap-2">
                            <h2 className="text-xl sm:text-2xl font-bold bg-gradient-to-r from-green-400 to-emerald-500 bg-clip-text text-transparent">Franchises & Stats</h2>
                            <span className="px-3 py-1 bg-green-500/10 border border-green-500/30 rounded-full text-green-400 text-xs sm:text-sm font-semibold shrink-0">{teams.length} Teams</span>
                        </div>

                        {loadingCatalog ? (
                            <div className="h-40 flex items-center justify-center">
                                <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-green-500"></div>
                            </div>
                        ) : teams.length === 0 ? (
                            <div className="text-center text-gray-500 py-20 flex flex-col items-center">
                                <span className="text-5xl mb-4">🛡️</span>
                                <p className="text-xl">No teams registered yet.</p>
                            </div>
                        ) : (
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6">
                                {teams.map(team => {
                                    const teamPlayers = players.filter(p => p.sold_to_team === team.id);
                                    const totalSpent = teamPlayers.reduce((sum, p) => sum + (p.sold_price || 0), 0);

                                    return (
                                        <div key={team.id} className="bg-gradient-to-b from-gray-800 to-gray-800/95 rounded-2xl overflow-hidden border border-gray-700/80 hover:border-green-500/50 transition-all hover:shadow-[0_0_30px_rgba(34,197,94,0.15)] group relative flex flex-col">
                                            {/* Header Background Accent */}
                                            <div className="absolute top-0 left-0 right-0 h-20 sm:h-24 bg-gradient-to-br from-emerald-900/45 via-gray-900/90 to-gray-900 border-b border-gray-700/50"></div>

                                            <div className="p-4 sm:p-6 relative z-10 flex-1 flex flex-col">
                                                <div className="flex items-center gap-3.5 sm:gap-4">
                                                    <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-white border-2 sm:border-4 border-gray-700 shadow-xl overflow-hidden shrink-0 group-hover:border-green-500 transition-colors p-1">
                                                        <img
                                                            src={getImageUrl(team.logo)}
                                                            alt={team.name}
                                                            className="w-full h-full object-contain"
                                                            onError={(e) => { e.target.src = '/default_player.png'; }}
                                                        />
                                                    </div>
                                                    <div className="min-w-0 flex-1">
                                                        <h3 className="text-lg sm:text-xl font-bold text-white leading-tight truncate">{team.name}</h3>
                                                        {team.owner_name && (
                                                            <p className="text-[11px] sm:text-xs text-emerald-300 font-semibold uppercase tracking-wider truncate border border-emerald-400/30 bg-emerald-400/10 px-2 py-0.5 rounded-md inline-block mt-1.5 max-w-full">Owner: {team.owner_name}</p>
                                                        )}
                                                    </div>
                                                </div>

                                                <div className="mt-5 sm:mt-7 space-y-3 sm:space-y-4">
                                                    <div className="bg-gray-900/70 rounded-xl p-3.5 sm:p-4 border border-emerald-500/20 group-hover:bg-gray-900 transition-colors">
                                                        <span className="block text-gray-400 text-[11px] sm:text-xs uppercase tracking-wider font-semibold mb-1">Remaining Purse</span>
                                                        <div className="text-xl sm:text-2xl font-mono font-bold text-emerald-400">
                                                            ₹{formatIndianNumber(team.budget)}
                                                        </div>
                                                    </div>

                                                    <div className="grid grid-cols-2 gap-3 sm:gap-4">
                                                        <div className="bg-gray-900/60 rounded-xl p-3 sm:p-4 border border-gray-700/60 group-hover:bg-gray-900 transition-colors">
                                                            <span className="block text-gray-500 text-[11px] sm:text-xs uppercase tracking-wider font-semibold mb-1">Players</span>
                                                            <span className="text-lg sm:text-xl font-bold text-white">{teamPlayers.length}</span>
                                                        </div>
                                                        <div className="bg-gray-900/60 rounded-xl p-3 sm:p-4 border border-gray-700/60 group-hover:bg-gray-900 transition-colors">
                                                            <span className="block text-gray-500 text-[11px] sm:text-xs uppercase tracking-wider font-semibold mb-1">Spent</span>
                                                            <span className="text-base sm:text-lg font-mono font-bold text-rose-400">₹{formatIndianNumber(totalSpent)}</span>
                                                        </div>
                                                    </div>

                                                    {teamPlayers.length > 0 && (
                                                        <div className="pt-3 border-t border-gray-700/50">
                                                            <div className="flex items-center justify-between mb-1.5">
                                                                <span className="text-[10px] text-gray-500 uppercase tracking-wider font-semibold">Squad Picks</span>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => setSelectedSquadTeamId(team.id)}
                                                                    className="text-[11px] font-bold text-emerald-400 hover:text-emerald-300 transition-colors flex items-center gap-1"
                                                                >
                                                                    <span>View Squad ({teamPlayers.length})</span>
                                                                    <span>↗</span>
                                                                </button>
                                                            </div>
                                                            <div className="flex flex-wrap gap-1.5">
                                                                {teamPlayers.slice(0, 5).map(tp => (
                                                                    <span key={tp.id} className="text-[11px] text-gray-300 bg-gray-900/80 border border-gray-700/60 px-2 py-0.5 rounded-md truncate max-w-[140px]" title={tp.name}>
                                                                        {tp.name}
                                                                    </span>
                                                                ))}
                                                                {teamPlayers.length > 5 && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => setSelectedSquadTeamId(team.id)}
                                                                        className="text-[11px] text-emerald-400 hover:text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 px-2 py-0.5 rounded-md font-semibold transition-colors cursor-pointer"
                                                                    >
                                                                        +{teamPlayers.length - 5} more
                                                                    </button>
                                                                )}
                                                            </div>
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                )}
            </div>

            {/* Team Squad Players Pop-up Modal (Header keeps only team logo & name) */}
            {selectedSquadTeam && (
                <div
                    className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-sm"
                    onClick={() => setSelectedSquadTeamId(null)}
                >
                    <div
                        className="relative w-full max-w-3xl max-h-[88vh] flex flex-col bg-gray-900 border border-gray-700/80 rounded-2xl shadow-2xl overflow-hidden"
                        onClick={(e) => e.stopPropagation()}
                    >
                        {/* Header: Team Logo + Team Name only */}
                        <div className="flex items-center justify-between gap-3 px-4 py-3.5 sm:px-6 sm:py-4 bg-gray-800/90 border-b border-gray-700/80 shrink-0">
                            <div className="flex items-center gap-3 sm:gap-3.5 min-w-0">
                                <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-full bg-white border-2 border-emerald-500/60 p-1 overflow-hidden shrink-0 shadow-md">
                                    <img
                                        src={getImageUrl(selectedSquadTeam.logo)}
                                        alt={selectedSquadTeam.name}
                                        className="w-full h-full object-contain"
                                        onError={(e) => { e.target.src = '/default_player.png'; }}
                                    />
                                </div>
                                <h3 className="text-lg sm:text-xl font-bold text-white truncate">
                                    {selectedSquadTeam.name}
                                </h3>
                            </div>
                            <button
                                type="button"
                                onClick={() => setSelectedSquadTeamId(null)}
                                className="w-9 h-9 rounded-lg bg-gray-700/70 hover:bg-gray-700 text-gray-300 hover:text-white flex items-center justify-center text-base font-bold transition-colors shrink-0"
                                aria-label="Close"
                            >
                                ✕
                            </button>
                        </div>

                        {/* Bought Players Grid */}
                        <div className="p-4 sm:p-6 overflow-y-auto flex-1">
                            {selectedSquadPlayers.length === 0 ? (
                                <p className="text-center text-gray-400 py-10 text-sm">No players bought yet.</p>
                            ) : (
                                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 sm:gap-4">
                                    {selectedSquadPlayers.map((p) => {
                                        const imgSrc = getImageUrl(p.thumb_url || p.image);
                                        return (
                                            <div
                                                key={p.id}
                                                className="bg-gray-800/90 border border-gray-700/70 rounded-xl overflow-hidden flex flex-col hover:border-emerald-500/40 transition-colors"
                                            >
                                                <div
                                                    className="relative h-32 sm:h-36 bg-gray-950 flex items-center justify-center overflow-hidden cursor-pointer p-1.5"
                                                    onClick={() => setPreviewImage(getImageUrl(p.image || p.thumb_url))}
                                                >
                                                    <img
                                                        src={imgSrc}
                                                        alt={p.name}
                                                        className="max-h-full max-w-full object-contain"
                                                        onError={(e) => { e.target.src = '/default_player.png'; }}
                                                    />
                                                    {showSerialNo && p.serial_number != null && String(p.serial_number).trim() !== '' && (
                                                        <span className="absolute top-1.5 left-1.5 bg-gray-900/90 border border-amber-400/50 text-amber-300 text-[10px] font-bold px-1.5 py-0.5 rounded">
                                                            #{p.serial_number}
                                                        </span>
                                                    )}
                                                </div>
                                                <div className="p-2.5 sm:p-3 flex flex-col gap-1 flex-1 justify-between">
                                                    <div>
                                                        <h4 className="text-xs sm:text-sm font-bold text-white leading-snug break-words">
                                                            {p.name}
                                                        </h4>
                                                        <p className="text-[10px] sm:text-xs text-gray-400 uppercase tracking-wide mt-0.5 truncate">
                                                            {p.role || 'Player'}
                                                        </p>
                                                    </div>
                                                    <div className="pt-1.5 mt-1 border-t border-gray-700/50 flex items-center justify-between">
                                                        <span className="text-[11px] sm:text-xs font-mono font-bold text-emerald-400">
                                                            {p.is_owner_pick ? 'OWNER' : `₹${formatIndianNumber(p.sold_price)}`}
                                                        </span>
                                                    </div>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* Image Preview Modal */}
            {previewImage && (
                <ImageModal src={previewImage} alt="Player" onClose={() => setPreviewImage(null)} />
            )}
        </div>
    );
}

export default PublicLive;
