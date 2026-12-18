import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Clock, Copy, Maximize2, QrCode, Users, X } from 'lucide-react';
import { generateQrMatrix } from '../utils/qrCode';
import { toValidDate } from '../utils/dateUtils';
import { useShareableOrigin } from '../utils/mobileUrl';
import Avatar from './Avatar';
import toast from 'react-hot-toast';

export const QrCodeSvg = ({ value, size = 280 }) => {
  const matrix = useMemo(() => {
    try {
      return generateQrMatrix(value);
    } catch {
      return null;
    }
  }, [value]);

  if (!matrix) {
    return (
      <div className="p-6 text-xs text-slate-500 text-center">
        Unable to render QR code for this URL.
      </div>
    );
  }

  const quietZone = 4;
  const viewSize = matrix.length + quietZone * 2;

  return (
    <svg
      viewBox={`0 0 ${viewSize} ${viewSize}`}
      width={size}
      height={size}
      shapeRendering="crispEdges"
      role="img"
      aria-label={`QR code for ${value}`}
      className="w-full h-auto max-w-[300px] mx-auto rounded-2xl bg-white"
    >
      <rect width={viewSize} height={viewSize} fill="#ffffff" />
      {matrix.map((row, r) =>
        row.map((dark, c) =>
          dark ? (
            <rect
              key={`${r}-${c}`}
              x={c + quietZone}
              y={r + quietZone}
              width={1}
              height={1}
              fill="#0f172a"
            />
          ) : null
        )
      )}
    </svg>
  );
};

const formatCountdown = (closesAt) => {
  const end = toValidDate(closesAt);
  if (!end) return '—';
  const diffSec = Math.max(0, Math.floor((end.getTime() - Date.now()) / 1000));
  if (diffSec === 0) return 'Closed';
  const hrs = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  const pad = (n) => (n < 10 ? `0${n}` : String(n));
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
};

