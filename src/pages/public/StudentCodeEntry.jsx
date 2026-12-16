import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Clock, GraduationCap, KeyRound } from 'lucide-react';
import { formatDateTime } from '../../utils/dateUtils';

export const STUDENT_HISTORY_KEY = 'attendflow_student_history';

export const readStudentHistory = () => {
  try {
    const raw = window.localStorage.getItem(STUDENT_HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

export const appendStudentHistory = (entry) => {
  try {
    const prev = readStudentHistory();
    const next = [entry, ...prev.filter((item) => item.sessionId !== entry.sessionId)].slice(0, 10);
    window.localStorage.setItem(STUDENT_HISTORY_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage restrictions
  }
};

const extractCodeOrId = (input) => {
  const trimmed = String(input || '').trim();
  const urlMatch = trimmed.match(/\/attend\/([^/?#\s]+)/i);
  if (urlMatch) return urlMatch[1];
  return trimmed.replace(/\s+/g, '').toUpperCase();
};

const StudentCodeEntry = () => {
  const navigate = useNavigate();
  const [codeInput, setCodeInput] = useState('');
  const [error, setError] = useState('');
  const [history] = useState(() => readStudentHistory());

  const handleSubmit = (e) => {
    e.preventDefault();
    const target = extractCodeOrId(codeInput);
    if (target.length < 4) {
      setError('Enter the 6-character session code shown by your instructor (or paste the link).');
      return;
    }
    navigate(`/attend/${encodeURIComponent(target)}`);
  };

  return (
    <div className="min-h-screen bg-gradient-to-b from-indigo-50/70 via-slate-50 to-slate-100 flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-md space-y-5">
        <div className="bg-white rounded-3xl border border-slate-200/90 shadow-xl overflow-hidden">
          <div className="bg-gradient-to-br from-indigo-600 to-indigo-700 p-6 text-white">
            <div className="flex items-center gap-2 text-indigo-100 text-xs font-semibold uppercase tracking-wider mb-2">
              <GraduationCap className="w-4 h-4" />
              <span>AttendFlow Student Portal</span>
            </div>
            <h1 className="text-2xl font-bold">Join Class Attendance</h1>
            <p className="text-xs text-indigo-100 mt-1">
              Enter the 6-character code projected in class or paste your attendance link.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="p-6 sm:p-8 space-y-4">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700 mb-1.5">
                Session Code
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                <input
                  type="text"
                  required
                  value={codeInput}
                  onChange={(e) => {
                    setCodeInput(e.target.value);
                    if (error) setError('');
                  }}
                  placeholder="e.g., K7M 4P2"
                  className="w-full pl-10 pr-4 py-3 rounded-xl border border-slate-300 text-base font-mono uppercase tracking-widest focus:ring-2 focus:ring-indigo-600 focus:border-indigo-600 outline-none"
                />
              </div>
              {error && <p className="text-xs font-medium text-rose-600 mt-1.5">{error}</p>}
            </div>

            <button
              type="submit"
              className="w-full py-3.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold rounded-xl shadow-md shadow-indigo-200 flex items-center justify-center gap-2 transition"
            >
              <span>Open Attendance Form</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        </div>

        {history.length > 0 && (
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-3">
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500">
              My Recent Check-Ins on This Device
            </h2>
            <div className="divide-y divide-slate-100">
              {history.map((item, idx) => (
                <div key={`${item.sessionId}-${idx}`} className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900 truncate">
                      {item.sessionTitle}
                    </p>
                    <p className="text-xs text-slate-500 truncate">
                      {item.className} · <span className="font-mono font-semibold text-indigo-700">{item.studentId}</span>
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                        item.statusType === 'late'
                          ? 'bg-amber-50 text-amber-700 border border-amber-200'
                          : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      }`}
                    >
                      <CheckCircle2 className="w-3 h-3" />
                      {item.statusType === 'late' ? 'Late' : 'Present'}
                    </span>
                    <p className="text-[11px] text-slate-400 mt-0.5 flex items-center justify-end gap-1">
                      <Clock className="w-3 h-3" />
                      {formatDateTime(item.submittedAt)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <p className="text-center text-xs text-slate-500">
          Are you an instructor?{' '}
          <Link to="/login" className="font-semibold text-indigo-600 hover:text-indigo-800">
            Teacher Portal Sign In
          </Link>
        </p>
      </div>
    </div>
  );
};

export default StudentCodeEntry;
