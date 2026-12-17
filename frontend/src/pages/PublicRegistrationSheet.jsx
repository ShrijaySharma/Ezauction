import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useParams } from 'react-router-dom';
import { io } from 'socket.io-client';
import { getPublicRegistrationResponses } from '../services/public';
import { getSocketUrl } from '../config';
import { getImageUrl } from '../utils/imageUtils';
import ImageModal from '../components/ImageModal';

function normalizeMobileClient(val) {
  if (val === undefined || val === null) return '';
  const digits = String(val).replace(/\D/g, '');
  if (!digits) return '';
  return digits.length > 10 ? digits.slice(-10) : digits;
}

const STATUS_BADGE = {
  PENDING: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
  ACCEPTED: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
  REJECTED: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
};

export default function PublicRegistrationSheet() {
  const { auctionId } = useParams();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [auction, setAuction] = useState(null);
  const [form, setForm] = useState(null);
  const [requests, setRequests] = useState([]);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [socketConnected, setSocketConnected] = useState(false);
  const [zoomImage, setZoomImage] = useState(null);

  const refreshTimerRef = useRef(null);

  const loadData = useCallback(async (silent = false) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    setLoadError('');

    try {
      const data = await getPublicRegistrationResponses(auctionId);
      setAuction(data.auction || null);
      setForm(data.form || null);
      setRequests(Array.isArray(data.requests) ? data.requests : []);
    } catch (err) {
      if (!silent) {
        setLoadError(err.message || 'Unable to load registration responses');
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [auctionId]);

  useEffect(() => {
    loadData(false);
  }, [loadData]);

  useEffect(() => {
    const socket = io(getSocketUrl(auctionId), {
      transports: ['websocket', 'polling'],
      reconnectionAttempts: 10,
      reconnectionDelay: 1500,
    });

    socket.on('connect', () => setSocketConnected(true));
    socket.on('disconnect', () => setSocketConnected(false));

    socket.on('player-request-added', (payload) => {
      const created = payload?.request;
      if (!created?.id) return;
      setRequests((prev) => {
        if (prev.some((r) => r.id === created.id)) return prev;
        return [created, ...prev];
      });
    });

    socket.on('player-request-updated', () => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = setTimeout(() => {
        loadData(true);
      }, 450);
    });

    return () => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      socket.disconnect();
    };
  }, [auctionId, loadData]);

  // Compute duplicate mobile counts dynamically across live socket additions
  const duplicateMobileSet = useMemo(() => {
    const counts = new Map();
    requests.forEach((r) => {
      if (r.status === 'REJECTED') return;
      const norm = normalizeMobileClient(r.mapped_mobile);
      if (norm) counts.set(norm, (counts.get(norm) || 0) + 1);
    });
    const dupes = new Set();
    counts.forEach((count, norm) => {
      if (count > 1) dupes.add(norm);
    });
    return dupes;
  }, [requests]);

  const counts = useMemo(() => {
    let pending = 0;
    let accepted = 0;
    let rejected = 0;
    requests.forEach((r) => {
      if (r.status === 'PENDING') pending += 1;
      else if (r.status === 'ACCEPTED') accepted += 1;
      else if (r.status === 'REJECTED') rejected += 1;
    });
    return {
      all: requests.length,
      pending,
      accepted,
      rejected,
    };
  }, [requests]);

  // Dynamic spreadsheet columns ordered from current form questions + any historical stored keys
  const sheetColumns = useMemo(() => {
    const cols = [];
    const seen = new Set();

    (form?.questions || []).forEach((q) => {
      if (!q || q.type === 'image_display') return;
      const id = String(q.id);
      if (seen.has(id)) return;
      seen.add(id);
      cols.push({
        id,
        label: q.label || id,
        type: q.type || 'short_text',
        mapTo: q.mapTo || 'none',
      });
    });

    requests.forEach((r) => {
      Object.entries(r.answers || {}).forEach(([id, entry]) => {
        if (seen.has(id) || entry?.type === 'image_display') return;
        seen.add(id);
        cols.push({
          id,
          label: entry?.label || id,
          type: entry?.type || 'short_text',
          mapTo: entry?.mapTo || 'none',
        });
      });
    });

    return cols;
  }, [form, requests]);

  const filteredRequests = useMemo(() => {
    const q = search.trim().toLowerCase();
    return requests.filter((r) => {
      if (statusFilter !== 'ALL' && r.status !== statusFilter) return false;
      if (!q) return true;

      if (
        (r.mapped_name || '').toLowerCase().includes(q) ||
        (r.mapped_mobile || '').toLowerCase().includes(q) ||
        (r.mapped_role || '').toLowerCase().includes(q) ||
        (r.mapped_category || '').toLowerCase().includes(q) ||
        (r.status || '').toLowerCase().includes(q)
      ) {
        return true;
      }

      return Object.values(r.answers || {}).some((entry) => {
        const val = Array.isArray(entry?.value) ? entry.value.join(' ') : String(entry?.value ?? '');
        return val.toLowerCase().includes(q);
      });
    });
  }, [requests, statusFilter, search]);

  const getCellDisplayValue = (req, col) => {
    const entry = req.answers?.[col.id];
    const val = entry?.value;
    if (col.type === 'file_upload') {
      if (col.mapTo === 'player_image') {
        return req.image || (typeof val === 'string' ? val : '');
      }
      if (typeof val === 'string' && val) return val;
      const extra = (req.extra_files || []).find((f) => String(f.fieldId) === col.id);
      return extra?.url || '';
    }
    if (Array.isArray(val)) return val.join(', ');
    if (val !== undefined && val !== null && String(val).trim() !== '') return String(val);

    // Fallback to mapped columns if answer key changed
    if (col.mapTo === 'name' && req.mapped_name) return req.mapped_name;
    if (col.mapTo === 'role' && req.mapped_role) return req.mapped_role;
    if (col.mapTo === 'age' && req.mapped_age) return String(req.mapped_age);
    if (col.mapTo === 'category' && req.mapped_category) return req.mapped_category;
    if (col.mapTo === 'country' && req.mapped_country) return req.mapped_country;
    if (col.mapTo === 'mobile' && req.mapped_mobile) return req.mapped_mobile;
    return '';
  };

  const handleExportCsv = () => {
    const headers = [
      'Entry #',
      'Status',
      'Submitted At',
      ...sheetColumns.map((c) => c.label),
    ];

    const escapeCsv = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;

    const rows = filteredRequests.map((req, idx) => {
      const submittedStr = req.submitted_at ? new Date(req.submitted_at).toLocaleString() : '';
      const rowValues = [
        filteredRequests.length - idx,
        req.status,
        submittedStr,
        ...sheetColumns.map((col) => {
          const val = getCellDisplayValue(req, col);
          if (col.type === 'file_upload') {
            return val ? getImageUrl(val) : (req.status === 'REJECTED' ? 'Cleared' : '');
          }
          return val;
        }),
      ];
      return rowValues.map(escapeCsv).join(',');
    });

    const csv = [headers.map(escapeCsv).join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${auctionId || 'auction'}_registrations_${statusFilter.toLowerCase()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const PageBackdrop = () => (
    <div className="fixed inset-0 pointer-events-none overflow-hidden">
      <div
        className="absolute inset-0"
        style={{ background: 'linear-gradient(155deg, #060A14 0%, #0A1120 55%, #05080F 100%)' }}
      />
      <img
        src="/stadium_img.webp"
        alt=""
        aria-hidden="true"
        className="absolute inset-0 w-full h-full object-cover opacity-[0.05]"
      />
    </div>
  );

  if (loading) {
    return (
      <div className="relative min-h-screen text-white flex items-center justify-center p-4">
        <PageBackdrop />
        <div className="relative z-10 flex flex-col items-center gap-4">
          <img src="/ezauction.png" alt="ezAuction" className="h-10 sm:h-12 object-contain" />
          <div className="w-8 h-8 border-2 border-emerald-400 border-t-transparent rounded-full animate-spin" />
        </div>
      </div>
    );
  }

  if (loadError || !auction) {
    return (
      <div className="relative min-h-screen text-white flex flex-col items-center justify-center p-4">
        <PageBackdrop />
        <div className="relative z-10 w-full max-w-md flex flex-col items-center gap-5">
          <img src="/ezauction.png" alt="ezAuction" className="h-10 sm:h-12 object-contain" />
          <div className="w-full bg-slate-900/90 border border-slate-800 rounded-2xl p-6 text-center shadow-2xl">
            <h1 className="text-lg font-bold text-white mb-2">Registrations Unavailable</h1>
            <p className="text-sm text-slate-400">{loadError || 'Auction not found'}</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative min-h-screen text-slate-100 py-4 px-3 sm:py-6 sm:px-6">
      <PageBackdrop />

      <div className="relative z-10 max-w-[1440px] mx-auto space-y-4">
        {/* Brand + Live Status Row */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <img src="/ezauction.png" alt="ezAuction" className="h-8 sm:h-10 object-contain" />
          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${socketConnected
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                : 'bg-slate-800 text-slate-400 border-slate-700'
                }`}
            >
              <span className={`w-2 h-2 rounded-full ${socketConnected ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`} />
              {socketConnected ? 'Live Sync' : 'Connecting'}
            </span>
            <button
              type="button"
              onClick={() => loadData(true)}
              disabled={refreshing}
              className="px-3 py-1 rounded-full text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition disabled:opacity-50"
            >
              {refreshing ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>
        </div>

        {/* Main Sheet Card */}
        <div className="bg-slate-900/90 backdrop-blur-xl border border-slate-800 rounded-2xl shadow-2xl overflow-hidden">
          <div className="h-1 w-full bg-gradient-to-r from-emerald-500 via-teal-400 to-amber-400" />

          {/* Header */}
          <div className="px-4 py-4 sm:px-6 border-b border-slate-800 bg-slate-950/50 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              {form?.logo_url && (
                <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-xl bg-slate-900 border border-slate-700 p-1.5 flex items-center justify-center shrink-0">
                  <img
                    src={getImageUrl(form.logo_url)}
                    alt={form.title || auction.name}
                    className="max-h-full max-w-full object-contain"
                  />
                </div>
              )}
              <div className="min-w-0">
                <div className="text-[11px] font-bold uppercase tracking-[0.18em] text-amber-400">
                  Registrations Sheet
                </div>
                <h1 className="text-lg sm:text-2xl font-extrabold text-white truncate">
                  {form?.title || auction.name}
                </h1>
              </div>
            </div>

            {/* Filter Pills + Search + Export */}
            <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
              <div className="flex flex-wrap gap-1.5">
                {[
                  { key: 'ALL', label: `All (${counts.all})` },
                  { key: 'PENDING', label: `Pending (${counts.pending})` },
                  { key: 'ACCEPTED', label: `Accepted (${counts.accepted})` },
                  { key: 'REJECTED', label: `Rejected (${counts.rejected})` },
                ].map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setStatusFilter(tab.key)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition ${statusFilter === tab.key
                      ? 'bg-emerald-600 text-white border-emerald-500'
                      : 'bg-slate-800/90 text-slate-300 border-slate-700 hover:bg-slate-800'
                      }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search entries..."
                  className="flex-1 sm:w-52 px-3 py-1.5 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white placeholder-slate-400 focus:outline-none focus:border-emerald-500"
                />
                {filteredRequests.length > 0 && (
                  <button
                    type="button"
                    onClick={handleExportCsv}
                    className="px-3.5 py-1.5 bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 rounded-lg text-xs font-bold whitespace-nowrap transition"
                  >
                    Export CSV
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Empty State */}
          {!form ? (
            <div className="py-16 px-4 text-center text-sm text-slate-400">
              No registration form has been configured for this auction yet.
            </div>
          ) : filteredRequests.length === 0 ? (
            <div className="py-16 px-4 text-center text-sm text-slate-400">
              No registration entries found.
            </div>
          ) : (
            <>
              {/* Desktop / Tablet Spreadsheet View */}
              <div className="hidden md:block overflow-x-auto max-h-[72vh] custom-scrollbar">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 z-20 bg-slate-950 border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400">
                    <tr>
                      <th className="py-3 px-3 font-bold whitespace-nowrap w-12">#</th>
                      <th className="py-3 px-3 font-bold whitespace-nowrap">Status</th>
                      <th className="py-3 px-3 font-bold whitespace-nowrap">Submitted</th>
                      {sheetColumns.map((col) => (
                        <th key={col.id} className="py-3 px-3 font-bold whitespace-nowrap min-w-[120px]">
                          {col.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {filteredRequests.map((req, idx) => {
                      const normMob = normalizeMobileClient(req.mapped_mobile);
                      const isDup = Boolean(req.status !== 'REJECTED' && normMob && duplicateMobileSet.has(normMob));

                      return (
                        <tr key={req.id} className="hover:bg-slate-800/40 transition-colors">
                          <td className="py-2.5 px-3 font-mono text-slate-400 whitespace-nowrap">
                            {filteredRequests.length - idx}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span className={`inline-block px-2 py-0.5 rounded-md border text-[10px] font-bold uppercase ${STATUS_BADGE[req.status] || 'bg-slate-800 text-slate-300 border-slate-700'}`}>
                              {req.status}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-slate-400 whitespace-nowrap">
                            {req.submitted_at ? new Date(req.submitted_at).toLocaleString() : '—'}
                          </td>

                          {sheetColumns.map((col) => {
                            const val = getCellDisplayValue(req, col);

                            if (col.type === 'file_upload') {
                              if (col.mapTo === 'player_image') {
                                const thumbSrc = req.thumb_url || val;
                                return (
                                  <td key={col.id} className="py-2 px-3 whitespace-nowrap">
                                    {thumbSrc ? (
                                      <button
                                        type="button"
                                        onClick={() => setZoomImage({ src: getImageUrl(val || thumbSrc), alt: req.mapped_name })}
                                        className="w-10 h-10 rounded-lg bg-slate-950 border border-slate-700 overflow-hidden hover:border-emerald-400 transition block"
                                      >
                                        <img
                                          src={getImageUrl(thumbSrc)}
                                          alt={req.mapped_name || 'Photo'}
                                          loading="lazy"
                                          className="w-full h-full object-contain"
                                        />
                                      </button>
                                    ) : (
                                      <span className="text-slate-500">
                                        {req.status === 'REJECTED' ? 'Cleared' : '—'}
                                      </span>
                                    )}
                                  </td>
                                );
                              }

                              return (
                                <td key={col.id} className="py-2.5 px-3 whitespace-nowrap">
                                  {val ? (
                                    <button
                                      type="button"
                                      onClick={() => setZoomImage({ src: getImageUrl(val), alt: `${req.mapped_name || 'Player'} - ${col.label}` })}
                                      className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-emerald-600/25 border border-slate-700 hover:border-emerald-500/40 text-emerald-300 font-semibold transition"
                                    >
                                      View
                                    </button>
                                  ) : (
                                    <span className="text-slate-500">
                                      {req.status === 'REJECTED' ? 'Cleared' : '—'}
                                    </span>
                                  )}
                                </td>
                              );
                            }

                            return (
                              <td key={col.id} className="py-2.5 px-3 text-slate-200 max-w-[240px]">
                                <div className="flex items-center gap-1.5 break-words">
                                  <span className={col.mapTo === 'name' ? 'font-bold text-white' : ''}>
                                    {val || '—'}
                                  </span>
                                  {col.mapTo === 'mobile' && isDup && (
                                    <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-amber-300 text-[9px] font-bold uppercase shrink-0">
                                      Dup
                                    </span>
                                  )}
                                </div>
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile Card View */}
              <div className="md:hidden divide-y divide-slate-800">
                {filteredRequests.map((req, idx) => {
                  const normMob = normalizeMobileClient(req.mapped_mobile);
                  const isDup = Boolean(req.status !== 'REJECTED' && normMob && duplicateMobileSet.has(normMob));

                  return (
                    <div key={req.id} className="p-4 space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          {req.thumb_url || req.image ? (
                            <button
                              type="button"
                              onClick={() => setZoomImage({ src: getImageUrl(req.image || req.thumb_url), alt: req.mapped_name })}
                              className="w-12 h-12 rounded-xl bg-slate-950 border border-slate-700 overflow-hidden shrink-0"
                            >
                              <img
                                src={getImageUrl(req.thumb_url || req.image)}
                                alt={req.mapped_name || 'Photo'}
                                loading="lazy"
                                className="w-full h-full object-contain"
                              />
                            </button>
                          ) : null}
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[11px] font-mono text-slate-500">#{filteredRequests.length - idx}</span>
                              <span className="text-sm font-bold text-white truncate">{req.mapped_name || 'Player'}</span>
                              {isDup && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-amber-300 text-[9px] font-bold uppercase">
                                  Duplicate Mobile
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-400 mt-0.5">
                              {req.submitted_at ? new Date(req.submitted_at).toLocaleString() : ''}
                            </div>
                          </div>
                        </div>
                        <span className={`px-2 py-0.5 rounded-md border text-[10px] font-bold uppercase shrink-0 ${STATUS_BADGE[req.status] || 'bg-slate-800 text-slate-300 border-slate-700'}`}>
                          {req.status}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2 text-xs">
                        {sheetColumns
                          .filter((c) => c.mapTo !== 'player_image')
                          .map((col) => {
                            const val = getCellDisplayValue(req, col);
                            return (
                              <div key={col.id} className="bg-slate-950/70 border border-slate-800/80 rounded-lg p-2 min-w-0">
                                <div className="text-[10px] uppercase tracking-wider text-slate-400 truncate">
                                  {col.label}
                                </div>
                                {col.type === 'file_upload' ? (
                                  val ? (
                                    <button
                                      type="button"
                                      onClick={() => setZoomImage({ src: getImageUrl(val), alt: `${req.mapped_name || 'Player'} - ${col.label}` })}
                                      className="mt-1 px-2.5 py-1 rounded bg-emerald-600/20 border border-emerald-500/30 text-emerald-300 text-[11px] font-semibold"
                                    >
                                      View Image
                                    </button>
                                  ) : (
                                    <div className="mt-0.5 text-slate-500">
                                      {req.status === 'REJECTED' ? 'Cleared' : '—'}
                                    </div>
                                  )
                                ) : (
                                  <div className="mt-0.5 text-slate-100 font-medium break-words">
                                    {val || '—'}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>

      <ImageModal
        src={zoomImage?.src}
        alt={zoomImage?.alt}
        onClose={() => setZoomImage(null)}
      />
    </div>
  );
}
