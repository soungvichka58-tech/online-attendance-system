import React, { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  FileSpreadsheet,
  Save,
  Lock,
  Unlock,
  ExternalLink,
  Clock,
  Pencil,
  QrCode,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  clearSessionDeviceLocks,
  fetchSession,
  fetchSessionAttendance,
  fetchStudentList,
  manualCheckInStudent,
  markAllSessionStudentsPresent,
  notifySessionOnTelegram,
  removeStudentAttendance,
  renameSession,
  saveSession,
  saveStudentPhoto,
  setSessionStatus,
  mapAttendance,
} from '../../api/attendflow';
import { ATTENDANCE_CREATED, onRealtime } from '../../api/realtime';
import StudentListPicker from '../../components/StudentListPicker';
import RosterComparison from '../../components/RosterComparison';
import LocationRestriction from '../../components/LocationRestriction';
import ProjectorModal from '../../components/ProjectorModal';
import { normalizeStudentId } from '../../utils/roster';
import {
  emptyLocationSettings,
  locationSettingsFromSession,
  buildSessionRestrictions,
} from '../../utils/sessionRestrictions';
import { useAuth } from '../../context/AuthContext';
import {
  getSessionComputedStatus,
  getSessionTimeHint,
  toDateTimeLocalString,
} from '../../utils/dateUtils';
import { useShareableOrigin } from '../../utils/mobileUrl';
import { exportAttendanceToCSV, exportAttendanceToExcel } from '../../utils/exportExcel';
import toast from 'react-hot-toast';

