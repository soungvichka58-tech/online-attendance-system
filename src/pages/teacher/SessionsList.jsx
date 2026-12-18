import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  PlusCircle,
  Copy,
  Download,
  Eye,
  Lock,
  Unlock,
  Trash2,
  Search,
  Users,
  Pencil,
  Check,
  X,
  Zap,
} from 'lucide-react';
import {
  deleteSession,
  fetchSessionAttendance,
  fetchSessions,
  fetchStudentList,
  fetchStudentLists,
  renameSession,
  saveSession,
  setSessionStatus,
} from '../../api/attendflow';
import { useAuth } from '../../context/AuthContext';
import {
  formatDateTime,
  getSessionComputedStatus,
  getSessionTimeHint,
} from '../../utils/dateUtils';
import { emptyLocationSettings } from '../../utils/sessionRestrictions';
import { exportAttendanceToCSV } from '../../utils/exportExcel';
import toast from 'react-hot-toast';

const SessionsList = () => {
  const { user, teacherProfile } = useAuth();
  const navigate = useNavigate();
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [exportingId, setExportingId] = useState('');
  const [quickCreating, setQuickCreating] = useState(false);

  // Inline rename state
  const [editingId, setEditingId] = useState(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [savingTitle, setSavingTitle] = useState(false);

  const loadSessions = async () => {
    if (!user) return;
    setLoading(true);
    try {
      setSessions(await fetchSessions());
    } catch (err) {
      console.error(err);
      toast.error('Failed to load sessions');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSessions();
  }, [user]);

  const handleQuickStartSession = async () => {
    if (quickCreating) return;
    setQuickCreating(true);
    try {
      const lists = await fetchStudentLists().catch(() => []);
      const defaultRoster = lists[0] || null;
      const now = new Date();
      const oneHour = new Date(now.getTime() + 60 * 60 * 1000);
      const created = await saveSession({
        rosterList: defaultRoster,
        locationSettings: emptyLocationSettings(),
        sessionData: {
          title: '', // Auto-named Session N so teacher can rename anytime later
          className: defaultRoster?.name || 'My Class',
          expectedStudents:
            defaultRoster?.studentCount || teacherProfile?.totalExpectedStudents || 32,
          opensAt: now,
          closesAt: oneHour,
        },
      });
      toast.success(`Started "${created.title}" — ready to record!`);
      navigate(`/sessions/${created.id}`);
    } catch (err) {
      toast.error(err.message || 'Failed to start quick session.');
    } finally {
      setQuickCreating(false);
    }
  };

  const startRename = (session) => {
    setEditingId(session.id);
    setEditingTitle(session.title || '');
  };

  const cancelRename = () => {
    setEditingId(null);
    setEditingTitle('');
  };

  const commitRename = async (sessionId) => {
    const clean = editingTitle.trim();
    if (!clean) {
      cancelRename();
      return;
    }
    setSavingTitle(true);
    try {
      const updated = await renameSession(sessionId, { title: clean });
      setSessions((prev) => prev.map((s) => (s.id === sessionId ? { ...s, ...updated } : s)));
      toast.success('Session renamed!');
      cancelRename();
    } catch (err) {
      toast.error(err.message || 'Could not rename session.');
    } finally {
      setSavingTitle(false);
    }
  };

  const toggleStatus = async (session) => {
    const newStatus = session.status === 'closed' ? 'active' : 'closed';
    try {
      const saved = await setSessionStatus(session.id, newStatus);
      setSessions((prev) => prev.map((s) => (s.id === session.id ? saved : s)));
      toast.success(
        newStatus === 'closed' ? 'Session closed manually.' : 'Session re-opened.'
      );
    } catch {
      toast.error('Could not update session status.');
    }
  };

  const handleDelete = async (sessionId) => {
    if (!window.confirm('Delete this session and its attendance records permanently?')) return;
    try {
      await deleteSession(sessionId);
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      toast.success('Session deleted.');
    } catch {
      toast.error('Failed to delete session.');
    }
  };

  const handleQuickExportCSV = async (session) => {
    setExportingId(session.id);
    try {
      const [records, roster] = await Promise.all([
        fetchSessionAttendance(session.id),
        session.requiresRoster && session.rosterListId
          ? fetchStudentList(session.rosterListId).catch(() => null)
          : Promise.resolve(null),
      ]);
      exportAttendanceToCSV(session, records, {
        rosterStudents: roster?.students || null,
        sortBy: 'name',
      });
      toast.success(`Downloaded ordered CSV for "${session.title}"!`);
    } catch (err) {
      toast.error(err.message || 'Failed to export CSV.');
    } finally {
      setExportingId('');
    }
  };

  const copyLink = (session) => {
    const slug = session?.joinCode || session?.id || session;
    const url = `${window.location.origin}/attend/${slug}`;
    navigator.clipboard.writeText(url);
    toast.success('Student attendance link copied!');
  };

  const statusCounts = useMemo(() => {
    const counts = { all: sessions.length, open: 0, scheduled: 0, closed: 0 };
    sessions.forEach((s) => {
      const st = getSessionComputedStatus(s);
      if (st === 'open') counts.open += 1;
      else if (st === 'scheduled') counts.scheduled += 1;
      else counts.closed += 1;
    });
    return counts;
  }, [sessions]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sessions.filter((s) => {
      const computed = getSessionComputedStatus(s);
      if (statusFilter === 'open' && computed !== 'open') return false;
      if (statusFilter === 'scheduled' && computed !== 'scheduled') return false;
      if (statusFilter === 'closed' && (computed === 'open' || computed === 'scheduled')) {
        return false;
      }
      if (!q) return true;
      return (
        s.title?.toLowerCase().includes(q) || s.className?.toLowerCase().includes(q)
      );
    });
  }, [sessions, search, statusFilter]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Attendance Sessions</h1>
          <p className="text-sm text-slate-500 mt-1">
            Start a session instantly, create multiple weekly/monthly sessions, and click any title to rename it anytime.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={quickCreating}
            onClick={handleQuickStartSession}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-semibold shadow-sm transition"
          >
            <Zap className="w-4 h-4" />
            <span>{quickCreating ? 'Starting…' : 'Quick Record Now'}</span>
          </button>
          <Link
            to="/sessions/new"
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold shadow-sm transition"
          >
            <PlusCircle className="w-4 h-4" />
            <span>Create Single / Multiple</span>
          </Link>
        </div>
      </div>

      <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="inline-flex flex-wrap rounded-xl bg-slate-100 p-1 w-fit">
          {[
            { key: 'all', label: `All (${statusCounts.all})` },
            { key: 'open', label: `Open (${statusCounts.open})` },
            { key: 'scheduled', label: `Scheduled (${statusCounts.scheduled})` },
            { key: 'closed', label: `Ended (${statusCounts.closed})` },
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setStatusFilter(tab.key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                statusFilter === tab.key
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="relative w-full md:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by session title or class..."
            className="w-full pl-10 pr-4 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-indigo-600 outline-none"
          />
        </div>
      </div>

      <div className="bg-white rounded-3xl border border-slate-200/80 shadow-sm overflow-hidden">
        {loading ? (
          <div className="p-12 flex justify-center">
            <div className="w-8 h-8 border-4 border-indigo-600 border-t-transparent rounded-full animate-spin" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-12 text-center text-sm text-slate-500">
            No attendance sessions found.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold uppercase tracking-wider text-slate-500">
                  <th className="py-3.5 px-4">Session Name</th>
                  <th className="py-3.5 px-4">Class / Group</th>
                  <th className="py-3.5 px-4">Present</th>
                  <th className="py-3.5 px-4">Window</th>
                  <th className="py-3.5 px-4">Status</th>
                  <th className="py-3.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((session) => {
                  const computed = getSessionComputedStatus(session);
                  const expected = session.rosterCount || session.expectedStudents || 0;
                  const count = session.attendanceCount ?? 0;
                  const isEditing = editingId === session.id;

                  return (
                    <tr key={session.id} className="hover:bg-slate-50/80 transition group">
                      <td className="py-3.5 px-4">
                        {isEditing ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              autoFocus
                              disabled={savingTitle}
                              value={editingTitle}
                              onChange={(e) => setEditingTitle(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') commitRename(session.id);
                                if (e.key === 'Escape') cancelRename();
                              }}
                              className="px-2.5 py-1 rounded-lg border border-indigo-400 text-sm font-semibold text-slate-900 focus:ring-2 focus:ring-indigo-600 outline-none w-48"
                            />
                            <button
                              type="button"
                              disabled={savingTitle}
                              onClick={() => commitRename(session.id)}
                              className="p-1.5 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700"
                              title="Save name"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={cancelRename}
                              className="p-1.5 rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-100"
                              title="Cancel"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5">
                            <Link
                              to={`/sessions/${session.id}`}
                              className="font-semibold text-slate-900 hover:text-indigo-600"
                            >
                              {session.title}
                            </Link>
                            <button
                              type="button"
                              onClick={() => startRename(session)}
                              title="Rename session"
                              className="p-1 rounded-md text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                        <span className="text-xs text-slate-500 block mt-0.5">
                          {session.joinCode ? `Code: ${session.joinCode} · ` : ''}
                          {getSessionTimeHint(session)}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-slate-700">
                        <div>{session.className}</div>
                        {session.requiresRoster && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600">
                            <Users className="w-3 h-3" />
                            {session.rosterListName || 'Class list'}
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 tabular-nums">
                        <div className="space-y-1">
                          <div>
                            <span className="font-bold text-slate-900">{count}</span>
                            {expected > 0 && (
                              <span className="text-slate-400"> / {expected}</span>
                            )}
                          </div>
                          {expected > 0 && (
                            <div className="h-1.5 w-20 rounded-full bg-slate-100 overflow-hidden">
                              <div
                                className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-blue-600"
                                style={{
                                  width: `${Math.min(100, Math.round((count / expected) * 100))}%`,
                                }}
                              />
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-500 space-y-0.5 tabular-nums">
                        <div>Opens: {formatDateTime(session.opensAt)}</div>
                        <div>Closes: {formatDateTime(session.closesAt)}</div>
                      </td>
                      <td className="py-3.5 px-4">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold ${
                            computed === 'open'
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : computed === 'scheduled'
                              ? 'bg-amber-50 text-amber-700 border border-amber-200'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {computed === 'open' && (
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                          )}
                          {computed.toUpperCase()}
                        </span>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            onClick={() => copyLink(session)}
                            title="Copy Shareable Link"
                            className="p-2 text-slate-600 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition"
                          >
                            <Copy className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => handleQuickExportCSV(session)}
                            disabled={
                              exportingId === session.id ||
                              (count === 0 && !session.requiresRoster)
                            }
                            title="Download Ordered CSV (Name A → Z)"
                            className="p-2 text-slate-600 hover:text-emerald-600 hover:bg-emerald-50 disabled:opacity-35 rounded-lg transition"
                          >
                            <Download className="w-4 h-4" />
                          </button>
                          <Link
                            to={`/sessions/${session.id}`}
                            title="Open & Record Attendance"
                            className="p-2 text-slate-600 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition"
                          >
                            <Eye className="w-4 h-4" />
                          </Link>
                          <button
                            onClick={() => toggleStatus(session)}
                            title={
                              session.status === 'closed'
                                ? 'Re-open Session'
                                : 'Close Session Now'
                            }
                            className="p-2 text-slate-600 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition"
                          >
                            {session.status === 'closed' ? (
                              <Unlock className="w-4 h-4" />
                            ) : (
                              <Lock className="w-4 h-4" />
                            )}
                          </button>
                          <button
                            onClick={() => handleDelete(session.id)}
                            title="Delete Session"
                            className="p-2 text-slate-600 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export default SessionsList;
