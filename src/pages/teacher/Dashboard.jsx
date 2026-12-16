import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  CalendarClock,
  Users,
  UserCheck,
  UserX,
  PlusCircle,
  ArrowUpRight,
  Clock,
  Copy,
  Download,
  Zap,
  CalendarRange,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import StatCard from '../../components/StatCard';
import {
  formatDateTime,
  getSessionComputedStatus,
  getSessionTimeHint,
} from '../../utils/dateUtils';
import toast from 'react-hot-toast';
import { compareRoster } from '../../utils/roster';
import {
  fetchAllAttendance,
  fetchSessions,
  fetchStudentList,
  fetchStudentLists,
  mapAttendance,
  saveSession,
} from '../../api/attendflow';
import { ATTENDANCE_CREATED, onRealtime } from '../../api/realtime';
import { buildPeriodAttendanceMatrix, exportAttendanceToCSV } from '../../utils/exportExcel';
import { emptyLocationSettings } from '../../utils/sessionRestrictions';
import { DEFAULT_CLASS_STUDENTS } from '../../data/defaultClassRoster';

const Dashboard = () => {
  const { user, teacherProfile } = useAuth();
  const navigate = useNavigate();
  const [sessions, setSessions] = useState([]);
  const [attendance, setAttendance] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedSessionId, setSelectedSessionId] = useState('latest');
  const [selectedRoster, setSelectedRoster] = useState(null);
  const [rosterError, setRosterError] = useState(false);
  const [quickStarting, setQuickStarting] = useState(false);

  const handleQuickRecordNow = async () => {
    if (quickStarting) return;
    setQuickStarting(true);
    try {
      const lists = await fetchStudentLists().catch(() => []);
      const defaultRoster = lists[0] || null;
      const now = new Date();
      const oneHour = new Date(now.getTime() + 60 * 60 * 1000);
      const created = await saveSession({
        rosterList: defaultRoster,
        locationSettings: emptyLocationSettings(),
        sessionData: {
          title: '',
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
      toast.error(err.message || 'Could not start quick session.');
    } finally {
      setQuickStarting(false);
    }
  };

  useEffect(() => {
    const fetchDashboardData = async () => {
      if (!user) return;
      setLoading(true);
      try {
        const [sessionsList, attendanceList] = await Promise.all([
          fetchSessions(),
          fetchAllAttendance(),
        ]);

        setSessions(sessionsList);
        setAttendance(attendanceList);
      } catch (err) {
        console.error(err);
        toast.error('Failed to load dashboard metrics.');
      } finally {
        setLoading(false);
      }
    };

    fetchDashboardData();
  }, [user]);

  useEffect(
    () =>
      onRealtime(ATTENDANCE_CREATED, (data) => {
        const record = mapAttendance(data);
        setAttendance((prev) =>
          prev.some((r) => r.id === record.id) ? prev : [record, ...prev]
        );
      }),
    []
  );

  const activeSession =
    selectedSessionId === 'latest'
      ? sessions[0]
      : sessions.find((s) => s.id === selectedSessionId) || sessions[0];

  useEffect(() => {
    let cancelled = false;
    setSelectedRoster(null);
    setRosterError(false);
    if (!activeSession?.requiresRoster || !activeSession?.rosterListId) return undefined;
    fetchStudentList(activeSession.rosterListId)
      .then((list) => {
        if (!cancelled) {
          setSelectedRoster({ sessionId: activeSession.id, students: list.students });
        }
      })
      .catch(() => {
        if (!cancelled) setRosterError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSession?.id, activeSession?.requiresRoster, activeSession?.rosterListId]);

  const expectedRoster =
    Number(selectedRoster?.students?.length) ||
    Number(activeSession?.expectedStudents) ||
    Number(teacherProfile?.totalExpectedStudents) ||
    40;

  const selectedRecords = attendance.filter((record) => record.sessionId === activeSession?.id);
  const rosterReady =
    !activeSession?.requiresRoster || selectedRoster?.sessionId === activeSession?.id;
  const presentInSelectedSession =
    activeSession?.requiresRoster && rosterReady
      ? compareRoster(selectedRoster.students, selectedRecords).filter((row) => row.attendance)
          .length
      : selectedRecords.length;

  const absentInSelectedSession = Math.max(0, expectedRoster - presentInSelectedSession);
  const attendanceRate =
    expectedRoster > 0 ? Math.min(100, Math.round((presentInSelectedSession / expectedRoster) * 100)) : 0;

  const copyShareLink = (sess) => {
    const slug = sess?.joinCode || sess?.id || sess;
    const url = `${window.location.origin}/attend/${slug}`;
    navigator.clipboard.writeText(url);
    toast.success('Attendance link copied to clipboard!');
  };

  const atRiskStudents = useMemo(() => {
    if (sessions.length < 2) return [];
    const baseStudents = selectedRoster?.students || DEFAULT_CLASS_STUDENTS;
    const { rows } = buildPeriodAttendanceMatrix(baseStudents, sessions, attendance);
    return rows.filter((r) => r.ratePct < 80).sort((a, b) => a.ratePct - b.ratePct);
  }, [sessions, attendance, selectedRoster]);

  const handleExportActiveCSV = () => {
    if (!activeSession) return;
    try {
      exportAttendanceToCSV(activeSession, selectedRecords, {
        rosterStudents: rosterReady ? selectedRoster?.students || null : null,
        sortBy: 'name',
      });
      toast.success(`Exported "${activeSession.title}" to CSV!`);
    } catch (err) {
      toast.error(err.message || 'Failed to export CSV.');
    }
  };

  if (loading) {
    return (
      <div className="py-16 flex justify-center">
        <div className="w-8 h-8 border-4 border-indigo-600 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  const displayName = teacherProfile?.displayName || user?.displayName || 'Instructor';

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Welcome, {displayName}</h1>
          <p className="text-sm text-slate-500 mt-1">
            Live overview of your attendance sessions, class rosters, and student check-ins.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={quickStarting}
            onClick={handleQuickRecordNow}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-semibold shadow-sm transition"
          >
            <Zap className="w-4 h-4" />
            <span>{quickStarting ? 'Starting…' : 'Quick Record Now'}</span>
          </button>
          <Link
            to="/records"
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold shadow-sm transition"
          >
            <CalendarRange className="w-4 h-4 text-indigo-600" />
            <span>Week / Month Sheet</span>
          </Link>
          <Link
            to="/sessions/new"
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold shadow-sm shadow-indigo-200 transition"
          >
            <PlusCircle className="w-4 h-4" />
            <span>Create Sessions</span>
          </Link>
        </div>
      </div>

      {sessions.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-4 sm:px-5 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="text-sm text-slate-600">
            Showing metrics for session:{' '}
            <span className="font-semibold text-slate-900">
              {activeSession?.title} ({activeSession?.className})
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <select
              value={selectedSessionId}
              onChange={(e) => setSelectedSessionId(e.target.value)}
              className="px-3.5 py-2 rounded-xl border border-slate-300 text-sm font-medium text-slate-800 bg-slate-50 focus:ring-2 focus:ring-indigo-600 outline-none"
            >
              <option value="latest">
                Latest: {sessions[0]?.title} ({sessions[0]?.className})
              </option>
              {sessions.slice(1).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title} ({s.className})
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={handleExportActiveCSV}
              disabled={selectedRecords.length === 0 && !activeSession?.requiresRoster}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white text-xs font-semibold shadow-sm transition"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export CSV</span>
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        <StatCard
          title="Total Sessions"
          value={sessions.length}
          subtitle={`${sessions.filter((s) => getSessionComputedStatus(s) === 'open').length} currently open`}
          icon={CalendarClock}
          color="indigo"
        />
        <StatCard
          title="Class Roster Size"
          value={expectedRoster}
          subtitle={activeSession ? `Class: ${activeSession.className}` : 'Default class roster'}
          icon={Users}
          color="amber"
        />
        <StatCard
          title="Present Students"
          value={rosterReady ? presentInSelectedSession : '—'}
          subtitle={
            !rosterReady
              ? rosterError
                ? 'Unable to load student list'
                : 'Loading student list…'
              : activeSession
              ? `${attendanceRate}% attendance rate`
              : 'No active session'
          }
          icon={UserCheck}
          color="emerald"
        />
        <StatCard
          title="Absent Students"
          value={rosterReady ? absentInSelectedSession : '—'}
          subtitle={activeSession ? `From ${activeSession.title}` : 'No active session'}
          icon={UserX}
          color="rose"
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
          <div className="p-5 border-b border-slate-100 flex items-center justify-between">
            <h2 className="font-bold text-slate-900">Recent Attendance Sessions</h2>
            <Link
              to="/sessions"
              className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 flex items-center gap-1"
            >
              View All <ArrowUpRight className="w-3.5 h-3.5" />
            </Link>
          </div>
          <div className="divide-y divide-slate-100">
            {sessions.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No sessions created yet. Create your first session to generate a student link!
              </div>
            ) : (
              sessions.slice(0, 5).map((session) => {
                const status = getSessionComputedStatus(session);
                return (
                  <div
                    key={session.id}
                    className="p-4 hover:bg-slate-50/80 transition flex items-center justify-between gap-4"
                  >
                    <div className="min-w-0">
                      <Link
                        to={`/sessions/${session.id}`}
                        className="font-semibold text-slate-900 hover:text-indigo-600 truncate block"
                      >
                        {session.title}
                      </Link>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {session.className} · {getSessionTimeHint(session)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className={`px-2.5 py-1 rounded-full text-xs font-semibold ${
                          status === 'open'
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : status === 'scheduled'
                            ? 'bg-amber-50 text-amber-700 border border-amber-200'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {status.toUpperCase()}
                      </span>
                      <button
                        onClick={() => copyShareLink(session)}
                        title="Copy student submission link"
                        className="p-2 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition"
                      >
                        <Copy className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
          <div className="p-5 border-b border-slate-100 flex items-center justify-between">
            <h2 className="font-bold text-slate-900">Recent Student Check-Ins</h2>
            <Link
              to="/records"
              className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 flex items-center gap-1"
            >
              All Records <ArrowUpRight className="w-3.5 h-3.5" />
            </Link>
          </div>
          <div className="divide-y divide-slate-100">
            {attendance.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No student submissions recorded yet.
              </div>
            ) : (
              attendance.slice(0, 6).map((item) => (
                <div key={item.id} className="p-4 flex items-center justify-between gap-4 hover:bg-slate-50/60 transition">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900 truncate">
                      {item.studentName}{' '}
                      <span className="text-xs font-mono bg-indigo-50 text-indigo-700 px-2 py-0.5 rounded-md ml-1">
                        {item.studentId}
                      </span>
                    </p>
                    <p className="text-xs text-slate-500 truncate mt-0.5">
                      {item.sessionTitle} ({item.className})
                    </p>
                  </div>
                  <div className="flex items-center gap-1 text-xs text-slate-500 shrink-0 tabular-nums">
                    <Clock className="w-3.5 h-3.5 text-slate-400" />
                    <span>{formatDateTime(item.submittedAt)}</span>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {atRiskStudents.length > 0 && (
        <div className="bg-white rounded-2xl border border-rose-200/90 shadow-sm overflow-hidden">
          <div className="p-5 border-b border-rose-100 bg-rose-50/40 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="w-8 h-8 rounded-xl bg-rose-100 text-rose-600 flex items-center justify-center">
                <AlertTriangle className="w-4 h-4" />
              </span>
              <div>
                <h2 className="font-bold text-slate-900">
                  Attendance Warning — Below 80% ({atRiskStudents.length} students)
                </h2>
                <p className="text-xs text-slate-500">
                  Across {sessions.length} recorded sessions (Excused absences do not penalize rate).
                </p>
              </div>
            </div>
            <Link
              to="/records"
              className="text-xs font-semibold text-rose-700 hover:text-rose-900 flex items-center gap-1"
            >
              Review in Week / Month Sheet <ArrowUpRight className="w-3.5 h-3.5" />
            </Link>
          </div>
          <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {atRiskStudents.slice(0, 9).map((st) => (
              <div
                key={st.studentId}
                className="rounded-xl border border-slate-200 px-3.5 py-2.5 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-900 truncate">{st.studentName}</p>
                  <p className="text-[11px] font-mono text-slate-500">{st.studentId}</p>
                </div>
                <div className="text-right shrink-0">
                  <span className="inline-flex px-2 py-0.5 rounded-full text-xs font-bold bg-rose-50 text-rose-700 border border-rose-200 tabular-nums">
                    {st.ratePct}%
                  </span>
                  <p className="text-[10px] text-slate-400 tabular-nums mt-0.5">
                    {st.presentCount}/{sessions.length} present
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default Dashboard;
