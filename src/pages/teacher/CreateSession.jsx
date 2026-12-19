import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  CalendarPlus,
  Copy,
  CheckCircle2,
  ExternalLink,
  ArrowLeft,
  Clock,
  PlusCircle,
  Layers,
  CalendarRange,
  Send,
  ShieldCheck,
} from 'lucide-react';
import {
  createSessionsBatch,
  fetchTelegramSettings,
  notifySessionOnTelegram,
  saveSession,
} from '../../api/attendflow';
import StudentListPicker from '../../components/StudentListPicker';
import LocationRestriction from '../../components/LocationRestriction';
import {
  emptyLocationSettings,
  buildSessionRestrictions,
} from '../../utils/sessionRestrictions';
import { useAuth } from '../../context/AuthContext';
import { formatDateTime, toDateTimeLocalString } from '../../utils/dateUtils';
import { useShareableOrigin } from '../../utils/mobileUrl';
import toast from 'react-hot-toast';

const DURATION_PRESETS = [
  { label: '15 min', minutes: 15 },
  { label: '30 min', minutes: 30 },
  { label: '1 hour', minutes: 60 },
  { label: '2 hours', minutes: 120 },
  { label: '3 hours', minutes: 180 },
];

const COUNT_PRESETS = [2, 4, 5, 8, 12, 16];

const computeOccurrenceStart = (baseDate, index, repeatPattern) => {
  const d = new Date(baseDate);
  if (index === 0 || repeatPattern === 'same-day') return d;

  if (repeatPattern === 'daily') {
    d.setDate(d.getDate() + index);
    return d;
  }
  if (repeatPattern === 'weekly') {
    d.setDate(d.getDate() + index * 7);
    return d;
  }
  if (repeatPattern === 'monthly') {
    d.setMonth(d.getMonth() + index);
    return d;
  }
  if (repeatPattern === 'weekdays') {
    let added = 0;
    while (added < index) {
      d.setDate(d.getDate() + 1);
      const day = d.getDay();
      if (day !== 0 && day !== 6) added += 1;
    }
    return d;
  }
  return d;
};

