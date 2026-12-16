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
  X,
} from 'lucide-react';
import {
  fetchSession,
  fetchSessionAttendance,
  fetchStudentList,
  manualCheckInStudent,
  markAllSessionStudentsPresent,
  removeStudentAttendance,
  renameSession,
  saveSession,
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
import { exportAttendanceToCSV, exportAttendanceToExcel } from '../../utils/exportExcel';
import toast from 'react-hot-toast';

const SessionDetails = () => {
  const { sessionId } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();

  const [session, setSession] = useState(null);
  const [records, setRecords] = useState([]);
  const [loading, setLoading] = useState(true);

  const [title, setTitle] = useState('');
  const [className, setClassName] = useState('');
  const [expectedStudents, setExpectedStudents] = useState(40);
  const [opensAt, setOpensAt] = useState('');
  const [closesAt, setClosesAt] = useState('');
  const [lateAfterMinutes, setLateAfterMinutes] = useState('');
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

  const shareableLink = `${window.location.origin}/attend/${session?.joinCode || sessionId}`;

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

      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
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
                className="flex-1 px-3 py-1.5 rounded-xl border border-indigo-400 text-base font-bold text-slate-900 focus:ring-2 focus:ring-indigo-600 outline-none"
              />
              <button
                type="button"
                onClick={handleQuickRenameHeader}
                className="p-2 rounded-xl bg-emerald-600 text-white hover:bg-emerald-700"
                title="Save session name"
              >
                <Check className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setEditingHeaderTitle(false)}
                className="p-2 rounded-xl border border-slate-300 text-slate-600 hover:bg-slate-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 min-w-0">
              <h1 className="text-xl font-bold text-slate-900 truncate">{session.title}</h1>
              <button
                type="button"
                onClick={() => {
                  setHeaderTitleDraft(session.title || '');
                  setEditingHeaderTitle(true);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold text-indigo-600 hover:bg-indigo-50 transition"
              >
                <Pencil className="w-3.5 h-3.5" />
                <span>Rename</span>
              </button>
            </div>
          )}
          <span className="text-xs font-medium text-slate-500">
            Class: <strong className="text-slate-700">{session.className}</strong>
          </span>
        </div>

        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-indigo-600">
              Student Check-In Link
            </span>
            <span
              className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                computedStatus === 'open'
                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                  : computedStatus === 'scheduled'
                  ? 'bg-amber-50 text-amber-700 border border-amber-200'
                  : 'bg-slate-100 text-slate-600'
              }`}
            >
              {computedStatus.toUpperCase()}
            </span>
            <span className="inline-flex items-center gap-1 text-xs text-slate-500">
              <Clock className="w-3.5 h-3.5" />
              {getSessionTimeHint(session)}
            </span>
            {session.joinCode && (
              <span className="px-2.5 py-0.5 rounded-lg bg-indigo-50 border border-indigo-200 font-mono text-xs font-bold text-indigo-700">
                Code: {session.joinCode.slice(0, 3)} {session.joinCode.slice(3)}
              </span>
            )}
          </div>
          <p className="text-sm font-mono text-slate-700 break-all">{shareableLink}</p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => {
              navigator.clipboard.writeText(shareableLink);
              toast.success('Student check-in link copied!');
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold transition"
          >
            <Copy className="w-4 h-4" />
            <span>Copy Link</span>
          </button>
          <a
            href={shareableLink}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 text-sm font-semibold transition"
            title="Open Student Form"
          >
            <span>Open</span>
            <ExternalLink className="w-4 h-4" />
          </a>
        </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 h-fit">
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
