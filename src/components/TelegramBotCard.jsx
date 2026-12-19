import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Link2,
  RefreshCw,
  Save,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  detectTelegramChats,
  fetchTelegramSettings,
  saveTelegramSettings,
  sendTelegramTestMessage,
} from '../api/attendflow';
import { useShareableOrigin } from '../utils/mobileUrl';
import toast from 'react-hot-toast';

const isIncompleteNumericChatId = (val) => {
  const s = String(val || '').trim();
  return Boolean(s) && /^-?\d{1,5}$/.test(s);
};

const TelegramBotCard = () => {
  const { origin: shareOrigin } = useShareableOrigin();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [watchingGroup, setWatchingGroup] = useState(false);
  const [testing, setTesting] = useState(false);

  const [enabled, setEnabled] = useState(true);
  const [hasSavedToken, setHasSavedToken] = useState(false);
  const [botTokenMasked, setBotTokenMasked] = useState('');
  const [botUsername, setBotUsername] = useState('');
  const [botTokenInput, setBotTokenInput] = useState('');
  const [chatId, setChatId] = useState('');
  const [chatTitle, setChatTitle] = useState('');
  const [publicBaseUrl, setPublicBaseUrl] = useState('');
  const [autoNotifyOpen, setAutoNotifyOpen] = useState(true);
  const [autoNotifyClose, setAutoNotifyClose] = useState(false);
  const [includeAbsentNames, setIncludeAbsentNames] = useState(false);
  const [notifyLeaveRequests, setNotifyLeaveRequests] = useState(false);
  const [lastSentAt, setLastSentAt] = useState(null);
  const [lastError, setLastError] = useState('');

  const [detectedChats, setDetectedChats] = useState([]);
  const watchTimerRef = useRef(null);

  const stopWatching = () => {
    if (watchTimerRef.current) {
      clearInterval(watchTimerRef.current);
      watchTimerRef.current = null;
    }
    setWatchingGroup(false);
  };

  useEffect(() => () => stopWatching(), []);

  const applyServerConfig = (cfg) => {
    setEnabled(cfg.enabled);
    setHasSavedToken(cfg.hasBotToken);
    setBotTokenMasked(cfg.botTokenMasked || '');
    setBotUsername(cfg.botUsername || '');
    setChatId(cfg.chatId || '');
    setChatTitle(cfg.chatTitle || '');
    setPublicBaseUrl(cfg.publicBaseUrl || '');
    setAutoNotifyOpen(cfg.autoNotifyOpen);
    setAutoNotifyClose(cfg.autoNotifyClose);
    setIncludeAbsentNames(cfg.includeAbsentNames);
    setNotifyLeaveRequests(cfg.notifyLeaveRequests);
    setLastSentAt(cfg.lastSentAt);
    setLastError(cfg.lastError || '');
  };

  useEffect(() => {
    fetchTelegramSettings()
      .then(applyServerConfig)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const autoConnectDetectedGroup = async (groupChat) => {
    setChatId(groupChat.chat_id);
    setChatTitle(groupChat.title || '');
    try {
      const updated = await saveTelegramSettings({
        enabled: true,
        ...(botTokenInput.trim() ? { botToken: botTokenInput.trim() } : {}),
        chatId: groupChat.chat_id,
        chatTitle: groupChat.title || '',
        publicBaseUrl: publicBaseUrl.trim(),
        autoNotifyOpen,
        autoNotifyClose,
        includeAbsentNames,
        notifyLeaveRequests,
      });
      setBotTokenInput('');
      applyServerConfig(updated);
      toast.success(`Connected to "${groupChat.title}" (${groupChat.chat_id})!`);
    } catch {
      // Fall back to filling the input so user can click Save
    }
  };

  const handleDetectGroups = async ({ silentIfEmpty = false } = {}) => {
    if (!botTokenInput.trim() && !hasSavedToken) {
      if (!silentIfEmpty) toast.error('Paste your Bot Token from @BotFather first.');
      return false;
    }
    if (!silentIfEmpty) setDetecting(true);
    try {
      const res = await detectTelegramChats({
        botToken: botTokenInput.trim() || undefined,
      });
      if (res?.bot?.username) setBotUsername(res.bot.username);
      const list = res?.chats || [];
      setDetectedChats(list);
      if (list.length === 0) {
        if (!silentIfEmpty) {
          toast(
            'No group message seen yet — click "1-Click Add Bot to Telegram Group" below (or send /start@' +
              (res?.bot?.username || botUsername || 'your_bot') +
              ' in your group), then GICB will connect automatically!',
            { duration: 6000 }
          );
        }
        return false;
      }
      await autoConnectDetectedGroup(list[0]);
      return true;
    } catch (err) {
      if (!silentIfEmpty) toast.error(err.message || 'Could not detect Telegram groups.');
      return false;
    } finally {
      if (!silentIfEmpty) setDetecting(false);
    }
  };

  const handleOneClickTelegramDeepLink = async () => {
    let username = botUsername;
    if (!username && (botTokenInput.trim() || hasSavedToken)) {
      try {
        const res = await detectTelegramChats({
          botToken: botTokenInput.trim() || undefined,
        });
        username = res?.bot?.username || '';
        if (username) setBotUsername(username);
      } catch (err) {
        toast.error(err.message || 'Verify your Bot Token first.');
        return;
      }
    }
    if (!username) {
      toast.error('Paste your Bot Token from @BotFather first.');
      return;
    }

    window.open(`https://t.me/${username}?startgroup=gicb`, '_blank', 'noopener,noreferrer');

    // Automatically poll Telegram for 60s so as soon as user picks their group in Telegram,
    // GICB detects the group Chat ID and saves it automatically!
    stopWatching();
    setWatchingGroup(true);
    let attempts = 0;
    watchTimerRef.current = setInterval(async () => {
      attempts += 1;
      const found = await handleDetectGroups({ silentIfEmpty: true });
      if (found || attempts >= 20) {
        stopWatching();
      }
    }, 3000);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!botTokenInput.trim() && !hasSavedToken) {
      toast.error('Paste your Telegram Bot Token first.');
      return;
    }
    if (!chatId.trim()) {
      toast.error('Click "1-Click Add Bot to Telegram Group" or "Detect My Telegram Group" first.');
      return;
    }
    if (isIncompleteNumericChatId(chatId)) {
      toast.error(
        `"${chatId}" is incomplete — click "1-Click Add Bot to Telegram Group" or "Detect My Telegram Group" to get your full Group ID.`
      );
      return;
    }
    setSaving(true);
    try {
      const updated = await saveTelegramSettings({
        enabled,
        ...(botTokenInput.trim() ? { botToken: botTokenInput.trim() } : {}),
        chatId: chatId.trim(),
        chatTitle: chatTitle.trim(),
        publicBaseUrl: publicBaseUrl.trim(),
        autoNotifyOpen,
        autoNotifyClose,
        includeAbsentNames,
        notifyLeaveRequests,
      });
      setBotTokenInput('');
      applyServerConfig(updated);
      toast.success('Telegram Class Group Bot saved!');
    } catch (err) {
      toast.error(err.message || 'Could not save Telegram settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleSendTest = async () => {
    if (!botTokenInput.trim() && !hasSavedToken) {
      toast.error('Paste your Telegram Bot Token first.');
      return;
    }
    if (!chatId.trim() || isIncompleteNumericChatId(chatId)) {
      toast.error(
        'Your Group Chat ID is incomplete. Click "1-Click Add Bot to Telegram Group" or "Detect My Telegram Group" first.'
      );
      return;
    }
    setTesting(true);
    try {
      await sendTelegramTestMessage({
        botToken: botTokenInput.trim() || undefined,
        chatId: chatId.trim(),
        publicBaseUrl: publicBaseUrl.trim(),
        shareOrigin,
      });
      setLastSentAt(new Date());
      setLastError('');
      toast.success('Test announcement sent to your Telegram group!');
    } catch (err) {
      toast.error(err.message || 'Telegram test failed.');
    } finally {
      setTesting(false);
    }
  };

  const handleDisconnect = async () => {
    if (!window.confirm('Disconnect Telegram Bot from GICB?')) return;
    stopWatching();
    setSaving(true);
    try {
      const updated = await saveTelegramSettings({
        enabled: false,
        clearBotToken: true,
        chatId: '',
        chatTitle: '',
      });
      setBotTokenInput('');
      setDetectedChats([]);
      applyServerConfig(updated);
      toast.success('Telegram Bot disconnected.');
    } catch (err) {
      toast.error(err.message || 'Could not disconnect Telegram Bot.');
    } finally {
      setSaving(false);
    }
  };

  const hasValidChatId = Boolean(chatId.trim()) && !isIncompleteNumericChatId(chatId);
  const isConfigured = (hasSavedToken || Boolean(botTokenInput.trim())) && hasValidChatId;

  return (
    <div className="bg-white rounded-3xl border border-slate-200/80 p-6 sm:p-7 shadow-sm space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-2xl bg-sky-50 text-sky-600 border border-sky-100 flex items-center justify-center shrink-0">
            <Send className="w-5 h-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-extrabold text-slate-900">
                Telegram Class Group Bot Notification
              </h2>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                  hasSavedToken && hasValidChatId && enabled
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : isIncompleteNumericChatId(chatId)
                    ? 'bg-amber-50 text-amber-700 border-amber-200'
                    : 'bg-slate-100 text-slate-600 border-slate-200'
                }`}
              >
                {hasSavedToken && hasValidChatId && enabled
                  ? `Connected${botUsername ? ` (@${botUsername})` : ''}`
                  : isIncompleteNumericChatId(chatId)
                  ? 'Needs Group Selection'
                  : 'Not Connected'}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Automatically post new attendance sessions, 6-digit join codes, check-in links, and summaries to your class Telegram group.
            </p>
          </div>
        </div>

        {hasSavedToken && (
          <button
            type="button"
            onClick={handleDisconnect}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold transition w-fit"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Disconnect</span>
          </button>
        )}
      </div>

      {/* Warning when Chat ID is incomplete like "-100" */}
      {isIncompleteNumericChatId(chatId) && (
        <div className="rounded-2xl bg-amber-50 border border-amber-300 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div className="text-xs text-amber-950">
              <p className="font-extrabold">
                Almost done! Your bot {botUsername ? `@${botUsername}` : ''} is valid, but{' '}
                <code className="font-mono bg-white px-1.5 py-0.5 rounded">{chatId}</code> is not your full Group ID.
              </p>
              <p className="text-amber-800 mt-0.5">
                Click the blue button on the right — Telegram will open and ask which group to connect, then GICB fills in the full Group ID automatically!
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleOneClickTelegramDeepLink}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-extrabold shadow-sm shrink-0 transition"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>1-Click Add Bot to Telegram Group</span>
          </button>
        </div>
      )}

      {/* Easiest 1-Click Connect Bar when Bot Token is present */}
      {(hasSavedToken || Boolean(botTokenInput.trim())) && !isIncompleteNumericChatId(chatId) && (
        <div className="rounded-2xl bg-sky-50/80 border border-sky-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-slate-700">
            <span className="font-extrabold text-sky-900 block">
              Easiest Way to Connect Your Class Group
            </span>
            Click <strong>1-Click Add Bot to Telegram Group</strong>, pick your class group in Telegram, and GICB will auto-detect &amp; save the group ID!
          </div>
          <button
            type="button"
            onClick={handleOneClickTelegramDeepLink}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-extrabold shadow-sm shrink-0 transition"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>
              {watchingGroup ? 'Waiting for Telegram Group…' : '1-Click Add Bot to Telegram Group'}
            </span>
          </button>
        </div>
      )}

      {loading ? (
        <div className="py-6 flex justify-center">
          <div className="w-6 h-6 border-2 border-sky-600 border-t-transparent rounded-full animate-spin" />
        </div>
      ) : (
        <form onSubmit={handleSave} className="space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Bot Token */}
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                Telegram Bot Token (@BotFather)
              </label>
              <input
                type="password"
                value={botTokenInput}
                onChange={(e) => setBotTokenInput(e.target.value)}
                placeholder={
                  hasSavedToken
                    ? `Saved: ${botTokenMasked} (leave blank to keep)`
                    : '123456789:ABCdefGHIjklMNOpqrsTUVwxyz'
                }
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs sm:text-sm font-mono focus:ring-2 focus:ring-sky-600 outline-none"
              />
              {hasSavedToken && !botTokenInput && (
                <p className="text-[11px] text-emerald-700 font-semibold mt-1 flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>
                    Token saved{botUsername ? ` for @${botUsername}` : ''} ({botTokenMasked})
                  </span>
                </p>
              )}
            </div>

            {/* Group Chat ID + Auto-Detect */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-600">
                  Class Group Chat ID
                </label>
                <button
                  type="button"
                  disabled={detecting}
                  onClick={() => handleDetectGroups()}
                  className="inline-flex items-center gap-1 text-xs font-extrabold text-sky-700 hover:underline disabled:opacity-50"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{detecting ? 'Detecting…' : 'Detect My Telegram Group'}</span>
                </button>
              </div>
              <input
                type="text"
                value={chatId}
                onChange={(e) => setChatId(e.target.value)}
                placeholder="Click 'Detect My Telegram Group' above to auto-fill"
                className={`w-full px-3.5 py-2.5 rounded-xl border text-xs sm:text-sm font-mono focus:ring-2 outline-none ${
                  isIncompleteNumericChatId(chatId)
                    ? 'border-amber-400 bg-amber-50/40 focus:ring-amber-500'
                    : 'border-slate-300 focus:ring-sky-600'
                }`}
              />
              {chatTitle ? (
                <p className="text-[11px] text-emerald-700 font-semibold mt-1">
                  Connected group: <strong>{chatTitle}</strong>
                </p>
              ) : (
                <p className="text-[11px] text-slate-500 mt-1">
                  Do not type <code className="font-mono">-100</code> manually — use{' '}
                  <strong>1-Click Add Bot to Telegram Group</strong> or{' '}
                  <strong>Detect My Telegram Group</strong> so the full 13-digit ID fills in.
                </p>
              )}
            </div>
          </div>

          {/* Detected Groups Picker */}
          {detectedChats.length > 0 && (
            <div className="rounded-2xl border border-sky-200 bg-sky-50/50 p-3.5 space-y-2">
              <p className="text-xs font-bold text-sky-900">
                Select your Class Telegram Group:
              </p>
              <div className="flex flex-wrap gap-2">
                {detectedChats.map((c) => {
                  const active = chatId === c.chat_id;
                  return (
                    <button
                      key={c.chat_id}
                      type="button"
                      onClick={() => autoConnectDetectedGroup(c)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition ${
                        active
                          ? 'bg-sky-600 text-white border-sky-600 shadow-sm'
                          : 'bg-white text-slate-700 border-slate-200 hover:border-sky-300'
                      }`}
                    >
                      {c.title}{' '}
                      <span className={active ? 'text-sky-100' : 'text-slate-400'}>
                        ({c.type} · {c.chat_id})
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Shareable Public / Wi-Fi Link Base URL */}
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-600">
                Classmate Portal Base URL in Telegram Messages
              </label>
              {shareOrigin && publicBaseUrl !== shareOrigin && (
                <button
                  type="button"
                  onClick={() => setPublicBaseUrl(shareOrigin)}
                  className="inline-flex items-center gap-1 text-xs font-bold text-blue-600 hover:underline"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  <span>Use {shareOrigin}</span>
                </button>
              )}
            </div>
            <input
              type="url"
              value={publicBaseUrl}
              onChange={(e) => setPublicBaseUrl(e.target.value)}
              placeholder={shareOrigin || 'https://your-gicb-app.onrender.com'}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs sm:text-sm focus:ring-2 focus:ring-sky-600 outline-none"
            />
          </div>

          {/* Notification Checkboxes */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50/70 cursor-pointer">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded text-sky-600"
              />
              <div className="text-xs">
                <span className="font-bold text-slate-800 block">Enable Telegram Bot</span>
                <span className="text-slate-500">Master switch for Telegram notifications</span>
              </div>
            </label>

            <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50/70 cursor-pointer">
              <input
                type="checkbox"
                checked={autoNotifyOpen}
                onChange={(e) => setAutoNotifyOpen(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded text-sky-600"
              />
              <div className="text-xs">
                <span className="font-bold text-slate-800 block">
                  Auto-Post When Session Opens
                </span>
                <span className="text-slate-500">
                  Sends session title, 6-digit code &amp; link automatically
                </span>
              </div>
            </label>

            <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50/70 cursor-pointer">
              <input
                type="checkbox"
                checked={autoNotifyClose}
                onChange={(e) => setAutoNotifyClose(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded text-sky-600"
              />
              <div className="text-xs">
                <span className="font-bold text-slate-800 block">
                  Auto-Post Summary When Closed
                </span>
                <span className="text-slate-500">
                  Posts Present / Late / Excused / Absent counts on close
                </span>
              </div>
            </label>

            <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50/70 cursor-pointer">
              <input
                type="checkbox"
                checked={includeAbsentNames}
                onChange={(e) => setIncludeAbsentNames(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded text-sky-600"
              />
              <div className="text-xs">
                <span className="font-bold text-slate-800 block">
                  List Absent Classmates in Summary
                </span>
                <span className="text-slate-500">
                  Includes names of students not checked in yet
                </span>
              </div>
            </label>

            <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50/70 cursor-pointer sm:col-span-2">
              <input
                type="checkbox"
                checked={notifyLeaveRequests}
                onChange={(e) => setNotifyLeaveRequests(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded text-sky-600"
              />
              <div className="text-xs">
                <span className="font-bold text-slate-800 block">
                  Alert When a Classmate Submits a Leave / Excuse Request
                </span>
                <span className="text-slate-500">
                  Sends a notification whenever someone requests sick/personal leave on /student
                </span>
              </div>
            </label>
          </div>

          {lastError && (
            <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3.5 py-2">
              Last Telegram error: {lastError}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white text-xs sm:text-sm font-bold shadow-sm transition"
              >
                <Save className="w-4 h-4" />
                <span>{saving ? 'Saving…' : 'Save Telegram Settings'}</span>
              </button>

              <button
                type="button"
                disabled={testing || !isConfigured}
                onClick={handleSendTest}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-sky-200 bg-sky-50 hover:bg-sky-100 disabled:opacity-50 text-sky-800 text-xs sm:text-sm font-bold transition"
              >
                <RefreshCw className={`w-4 h-4 ${testing ? 'animate-spin' : ''}`} />
                <span>{testing ? 'Sending…' : 'Send Test Message to Group'}</span>
              </button>
            </div>

            {lastSentAt && (
              <span className="text-[11px] text-slate-400">
                Last message sent {lastSentAt.toLocaleTimeString()}
              </span>
            )}
          </div>
        </form>
      )}
    </div>
  );
};

export default TelegramBotCard;