const ProjectorModal = ({ open, onClose, session, records = [], expectedTotal = 32 }) => {
  const [countdown, setCountdown] = useState(() => formatCountdown(session?.closesAt));
  const { origin: shareOrigin } = useShareableOrigin();

  useEffect(() => {
    if (!open) return undefined;
    setCountdown(formatCountdown(session?.closesAt));
    const timer = setInterval(() => {
      setCountdown(formatCountdown(session?.closesAt));
    }, 1000);
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      clearInterval(timer);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, session?.closesAt, onClose]);

  if (!open || !session) return null;

  const code = session.joinCode || '';
  const targetSlug = code || session.id;
  const checkInUrl = `${shareOrigin}/attend/${targetSlug}`;
  const portalUrl = `${shareOrigin}/attend`;
  const presentCount = records.length;
  const pct = expectedTotal > 0 ? Math.min(100, Math.round((presentCount / expectedTotal) * 100)) : 0;
  const recentFive = records.slice(0, 5);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/95 backdrop-blur-sm text-white flex flex-col justify-between p-4 sm:p-8 overflow-y-auto">
      <div className="max-w-6xl w-full mx-auto flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <img
            src="/gic-logo.jpg"
            alt="GICB logo"
            className="w-9 h-9 rounded-full object-cover bg-white p-0.5 shadow-md shrink-0"
          />
          <span className="font-extrabold text-lg tracking-tight text-white">GICB</span>
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/20 border border-emerald-400/30 text-emerald-300 text-xs font-bold uppercase tracking-wider">
            <QrCode className="w-3.5 h-3.5" />
            Classroom Projector Mode
          </span>
          {session.lateAfterMinutes > 0 && (
            <span className="px-3 py-1 rounded-full bg-amber-500/20 border border-amber-400/30 text-amber-200 text-xs font-semibold">
              Late after {session.lateAfterMinutes} min
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-sm font-semibold transition"
        >
          <X className="w-4 h-4" />
          <span>Exit Projector (Esc)</span>
        </button>
      </div>

      <div className="max-w-6xl w-full mx-auto my-auto py-6 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
        {/* Left: Session Info & Live Counter */}
        <div className="lg:col-span-7 space-y-6">
          <div>
            <p className="text-indigo-300 text-sm sm:text-base font-semibold uppercase tracking-wider">
              {session.className}
            </p>
            <h1 className="text-3xl sm:text-5xl font-extrabold tracking-tight mt-1 leading-tight">
              {session.title}
            </h1>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="rounded-3xl bg-white/5 border border-white/10 p-5">
              <div className="flex items-center gap-2 text-slate-400 text-xs font-semibold uppercase tracking-wider">
                <Users className="w-4 h-4 text-emerald-400" />
                <span>Checked In Live</span>
              </div>
              <p className="text-4xl sm:text-5xl font-extrabold mt-2 tabular-nums text-emerald-400">
                {presentCount}{' '}
                <span className="text-2xl font-semibold text-slate-400">/ {expectedTotal}</span>
              </p>
              <div className="mt-3 h-2.5 w-full rounded-full bg-white/10 overflow-hidden">
                <div
                  className="h-full rounded-full bg-emerald-400 transition-all duration-300"
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>

            <div className="rounded-3xl bg-white/5 border border-white/10 p-5">
              <div className="flex items-center gap-2 text-slate-400 text-xs font-semibold uppercase tracking-wider">
                <Clock className="w-4 h-4 text-indigo-400" />
                <span>Time Remaining</span>
              </div>
              <p className="text-4xl sm:text-5xl font-extrabold mt-2 tabular-nums font-mono text-white">
                {countdown}
              </p>
              <p className="text-xs text-slate-400 mt-3">
                Scan the QR code or enter the 6-character code
              </p>
            </div>
          </div>

          {recentFive.length > 0 && (
            <div className="rounded-2xl bg-white/5 border border-white/10 p-4 space-y-2.5">
              <p className="text-xs font-bold uppercase tracking-wider text-slate-400">
                Latest Check-Ins
              </p>
              <div className="flex flex-wrap gap-2">
                {recentFive.map((rec) => (
                  <span
                    key={rec.id}
                    className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-emerald-500/15 border border-emerald-400/30 text-emerald-200 text-xs font-semibold"
                  >
                    {rec.photoUrl ? (
                      <Avatar
                        src={rec.photoUrl}
                        name={rec.studentName}
                        seed={rec.studentId}
                        size="xs"
                      />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                    )}
                    <span>{rec.studentName}</span>
                    <span className="font-mono text-emerald-300/80">({rec.studentId})</span>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Right: Scannable QR + 6-char Join Code */}
        <div className="lg:col-span-5 bg-white text-slate-900 rounded-3xl p-6 sm:p-8 shadow-2xl text-center space-y-5">
          <div className="p-2 rounded-2xl border-2 border-slate-100 inline-block">
            <QrCodeSvg value={checkInUrl} size={270} />
          </div>

          {code && (
            <div className="rounded-2xl bg-indigo-50 border border-indigo-100 p-4">
              <p className="text-xs font-bold uppercase tracking-wider text-indigo-600">
                Or go to <span className="font-mono">{portalUrl.replace(/^https?:\/\//, '')}</span> &amp; enter code
              </p>
              <p className="text-4xl font-mono font-extrabold tracking-[0.22em] text-indigo-950 mt-1">
                {code.slice(0, 3)} {code.slice(3)}
              </p>
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              navigator.clipboard.writeText(checkInUrl);
              toast.success('Check-in link copied!');
            }}
            className="w-full py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 transition"
          >
            <Copy className="w-3.5 h-3.5" />
            <span className="truncate">{checkInUrl}</span>
          </button>
        </div>
      </div>

      <div className="max-w-6xl w-full mx-auto text-center text-xs text-slate-500 flex items-center justify-center gap-2">
        <Maximize2 className="w-3.5 h-3.5" />
        <span>Tip: Press F11 for full-screen classroom projection</span>
      </div>
    </div>
  );
};

export default ProjectorModal;
