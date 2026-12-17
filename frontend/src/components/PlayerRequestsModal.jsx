import React, { useState, useEffect, useMemo } from 'react';
import { getImageUrl } from '../utils/imageUtils';
import ImageModal from './ImageModal';

export function RequestsListView({
  fetchRequests,
  onAcceptRequest,
  onAcceptAll,
  onRejectRequest,
  onCountsChange,
  socketRefreshTrigger = 0,
}) {
  const [requests, setRequests] = useState([]);
  const [formDefaults, setFormDefaults] = useState({ default_base_price: 1000, default_category: 'A' });
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('PENDING');
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [previewReq, setPreviewReq] = useState(null);
  const [editFields, setEditFields] = useState({});
  const [zoomImage, setZoomImage] = useState(null);

  const loadData = async () => {
    setLoading(true);
    try {
      const data = await fetchRequests();
      const list = data?.requests || [];
      setRequests(list);
      if (data?.form) {
        setFormDefaults({
          default_base_price: data.form.default_base_price ?? 1000,
          default_category: data.form.default_category || 'A',
        });
      }
      if (onCountsChange) {
        onCountsChange(list.filter(r => r.status === 'PENDING').length);
      }
    } catch (err) {
      console.error('Failed to load player requests:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [socketRefreshTrigger]);

  const counts = useMemo(() => {
    let pending = 0;
    let accepted = 0;
    let rejected = 0;
    requests.forEach(r => {
      if (r.status === 'PENDING') pending += 1;
      else if (r.status === 'ACCEPTED') accepted += 1;
      else if (r.status === 'REJECTED') rejected += 1;
    });
    return { all: requests.length, pending, accepted, rejected };
  }, [requests]);

  const filteredRequests = useMemo(() => {
    const q = search.trim().toLowerCase();
    return requests.filter(r => {
      if (activeTab !== 'ALL' && r.status !== activeTab) return false;
      if (!q) return true;
      return (
        (r.mapped_name || '').toLowerCase().includes(q) ||
        (r.mapped_mobile || '').toLowerCase().includes(q) ||
        (r.mapped_role || '').toLowerCase().includes(q) ||
        (r.mapped_category || '').toLowerCase().includes(q)
      );
    });
  }, [requests, activeTab, search]);

  const openPreview = (reqRow) => {
    setPreviewReq(reqRow);
    setEditFields({
      name: reqRow.mapped_name || '',
      role: reqRow.mapped_role || 'Batsman',
      age: reqRow.mapped_age ?? '',
      category: reqRow.mapped_category || formDefaults.default_category || 'A',
      country: reqRow.mapped_country || '',
      base_price: formDefaults.default_base_price ?? 1000,
    });
  };

  const handleAccept = async (reqId, overrides = {}) => {
    setBusyId(reqId);
    try {
      await onAcceptRequest(reqId, overrides);
      setPreviewReq(null);
      await loadData();
    } catch (err) {
      alert(err.response?.data?.error || err.message || 'Failed to accept request');
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (reqId) => {
    if (!window.confirm('Reject this request? Uploaded files for this request will be removed.')) return;
    setBusyId(reqId);
    try {
      await onRejectRequest(reqId);
      setPreviewReq(null);
      await loadData();
    } catch (err) {
      alert(err.response?.data?.error || err.message || 'Failed to reject request');
    } finally {
      setBusyId(null);
    }
  };

  const handleAcceptAll = async () => {
    if (counts.pending === 0) return;
    if (!window.confirm(`Accept all ${counts.pending} pending requests and add them to the auction?`)) return;
    setBulkBusy(true);
    try {
      await onAcceptAll();
      await loadData();
    } catch (err) {
      alert(err.response?.data?.error || err.message || 'Failed to accept pending requests');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleExportCsv = () => {
    const answerLabels = [];
    const labelSet = new Set();
    filteredRequests.forEach(r => {
      Object.values(r.answers || {}).forEach(entry => {
        if (entry?.label && !labelSet.has(entry.label)) {
          labelSet.add(entry.label);
          answerLabels.push(entry.label);
        }
      });
    });

    const headers = ['ID', 'Status', 'Name', 'Role', 'Age', 'Category', 'Mobile', 'Submitted At', ...answerLabels];
    const escapeCsv = (val) => {
      const s = Array.isArray(val) ? val.join('; ') : String(val ?? '');
      return `"${s.replace(/"/g, '""')}"`;
    };

    const rows = filteredRequests.map(r => {
      const byLabel = {};
      Object.values(r.answers || {}).forEach(entry => {
        if (entry?.label) byLabel[entry.label] = entry.value;
      });
      return [
        r.id,
        r.status,
        r.mapped_name,
        r.mapped_role,
        r.mapped_age ?? '',
        r.mapped_category || '',
        r.mapped_mobile || '',
        r.submitted_at ? new Date(r.submitted_at).toLocaleString() : '',
        ...answerLabels.map(lbl => byLabel[lbl] ?? ''),
      ].map(escapeCsv).join(',');
    });

    const csv = [headers.map(escapeCsv).join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `player_requests_${activeTab.toLowerCase()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-gray-700/70 shrink-0">
        <div className="flex flex-wrap gap-1.5">
          {[
            { key: 'ALL', label: `All (${counts.all})` },
            { key: 'PENDING', label: `Pending (${counts.pending})` },
            { key: 'ACCEPTED', label: `Accepted (${counts.accepted})` },
            { key: 'REJECTED', label: `Rejected (${counts.rejected})` },
          ].map(tab => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors border ${activeTab === tab.key
                ? 'bg-emerald-600 text-white border-emerald-500'
                : 'bg-gray-800 text-gray-300 border-gray-700 hover:bg-gray-700'
                }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name or mobile"
            className="flex-1 sm:w-48 px-3 py-1.5 bg-gray-800 border border-gray-700 rounded-lg text-xs text-white placeholder-gray-400 focus:outline-none focus:border-emerald-500"
          />
          {filteredRequests.length > 0 && (
            <button
              type="button"
              onClick={handleExportCsv}
              className="px-3 py-1.5 bg-gray-800 hover:bg-gray-700 border border-gray-600 text-gray-200 rounded-lg text-xs font-semibold transition-colors"
            >
              Export CSV
            </button>
          )}
          {activeTab === 'PENDING' && counts.pending > 0 && (
            <button
              type="button"
              onClick={handleAcceptAll}
              disabled={bulkBusy}
              className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-lg text-xs font-bold transition-colors"
            >
              {bulkBusy ? 'Accepting...' : `Accept All (${counts.pending})`}
            </button>
          )}
        </div>
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto pt-4 space-y-2.5 pr-1 custom-scrollbar">
        {loading ? (
          <div className="py-12 text-center text-gray-400 text-sm">Loading requests...</div>
        ) : filteredRequests.length === 0 ? (
          <div className="py-12 text-center text-gray-400 text-sm">No {activeTab.toLowerCase()} requests found.</div>
        ) : (
          filteredRequests.map(req => (
            <div
              key={req.id}
              className="bg-gray-800/80 border border-gray-700/80 rounded-xl p-3 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className="w-14 h-16 rounded-lg bg-gray-900 border border-gray-700 overflow-hidden shrink-0 flex items-center justify-center cursor-pointer"
                  onClick={() => req.image && setZoomImage(getImageUrl(req.image))}
                >
                  {req.thumb_url || req.image ? (
                    <img
                      src={getImageUrl(req.thumb_url || req.image)}
                      alt={req.mapped_name}
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <span className="text-xs font-bold text-gray-500">NO IMG</span>
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-sm sm:text-base font-bold text-white truncate">{req.mapped_name}</h4>
                    {activeTab === 'ALL' && (
                      <span className={`px-2 py-0.5 rounded border text-[10px] font-bold uppercase tracking-wider ${req.status === 'ACCEPTED'
                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                        : req.status === 'REJECTED'
                          ? 'bg-red-500/15 border-red-500/40 text-red-300'
                          : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                        }`}>
                        {req.status}
                      </span>
                    )}
                    {req.is_duplicate_mobile && (
                      <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-amber-300 text-[10px] font-bold uppercase tracking-wider">
                        Duplicate Mobile
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-400 mt-1">
                    <span>{req.mapped_role || 'Batsman'}</span>
                    {req.mapped_age && <span>Age: {req.mapped_age}</span>}
                    <span>Category: {req.mapped_category || 'A'}</span>
                    {req.mapped_mobile && <span>Mobile: {req.mapped_mobile}</span>}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => openPreview(req)}
                  className="px-3 py-1.5 bg-gray-700 hover:bg-gray-600 text-white rounded-lg text-xs font-semibold transition-colors"
                >
                  Preview
                </button>
                {req.status === 'PENDING' && (
                  <>
                    <button
                      type="button"
                      disabled={busyId === req.id}
                      onClick={() => handleAccept(req.id)}
                      className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-lg text-xs font-semibold transition-colors"
                    >
                      {busyId === req.id ? 'Adding...' : 'Accept'}
                    </button>
                    <button
                      type="button"
                      disabled={busyId === req.id}
                      onClick={() => handleReject(req.id)}
                      className="px-3 py-1.5 bg-red-600/20 hover:bg-red-600/40 border border-red-500/30 text-red-300 rounded-lg text-xs font-semibold transition-colors"
                    >
                      Reject
                    </button>
                  </>
                )}
              </div>
            </div>
          ))
        )}
      </div>

      {/* Submission Preview Modal */}
      {previewReq && (
        <div
          className="fixed inset-0 z-[80] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
          onClick={() => setPreviewReq(null)}
        >
          <div
            className="w-full max-w-2xl max-h-[90vh] flex flex-col bg-gray-900 border border-gray-700 rounded-2xl shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 sm:px-6 py-4 border-b border-gray-800 bg-gray-800/70 shrink-0">
              <div className="min-w-0">
                <h3 className="text-base sm:text-lg font-bold text-white truncate">{previewReq.mapped_name}</h3>
                <p className="text-xs text-gray-400">Submitted {new Date(previewReq.submitted_at).toLocaleString()}</p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewReq(null)}
                className="w-8 h-8 rounded-lg bg-gray-800 hover:bg-gray-700 text-gray-300 flex items-center justify-center font-bold"
              >
                ×
              </button>
            </div>

            <div className="p-4 sm:p-6 overflow-y-auto space-y-5 custom-scrollbar">
              {previewReq.is_duplicate_mobile && (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs font-semibold">
                  Another active or pending registration shares mobile number {previewReq.mapped_mobile}.
                </div>
              )}

              {/* Photo + Auction Fields */}
              <div className="flex flex-col sm:flex-row gap-4 items-start">
                <div
                  className="w-32 h-40 rounded-xl bg-gray-950 border border-gray-700 overflow-hidden shrink-0 flex items-center justify-center cursor-pointer mx-auto sm:mx-0"
                  onClick={() => previewReq.image && setZoomImage(getImageUrl(previewReq.image))}
                >
                  {previewReq.image ? (
                    <img src={getImageUrl(previewReq.image)} alt={previewReq.mapped_name} className="w-full h-full object-contain" />
                  ) : (
                    <span className="text-xs text-gray-500 font-semibold">No Photo</span>
                  )}
                </div>

                {previewReq.status === 'PENDING' ? (
                  <div className="flex-1 w-full grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] font-semibold text-gray-400 uppercase mb-1">Player Name</label>
                      <input
                        type="text"
                        value={editFields.name || ''}
                        onChange={(e) => setEditFields({ ...editFields, name: e.target.value })}
                        className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg text-sm text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-gray-400 uppercase mb-1">Role</label>
                      <input
                        type="text"
                        value={editFields.role || ''}
                        onChange={(e) => setEditFields({ ...editFields, role: e.target.value })}
                        className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg text-sm text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-gray-400 uppercase mb-1">Age</label>
                      <input
                        type="number"
                        value={editFields.age ?? ''}
                        onChange={(e) => setEditFields({ ...editFields, age: e.target.value })}
                        className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg text-sm text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-gray-400 uppercase mb-1">Category</label>
                      <input
                        type="text"
                        value={editFields.category || ''}
                        onChange={(e) => setEditFields({ ...editFields, category: e.target.value })}
                        className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg text-sm text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-gray-400 uppercase mb-1">Base Price</label>
                      <input
                        type="number"
                        value={editFields.base_price ?? 1000}
                        onChange={(e) => setEditFields({ ...editFields, base_price: e.target.value })}
                        className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg text-sm text-white"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="flex-1 w-full grid grid-cols-2 gap-3 text-xs">
                    <div className="p-2.5 bg-gray-800/70 rounded-lg border border-gray-700/60">
                      <span className="text-gray-400 block">Status</span>
                      <span className="text-white font-bold">{previewReq.status}</span>
                    </div>
                    <div className="p-2.5 bg-gray-800/70 rounded-lg border border-gray-700/60">
                      <span className="text-gray-400 block">Role</span>
                      <span className="text-white font-bold">{previewReq.mapped_role || 'Batsman'}</span>
                    </div>
                    <div className="p-2.5 bg-gray-800/70 rounded-lg border border-gray-700/60">
                      <span className="text-gray-400 block">Category</span>
                      <span className="text-white font-bold">{previewReq.mapped_category || 'A'}</span>
                    </div>
                    <div className="p-2.5 bg-gray-800/70 rounded-lg border border-gray-700/60">
                      <span className="text-gray-400 block">Age</span>
                      <span className="text-white font-bold">{previewReq.mapped_age || '—'}</span>
                    </div>
                  </div>
                )}
              </div>

              {/* All Submitted Form Answers */}
              <div>
                <h4 className="text-xs font-bold uppercase tracking-wider text-gray-400 mb-2">Submitted Form Details</h4>
                <div className="space-y-2">
                  {Object.entries(previewReq.answers || {}).map(([fid, entry]) => {
                    const isFile = entry?.type === 'file_upload' && typeof entry?.value === 'string' && entry.value;
                    const displayVal = Array.isArray(entry?.value)
                      ? entry.value.join(', ')
                      : (entry?.value || '—');

                    return (
                      <div key={fid} className="bg-gray-800/60 border border-gray-700/60 rounded-xl p-3">
                        <div className="text-[11px] font-semibold text-gray-400 mb-1">{entry?.label || fid}</div>
                        {isFile ? (
                          <div
                            className="mt-1 inline-block rounded-lg overflow-hidden border border-gray-700 bg-gray-950 cursor-pointer"
                            onClick={() => setZoomImage(getImageUrl(entry.value))}
                          >
                            <img src={getImageUrl(entry.value)} alt={entry.label} className="max-h-48 object-contain" />
                          </div>
                        ) : (
                          <div className="text-sm text-white break-words">{displayVal}</div>
                        )}
                      </div>
                    );
                  })}
                  {Object.keys(previewReq.answers || {}).length === 0 && (
                    <div className="text-xs text-gray-500">No form fields stored.</div>
                  )}
                </div>
              </div>
            </div>

            {previewReq.status === 'PENDING' && (
              <div className="px-4 sm:px-6 py-4 border-t border-gray-800 bg-gray-800/70 flex gap-3 shrink-0">
                <button
                  type="button"
                  disabled={busyId === previewReq.id}
                  onClick={() => handleAccept(previewReq.id, editFields)}
                  className="flex-1 py-2.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-xl text-sm font-bold transition-colors"
                >
                  {busyId === previewReq.id ? 'Adding to Auction...' : 'Accept & Add to Auction'}
                </button>
                <button
                  type="button"
                  disabled={busyId === previewReq.id}
                  onClick={() => handleReject(previewReq.id)}
                  className="px-5 py-2.5 bg-red-600/20 hover:bg-red-600/40 border border-red-500/30 text-red-300 rounded-xl text-sm font-bold transition-colors"
                >
                  Reject
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {zoomImage && (
        <ImageModal src={zoomImage} alt="Preview" onClose={() => setZoomImage(null)} />
      )}
    </div>
  );
}

export default function PlayerRequestsModal({
  isOpen,
  onClose,
  auctionName,
  fetchRequests,
  onAcceptRequest,
  onAcceptAll,
  onRejectRequest,
  onCountsChange,
  socketRefreshTrigger = 0,
}) {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[60] bg-black/75 backdrop-blur-sm flex items-center justify-center p-2.5 sm:p-4">
      <div className="w-full max-w-4xl h-[90vh] flex flex-col bg-gray-900 border border-gray-700 rounded-2xl shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-4 sm:px-6 py-4 border-b border-gray-800 bg-gray-800/80 shrink-0">
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-white">Player Requests</h2>
            {auctionName && <p className="text-xs text-gray-400 mt-0.5">{auctionName}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-9 h-9 rounded-lg bg-gray-800 hover:bg-gray-700 text-gray-300 flex items-center justify-center text-lg font-bold"
          >
            ×
          </button>
        </div>

        <div className="flex-1 min-h-0 p-4 sm:p-6">
          <RequestsListView
            fetchRequests={fetchRequests}
            onAcceptRequest={onAcceptRequest}
            onAcceptAll={onAcceptAll}
            onRejectRequest={onRejectRequest}
            onCountsChange={onCountsChange}
            socketRefreshTrigger={socketRefreshTrigger}
          />
        </div>
      </div>
    </div>
  );
}