const CreateSession = () => {
  const { user, teacherProfile } = useAuth();
  const navigate = useNavigate();
  const { origin: shareOrigin } = useShareableOrigin();

  const now = new Date();
  const oneHourLater = new Date(now.getTime() + 60 * 60 * 1000);

  const [mode, setMode] = useState('single'); // 'single' | 'multiple'
  const [title, setTitle] = useState('');
  const [className, setClassName] = useState('');
  const [expectedStudents, setExpectedStudents] = useState(
    teacherProfile?.totalExpectedStudents || 40
  );
  const [opensAt, setOpensAt] = useState(toDateTimeLocalString(now));
  const [closesAt, setClosesAt] = useState(toDateTimeLocalString(oneHourLater));
  const [lateAfterMinutes, setLateAfterMinutes] = useState('');
  const [preventBuddyCheckin, setPreventBuddyCheckin] = useState(true);
  const [activePreset, setActivePreset] = useState(60);

  // Multiple session controls
  const [sessionCount, setSessionCount] = useState(4);
  const [repeatPattern, setRepeatPattern] = useState('weekly');
  const [customNames, setCustomNames] = useState({});

  const [loading, setLoading] = useState(false);
  const [createdSessions, setCreatedSessions] = useState(null);
  const [rosterList, setRosterList] = useState(null);
  const [locationSettings, setLocationSettings] = useState(emptyLocationSettings);
  const [importing, setImporting] = useState(false);
  const [locating, setLocating] = useState(false);
  const [telegramCfg, setTelegramCfg] = useState(null);
  const [notifyTelegram, setNotifyTelegram] = useState(true);
  const [sendingTg, setSendingTg] = useState(false);

  useEffect(() => {
    fetchTelegramSettings()
      .then((cfg) => {
        setTelegramCfg(cfg);
        setNotifyTelegram(Boolean(cfg.enabled && cfg.autoNotifyOpen));
      })
      .catch(() => {});
  }, []);

  const applyDurationPreset = (minutes) => {
    const start = new Date(opensAt);
    const base = Number.isFinite(start.getTime()) ? start : new Date();
    const end = new Date(base.getTime() + minutes * 60 * 1000);
    setOpensAt(toDateTimeLocalString(base));
    setClosesAt(toDateTimeLocalString(end));
    setActivePreset(minutes);
  };

  const handleRosterChange = (nextList) => {
    setRosterList(nextList);
    if (nextList?.name && !className.trim()) {
      setClassName(nextList.name);
    }
  };

  const plannedSessions = useMemo(() => {
    const openDate = new Date(opensAt);
    const closeDate = new Date(closesAt);
    const baseOpen = Number.isFinite(openDate.getTime()) ? openDate : new Date();
    const durationMs =
      Number.isFinite(closeDate.getTime()) && closeDate > baseOpen
        ? closeDate.getTime() - baseOpen.getTime()
        : 60 * 60 * 1000;

    const count = mode === 'multiple' ? Math.min(60, Math.max(2, Number(sessionCount) || 2)) : 1;
    const prefix = title.trim();

    return Array.from({ length: count }, (_, idx) => {
      const itemOpen = computeOccurrenceStart(baseOpen, idx, repeatPattern);
      const itemClose = new Date(itemOpen.getTime() + durationMs);
      const override = customNames[idx];
      const computedTitle =
        override !== undefined
          ? override.trim()
          : count === 1
          ? prefix
          : prefix
          ? `${prefix} ${idx + 1}`
          : '';
      return {
        index: idx,
        title: computedTitle,
        placeholder: prefix ? `${prefix} ${idx + 1}` : `Session ${idx + 1} (name anytime later)`,
        opensAt: itemOpen,
        closesAt: itemClose,
      };
    });
  }, [mode, opensAt, closesAt, sessionCount, repeatPattern, title, customNames]);

  const handleCreate = async (e) => {
    e.preventDefault();
    if (loading || importing || locating) return;

    const openDate = new Date(opensAt);
    const closeDate = new Date(closesAt);

    if (
      !Number.isFinite(openDate.getTime()) ||
      !Number.isFinite(closeDate.getTime()) ||
      closeDate <= openDate
    ) {
      toast.error('Closing time must be after the opening time.');
      return;
    }

    try {
      buildSessionRestrictions(rosterList, locationSettings);
    } catch (err) {
      toast.error(err.message);
      return;
    }

    const cleanClass = className.trim() || rosterList?.name || 'My Class';
    const expCount = Number(rosterList?.studentCount || expectedStudents) || 40;

    setLoading(true);
    try {
      if (mode === 'single') {
        const created = await saveSession({
          rosterList,
          locationSettings,
          notifyTelegram,
          shareOrigin,
          sessionData: {
            title: title.trim(),
            className: cleanClass,
            expectedStudents: expCount,
            opensAt: openDate,
            closesAt: closeDate,
            lateAfterMinutes: lateAfterMinutes ? Number(lateAfterMinutes) : null,
            preventBuddyCheckin,
          },
        });
        setCreatedSessions([created]);
        toast.success(
          created.telegramNotified
            ? 'Session created & posted to Telegram group!'
            : 'Attendance session created!'
        );
      } else {
        const createdList = await createSessionsBatch({
          rosterList,
          locationSettings,
          notifyTelegram,
          shareOrigin,
          sessions: plannedSessions.map((item) => ({
            title: item.title,
            className: cleanClass,
            expectedStudents: expCount,
            opensAt: item.opensAt,
            closesAt: item.closesAt,
            lateAfterMinutes: lateAfterMinutes ? Number(lateAfterMinutes) : null,
            preventBuddyCheckin,
          })),
        });
        setCreatedSessions(createdList);
        toast.success(`Created ${createdList.length} attendance sessions!`);
      }
    } catch (err) {
      console.error(err);
      toast.error(err.message || 'Failed to create session(s).');
    } finally {
      setLoading(false);
    }
  };

  const copyLinkFor = (sess) => {
    const slug = sess?.joinCode || sess?.id || sess;
    navigator.clipboard.writeText(`${shareOrigin}/attend/${slug}`);
    toast.success('Phone-ready check-in link copied!');
  };

  const resetForAnother = () => {
    const freshNow = new Date();
    setCreatedSessions(null);
    setTitle('');
    setCustomNames({});
    setOpensAt(toDateTimeLocalString(freshNow));
    setClosesAt(toDateTimeLocalString(new Date(freshNow.getTime() + 60 * 60 * 1000)));
    setActivePreset(60);
  };

  if (createdSessions && createdSessions.length > 0) {
    const isSingle = createdSessions.length === 1;
    const first = createdSessions[0];
    const firstLink = `${shareOrigin}/attend/${first.joinCode || first.id}`;

    return (
      <div className="max-w-2xl mx-auto bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 shadow-sm space-y-6">
        <div className="text-center space-y-2">
          <div className="w-16 h-16 rounded-2xl bg-emerald-50 text-emerald-600 border border-emerald-100 flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-9 h-9" />
          </div>
          <h2 className="text-2xl font-bold text-slate-900">
            {isSingle
              ? 'Attendance Session Ready!'
              : `${createdSessions.length} Attendance Sessions Created!`}
          </h2>
          <p className="text-sm text-slate-500">
            {isSingle
              ? 'Start recording right away or share the link with your class. You can rename the session anytime.'
              : 'All sessions are ready for your week/month schedule. You can rename any session anytime.'}
          </p>
        </div>

        {isSingle ? (
          <div className="space-y-3">
            {first.joinCode && (
              <div className="rounded-2xl bg-indigo-50 border border-indigo-100 p-3.5 text-center">
                <p className="text-xs font-bold uppercase tracking-wider text-indigo-600">
                  6-Character Classroom Join Code
                </p>
                <p className="text-2xl font-mono font-extrabold tracking-[0.2em] text-indigo-950 mt-0.5">
                  {first.joinCode.slice(0, 3)} {first.joinCode.slice(3)}
                </p>
              </div>
            )}
            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 flex flex-col sm:flex-row items-center gap-3">
              <input
                type="text"
                readOnly
                value={firstLink}
                className="w-full bg-transparent text-sm font-mono text-slate-800 outline-none select-all"
              />
              <button
                onClick={() => copyLinkFor(first)}
                className="w-full sm:w-auto shrink-0 inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold rounded-xl shadow-sm transition"
              >
                <Copy className="w-4 h-4" />
                <span>Copy Link</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-slate-50/70">
            {createdSessions.map((sess, i) => (
              <div
                key={sess.id}
                className="p-3.5 flex items-center justify-between gap-3 hover:bg-white transition"
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900 truncate">
                    {i + 1}. {sess.title}
                  </p>
                  <p className="text-xs text-slate-500">
                    {sess.className} · Opens {formatDateTime(sess.opensAt)}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => copyLinkFor(sess)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>Link</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate(`/sessions/${sess.id}`)}
                    className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-xs font-semibold text-white"
                  >
                    Record
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
          {isSingle ? (
            <>
              <button
                onClick={() => navigate(`/sessions/${first.id}`)}
                className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold shadow-sm transition"
              >
                Open &amp; Record Attendance
              </button>
              <a
                href={firstLink}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 text-sm font-semibold transition"
              >
                <span>Student Form</span>
                <ExternalLink className="w-4 h-4" />
              </a>
              <button
                type="button"
                disabled={sendingTg}
                onClick={async () => {
                  setSendingTg(true);
                  try {
                    await notifySessionOnTelegram(first.id, { kind: 'open', shareOrigin });
                    toast.success('Session posted to Telegram Class Group!');
                  } catch (err) {
                    toast.error(err.message || 'Connect Telegram Bot in Settings first.');
                  } finally {
                    setSendingTg(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-sky-200 bg-sky-50 hover:bg-sky-100 disabled:opacity-50 text-sky-800 text-sm font-bold transition"
              >
                <Send className="w-4 h-4" />
                <span>
                  {sendingTg
                    ? 'Sending…'
                    : first.telegramNotified
                    ? 'Sent to Telegram (Resend)'
                    : 'Send to Telegram'}
                </span>
              </button>
            </>
          ) : (
            <>
              <button
                onClick={() => navigate('/records')}
                className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold shadow-sm transition"
              >
                Open Weekly / Monthly Sheet
              </button>
              <button
                onClick={() => navigate('/sessions')}
                className="px-5 py-2.5 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 text-sm font-semibold transition"
              >
                View All Sessions
              </button>
            </>
          )}

          <button
            type="button"
            onClick={resetForAnother}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-indigo-600 hover:bg-indigo-50 text-sm font-semibold transition"
          >
            <PlusCircle className="w-4 h-4" />
            <span>Create More</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <button
        onClick={() => navigate(-1)}
        className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
      >
        <ArrowLeft className="w-4 h-4" />
        <span>Back</span>
      </button>

      <div className="bg-white rounded-3xl border border-slate-200/80 shadow-sm p-6 sm:p-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-indigo-50 text-indigo-600 border border-indigo-100 flex items-center justify-center">
              {mode === 'multiple' ? (
                <Layers className="w-6 h-6" />
              ) : (
                <CalendarPlus className="w-6 h-6" />
              )}
            </div>
            <div>
              <h1 className="text-xl font-bold text-slate-900">Create Attendance Sessions</h1>
              <p className="text-xs text-slate-500">
                Create one or multiple sessions at once — session names can be filled in later.
              </p>
            </div>
          </div>

          <div className="inline-flex rounded-xl bg-slate-100 p-1 w-fit shrink-0">
            <button
              type="button"
              onClick={() => setMode('single')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                mode === 'single'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Single Session
            </button>
            <button
              type="button"
              onClick={() => setMode('multiple')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                mode === 'multiple'
                  ? 'bg-white text-indigo-700 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Multiple (Week / Month)
            </button>
          </div>
        </div>

        <form onSubmit={handleCreate} className="space-y-5">
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-sm font-semibold text-slate-700">
                {mode === 'multiple' ? 'Session Name Prefix' : 'Session Name'}
              </label>
              <span className="text-xs font-medium text-indigo-600">
                Optional — you can input or rename later
              </span>
            </div>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={
                mode === 'multiple'
                  ? 'Leave blank for Session 1, Session 2… (or e.g. Discrete Math)'
                  : 'Leave blank to auto-name (e.g. Session 1) and input later'
              }
              className="w-full px-4 py-2.5 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-indigo-600 focus:border-indigo-600 outline-none"
            />
          </div>

          {mode === 'multiple' && (
            <div className="rounded-2xl border border-indigo-200 bg-indigo-50/50 p-4 space-y-4">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-indigo-700">
                <CalendarRange className="w-4 h-4" />
                <span>Multiple Sessions Schedule</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Number of Sessions
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min="2"
                      max="60"
                      required
                      value={sessionCount}
                      onChange={(e) => setSessionCount(e.target.value)}
                      className="w-20 px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold focus:ring-2 focus:ring-indigo-600 outline-none"
                    />
                    <div className="flex flex-wrap gap-1">
                      {COUNT_PRESETS.map((num) => (
                        <button
                          key={num}
                          type="button"
                          onClick={() => setSessionCount(num)}
                          className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition ${
                            Number(sessionCount) === num
                              ? 'bg-indigo-600 text-white'
                              : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          {num}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Repeat Every
                  </label>
                  <select
                    value={repeatPattern}
                    onChange={(e) => setRepeatPattern(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-sm font-medium focus:ring-2 focus:ring-indigo-600 outline-none"
                  >
                    <option value="weekly">Weekly (e.g. 4 weeks = 1 Month)</option>
                    <option value="weekdays">Weekdays (Mon – Fri)</option>
                    <option value="daily">Every Day</option>
                    <option value="monthly">Monthly</option>
                    <option value="same-day">Same Date (Name &amp; adjust later)</option>
                  </select>
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-xs font-semibold text-slate-700">
                  Preview ({plannedSessions.length} sessions — names are optional, edit now or later):
                </p>
                <div className="max-h-48 overflow-y-auto space-y-1.5 pr-1">
                  {plannedSessions.map((item) => (
                    <div
                      key={item.index}
                      className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-xl bg-white border border-slate-200 px-3 py-2"
                    >
                      <span className="text-xs font-mono font-bold text-indigo-600 w-7 shrink-0">
                        #{item.index + 1}
                      </span>
                      <input
                        type="text"
                        value={customNames[item.index] ?? ''}
                        onChange={(e) =>
                          setCustomNames((prev) => ({
                            ...prev,
                            [item.index]: e.target.value,
                          }))
                        }
                        placeholder={item.placeholder}
                        className="flex-1 text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 focus:border-indigo-500 outline-none"
                      />
                      <span className="text-[11px] text-slate-500 tabular-nums shrink-0">
                        {formatDateTime(item.opensAt)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1.5">
                Class or Group Name
              </label>
              <input
                type="text"
                value={className}
                onChange={(e) => setClassName(e.target.value)}
                placeholder={rosterList?.name || 'Defaults to My Class'}
                className="w-full px-4 py-2.5 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-indigo-600 focus:border-indigo-600 outline-none"
              />
            </div>

            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1.5">
                Expected Class Size
              </label>
              <input
                type="number"
                min="1"
                max="2000"
                required
                value={rosterList?.studentCount || expectedStudents}
                readOnly={Boolean(rosterList)}
                onChange={(e) => setExpectedStudents(e.target.value)}
                className="w-full px-4 py-2.5 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-indigo-600 focus:border-indigo-600 outline-none read-only:bg-slate-100"
              />
            </div>
          </div>

          <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-600">
                <Clock className="w-3.5 h-3.5 text-indigo-600" />
                {mode === 'multiple' ? 'First Session Window & Duration' : 'Check-In Window'}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {DURATION_PRESETS.map((preset) => (
                  <button
                    key={preset.minutes}
                    type="button"
                    onClick={() => applyDurationPreset(preset.minutes)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition ${
                      activePreset === preset.minutes
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'bg-white border border-slate-300 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Opens At <span className="text-rose-500">*</span>
                </label>
                <input
                  type="datetime-local"
                  required
                  value={opensAt}
                  onChange={(e) => {
                    setOpensAt(e.target.value);
                    setActivePreset(null);
                  }}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-sm focus:ring-2 focus:ring-indigo-600 focus:border-indigo-600 outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Closes At <span className="text-rose-500">*</span>
                </label>
                <input
                  type="datetime-local"
                  required
                  value={closesAt}
                  onChange={(e) => {
                    setClosesAt(e.target.value);
                    setActivePreset(null);
                  }}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-sm focus:ring-2 focus:ring-indigo-600 focus:border-indigo-600 outline-none"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Auto-Mark Late Submissions (Optional)
              </label>
              <select
                value={lateAfterMinutes}
                onChange={(e) => setLateAfterMinutes(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-sm focus:ring-2 focus:ring-indigo-600 outline-none"
              >
                <option value="">Off — all check-ins within window count as Present</option>
                <option value="10">Mark Late after 10 minutes</option>
                <option value="15">Mark Late after 15 minutes</option>
                <option value="20">Mark Late after 20 minutes</option>
                <option value="30">Mark Late after 30 minutes</option>
              </select>
            </div>

            <label className="flex items-start gap-3 p-3 rounded-xl border border-indigo-100 bg-white cursor-pointer">
              <input
                type="checkbox"
                checked={preventBuddyCheckin}
                onChange={(e) => setPreventBuddyCheckin(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <div className="text-xs">
                <span className="font-bold text-slate-800 inline-flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                  Anti-Proxy Device Lock (1 device = 1 classmate)
                </span>
                <p className="text-slate-500 mt-0.5">
                  Blocks a phone or browser that already submitted attendance in this session from checking in another friend&apos;s ID.
                </p>
              </div>
            </label>

            {telegramCfg?.configured && telegramCfg?.enabled ? (
              <label className="flex items-start gap-3 p-3 rounded-xl border border-sky-200 bg-sky-50/70 cursor-pointer">
                <input
                  type="checkbox"
                  checked={notifyTelegram}
                  onChange={(e) => setNotifyTelegram(e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                />
                <div className="text-xs">
                  <span className="font-bold text-slate-800 inline-flex items-center gap-1.5">
                    <Send className="w-3.5 h-3.5 text-sky-600" />
                    Announce in Telegram Class Group
                    {telegramCfg.chatTitle ? ` (${telegramCfg.chatTitle})` : ''}
                  </span>
                  <p className="text-slate-500 mt-0.5">
                    Automatically posts the session name, 6-digit code, closing time, and check-in link to Telegram.
                  </p>
                </div>
              </label>
            ) : (
              <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl border border-dashed border-sky-200 bg-sky-50/40 text-xs">
                <span className="text-slate-600 inline-flex items-center gap-1.5">
                  <Send className="w-3.5 h-3.5 text-sky-600" />
                  Want automatic alerts in your class Telegram group?
                </span>
                <Link to="/settings" className="font-bold text-sky-700 hover:underline shrink-0">
                  Connect Bot →
                </Link>
              </div>
            )}
          </div>

          <StudentListPicker
            teacherId={user?.uid}
            value={rosterList}
            onChange={handleRosterChange}
            onBusyChange={setImporting}
            disabled={loading}
            autoSelectFirst
          />
          <LocationRestriction
            value={locationSettings}
            onChange={setLocationSettings}
            onBusyChange={setLocating}
            disabled={loading}
          />

          <div className="pt-2">
            <button
              type="submit"
              disabled={loading || importing || locating}
              className="w-full py-3.5 px-4 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-semibold rounded-xl shadow-md shadow-indigo-200 transition"
            >
              {loading
                ? 'Creating…'
                : mode === 'multiple'
                ? `Create ${plannedSessions.length} Sessions`
                : 'Create Session & Start Recording'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default CreateSession;
