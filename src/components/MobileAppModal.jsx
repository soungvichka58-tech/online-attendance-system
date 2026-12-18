import React, { useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Download,
  MoreVertical,
  QrCode,
  Share,
  Smartphone,
  Wifi,
  X,
} from 'lucide-react';
import { QrCodeSvg } from './ProjectorModal';
import { useShareableOrigin } from '../utils/mobileUrl';
import { usePwaInstall } from '../utils/pwaInstall';
import toast from 'react-hot-toast';

const MobileAppModal = ({ open, onClose, defaultPath = '/student' }) => {
  const { origin, isLocalhost, lanIp } = useShareableOrigin();
  const { canInstall, installApp, isIos, isAndroid, isMobile, isStandalone } = usePwaInstall();
  const [tab, setTab] = useState(() => (isMobile ? 'install' : 'qr'));
  const [targetRoute, setTargetRoute] = useState(defaultPath);

  if (!open) return null;

  const mobileUrl = `${origin}${targetRoute}`;

  const handleCopyUrl = () => {
    navigator.clipboard.writeText(mobileUrl);
    toast.success('Mobile link copied!');
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-3xl max-w-md w-full overflow-hidden shadow-2xl border border-slate-100 animate-fade-in-up"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="bg-gradient-to-br from-[#071d3d] via-[#0b3578] to-[#0a58ca] p-5 text-white flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <img
              src="/gic-logo.jpg"
              alt="GICB"
              className="w-11 h-11 rounded-full object-cover bg-white p-0.5 shadow-md shrink-0"
            />
            <div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-sky-300 block">
                iPhone · Android · Laptop
              </span>
              <h3 className="text-lg font-extrabold leading-tight">
                GICB Mobile Phone App
              </h3>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl bg-white/15 hover:bg-white/25 text-white transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Switcher */}
        <div className="p-4 pb-0">
          <div className="grid grid-cols-2 rounded-2xl bg-slate-100 p-1 gap-1">
            <button
              type="button"
              onClick={() => setTab('qr')}
              className={`py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition ${
                tab === 'qr'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <QrCode className="w-3.5 h-3.5 text-blue-600" />
              <span>Scan QR on Phone</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('install')}
              className={`py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition ${
                tab === 'install'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Smartphone className="w-3.5 h-3.5 text-emerald-600" />
              <span>Install on Phone</span>
            </button>
          </div>
        </div>

        {tab === 'qr' ? (
          <div className="p-5 space-y-4">
            <div className="flex items-center justify-center gap-1.5 text-xs">
              <button
                type="button"
                onClick={() => setTargetRoute('/student')}
                className={`px-3 py-1 rounded-full font-bold border transition ${
                  targetRoute === '/student'
                    ? 'bg-blue-50 border-blue-200 text-blue-700'
                    : 'bg-white border-slate-200 text-slate-600'
                }`}
              >
                Classmate Account (/student)
              </button>
              <button
                type="button"
                onClick={() => setTargetRoute('/attend')}
                className={`px-3 py-1 rounded-full font-bold border transition ${
                  targetRoute === '/attend'
                    ? 'bg-blue-50 border-blue-200 text-blue-700'
                    : 'bg-white border-slate-200 text-slate-600'
                }`}
              >
                6-Digit Code (/attend)
              </button>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 flex flex-col items-center">
              <div className="w-48 h-48 bg-white p-2.5 rounded-2xl shadow-sm border border-slate-100 flex items-center justify-center">
                <QrCodeSvg value={mobileUrl} size={172} />
              </div>
              <p className="text-[11px] font-mono text-slate-700 mt-3 break-all text-center font-semibold">
                {mobileUrl}
              </p>
            </div>

            {isLocalhost && (
              <div className="rounded-2xl bg-emerald-50 border border-emerald-200 p-3 flex items-start gap-2.5 text-xs text-emerald-900">
                <Wifi className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <p className="leading-relaxed">
                  {lanIp ? (
                    <>
                      <strong>Wi-Fi Phone Access Ready:</strong> Connect your iPhone or Android phone to the <strong>same Wi-Fi or Laptop Hotspot</strong>, then scan the QR code above!
                    </>
                  ) : (
                    <>
                      Connect your phone to the same Wi-Fi, or deploy GICB to Render/Railway for anywhere-internet mobile access.
                    </>
                  )}
                </p>
              </div>
            )}

            <button
              type="button"
              onClick={handleCopyUrl}
              className="w-full py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center justify-center gap-2 shadow-sm transition"
            >
              <Copy className="w-4 h-4" />
              <span>Copy Mobile Phone Link</span>
            </button>
          </div>
        ) : (
          <div className="p-5 space-y-4">
            {isStandalone && (
              <div className="rounded-2xl bg-emerald-50 border border-emerald-200 p-3.5 flex items-center gap-2.5 text-xs font-bold text-emerald-800">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>GICB is already installed as an app on this device!</span>
              </div>
            )}

            {canInstall && (
              <button
                type="button"
                onClick={async () => {
                  const ok = await installApp();
                  if (ok) {
                    toast.success('GICB App installed!');
                    onClose?.();
                  }
                }}
                className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-[#0ca678] to-[#0b63f6] text-white text-xs sm:text-sm font-bold shadow-md flex items-center justify-center gap-2 transition"
              >
                <Download className="w-4 h-4" />
                <span>Install GICB App Now (1-Tap)</span>
              </button>
            )}

            {/* iPhone / iOS Guide */}
            <div
              className={`rounded-2xl border p-3.5 space-y-2 ${
                isIos
                  ? 'border-blue-300 bg-blue-50/70'
                  : 'border-slate-200 bg-slate-50/70'
              }`}
            >
              <p className="text-xs font-extrabold text-slate-900 flex items-center justify-between">
                <span>iPhone &amp; iPad (Safari)</span>
                {isIos && (
                  <span className="px-2 py-0.5 rounded-full bg-blue-600 text-white text-[10px]">
                    Your Phone
                  </span>
                )}
              </p>
              <ol className="text-xs text-slate-600 space-y-1.5 list-decimal list-inside">
                <li>
                  Open this link in <strong>Safari</strong> and tap{' '}
                  <span className="inline-flex items-center gap-0.5 font-bold text-blue-700">
                    <Share className="w-3.5 h-3.5 inline" /> Share
                  </span>{' '}
                  at the bottom bar.
                </li>
                <li>
                  Scroll down and tap <strong>&ldquo;Add to Home Screen&rdquo;</strong>.
                </li>
                <li>
                  Tap <strong>Add</strong> — the <strong>GICB</strong> icon appears on your iPhone like a native app!
                </li>
              </ol>
            </div>

            {/* Android Guide */}
            <div
              className={`rounded-2xl border p-3.5 space-y-2 ${
                isAndroid
                  ? 'border-emerald-300 bg-emerald-50/70'
                  : 'border-slate-200 bg-slate-50/70'
              }`}
            >
              <p className="text-xs font-extrabold text-slate-900 flex items-center justify-between">
                <span>Android (Chrome / Samsung)</span>
                {isAndroid && (
                  <span className="px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[10px]">
                    Your Phone
                  </span>
                )}
              </p>
              <ol className="text-xs text-slate-600 space-y-1.5 list-decimal list-inside">
                <li>
                  Open this link in <strong>Chrome</strong> and tap the top-right{' '}
                  <span className="inline-flex items-center font-bold text-slate-800">
                    <MoreVertical className="w-3.5 h-3.5 inline" /> Menu
                  </span>
                  .
                </li>
                <li>
                  Tap <strong>&ldquo;Install app&rdquo;</strong> or{' '}
                  <strong>&ldquo;Add to Home screen&rdquo;</strong>.
                </li>
              </ol>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default MobileAppModal;
