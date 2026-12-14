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

  const validateFields = () => {
    const questions = form?.questions || [];
    for (const q of questions) {
      if (!q.required) continue;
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
        // Proceed smoothly if duplicate check fails transiently
      }
    }

    await performSubmit();
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center p-4">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin" />
          <span className="text-sm text-slate-300 font-medium">Loading Registration Form...</span>
        </div>
      </div>
    );
  }

  if (loadError || !form || !isOpen) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl p-6 sm:p-8 text-center shadow-2xl">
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
    );
  }

  if (submitted) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-slate-900 border border-emerald-500/40 rounded-2xl p-6 sm:p-8 text-center shadow-2xl space-y-5">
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
            className="w-full py-3 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-sm font-bold transition shadow-lg shadow-emerald-950/50"
          >
            Fill another form
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 py-5 px-3 sm:py-8 sm:px-4">
      {/* Full-screen Loading Overlay during submission */}
      {submitting && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl px-8 py-6 flex flex-col items-center gap-3 shadow-2xl">
            <div className="w-9 h-9 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin" />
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

      <div className="w-full max-w-2xl mx-auto space-y-4">
        {/* Form Header Card */}
        <div className="bg-slate-900 border border-slate-800 border-t-4 border-t-emerald-500 rounded-2xl p-5 sm:p-7 shadow-xl">
          <div className="flex flex-col sm:flex-row sm:items-center gap-4">
            {form.logo_url && (
              <img
                src={getImageUrl(form.logo_url)}
                alt={form.title}
                className="h-20 w-20 sm:h-24 sm:w-24 object-contain shrink-0 mx-auto sm:mx-0"
              />
            )}
            <div className="min-w-0 text-center sm:text-left">
              <h1 className="text-xl sm:text-2xl font-bold text-white break-words">{form.title}</h1>
              {form.description && (
                <p className="text-sm text-slate-300 mt-1.5 whitespace-pre-line break-words">
                  {form.description}
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Form Questions */}
        <form onSubmit={handleFormSubmit} className="space-y-4">
          {/* Honeypot */}
          <input
            type="text"
            value={honeypot}
            onChange={(e) => setHoneypot(e.target.value)}
            tabIndex={-1}
            autoComplete="off"
            aria-hidden="true"
            className="hidden"
          />

          {(form.questions || []).map((q) => (
            <div key={q.id} className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-6 shadow-md">
              <label className="block text-sm sm:text-base font-semibold text-white mb-3">
                {q.label}
                {q.required && <span className="text-rose-400 ml-1">*</span>}
              </label>

              {q.type === 'short_text' && (
                <input
                  type={q.mapTo === 'age' ? 'number' : q.mapTo === 'mobile' ? 'tel' : 'text'}
                  value={answers[q.id] || ''}
                  onChange={(e) => setAnswers(prev => ({ ...prev, [q.id]: e.target.value }))}
                  className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm sm:text-base text-white focus:outline-none focus:border-emerald-500 transition"
                />
              )}

              {q.type === 'dropdown' && (
                <select
                  value={answers[q.id] || ''}
                  onChange={(e) => setAnswers(prev => ({ ...prev, [q.id]: e.target.value }))}
                  className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm sm:text-base text-white focus:outline-none focus:border-emerald-500 transition"
                >
                  <option value="">Select</option>
                  {(q.options || []).map((opt, idx) => (
                    <option key={idx} value={opt}>{opt}</option>
                  ))}
                </select>
              )}

              {q.type === 'multiple_choice' && (
                <div className="space-y-2">
                  {(q.options || []).map((opt, idx) => {
                    const checked = answers[q.id] === opt;
                    return (
                      <label
                        key={idx}
                        className={`flex items-center gap-3 p-3 rounded-xl border cursor-pointer transition ${checked
                          ? 'bg-emerald-500/15 border-emerald-500/50 text-white'
                          : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-700'
                          }`}
                      >
                        <input
                          type="radio"
                          name={`q_${q.id}`}
                          value={opt}
                          checked={checked}
                          onChange={() => setAnswers(prev => ({ ...prev, [q.id]: opt }))}
                          className="text-emerald-500 bg-slate-900 border-slate-600 focus:ring-emerald-500"
                        />
                        <span className="text-sm">{opt}</span>
                      </label>
                    );
                  })}
                </div>
              )}

              {q.type === 'checkbox' && (
                <div className="space-y-2">
                  {(q.options || []).map((opt, idx) => {
                    const selected = Array.isArray(answers[q.id]) && answers[q.id].includes(opt);
                    return (
                      <label
                        key={idx}
                        className={`flex items-center gap-3 p-3 rounded-xl border cursor-pointer transition ${selected
                          ? 'bg-emerald-500/15 border-emerald-500/50 text-white'
                          : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-700'
                          }`}
                      >
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={() => toggleCheckboxOption(q.id, opt)}
                          className="rounded text-emerald-500 bg-slate-900 border-slate-600 focus:ring-emerald-500"
                        />
                        <span className="text-sm">{opt}</span>
                      </label>
                    );
                  })}
                </div>
              )}

              {q.type === 'file_upload' && (
                <div className="space-y-3">
                  {previews[q.id] ? (
                    <div className="flex flex-col sm:flex-row sm:items-center gap-4 p-3 bg-slate-950 border border-slate-800 rounded-xl">
                      <img
                        src={previews[q.id]}
                        alt={q.label}
                        className="h-32 w-32 object-contain rounded-lg bg-slate-900 mx-auto sm:mx-0"
                      />
                      <div className="flex items-center justify-center sm:justify-start gap-2">
                        <label className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg text-xs font-semibold cursor-pointer">
                          Change File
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
                          className="px-3.5 py-2 bg-red-500/15 hover:bg-red-500/25 text-red-300 rounded-lg text-xs font-semibold"
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  ) : (
                    <label className="block cursor-pointer">
                      <div className="py-6 px-4 rounded-xl border border-dashed border-slate-700 bg-slate-950/70 hover:border-emerald-500 transition text-center">
                        <span className="text-sm font-semibold text-emerald-400">Select Image</span>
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
          ))}

          {formError && (
            <div className="p-3.5 rounded-xl bg-red-500/15 border border-red-500/40 text-red-300 text-sm font-semibold">
              {formError}
            </div>
          )}

          <div className="pt-2 pb-6">
            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-xl text-base font-bold transition shadow-lg shadow-emerald-950/50"
            >
              {submitting ? 'Submitting...' : 'Submit'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
