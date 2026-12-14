import React, { useState, useEffect } from 'react';
import { useParams } from 'react-router-dom';
import {
  getPublicRegistrationForm,
  checkDuplicateMobile,
  submitPublicRegistration,
} from '../services/public';
import { compressImageForUpload } from '../utils/clientImageCompress';
import { getImageUrl } from '../utils/imageUtils';

export default function PublicRegistrationForm() {
  const { auctionId } = useParams();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [auction, setAuction] = useState(null);
  const [form, setForm] = useState(null);
  const [isOpen, setIsOpen] = useState(false);

  const [answers, setAnswers] = useState({});
  const [files, setFiles] = useState({});
  const [previews, setPreviews] = useState({});
  const [honeypot, setHoneypot] = useState('');

  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [showDuplicateModal, setShowDuplicateModal] = useState(false);
  const [zoomImage, setZoomImage] = useState(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      setLoadError('');
      try {
        const data = await getPublicRegistrationForm(auctionId);
        if (!active) return;
        setAuction(data.auction || null);
        setForm(data.form || null);
        setIsOpen(Boolean(data.isOpen));
      } catch (err) {
        if (!active) return;
        setLoadError(err.message || 'Unable to load registration form');
      } finally {
        if (active) setLoading(false);
      }
    };
    load();
    return () => { active = false; };
  }, [auctionId]);

  const handleFileChange = (qId, file) => {
    if (!file) return;
    setFiles(prev => ({ ...prev, [qId]: file }));
    if (previews[qId]) URL.revokeObjectURL(previews[qId]);
    setPreviews(prev => ({ ...prev, [qId]: URL.createObjectURL(file) }));
  };

  const handleRemoveFile = (qId) => {
    if (previews[qId]) URL.revokeObjectURL(previews[qId]);
    setFiles(prev => {
      const copy = { ...prev };
      delete copy[qId];
      return copy;
    });
    setPreviews(prev => {
      const copy = { ...prev };
      delete copy[qId];
      return copy;
    });
  };

  const toggleCheckboxOption = (qId, option) => {
    setAnswers(prev => {
      const current = Array.isArray(prev[qId]) ? prev[qId] : [];
      const exists = current.includes(option);
      const next = exists ? current.filter(x => x !== option) : [...current, option];
      return { ...prev, [qId]: next };
    });
  };

  const resetFormState = () => {
    Object.values(previews).forEach(url => {
      try { URL.revokeObjectURL(url); } catch {}
    });
    setAnswers({});
    setFiles({});
    setPreviews({});
    setFormError('');
    setSubmitted(false);
    setShowDuplicateModal(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSaveDisplayImage = async (rawUrl, label) => {
    const resolved = getImageUrl(rawUrl);
    if (!resolved) return;
    try {
      const resp = await fetch(resolved);
      if (!resp.ok) throw new Error('Fetch failed');
      const blob = await resp.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      const safeName = String(label || 'image').replace(/[^a-zA-Z0-9_-]/g, '_') || 'image';
      a.download = `${safeName}.webp`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 2000);
    } catch {
      window.open(resolved, '_blank', 'noopener,noreferrer');
    }
  };

  const validateFields = () => {
    const questions = form?.questions || [];
    for (const q of questions) {
      if (q.type === 'image_display' || !q.required) continue;
      if (q.type === 'file_upload') {
        if (!files[q.id]) return `${q.label} is required`;
      } else if (q.type === 'checkbox') {
        const arr = answers[q.id];
        if (!Array.isArray(arr) || arr.length === 0) return `${q.label} is required`;
      } else {
        const val = answers[q.id];
        if (!val || String(val).trim() === '') return `${q.label} is required`;
      }
    }
    return null;
  };

  const performSubmit = async () => {
    setShowDuplicateModal(false);
    setSubmitting(true);
    setFormError('');

    try {
      const fd = new FormData();
      fd.append('answers', JSON.stringify(answers));
      if (honeypot) fd.append('_hp', honeypot);

      const questions = form?.questions || [];
      for (const q of questions) {
        if (q.type === 'file_upload' && files[q.id]) {
          const compressed = await compressImageForUpload(files[q.id], { maxSide: 1600, quality: 0.82 });
          fd.append(`file_${q.id}`, compressed);
        }
      }

      await submitPublicRegistration(auctionId, fd);
      setSubmitted(true);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      setFormError(err.message || 'Submission failed. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleFormSubmit = async (e) => {
    e.preventDefault();
    setFormError('');

    const validationMsg = validateFields();
    if (validationMsg) {
      setFormError(validationMsg);
      return;
    }

    const mobileQuestion = (form?.questions || []).find(q => q.mapTo === 'mobile');
    const mobileVal = mobileQuestion ? String(answers[mobileQuestion.id] || '').trim() : '';

    if (mobileVal) {
      setSubmitting(true);
      try {
        const dupRes = await checkDuplicateMobile(auctionId, mobileVal);
        if (dupRes?.duplicate) {
          setSubmitting(false);
          setShowDuplicateModal(true);
          return;
        }
      } catch {
        // Proceed if check fails transiently
      }
    }

    await performSubmit();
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
        className="absolute inset-0 w-full h-full object-cover opacity-[0.06]"
      />
      <div
        className="absolute -top-24 right-0 w-[45vw] h-[45vw] rounded-full blur-[120px] opacity-15"
        style={{ background: 'radial-gradient(circle, #10B981 0%, transparent 70%)' }}
      />
      <div
        className="absolute -bottom-24 left-0 w-[40vw] h-[40vw] rounded-full blur-[120px] opacity-10"
        style={{ background: 'radial-gradient(circle, #D4AF37 0%, transparent 70%)' }}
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

  if (loadError || !form || !isOpen) {
    return (
      <div className="relative min-h-screen text-white flex flex-col items-center justify-center p-4">
        <PageBackdrop />
        <div className="relative z-10 w-full max-w-md flex flex-col items-center gap-5">
          <img src="/ezauction.png" alt="ezAuction" className="h-10 sm:h-12 object-contain drop-shadow-lg" />
          <div className="w-full bg-slate-900/90 backdrop-blur-xl border border-slate-800 rounded-3xl p-6 sm:p-8 text-center shadow-2xl">
            {form?.logo_url && (
              <img
                src={getImageUrl(form.logo_url)}
                alt={form.title || auction?.name}
                className="h-20 mx-auto mb-4 object-contain"
              />
            )}
            <h1 className="text-xl sm:text-2xl font-bold text-white mb-2">
              {form?.title || auction?.name || 'Registration'}
            </h1>
            <p className="text-sm text-slate-400">
              {loadError || 'Registrations are currently closed for this auction.'}
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (submitted) {
    return (
      <div className="relative min-h-screen text-white flex flex-col items-center justify-center p-4">
        <PageBackdrop />
        <div className="relative z-10 w-full max-w-md flex flex-col items-center gap-5">
          <img src="/ezauction.png" alt="ezAuction" className="h-10 sm:h-12 object-contain drop-shadow-lg" />
          <div className="w-full bg-slate-900/90 backdrop-blur-xl border border-emerald-500/40 rounded-3xl p-6 sm:p-8 text-center shadow-2xl space-y-5">
            <div className="w-14 h-14 mx-auto rounded-full bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center text-emerald-400">
              <svg className="w-7 h-7" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
            </div>
            {form.logo_url && (
              <img
                src={getImageUrl(form.logo_url)}
                alt={form.title}
                className="h-16 mx-auto object-contain"
              />
            )}
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-white">Form Submitted</h1>
              <p className="text-sm text-slate-400 mt-1">{form.title}</p>
            </div>
            <button
              type="button"
              onClick={resetFormState}
              className="w-full py-3 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white rounded-xl text-sm font-bold transition shadow-lg shadow-emerald-950/50"
            >
              Fill another form
            </button>
          </div>
        </div>
      </div>
    );
  }

  const questions = form.questions || [];

  return (
    <div className="relative min-h-screen text-slate-100 py-5 px-3 sm:py-8 sm:px-6">
      <PageBackdrop />

      {/* Zoom Image Lightbox Modal */}
      {zoomImage && (
        <div
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setZoomImage(null)}
        >
          <div
            className="relative max-w-lg w-full bg-slate-900 border border-slate-700 rounded-2xl p-4 shadow-2xl space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            {zoomImage.label && (
              <div className="text-sm font-bold text-white pr-8">{zoomImage.label}</div>
            )}
            <button
              type="button"
              onClick={() => setZoomImage(null)}
              className="absolute top-3 right-3 w-8 h-8 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center justify-center text-base font-bold"
            >
              ×
            </button>
            <div className="bg-white rounded-xl p-3 flex items-center justify-center max-h-[70vh] overflow-hidden">
              <img
                src={getImageUrl(zoomImage.url)}
                alt={zoomImage.label || 'Image'}
                className="max-h-[65vh] max-w-full object-contain"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => handleSaveDisplayImage(zoomImage.url, zoomImage.label)}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold transition"
              >
                Download
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full-screen Loading Overlay during submission */}
      {submitting && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl px-8 py-6 flex flex-col items-center gap-3 shadow-2xl">
            <div className="w-9 h-9 border-2 border-emerald-400 border-t-transparent rounded-full animate-spin" />
            <div className="text-sm font-bold text-white">Submitting Registration...</div>
          </div>
        </div>
      )}

      {/* Duplicate Mobile Confirmation Modal */}
      {showDuplicateModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-slate-900 border border-amber-500/40 rounded-2xl p-6 shadow-2xl space-y-4">
            <h3 className="text-lg font-bold text-white">Mobile Number Already Exists</h3>
            <p className="text-sm text-slate-300">
              A registration with this mobile number already exists for this tournament. Do you still want to continue?
            </p>
            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowDuplicateModal(false)}
                className="flex-1 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-sm font-semibold transition"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={performSubmit}
                className="flex-1 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-sm font-bold transition"
              >
                Continue
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="relative z-10 w-full max-w-4xl mx-auto space-y-5">
        {/* Top Brand Bar */}
        <div className="flex items-center justify-between px-1">
          <img
            src="/ezauction.png"
            alt="ezAuction"
            className="h-9 sm:h-11 md:h-12 object-contain drop-shadow-lg"
          />
          <span className="text-[11px] sm:text-xs font-bold uppercase tracking-[0.2em] text-amber-400/90 border border-amber-400/30 bg-amber-400/10 px-3 py-1 rounded-full">
            Player Registration
          </span>
        </div>

        {/* Main Unified Form Container */}
        <div className="bg-slate-900/85 backdrop-blur-xl border border-slate-800 rounded-3xl shadow-2xl overflow-hidden">
          {/* Top Accent Gradient Stripe */}
          <div className="h-1.5 w-full bg-gradient-to-r from-emerald-500 via-teal-400 to-amber-400" />

          {/* Tournament Header Banner */}
          <div className="px-5 py-5 sm:px-8 sm:py-6 border-b border-slate-800/90 bg-slate-950/40">
            <div className="flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-5">
              {form.logo_url && (
                <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-2xl bg-slate-900/90 border border-slate-700/70 p-2 flex items-center justify-center shrink-0 mx-auto sm:mx-0 shadow-lg">
                  <img
                    src={getImageUrl(form.logo_url)}
                    alt={form.title}
                    className="max-h-full max-w-full object-contain"
                  />
                </div>
              )}
              <div className="min-w-0 flex-1 text-center sm:text-left">
                <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight break-words">
                  {form.title}
                </h1>
                {form.description && (
                  <p className="text-sm text-slate-300 mt-1.5 whitespace-pre-line break-words leading-relaxed">
                    {form.description}
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* 2-Column Responsive Questions Grid */}
          <form onSubmit={handleFormSubmit} className="p-4 sm:p-7 md:p-8">
            <input
              type="text"
              value={honeypot}
              onChange={(e) => setHoneypot(e.target.value)}
              tabIndex={-1}
              autoComplete="off"
              aria-hidden="true"
              className="hidden"
            />

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-5">
              {questions.map((q) => {
                const isWide =
                  ['multiple_choice', 'checkbox'].includes(q.type) &&
                  (q.options || []).length > 6;

                return (
                  <div
                    key={q.id}
                    className={`bg-slate-950/60 border border-slate-800 hover:border-slate-700 focus-within:border-emerald-500/60 focus-within:ring-1 focus-within:ring-emerald-500/25 rounded-2xl p-4 sm:p-5 transition-all flex flex-col justify-between ${isWide ? 'md:col-span-2' : 'col-span-1'}`}
                  >
                    {q.label && (
                      <label className="block text-sm font-semibold text-slate-100 mb-3">
                        {q.label}
                        {q.type !== 'image_display' && q.required && <span className="text-rose-400 ml-1">*</span>}
                      </label>
                    )}

                    {q.type === 'image_display' && q.imageUrl && (
                      <div className="space-y-2.5">
                        <button
                          type="button"
                          onClick={() => setZoomImage({ url: q.imageUrl, label: q.label })}
                          className="w-full bg-white rounded-xl p-2.5 flex items-center justify-center overflow-hidden border border-slate-700/60 hover:ring-2 hover:ring-emerald-400/60 transition cursor-zoom-in"
                        >
                          <img
                            src={getImageUrl(q.imageUrl)}
                            alt={q.label || 'Image'}
                            className="max-h-56 w-auto max-w-full object-contain"
                          />
                        </button>
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setZoomImage({ url: q.imageUrl, label: q.label })}
                            className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg text-xs font-semibold transition"
                          >
                            Zoom
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSaveDisplayImage(q.imageUrl, q.label)}
                            className="px-3 py-1.5 bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/30 rounded-lg text-xs font-semibold transition"
                          >
                            Download
                          </button>
                        </div>
                      </div>
                    )}

                    {q.type === 'short_text' && (
                      <input
                        type={q.mapTo === 'age' ? 'number' : q.mapTo === 'mobile' ? 'tel' : 'text'}
                        value={answers[q.id] || ''}
                        onChange={(e) => setAnswers(prev => ({ ...prev, [q.id]: e.target.value }))}
                        className="w-full px-3.5 py-2.5 bg-slate-900/90 border border-slate-700/80 rounded-xl text-sm text-white focus:outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-500/20 transition"
                      />
                    )}

                    {q.type === 'dropdown' && (
                      <select
                        value={answers[q.id] || ''}
                        onChange={(e) => setAnswers(prev => ({ ...prev, [q.id]: e.target.value }))}
                        className="w-full px-3.5 py-2.5 bg-slate-900/90 border border-slate-700/80 rounded-xl text-sm text-white focus:outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-500/20 transition"
                      >
                        <option value="">Select</option>
                        {(q.options || []).map((opt, idx) => (
                          <option key={idx} value={opt}>{opt}</option>
                        ))}
                      </select>
                    )}

                    {q.type === 'multiple_choice' && (
                      <div className={`grid gap-2 ${(q.options || []).length >= 2 ? 'grid-cols-2' : 'grid-cols-1'}`}>
                        {(q.options || []).map((opt, idx) => {
                          const checked = answers[q.id] === opt;
                          return (
                            <label
                              key={idx}
                              className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl border cursor-pointer transition text-xs sm:text-sm font-medium ${checked
                                ? 'bg-emerald-500/15 border-emerald-500/60 text-white'
                                : 'bg-slate-900/80 border-slate-800 text-slate-300 hover:border-slate-700'
                                }`}
                            >
                              <input
                                type="radio"
                                name={`q_${q.id}`}
                                value={opt}
                                checked={checked}
                                onChange={() => setAnswers(prev => ({ ...prev, [q.id]: opt }))}
                                className="text-emerald-500 bg-slate-900 border-slate-600 focus:ring-emerald-500 shrink-0"
                              />
                              <span className="break-words leading-snug">{opt}</span>
                            </label>
                          );
                        })}
                      </div>
                    )}

                    {q.type === 'checkbox' && (
                      <div className={`grid gap-2 ${(q.options || []).length >= 2 ? 'grid-cols-2' : 'grid-cols-1'}`}>
                        {(q.options || []).map((opt, idx) => {
                          const selected = Array.isArray(answers[q.id]) && answers[q.id].includes(opt);
                          return (
                            <label
                              key={idx}
                              className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl border cursor-pointer transition text-xs sm:text-sm font-medium ${selected
                                ? 'bg-emerald-500/15 border-emerald-500/60 text-white'
                                : 'bg-slate-900/80 border-slate-800 text-slate-300 hover:border-slate-700'
                                }`}
                            >
                              <input
                                type="checkbox"
                                checked={selected}
                                onChange={() => toggleCheckboxOption(q.id, opt)}
                                className="rounded text-emerald-500 bg-slate-900 border-slate-600 focus:ring-emerald-500 shrink-0"
                              />
                              <span className="break-words leading-snug">{opt}</span>
                            </label>
                          );
                        })}
                      </div>
                    )}

                    {q.type === 'file_upload' && (
                      <div>
                        {previews[q.id] ? (
                          <div className="flex items-center gap-3 p-2.5 bg-slate-900/90 border border-slate-700/80 rounded-xl">
                            <img
                              src={previews[q.id]}
                              alt={q.label}
                              className="h-20 w-20 object-contain rounded-lg bg-slate-950 border border-slate-800 shrink-0"
                            />
                            <div className="flex flex-col gap-1.5 min-w-0">
                              <label className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded-lg text-xs font-semibold cursor-pointer text-center transition">
                                Replace
                                <input
                                  type="file"
                                  accept="image/*,.heic,.heif,.avif"
                                  onChange={(e) => { handleFileChange(q.id, e.target.files?.[0]); e.target.value = ''; }}
                                  className="hidden"
                                />
                              </label>
                              <button
                                type="button"
                                onClick={() => handleRemoveFile(q.id)}
                                className="px-3 py-1.5 bg-red-500/15 hover:bg-red-500/25 text-red-300 rounded-lg text-xs font-semibold transition"
                              >
                                Remove
                              </button>
                            </div>
                          </div>
                        ) : (
                          <label className="block cursor-pointer">
                            <div className="py-5 px-4 rounded-xl border border-dashed border-slate-700 bg-slate-900/60 hover:border-emerald-500/70 hover:bg-slate-900 transition flex flex-col items-center justify-center gap-1.5 text-center">
                              <svg className="w-6 h-6 text-emerald-400" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
                              </svg>
                              <span className="text-xs font-semibold text-emerald-400">Upload Image</span>
                            </div>
                            <input
                              type="file"
                              accept="image/*,.heic,.heif,.avif"
                              onChange={(e) => { handleFileChange(q.id, e.target.files?.[0]); e.target.value = ''; }}
                              className="hidden"
                            />
                          </label>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {formError && (
              <div className="mt-5 p-3.5 rounded-xl bg-red-500/15 border border-red-500/40 text-red-300 text-sm font-semibold">
                {formError}
              </div>
            )}

            <div className="mt-6 pt-5 border-t border-slate-800/80 flex justify-end">
              <button
                type="submit"
                disabled={submitting}
                className="w-full md:w-auto md:min-w-[240px] py-3 px-8 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-50 text-white rounded-xl text-sm sm:text-base font-bold transition shadow-lg shadow-emerald-950/60"
              >
                {submitting ? 'Submitting...' : 'Submit Registration'}
              </button>
            </div>
          </form>
        </div>

        {/* Subtle Brand Footer */}
        <div className="flex items-center justify-center gap-2 pt-1 pb-4 opacity-60">
          <img src="/ezauction.png" alt="ezAuction" className="h-5 object-contain" />
        </div>
      </div>
    </div>
  );
}