const SessionDetails = () => {
  const { sessionId } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const { origin: shareOrigin } = useShareableOrigin();

  const [session, setSession] = useState(null);
  const [records, setRecords] = useState([]);
  const [loading, setLoading] = useState(true);

  const [title, setTitle] = useState('');
  const [className, setClassName] = useState('');
  const [expectedStudents, setExpectedStudents] = useState(40);
  const [opensAt, setOpensAt] = useState('');
  const [closesAt, setClosesAt] = useState('');
  const [lateAfterMinutes, setLateAfterMinutes] = useState('');
  const [preventBuddyCheckin, setPreventBuddyCheckin] = useState(true);
  const [projectorOpen, setProjectorOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rosterList, setRosterList] = useState(null);
  const [savedRosterList, setSavedRosterList] = useState(null);
  const [rosterWarning, setRosterWarning] = useState('');
  const [locationSettings, setLocationSettings] = useState(emptyLocationSettings);
  const [importing, setImporting] = useState(false);
  const [locating, setLocating] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [editingHeaderTitle, setEditingHeaderTitle] = useState(false);
  const [headerTitleDraft, setHeaderTitleDraft] = useState('');
  const [tgBusyKind, setTgBusyKind] = useState('');

  const handleSendTelegram = async (kind) => {
    if (tgBusyKind) return;
    setTgBusyKind(kind);
    try {
      await notifySessionOnTelegram(sessionId, { kind, shareOrigin });
      toast.success(
        kind === 'summary'
          ? 'Attendance summary posted to Telegram group!'
          : 'Session announcement posted to Telegram group!'
      );
    } catch (err) {
      toast.error(err.message || 'Connect your Telegram Bot in Settings first.');
    } finally {
      setTgBusyKind('');
    }
  };

  const fetchDetails = async () => {
    if (!user || !sessionId) return;
    setLoading(true);
    setLoadError('');
    try {
      let data;
      try {
        data = await fetchSession(sessionId);
      } catch (err) {
        if (err.status !== 404) throw err;
        toast.error('Session not found or unauthorized.');
        navigate('/sessions');
        return;
      }

      let roster = null;
      setRosterWarning('');
      if (data.requiresRoster && data.rosterListId) {
        try {
          roster = await fetchStudentList(data.rosterListId);
        } catch (err) {
          console.error(err);
          setRosterWarning(
            `The saved list "${data.rosterListName || 'Student list'}" used by this session could not be loaded. It may have been deleted. Choose another list or none, then save.`
          );
        }
      }
      setRosterList(roster);
      setSavedRosterList(roster);
      setLocationSettings(locationSettingsFromSession(data));
      setSession(data);
      setTitle(data.title || '');
      setClassName(data.className || '');
      setExpectedStudents(data.expectedStudents || 40);
      setLateAfterMinutes(data.lateAfterMinutes ? String(data.lateAfterMinutes) : '');
      setPreventBuddyCheckin(data.preventBuddyCheckin !== false);
      if (data.opensAt) setOpensAt(toDateTimeLocalString(data.opensAt));
      if (data.closesAt) setClosesAt(toDateTimeLocalString(data.closesAt));

      setRecords(await fetchSessionAttendance(sessionId));
    } catch (err) {
      console.error(err);
      setLoadError(err.message || 'Unable to load session settings.');
      toast.error('Error loading session details.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDetails();
  }, [sessionId, user]);

  useEffect(
    () =>
      onRealtime(ATTENDANCE_CREATED, (data) => {
        if (data.session_id !== sessionId) return;
        const record = mapAttendance(data);
        setRecords((prev) => (prev.some((r) => r.id === record.id) ? prev : [record, ...prev]));
        toast.success(`${record.studentName} checked in`, { id: `checkin-${record.id}` });
      }),
    [sessionId]
  );

  const handleSaveChanges = async (e) => {
    e.preventDefault();
    if (saving || importing || locating || loadError) return;
    const openDate = new Date(opensAt);
    const closeDate = new Date(closesAt);
    if (
      !Number.isFinite(openDate.getTime()) ||
      !Number.isFinite(closeDate.getTime()) ||
      closeDate <= openDate
    ) {
      toast.error('Closing time must be after opening time.');
      return;
    }
    try {
      buildSessionRestrictions(rosterList, locationSettings);
    } catch (err) {
      toast.error(err.message);
      return;
    }

    setSaving(true);
    try {
      const updates = {
        title: title.trim(),
        className: className.trim(),
        expectedStudents: Number(rosterList?.studentCount || expectedStudents) || 40,
        opensAt: openDate,
        closesAt: closeDate,
        lateAfterMinutes: lateAfterMinutes ? Number(lateAfterMinutes) : null,
        preventBuddyCheckin,
      };
      const saved = await saveSession({
        sessionId,
        sessionData: updates,
        rosterList,
        locationSettings,
      });
      setSession((prev) => ({ ...prev, ...saved }));
      if (rosterList?.id) {
        try {
          const fullRoster = await fetchStudentList(rosterList.id);
          setSavedRosterList(fullRoster);
        } catch {
          setSavedRosterList(rosterList);
        }
      } else {
        setSavedRosterList(null);
      }
      setRosterWarning('');
      toast.success('Session updated successfully!');
    } catch (err) {
      toast.error(err.message || 'Failed to update session.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleLock = async () => {
    if (!session) return;
    const nextStatus = session.status === 'closed' ? 'active' : 'closed';
    try {
      const saved = await setSessionStatus(sessionId, nextStatus);
      setSession((prev) => ({ ...prev, ...saved }));
      toast.success(nextStatus === 'closed' ? 'Session closed.' : 'Session re-opened.');
    } catch {
      toast.error('Failed to change status.');
    }
  };

  const handleManualCheckIn = async ({ studentId, studentName, statusType = 'present' }) => {
    try {
      const record = await manualCheckInStudent(sessionId, {
        studentId,
        studentName,
        statusType,
      });
      setRecords((prev) => {
        const exists = prev.some((r) => r.id === record.id);
        return exists ? prev.map((r) => (r.id === record.id ? record : r)) : [record, ...prev];
      });
      const label =
        statusType === 'excused'
          ? 'Excused'
          : statusType === 'late'
          ? 'Late'
          : 'Present (manual)';
      toast.success(`Marked ${record.studentName} as ${label}`);
    } catch (err) {
      toast.error(err.message || 'Could not update student status.');
    }
  };

  const handleMarkAllPresent = async () => {
    try {
      const updatedRecords = await markAllSessionStudentsPresent(
        sessionId,
        savedRosterList?.students || null
      );
      setRecords(updatedRecords);
      toast.success('All class members marked Present!');
    } catch (err) {
      toast.error(err.message || 'Could not mark all present.');
    }
  };

  const handleQuickRenameHeader = async () => {
    const clean = headerTitleDraft.trim();
    if (!clean) {
      setEditingHeaderTitle(false);
      return;
    }
    try {
      const updated = await renameSession(sessionId, { title: clean });
      setSession((prev) => ({ ...prev, ...updated }));
      setTitle(updated.title);
      setEditingHeaderTitle(false);
      toast.success('Session name updated!');
    } catch (err) {
      toast.error(err.message || 'Could not rename session.');
    }
  };

  const handleRemoveCheckIn = async (studentId) => {
    const norm = normalizeStudentId(studentId);
    try {
      await removeStudentAttendance(sessionId, norm);
      setRecords((prev) =>
        prev.filter((r) => normalizeStudentId(r.studentId) !== norm)
      );
      toast.success(`Reset ${norm} to Not checked in`);
    } catch (err) {
      toast.error(err.message || 'Could not reset attendance.');
    }
  };

  const handleUploadStudentPhoto = async (studentId, photoUrl) => {
    const norm = normalizeStudentId(studentId);
    try {
      await saveStudentPhoto(norm, photoUrl);
      setSavedRosterList((prev) =>
        prev
          ? {
              ...prev,
              students: prev.students.map((s) =>
                normalizeStudentId(s.studentId) === norm ? { ...s, photoUrl } : s
              ),
            }
          : prev
      );
      setRecords((prev) =>
        prev.map((r) =>
          normalizeStudentId(r.studentId) === norm ? { ...r, photoUrl } : r
        )
      );
      toast.success(`Updated photo for ${norm}!`);
    } catch (err) {
      toast.error(err.message || 'Could not update student photo.');
    }
  };

  const handleExport = (format) => {
    try {
      const exportOptions = {
        rosterStudents: savedRosterList?.students || null,
        sortBy: 'name',
      };
      if (format === 'csv') {
        exportAttendanceToCSV(session, records, exportOptions);
        toast.success('Ordered CSV report downloaded!');
      } else {
        exportAttendanceToExcel(session, records, exportOptions);
        toast.success('Ordered Excel report downloaded!');
      }
    } catch (err) {
      toast.error(err.message);
    }
  };

  const shareableLink = `${shareOrigin}/attend/${session?.joinCode || sessionId}`;

  if (loading) {
    return (
      <div className="py-16 flex justify-center">
        <div className="w-8 h-8 border-4 border-indigo-600 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-6 space-y-3">
        <p className="text-sm text-rose-700">{loadError}</p>
        <button onClick={fetchDetails} className="text-sm font-semibold text-indigo-600">
          Retry loading session
        </button>
      </div>
    );
  }

  const computedStatus = getSessionComputedStatus(session);
  const expectedTotal = savedRosterList?.students?.length || session.expectedStudents || 40;
  const canExport = records.length > 0 || Boolean(savedRosterList?.students?.length);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <button
          onClick={() => navigate('/sessions')}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Sessions</span>
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setProjectorOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs sm:text-sm font-semibold shadow-sm transition"
          >
            <QrCode className="w-4 h-4" />
            <span>Projector / QR</span>
          </button>

          <button
            type="button"
            disabled={Boolean(tgBusyKind)}
            onClick={() => handleSendTelegram('open')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-sky-200 bg-sky-50 hover:bg-sky-100 disabled:opacity-50 text-sky-800 text-xs sm:text-sm font-semibold transition"
            title="Post open session announcement & join code to Telegram Class Group"
          >
            <Send className="w-4 h-4 text-sky-600" />
            <span>{tgBusyKind === 'open' ? 'Posting…' : 'Send to Telegram'}</span>
          </button>

          <button
            type="button"
            disabled={Boolean(tgBusyKind)}
            onClick={() => handleSendTelegram('summary')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs sm:text-sm font-semibold transition"
            title="Post attendance summary (Present / Late / Excused / Absent) to Telegram"
          >
            <Send className="w-3.5 h-3.5 text-emerald-600" />
            <span>{tgBusyKind === 'summary' ? 'Posting…' : 'Telegram Summary'}</span>
          </button>

          <button
            onClick={handleToggleLock}
            className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold border transition ${
              session?.status === 'closed'
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                : 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
            }`}
          >
            {session?.status === 'closed' ? (
              <>
                <Unlock className="w-4 h-4" />
                <span>Re-Open Session</span>
              </>
            ) : (
              <>
                <Lock className="w-4 h-4" />
                <span>Close Session Now</span>
              </>
            )}
          </button>

          <button
            onClick={() => handleExport('csv')}
            disabled={!canExport}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs sm:text-sm font-semibold shadow-sm transition"
          >
            <Download className="w-4 h-4" />
            <span>Export CSV</span>
          </button>

          <button
            onClick={() => handleExport('xlsx')}
            disabled={!canExport}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs sm:text-sm font-semibold transition"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>Excel (.xlsx)</span>
          </button>
        </div>
      </div>

      <div className="relative rounded-3xl bg-gic-hero text-white shadow-xl p-5 sm:p-6 space-y-4 overflow-hidden">
        <div className="pointer-events-none absolute inset-0 bg-dot-grid opacity-45" />
        <div className="relative flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-white/15">
          {editingHeaderTitle ? (
            <div className="flex items-center gap-2 flex-1 max-w-md">
              <input
                type="text"
                autoFocus
                value={headerTitleDraft}
                onChange={(e) => setHeaderTitleDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleQuickRenameHeader();
                  if (e.key === 'Escape') setEditingHeaderTitle(false);
                }}
                placeholder="Enter session / subject name…"
                className="flex-1 px-3 py-1.5 rounded-xl border border-blue-300 bg-white text-base font-bold text-slate-900 outline-none"
              />
              <button
                type="button"
                onClick={handleQuickRenameHeader}
                className="p-2 rounded-xl bg-emerald-500 text-slate-950 hover:bg-emerald-400"
                title="Save session name"
              >
                <Check className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setEditingHeaderTitle(false)}
                className="p-2 rounded-xl bg-white/15 text-white hover:bg-white/25"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-3 min-w-0">
              <img
                src="/gic-logo.jpg"
                alt="GICB logo"
                className="w-10 h-10 rounded-full object-cover bg-white p-0.5 shadow-md shrink-0"
              />
              <h1 className="text-xl sm:text-2xl font-extrabold text-white truncate">
                {session.title}
              </h1>
              <button
                type="button"
                onClick={() => {
                  setHeaderTitleDraft(session.title || '');
                  setEditingHeaderTitle(true);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-white/15 hover:bg-white/25 text-blue-100 transition"
              >
                <Pencil className="w-3.5 h-3.5" />
                <span>Rename</span>
              </button>
            </div>
          )}
          <span className="text-xs font-semibold text-blue-100 bg-white/10 px-3 py-1 rounded-full border border-white/15">
            Class: <strong className="text-white">{session.className}</strong>
          </span>
        </div>

        <div className="relative flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-sky-300">
                Student Check-In Link
              </span>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold ${
                  computedStatus === 'open'
                    ? 'bg-emerald-400/20 text-emerald-200 border border-emerald-300/30'
                    : computedStatus === 'scheduled'
                    ? 'bg-amber-400/20 text-amber-200 border border-amber-300/30'
                    : 'bg-white/15 text-slate-200'
                }`}
              >
                {computedStatus === 'open' && (
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-300 animate-ping" />
                )}
                {computedStatus.toUpperCase()}
              </span>
              <span className="inline-flex items-center gap-1 text-xs text-blue-100/90">
                <Clock className="w-3.5 h-3.5 text-sky-300" />
                {getSessionTimeHint(session)}
              </span>
              {session.joinCode && (
                <span className="px-2.5 py-0.5 rounded-lg bg-white text-blue-950 font-mono text-xs font-extrabold shadow-sm">
                  Code: {session.joinCode.slice(0, 3)} {session.joinCode.slice(3)}
                </span>
              )}
            </div>
            <p className="text-sm font-mono text-blue-100 break-all">{shareableLink}</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => {
                navigator.clipboard.writeText(shareableLink);
                toast.success('Student check-in link copied!');
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white hover:bg-blue-50 text-blue-950 text-sm font-bold shadow-md transition"
            >
              <Copy className="w-4 h-4 text-blue-600" />
              <span>Copy Link</span>
            </button>
            <a
              href={shareableLink}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/15 hover:bg-white/25 border border-white/20 text-white text-sm font-semibold transition"
              title="Open Student Form"
            >
              <span>Open</span>
              <ExternalLink className="w-4 h-4" />
            </a>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="bg-white rounded-3xl border border-slate-200/90 shadow-sm p-6 h-fit">
          <h2 className="font-bold text-slate-900 mb-4">Session Settings</h2>
          <form onSubmit={handleSaveChanges} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold uppercase text-slate-500 mb-1">
                Title
              </label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-indigo-600 outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase text-slate-500 mb-1">
                Class / Group
              </label>
              <input
                type="text"
                required
                value={className}
                onChange={(e) => setClassName(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-indigo-600 outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase text-slate-500 mb-1">
                Expected Students
              </label>
              <input
                type="number"
                min="1"
                required
                value={rosterList?.studentCount || expectedStudents}
                readOnly={Boolean(rosterList)}
                onChange={(e) => setExpectedStudents(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-indigo-600 outline-none read-only:bg-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase text-slate-500 mb-1">
                Opens At
              </label>
              <input
                type="datetime-local"
                required
                value={opensAt}
                onChange={(e) => setOpensAt(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-indigo-600 outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase text-slate-500 mb-1">
                Closes At
              </label>
              <input
                type="datetime-local"
                required
                value={closesAt}
                onChange={(e) => setClosesAt(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-indigo-600 outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase text-slate-500 mb-1">
                Auto-Mark Late After
              </label>
              <select
                value={lateAfterMinutes}
                onChange={(e) => setLateAfterMinutes(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-sm focus:ring-2 focus:ring-indigo-600 outline-none"
              >
                <option value="">Disabled (all on-time)</option>
                <option value="10">10 minutes after open</option>
                <option value="15">15 minutes after open</option>
                <option value="20">20 minutes after open</option>
                <option value="30">30 minutes after open</option>
                <option value="45">45 minutes after open</option>
              </select>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 space-y-2">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={preventBuddyCheckin}
                  onChange={(e) => setPreventBuddyCheckin(e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <div className="text-xs">
                  <span className="font-bold text-slate-800 inline-flex items-center gap-1">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                    Anti-Proxy Device Lock
                  </span>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    1 device = 1 classmate per session.
                  </p>
                </div>
              </label>

              {(session.deviceLockCount ?? 0) > 0 && (
                <div className="flex items-center justify-between pt-2 border-t border-slate-200/80 text-[11px]">
                  <span className="text-slate-500">
                    {session.deviceLockCount} device token(s) locked
                  </span>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const updated = await clearSessionDeviceLocks(sessionId);
                        setSession((prev) => ({ ...prev, ...updated }));
                        toast.success('Cleared device locks for this session.');
                      } catch {
                        toast.error('Could not reset device locks.');
                      }
                    }}
                    className="font-bold text-indigo-600 hover:underline"
                  >
                    Reset Locks
                  </button>
                </div>
              )}
            </div>
            {rosterWarning && (
              <p role="alert" className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs text-amber-800">
                {rosterWarning}
              </p>
            )}
            <StudentListPicker
              teacherId={user?.uid}
              value={rosterList}
              onChange={setRosterList}
              onBusyChange={setImporting}
              disabled={saving}
            />
            <LocationRestriction
              value={locationSettings}
              onChange={setLocationSettings}
              onBusyChange={setLocating}
              disabled={saving}
            />
            <p className="text-xs text-slate-500">
              Click Save Changes to apply roster or location updates. Existing submissions are preserved.
            </p>
            <button
              type="submit"
              disabled={saving || importing || locating}
              className="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-sm font-semibold rounded-xl flex items-center justify-center gap-2 shadow-sm transition"
            >
              <Save className="w-4 h-4" />
              <span>{saving ? 'Saving...' : 'Save Changes'}</span>
            </button>
          </form>
        </div>

        <div className="lg:col-span-2">
          <RosterComparison
            students={savedRosterList?.students || null}
            records={records}
            session={session}
            expectedTotal={expectedTotal}
            onRefresh={fetchDetails}
            onManualCheckIn={handleManualCheckIn}
            onRemoveCheckIn={handleRemoveCheckIn}
            onMarkAllPresent={handleMarkAllPresent}
            onUploadStudentPhoto={handleUploadStudentPhoto}
          />
        </div>
      </div>

      <ProjectorModal
        open={projectorOpen}
        onClose={() => setProjectorOpen(false)}
        session={session}
        records={records}
        expectedTotal={expectedTotal}
      />
    </div>
  );
};

export default SessionDetails;
