import React, { useState, useEffect } from 'react';
import {
  getAuctionForm,
  saveAuctionForm,
  purgeAuctionFormFields,
  getSuperAdminRequests,
  acceptSuperAdminRequest,
  acceptAllSuperAdminRequests,
  rejectSuperAdminRequest,
} from '../services/superAdmin';
import { compressImageForUpload } from '../utils/clientImageCompress';
import { getImageUrl } from '../utils/imageUtils';
import { RequestsListView } from './PlayerRequestsModal';

const QUESTION_TYPES = [
  { value: 'short_text', label: 'Short Answer' },
  { value: 'multiple_choice', label: 'Multiple Choice' },
  { value: 'checkbox', label: 'Checkboxes' },
  { value: 'dropdown', label: 'Dropdown' },
  { value: 'file_upload', label: 'File Upload (Image)' },
  { value: 'image_display', label: 'Image / QR Display' },
];

const AUCTION_FIELD_MAPS = [
  { value: 'none', label: 'Management Only' },
  { value: 'name', label: 'Player Name' },
  { value: 'role', label: 'Player Role' },
  { value: 'age', label: 'Age' },
  { value: 'category', label: 'Category' },
  { value: 'country', label: 'Country' },
  { value: 'mobile', label: 'Mobile Number' },
  { value: 'player_image', label: 'Player Photo (Used in Auction)' },
];

