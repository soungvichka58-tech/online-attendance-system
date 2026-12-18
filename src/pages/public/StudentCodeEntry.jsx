import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Clock, KeyRound } from 'lucide-react';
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
    <div className="min-h-screen bg-gic-student-canvas flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-[420px] space-y-5 animate-fade-in-up">
        <div className="bg-white rounded-[28px] border border-white/90 shadow-[0_24px_60px_-15px_rgba(30,58,138,0.18)] overflow-hidden">
          <div className="bg-gradient-to-b from-[#071d3d] via-[#0b3578] to-[#0a58ca] p-6 text-white">
            <div className="flex items-center gap-3 mb-3.5">
              <img
                src="/gic-logo.jpg"
                alt="GICB logo"
                className="w-11 h-11 rounded-full object-cover bg-white p-0.5 shadow-md shrink-0"
              />
              <div>
                <div className="text-[17px] font-extrabold tracking-tight text-white leading-none">
                  GICB
                </div>
                <div className="text-[10px] text-blue-100/90 font-semibold uppercase tracking-[0.12em] mt-1">
                  Student Check-In
                </div>
              </div>
            </div>
            <h1 className="text-xl font-bold">Join Class Attendance</h1>
            <p className="text-xs text-blue-100/85 mt-1">
              Enter the 6-character code projected on screen or paste your attendance link.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="p-6 space-y-4">
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                Classroom Session Code
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-[#2563eb] absolute left-4 top-3.5" />
                <input
                  type="text"
                  required
                  value={codeInput}
                  onChange={(e) => {
                    setCodeInput(e.target.value);
                    if (error) setError('');
                  }}
                  placeholder="K7M 4P2"
                  className="w-full pl-11 pr-4 py-3 rounded-xl border border-slate-200 focus:border-blue-500 text-base font-mono font-bold uppercase tracking-[0.18em] text-slate-900 focus:ring-4 focus:ring-blue-500/10 outline-none transition"
                />
              </div>
              {error && <p className="text-xs font-medium text-rose-600 mt-1.5">{error}</p>}
            </div>

            <button
              type="submit"
              className="w-full py-3.5 px-4 rounded-xl bg-gradient-to-r from-[#0b63f6] via-[#2b5bf5] to-[#5b3df5] hover:from-[#0956d9] hover:to-[#4c2fe0] text-white text-sm font-bold shadow-[0_10px_24px_-6px_rgba(43,91,245,0.5)] flex items-center justify-center gap-2 transition"
            >
              <span>Open Attendance Form</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        </div>

        {history.length > 0 && (
          <div className="bg-white rounded-[24px] border border-white/90 p-5 shadow-[0_16px_40px_-15px_rgba(30,58,138,0.12)] space-y-3">
            <h2 className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              My Recent Check-Ins on This Device
            </h2>
            <div className="divide-y divide-slate-100">
              {history.map((item, idx) => (
                <div
                  key={`${item.sessionId}-${idx}`}
                  className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-slate-900 truncate">
                      {item.sessionTitle}
                    </p>
                    <p className="text-xs text-slate-500 truncate">
                      {item.className} ·{' '}
                      <span className="font-mono font-bold text-[#14804a]">{item.studentId}</span>
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <span
                      className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                        item.statusType === 'late'
                          ? 'bg-amber-50 text-amber-700 border border-amber-200'
                          : 'bg-[#eefaf3] text-[#14804a] border border-[#ccebd9]'
                      }`}
                    >
                      <CheckCircle2 className="w-3 h-3" />
                      {item.statusType === 'late' ? 'Late' : 'Present'}
                    </span>
                    <p className="text-[11px] text-slate-400 mt-0.5 flex items-center justify-end gap-1 tabular-nums">
                      <Clock className="w-3 h-3" />
                      {formatDateTime(item.submittedAt)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="bg-white rounded-[24px] border border-white/90 p-4 shadow-[0_16px_40px_-15px_rgba(30,58,138,0.12)] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-extrabold text-slate-900">Have a Classmate Account?</p>
            <p className="text-[11px] text-slate-500">
              Sign in with your Student ID to submit sessions &amp; view your history.
            </p>
          </div>
          <Link
            to="/student/login"
            className="shrink-0 inline-flex items-center gap-1 px-3.5 py-2 rounded-xl bg-[#eef5ff] hover:bg-blue-100 text-xs font-bold text-[#0b63f6] transition"
          >
            <span>Sign In</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>

        <p className="text-center text-xs text-slate-500">
          Admin / Instructor?{' '}
          <Link to="/login" className="font-bold text-[#0b63f6] hover:underline">
            Open GICB Admin Portal
          </Link>
        </p>
      </div>
    </div>
  );
};

export default StudentCodeEntry;