export default function FormBuilderModal({ auction, onClose, onToast }) {
  const [activeTab, setActiveTab] = useState('builder'); // 'builder' | 'responses' | 'delete_fields'
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [isOpen, setIsOpen] = useState(true);
  const [defaultBasePrice, setDefaultBasePrice] = useState(1000);
  const [defaultCategory, setDefaultCategory] = useState('A');
  const [logoUrl, setLogoUrl] = useState(null);
  const [logoFile, setLogoFile] = useState(null);
  const [logoPreview, setLogoPreview] = useState(null);
  const [removeLogo, setRemoveLogo] = useState(false);
  const [questions, setQuestions] = useState([]);
  const [questionImageFiles, setQuestionImageFiles] = useState({});
  const [questionImagePreviews, setQuestionImagePreviews] = useState({});
  const [isSaved, setIsSaved] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [storedFields, setStoredFields] = useState([]);

  // Delete Fields state
  const [selectedPurgeIds, setSelectedPurgeIds] = useState([]);
  const [removeFromFormToo, setRemoveFromFormToo] = useState(true);
  const [purging, setPurging] = useState(false);

  const shareUrl = `${window.location.origin}/auction/${auction.id}/register`;
  const sheetShareUrl = `${window.location.origin}/auction/${auction.id}/registrations`;

  const loadForm = async () => {
    setLoading(true);
    try {
      const data = await getAuctionForm(auction.id);
      const f = data.form;
      setTitle(f.title || auction.name || '');
      setDescription(f.description || '');
      setIsOpen(f.is_open !== false);
      setDefaultBasePrice(f.default_base_price ?? 1000);
      setDefaultCategory(f.default_category || 'A');
      setLogoUrl(f.logo_url || null);
      setLogoPreview(f.logo_url ? getImageUrl(f.logo_url) : null);
      setLogoFile(null);
      setRemoveLogo(false);
      setQuestions(Array.isArray(f.questions) ? f.questions : []);
      setQuestionImageFiles({});
      setQuestionImagePreviews({});
      setIsSaved(Boolean(data.isSaved));
      setPendingCount(data.pendingCount || 0);
      setStoredFields(data.storedFields || []);
    } catch (err) {
      onToast?.(err.response?.data?.error || 'Failed to load form configuration');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadForm();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auction.id]);

  const handleLogoSelect = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const compressed = await compressImageForUpload(file, { maxSide: 800, quality: 0.85 });
    setLogoFile(compressed);
    setRemoveLogo(false);
    const reader = new FileReader();
    reader.onload = () => setLogoPreview(reader.result);
    reader.readAsDataURL(compressed);
  };

  const handleQuestionImageSelect = async (qId, e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const compressed = await compressImageForUpload(file, { maxSide: 1200, quality: 0.9 });
    setQuestionImageFiles(prev => ({ ...prev, [qId]: compressed }));
    const reader = new FileReader();
    reader.onload = () => setQuestionImagePreviews(prev => ({ ...prev, [qId]: reader.result }));
    reader.readAsDataURL(compressed);
  };

  const handleRemoveQuestionImage = (index, qId) => {
    setQuestionImageFiles(prev => {
      const next = { ...prev };
      delete next[qId];
      return next;
    });
    setQuestionImagePreviews(prev => {
      const next = { ...prev };
      delete next[qId];
      return next;
    });
    updateQuestion(index, { imageUrl: null });
  };

  const addQuestion = () => {
    const newId = `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setQuestions(prev => [
      ...prev,
      {
        id: newId,
        label: '',
        type: 'short_text',
        required: false,
        options: ['Option 1', 'Option 2'],
        mapTo: 'none',
        imageUrl: null,
      },
    ]);
  };

  const updateQuestion = (index, patch) => {
    setQuestions(prev =>
      prev.map((q, i) => {
        if (i !== index) return q;
        const next = { ...q, ...patch };
        if (next.type === 'image_display') {
          next.required = false;
          next.mapTo = 'none';
        } else if (['multiple_choice', 'checkbox', 'dropdown'].includes(next.type) && (!next.options || next.options.length === 0)) {
          next.options = ['Option 1', 'Option 2'];
        }
        return next;
      })
    );
  };

  const moveQuestion = (index, dir) => {
    const target = index + dir;
    if (target < 0 || target >= questions.length) return;
    const copy = [...questions];
    [copy[index], copy[target]] = [copy[target], copy[index]];
    setQuestions(copy);
  };

  const removeQuestion = (index) => {
    const target = questions[index];
    if (target?.id) {
      setQuestionImageFiles(prev => {
        const next = { ...prev };
        delete next[target.id];
        return next;
      });
      setQuestionImagePreviews(prev => {
        const next = { ...prev };
        delete next[target.id];
        return next;
      });
    }
    setQuestions(prev => prev.filter((_, i) => i !== index));
  };

  const handleSave = async () => {
    if (!title.trim()) {
      alert('Form title is required');
      return;
    }
    const validQuestions = questions.filter(
      q =>
        String(q.label || '').trim() !== '' ||
        (q.type === 'image_display' && (q.imageUrl || questionImageFiles[q.id]))
    );
    if (validQuestions.length === 0) {
      alert('Add at least one question');
      return;
    }
    const missingDisplayImg = validQuestions.find(
      q => q.type === 'image_display' && !q.imageUrl && !questionImageFiles[q.id]
    );
    if (missingDisplayImg) {
      alert(`Please upload an image for "${missingDisplayImg.label || 'Image / QR Display'}"`);
      return;
    }

    setSaving(true);
    try {
      const fd = new FormData();
      fd.append('title', title.trim());
      fd.append('description', description.trim());
      fd.append('is_open', String(isOpen));
      fd.append('default_base_price', String(defaultBasePrice || 1000));
      fd.append('default_category', String(defaultCategory || 'A').trim() || 'A');
      fd.append('questions', JSON.stringify(validQuestions));
      if (removeLogo) fd.append('removeLogo', 'true');
      if (logoFile) fd.append('logo', logoFile);

      validQuestions.forEach(q => {
        if (q.type === 'image_display' && questionImageFiles[q.id]) {
          fd.append(`q_image_${q.id}`, questionImageFiles[q.id]);
        }
      });

      const res = await saveAuctionForm(auction.id, fd);
      setIsSaved(true);
      setQuestions(res.form?.questions || validQuestions);
      setQuestionImageFiles({});
      setQuestionImagePreviews({});
      if (res.form?.logo_url) {
        setLogoUrl(res.form.logo_url);
        setLogoPreview(getImageUrl(res.form.logo_url));
      } else if (removeLogo) {
        setLogoUrl(null);
        setLogoPreview(null);
      }
      setLogoFile(null);
      onToast?.('Registration form saved');
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to save form');
    } finally {
      setSaving(false);
    }
  };

  const handleCopyShareUrl = () => {
    navigator.clipboard.writeText(shareUrl);
    onToast?.('Form link copied');
  };

  const handleCopySheetUrl = () => {
    navigator.clipboard.writeText(sheetShareUrl);
    onToast?.('Management sheet link copied');
  };

  const togglePurgeId = (id) => {
    setSelectedPurgeIds(prev =>
      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
    );
  };

  const handlePurgeFields = async () => {
    if (selectedPurgeIds.length === 0) return;
    if (
      !window.confirm(
        'Permanently delete the selected fields from the database and clear their uploaded files from storage? This cannot be undone.'
      )
    ) {
      return;
    }

    setPurging(true);
    try {
      const res = await purgeAuctionFormFields(auction.id, selectedPurgeIds, removeFromFormToo);
      onToast?.(
        `Deleted ${res.deletedStorageFiles || 0} storage files across ${res.cleanedSubmissions || 0} records`
      );
      setSelectedPurgeIds([]);
      await loadForm();
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to delete fields');
    } finally {
      setPurging(false);
    }
  };

  const combinedPurgeFields = (() => {
    const map = new Map();
    storedFields.forEach(sf => map.set(String(sf.id), sf));
    questions.forEach(q => {
      const id = String(q.id);
      if (!map.has(id)) {
        map.set(id, {
          id,
          label: q.label || id,
          type: q.type,
          mapTo: q.mapTo || 'none',
          responseCount: 0,
          fileCount: q.type === 'image_display' && q.imageUrl ? 1 : 0,
        });
      }
    });
    return Array.from(map.values());
  })();

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4">
      <div className="w-full max-w-4xl h-[92vh] flex flex-col bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl overflow-hidden">
        {/* Top Header */}
        <div className="px-4 sm:px-6 py-4 border-b border-slate-800 bg-slate-950/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-white">Registration Form</h2>
            <p className="text-xs text-slate-400 font-mono">{auction.name} ({auction.id})</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex bg-slate-800 p-1 rounded-xl border border-slate-700">
              <button
                type="button"
                onClick={() => setActiveTab('builder')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${activeTab === 'builder' ? 'bg-emerald-600 text-white' : 'text-slate-300 hover:text-white'}`}
              >
                Form Builder
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('responses')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${activeTab === 'responses' ? 'bg-emerald-600 text-white' : 'text-slate-300 hover:text-white'}`}
              >
                Requests ({pendingCount})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('delete_fields')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${activeTab === 'delete_fields' ? 'bg-red-600 text-white' : 'text-slate-300 hover:text-white'}`}
              >
                Delete Fields
              </button>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="w-9 h-9 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center justify-center text-lg font-bold"
            >
              ×
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
          {loading ? (
            <div className="flex-1 flex items-center justify-center text-slate-400 text-sm">Loading form...</div>
          ) : activeTab === 'builder' ? (
            <>
              <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5 custom-scrollbar">
                {/* Shareable Links Bar */}
                <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-3 sm:p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-0.5">
                        Player Registration Link
                      </div>
                      <div className="text-xs font-mono text-emerald-400 truncate">{shareUrl}</div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={handleCopyShareUrl}
                        className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-emerald-400 border border-slate-700 rounded-lg text-xs font-semibold transition"
                      >
                        Copy Form Link
                      </button>
                      {isSaved && (
                        <a
                          href={`/auction/${auction.id}/register`}
                          target="_blank"
                          rel="noreferrer"
                          className="px-3 py-1.5 bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/30 rounded-lg text-xs font-semibold transition"
                        >
                          Open Form
                        </a>
                      )}
                    </div>
                  </div>

                  <div className="pt-2.5 border-t border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-0.5">
                        Management Live Sheet Link
                      </div>
                      <div className="text-xs font-mono text-amber-300 truncate">{sheetShareUrl}</div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={handleCopySheetUrl}
                        className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700 rounded-lg text-xs font-semibold transition"
                      >
                        Copy Sheet Link
                      </button>
                      {isSaved && (
                        <a
                          href={`/auction/${auction.id}/registrations`}
                          target="_blank"
                          rel="noreferrer"
                          className="px-3 py-1.5 bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 rounded-lg text-xs font-semibold transition"
                        >
                          Open Sheet
                        </a>
                      )}
                    </div>
                  </div>
                </div>

                {/* Form Header Settings */}
                <div className="bg-slate-800/50 border border-slate-700/80 rounded-2xl p-4 sm:p-5 space-y-4">
                  <div className="flex flex-col sm:flex-row gap-4 items-start">
                    {/* Logo Upload */}
                    <div className="w-full sm:w-36 shrink-0">
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">Tournament Logo</label>
                      <label className="block cursor-pointer">
                        <div className="h-28 rounded-xl border border-dashed border-slate-600 bg-slate-950/70 hover:border-emerald-500 transition flex items-center justify-center overflow-hidden p-2">
                          {logoPreview ? (
                            <img src={logoPreview} alt="Logo" className="max-h-full max-w-full object-contain" />
                          ) : (
                            <span className="text-xs text-slate-400 font-medium">Upload Logo</span>
                          )}
                        </div>
                        <input
                          type="file"
                          accept="image/*,.heic,.heif,.avif"
                          onChange={(e) => { handleLogoSelect(e); e.target.value = ''; }}
                          className="hidden"
                        />
                      </label>
                      {logoPreview && (
                        <button
                          type="button"
                          onClick={() => { setLogoFile(null); setLogoPreview(null); setRemoveLogo(true); }}
                          className="mt-1.5 w-full text-center text-[11px] text-red-400 hover:text-red-300 font-semibold"
                        >
                          Remove Logo
                        </button>
                      )}
                    </div>

                    {/* Title & Description */}
                    <div className="flex-1 w-full space-y-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1">Tournament Title</label>
                        <input
                          type="text"
                          value={title}
                          onChange={(e) => setTitle(e.target.value)}
                          placeholder="Tournament Title"
                          className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm text-white focus:outline-none focus:border-emerald-500"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1">Description</label>
                        <textarea
                          rows={2}
                          value={description}
                          onChange={(e) => setDescription(e.target.value)}
                          placeholder="Description"
                          className="w-full px-3.5 py-2 bg-slate-950 border border-slate-700 rounded-xl text-sm text-white focus:outline-none focus:border-emerald-500 resize-y"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Auction Import Defaults + Status Toggle */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-700/60">
                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1">Default Base Price</label>
                      <input
                        type="number"
                        min="0"
                        value={defaultBasePrice}
                        onChange={(e) => setDefaultBasePrice(e.target.value)}
                        className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-sm text-white focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1">Default Category</label>
                      <input
                        type="text"
                        value={defaultCategory}
                        onChange={(e) => setDefaultCategory(e.target.value)}
                        className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-sm text-white focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                    <div className="flex flex-col justify-end">
                      <button
                        type="button"
                        onClick={() => setIsOpen(prev => !prev)}
                        className={`w-full py-2 px-3 rounded-xl text-xs font-bold border transition ${isOpen
                          ? 'bg-emerald-600/20 text-emerald-300 border-emerald-500/40'
                          : 'bg-red-500/15 text-red-300 border-red-500/30'
                          }`}
                      >
                        {isOpen ? 'Status: Accepting Responses' : 'Status: Closed'}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Questions List */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold uppercase tracking-wider text-slate-300">Form Questions</h3>
                    <button
                      type="button"
                      onClick={addQuestion}
                      className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-bold transition"
                    >
                      + Add Question
                    </button>
                  </div>

                  {questions.map((q, idx) => {
                    const qImgPreview =
                      questionImagePreviews[q.id] ||
                      (q.imageUrl ? getImageUrl(q.imageUrl) : null);

                    return (
                      <div key={q.id || idx} className="bg-slate-800/50 border border-slate-700 rounded-2xl p-4 space-y-3">
                        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-center">
                          <div className="sm:col-span-5">
                            <input
                              type="text"
                              value={q.label}
                              onChange={(e) => updateQuestion(idx, { label: e.target.value })}
                              placeholder={q.type === 'image_display' ? 'Title / Caption' : 'Question'}
                              className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-sm text-white focus:outline-none focus:border-emerald-500"
                            />
                          </div>
                          <div className="sm:col-span-3">
                            <select
                              value={q.type}
                              onChange={(e) => updateQuestion(idx, { type: e.target.value })}
                              className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white focus:outline-none focus:border-emerald-500"
                            >
                              {QUESTION_TYPES.map(t => (
                                <option key={t.value} value={t.value}>{t.label}</option>
                              ))}
                            </select>
                          </div>
                          <div className="sm:col-span-4">
                            {q.type === 'image_display' ? (
                              <div className="px-3 py-2 bg-slate-950/60 border border-slate-800 rounded-lg text-xs text-slate-400 font-medium text-center">
                                Display Only
                              </div>
                            ) : (
                              <select
                                value={q.mapTo || 'none'}
                                onChange={(e) => updateQuestion(idx, { mapTo: e.target.value })}
                                className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-emerald-300 focus:outline-none focus:border-emerald-500"
                              >
                                {AUCTION_FIELD_MAPS.map(m => (
                                  <option key={m.value} value={m.value}>{m.label}</option>
                                ))}
                              </select>
                            )}
                          </div>
                        </div>

                        {q.type === 'image_display' && (
                          <div className="pl-2 border-l-2 border-emerald-500/40">
                            {qImgPreview ? (
                              <div className="flex flex-wrap items-center gap-3 p-3 bg-slate-950/70 border border-slate-700 rounded-xl">
                                <div className="bg-white rounded-lg p-1.5 shrink-0">
                                  <img
                                    src={qImgPreview}
                                    alt={q.label || 'Question image'}
                                    className="h-24 w-24 object-contain"
                                  />
                                </div>
                                <div className="flex flex-col gap-2">
                                  <label className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded-lg text-xs font-semibold cursor-pointer text-center transition">
                                    Replace Image
                                    <input
                                      type="file"
                                      accept="image/*,.heic,.heif,.avif"
                                      onChange={(e) => { handleQuestionImageSelect(q.id, e); e.target.value = ''; }}
                                      className="hidden"
                                    />
                                  </label>
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveQuestionImage(idx, q.id)}
                                    className="px-3 py-1.5 bg-red-500/15 hover:bg-red-500/25 text-red-300 rounded-lg text-xs font-semibold transition"
                                  >
                                    Remove Image
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <label className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-dashed border-slate-600 bg-slate-950/70 hover:border-emerald-500 text-xs font-semibold text-emerald-400 cursor-pointer transition">
                                <span>Upload Image / QR Code</span>
                                <input
                                  type="file"
                                  accept="image/*,.heic,.heif,.avif"
                                  onChange={(e) => { handleQuestionImageSelect(q.id, e); e.target.value = ''; }}
                                  className="hidden"
                                />
                              </label>
                            )}
                          </div>
                        )}

                        {['multiple_choice', 'checkbox', 'dropdown'].includes(q.type) && (
                          <div className="space-y-1.5 pl-2 border-l-2 border-slate-700">
                            {(q.options || []).map((opt, optIdx) => (
                              <div key={optIdx} className="flex items-center gap-2">
                                <input
                                  type="text"
                                  value={opt}
                                  onChange={(e) => {
                                    const nextOpts = [...(q.options || [])];
                                    nextOpts[optIdx] = e.target.value;
                                    updateQuestion(idx, { options: nextOpts });
                                  }}
                                  placeholder={`Option ${optIdx + 1}`}
                                  className="flex-1 sm:max-w-xs px-2.5 py-1.5 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white"
                                />
                                {(q.options || []).length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const nextOpts = (q.options || []).filter((_, j) => j !== optIdx);
                                      updateQuestion(idx, { options: nextOpts });
                                    }}
                                    className="px-2 py-1 text-xs text-slate-400 hover:text-red-400"
                                  >
                                    ×
                                  </button>
                                )}
                              </div>
                            ))}
                            <button
                              type="button"
                              onClick={() => updateQuestion(idx, { options: [...(q.options || []), `Option ${(q.options || []).length + 1}`] })}
                              className="text-xs font-semibold text-emerald-400 hover:text-emerald-300 mt-1"
                            >
                              + Add Option
                            </button>
                          </div>
                        )}

                        <div className="flex items-center justify-between pt-2 border-t border-slate-700/60 text-xs">
                          {q.type === 'image_display' ? (
                            <span className="text-slate-400">Image Display</span>
                          ) : (
                            <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={Boolean(q.required)}
                                onChange={(e) => updateQuestion(idx, { required: e.target.checked })}
                                className="rounded border-slate-600 bg-slate-950 text-emerald-500"
                              />
                              <span>Required</span>
                            </label>
                          )}

                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => moveQuestion(idx, -1)}
                              className="px-2 py-1 bg-slate-900 hover:bg-slate-700 disabled:opacity-30 text-slate-300 rounded border border-slate-700"
                            >
                              Up
                            </button>
                            <button
                              type="button"
                              disabled={idx === questions.length - 1}
                              onClick={() => moveQuestion(idx, 1)}
                              className="px-2 py-1 bg-slate-900 hover:bg-slate-700 disabled:opacity-30 text-slate-300 rounded border border-slate-700"
                            >
                              Down
                            </button>
                            <button
                              type="button"
                              onClick={() => removeQuestion(idx)}
                              className="px-2.5 py-1 bg-red-500/15 hover:bg-red-500/30 text-red-300 rounded border border-red-500/20"
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Sticky Footer */}
              <div className="px-4 sm:px-6 py-4 border-t border-slate-800 bg-slate-950/80 flex items-center justify-end gap-3 shrink-0">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-semibold transition"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleSave}
                  className="px-6 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-xl text-xs sm:text-sm font-bold transition shadow-lg shadow-emerald-950/50"
                >
                  {saving ? 'Saving...' : 'Save Form'}
                </button>
              </div>
            </>
          ) : activeTab === 'responses' ? (
            <div className="flex-1 min-h-0 p-4 sm:p-6">
              <RequestsListView
                fetchRequests={() => getSuperAdminRequests(auction.id)}
                onAcceptRequest={(id, overrides) => acceptSuperAdminRequest(auction.id, id, overrides)}
                onAcceptAll={() => acceptAllSuperAdminRequests(auction.id)}
                onRejectRequest={(id) => rejectSuperAdminRequest(auction.id, id)}
                onCountsChange={(cnt) => setPendingCount(cnt)}
              />
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4 custom-scrollbar">
              <div className="bg-slate-800/60 border border-slate-700 rounded-2xl p-4 sm:p-5 space-y-3">
                <h3 className="text-base font-bold text-white">Delete Fields Permanently</h3>
                <div className="space-y-2 pt-2">
                  {combinedPurgeFields.length === 0 ? (
                    <div className="text-xs text-slate-400 py-4">No stored fields found.</div>
                  ) : (
                    combinedPurgeFields.map(field => {
                      const checked = selectedPurgeIds.includes(field.id);
                      return (
                        <label
                          key={field.id}
                          className={`flex items-center justify-between gap-3 p-3 rounded-xl border cursor-pointer transition ${checked
                            ? 'bg-red-500/10 border-red-500/40'
                            : 'bg-slate-900/70 border-slate-700/80 hover:border-slate-600'
                            }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => togglePurgeId(field.id)}
                              className="rounded border-slate-600 bg-slate-950 text-red-500"
                            />
                            <div className="min-w-0">
                              <div className="text-sm font-semibold text-white truncate">{field.label}</div>
                              <div className="text-[11px] text-slate-400">
                                {field.responseCount} responses{field.fileCount > 0 ? ` · ${field.fileCount} files` : ''}
                              </div>
                            </div>
                          </div>
                          <span className="text-[10px] uppercase tracking-wider font-bold text-slate-400 shrink-0">
                            {field.type}
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>

                {combinedPurgeFields.length > 0 && (
                  <div className="pt-3 border-t border-slate-700/70 space-y-3">
                    <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={removeFromFormToo}
                        onChange={(e) => setRemoveFromFormToo(e.target.checked)}
                        className="rounded border-slate-600 bg-slate-950 text-red-500"
                      />
                      <span>Also remove selected questions from the form</span>
                    </label>
                    <button
                      type="button"
                      disabled={selectedPurgeIds.length === 0 || purging}
                      onClick={handlePurgeFields}
                      className="w-full sm:w-auto px-5 py-2.5 bg-red-600 hover:bg-red-500 disabled:opacity-40 text-white rounded-xl text-xs font-bold transition"
                    >
                      {purging ? 'Deleting...' : `Delete Selected Fields Permanently (${selectedPurgeIds.length})`}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
