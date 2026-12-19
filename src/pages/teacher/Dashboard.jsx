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
  Sparkles,
  ExternalLink,
  Inbox,
  Check,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import StatCard from '../../components/StatCard';
import Avatar from '../../components/Avatar';
import {
  formatDateTime,
  getSessionComputedStatus,
  getSessionTimeHint,
} from '../../utils/dateUtils';
import toast from 'react-hot-toast';
import { compareRoster } from '../../utils/roster';
import {
  fetchAdminLeaveRequests,
  fetchAllAttendance,
  fetchSessions,
  fetchStudentList,
  fetchStudentLists,
  mapAdminLeaveRequest,
  mapAttendance,
  reviewAdminLeaveRequest,
  saveSession,
} from '../../api/attendflow';
import { ATTENDANCE_CREATED, LEAVE_REQUEST_CREATED, onRealtime } from '../../api/realtime';
import { buildPeriodAttendanceMatrix, exportAttendanceToCSV } from '../../utils/exportExcel';
import { emptyLocationSettings } from '../../utils/sessionRestrictions';
import { useShareableOrigin } from '../../utils/mobileUrl';
import { DEFAULT_CLASS_STUDENTS } from '../../data/defaultClassRoster';

const AVATAR_TONES = [
  'from-blue-500 to-indigo-600',
  'from-emerald-500 to-teal-600',
  'from-violet-500 to-purple-600',
  'from-sky-500 to-blue-600',
  'from-amber-500 to-orange-600',
  'from-rose-500 to-pink-600',
];

const getStudentInitials = (name) => {
  const parts = String(name || 'ST')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'ST';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
};

const pickAvatarTone = (seed) => {
  let hash = 0;
  const s = String(seed || '');
  for (let i = 0; i < s.length; i += 1) hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  return AVATAR_TONES[hash % AVATAR_TONES.length];
};

const AttendanceRing = ({ percentage }) => {
  const radius = 34;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, percentage || 0));
  const offset = circumference - (clamped / 100) * circumference;

  return (
    <div className="relative w-20 h-20 shrink-0 flex items-center justify-center">
      <svg className="w-20 h-20 -rotate-90" viewBox="0 0 84 84">
        <circle
          cx="42"
          cy="42"
          r={radius}
          fill="none"
          stroke="#e2e8f0"
          strokeWidth="8"
        />
        <circle
          cx="42"
          cy="42"
          r={radius}
          fill="none"
          stroke="url(#gicRingGrad)"
          strokeWidth="8"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          className="transition-all duration-500 ease-out"
        />
        <defs>
          <linearGradient id="gicRingGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#10b981" />
            <stop offset="100%" stopColor="#2563eb" />
          </linearGradient>
        </defs>
      </svg>
      <span className="absolute text-sm font-extrabold text-slate-900 tabular-nums">
        {clamped}%
      </span>
    </div>
  );
};

const Dashboard = () => {
  const { user, teacherProfile, updateAdminPhoto } = useAuth();
  const navigate = useNavigate();
  const { origin: shareOrigin } = useShareableOrigin();
  const [sessions, setSessions] = useState([]);
  const [attendance, setAttendance] = useState([]);
  const [leaveRequests, setLeaveRequests] = useState([]);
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
        shareOrigin,
        sessionData: {
          title: '',
          className: defaultRoster?.name || 'My Class',
          expectedStudents:
            defaultRoster?.studentCount || teacherProfile?.totalExpectedStudents || 32,
          opensAt: now,
          closesAt: oneHour,
        },
      });
      toast.success(
        created.telegramNotified
          ? `Started "${created.title}" & posted to Telegram!`
          : `Started "${created.title}" — ready to record!`
      );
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
        const [sessionsList, attendanceList, leavesList] = await Promise.all([
          fetchSessions(),
          fetchAllAttendance(),
          fetchAdminLeaveRequests().catch(() => []),
        ]);

        setSessions(sessionsList);
        setAttendance(attendanceList);
        setLeaveRequests(leavesList);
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

  useEffect(
    () =>
      onRealtime(LEAVE_REQUEST_CREATED, (raw) => {
        const incoming = mapAdminLeaveRequest(raw);
        setLeaveRequests((prev) => {
          const exists = prev.some((x) => x.id === incoming.id);
          return exists
            ? prev.map((x) => (x.id === incoming.id ? incoming : x))
            : [incoming, ...prev];
        });
      }),
    []
  );

  const pendingLeaves = useMemo(
    () => leaveRequests.filter((lr) => lr.status === 'pending'),
    [leaveRequests]
  );

  const handleQuickApproveLeave = async (lr) => {
    try {
      const { leaveRequest, attendanceRecord } = await reviewAdminLeaveRequest(lr.id, {
        status: 'approved',
      });
      setLeaveRequests((prev) =>
        prev.map((x) => (x.id === leaveRequest.id ? leaveRequest : x))
      );
      if (attendanceRecord) {
        setAttendance((prev) => {
          const exists = prev.some((r) => r.id === attendanceRecord.id);
          return exists
            ? prev.map((r) => (r.id === attendanceRecord.id ? attendanceRecord : r))
            : [attendanceRecord, ...prev];
        });
      }
      window.dispatchEvent(new CustomEvent('gicb:leave-reviewed'));
      toast.success(`Approved! ${lr.studentName} marked Excused.`);
    } catch (err) {
      toast.error(err.message || 'Could not approve leave request.');
    }
  };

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
    32;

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
    expectedRoster > 0
      ? Math.min(100, Math.round((presentInSelectedSession / expectedRoster) * 100))
      : 0;

  const copyShareLink = (sess) => {
    const slug = sess?.joinCode || sess?.id || sess;
    const url = `${shareOrigin}/attend/${slug}`;
    navigator.clipboard.writeText(url);
    toast.success('Phone-ready attendance link copied!');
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
      <div className="py-20 flex justify-center">
        <div className="w-9 h-9 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  const displayName = teacherProfile?.displayName || user?.displayName || 'Instructor';
  const openSessionsCount = sessions.filter((s) => getSessionComputedStatus(s) === 'open').length;
  const todayFormatted = new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date());

  return (
    <div className="space-y-7">
      {/* Signature GICB Hero Banner */}
      <div className="relative rounded-3xl bg-gic-hero text-white p-6 sm:p-8 shadow-xl overflow-hidden">
        <div className="pointer-events-none absolute inset-0 bg-dot-grid opacity-50" />
        <div className="pointer-events-none absolute -top-20 -right-16 w-64 h-64 rounded-full bg-sky-400/20 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 left-1/3 w-72 h-72 rounded-full bg-indigo-500/25 blur-3xl" />

        <div className="relative flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
          <div className="flex items-start sm:items-center gap-4">
            <div className="relative shrink-0">
              <div className="absolute -inset-1.5 rounded-full bg-white/25 blur-md" />
              {teacherProfile?.photoUrl ? (
                <div className="relative">
                  <Avatar
                    src={teacherProfile.photoUrl}
                    name={displayName}
                    seed={user?.email}
                    size="lg"
                    editable
                    onPhotoChange={async (url) => {
                      await updateAdminPhoto(url);
                      toast.success('Admin profile photo updated!');
                    }}
                    uploadTitle="Change admin profile photo"
                  />
                  <img
                    src="/gic-logo.jpg"
                    alt="GICB"
                    className="absolute -top-1.5 -left-1.5 w-6 h-6 rounded-full object-cover bg-white p-0.5 shadow"
                  />
                </div>
              ) : (
                <img
                  src="/gic-logo.jpg"
                  alt="GICB logo"
                  className="relative w-14 h-14 sm:w-16 sm:h-16 rounded-full object-cover bg-white p-1 shadow-xl"
                />
              )}
            </div>
            <div>
              <div className="inline-flex flex-wrap items-center gap-2 mb-1.5">
                <span className="inline-flex items-center gap-1.5 px-3 py-0.5 rounded-full bg-white/15 backdrop-blur-sm border border-white/20 text-xs font-semibold text-blue-100">
                  <Sparkles className="w-3.5 h-3.5 text-sky-300" />
                  {todayFormatted}
                </span>
                {openSessionsCount > 0 && (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-400/20 border border-emerald-300/30 text-xs font-bold text-emerald-200">
                    <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping" />
                    {openSessionsCount} Live Now
                  </span>
                )}
              </div>
              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
                GICB · Welcome, {displayName}
              </h1>
              <p className="text-sm text-blue-100/85 mt-1 max-w-xl">
                Smart classroom attendance, weekly &amp; monthly sheets, QR check-ins, and ordered 6-column CSV reports.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              disabled={quickStarting}
              onClick={handleQuickRecordNow}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 text-sm font-bold shadow-lg shadow-emerald-950/30 transition"
            >
              <Zap className="w-4 h-4" />
              <span>{quickStarting ? 'Starting…' : 'Quick Record Now'}</span>
            </button>
            <Link
              to="/records"
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white/12 hover:bg-white/20 border border-white/25 backdrop-blur-sm text-white text-sm font-semibold transition"
            >
              <CalendarRange className="w-4 h-4 text-sky-300" />
              <span>Week / Month Sheet</span>
            </Link>
            <Link
              to="/sessions/new"
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white hover:bg-blue-50 text-blue-950 text-sm font-bold shadow-lg transition"
            >
              <PlusCircle className="w-4 h-4 text-blue-600" />
              <span>Create Sessions</span>
            </Link>
          </div>
        </div>
      </div>

      {/* Pending Classmate Leave Requests Quick Alert */}
      {pendingLeaves.length > 0 && (
        <div className="bg-amber-50/90 border border-amber-200 rounded-3xl p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-sm">
          <div className="flex items-start gap-3.5">
            <div className="w-10 h-10 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
              <Inbox className="w-5 h-5" />
            </div>
            <div>
              <p className="text-sm font-extrabold text-amber-950">
                {pendingLeaves.length} Pending Classmate Leave{' '}
                {pendingLeaves.length === 1 ? 'Request' : 'Requests'}
              </p>
              <p className="text-xs text-amber-800 mt-0.5">
                Latest: <strong>{pendingLeaves[0].studentName}</strong> ({pendingLeaves[0].studentId}) for{' '}
                <strong>{pendingLeaves[0].sessionTitle}</strong> — &ldquo;{pendingLeaves[0].reasonText}&rdquo;
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => handleQuickApproveLeave(pendingLeaves[0])}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm transition"
            >
              <Check className="w-3.5 h-3.5" />
              <span>Approve Latest (Mark Excused)</span>
            </button>
            <Link
              to="/leave-requests"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-amber-100/70 border border-amber-300 text-amber-900 text-xs font-bold transition"
            >
              <span>Review Inbox ({pendingLeaves.length})</span>
            </Link>
          </div>
        </div>
      )}

      {/* Stat Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        <StatCard
          title="Total Sessions"
          value={sessions.length}
          subtitle={`${openSessionsCount} currently open`}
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
          title="Not Checked In"
          value={rosterReady ? absentInSelectedSession : '—'}
          subtitle={activeSession ? `From ${activeSession.title}` : 'No active session'}
          icon={UserX}
          color="rose"
        />
      </div>

      {/* Active Session Spotlight + Donut Ring */}
      {sessions.length > 0 && activeSession && (
        <div className="bg-white rounded-3xl border border-slate-200/80 shadow-sm p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div className="flex items-center gap-5 min-w-0">
            <AttendanceRing percentage={rosterReady ? attendanceRate : 0} />
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-blue-600">
                  Session Spotlight
                </span>
                {activeSession.joinCode && (
                  <span className="px-2 py-0.5 rounded-md bg-blue-50 border border-blue-200 font-mono text-xs font-bold text-blue-700">
                    Code: {activeSession.joinCode}
                  </span>
                )}
              </div>
              <Link
                to={`/sessions/${activeSession.id}`}
                className="text-lg font-bold text-slate-900 hover:text-blue-600 inline-flex items-center gap-1.5 truncate"
              >
                <span>{activeSession.title}</span>
                <ExternalLink className="w-4 h-4 text-slate-400" />
              </Link>
              <p className="text-xs text-slate-500">
                {activeSession.className} · {getSessionTimeHint(activeSession)}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              value={selectedSessionId}
              onChange={(e) => setSelectedSessionId(e.target.value)}
              className="px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm font-medium text-slate-800 bg-slate-50 focus:ring-2 focus:ring-blue-600 outline-none"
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
              onClick={() => copyShareLink(activeSession)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>Copy Link</span>
            </button>

            <button
              type="button"
              onClick={handleExportActiveCSV}
              disabled={selectedRecords.length === 0 && !activeSession?.requiresRoster}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white text-xs font-semibold shadow-sm transition"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export CSV</span>
            </button>
          </div>
        </div>
      )}

      {/* Recent Sessions & Live Student Feed */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white rounded-3xl border border-slate-200/80 shadow-sm overflow-hidden">
          <div className="p-5 sm:px-6 border-b border-slate-100 flex items-center justify-between">
            <div>
              <h2 className="font-bold text-slate-900">Recent Attendance Sessions</h2>
              <p className="text-xs text-slate-500 mt-0.5">Click any session to monitor or record</p>
            </div>
            <Link
              to="/sessions"
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-blue-50 text-blue-700 hover:bg-blue-100 text-xs font-semibold transition"
            >
              View All <ArrowUpRight className="w-3.5 h-3.5" />
            </Link>
          </div>
          <div className="divide-y divide-slate-100">
            {sessions.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-500">
                No sessions created yet. Click <strong>Quick Record Now</strong> above to start in one tap!
              </div>
            ) : (
              sessions.slice(0, 5).map((session) => {
                const status = getSessionComputedStatus(session);
                const expected = session.rosterCount || session.expectedStudents || 0;
                const count = session.attendanceCount ?? 0;
                return (
                  <div
                    key={session.id}
                    className="p-4 sm:px-6 hover:bg-slate-50/80 transition flex items-center justify-between gap-4"
                  >
                    <div className="min-w-0">
                      <Link
                        to={`/sessions/${session.id}`}
                        className="font-bold text-slate-900 hover:text-blue-600 truncate block"
                      >
                        {session.title}
                      </Link>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {session.className} ·{' '}
                        <span className="font-semibold text-slate-700">
                          {count}
                          {expected ? `/${expected}` : ''} present
                        </span>{' '}
                        · {getSessionTimeHint(session)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold ${
                          status === 'open'
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : status === 'scheduled'
                            ? 'bg-amber-50 text-amber-700 border border-amber-200'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {status === 'open' && (
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                        )}
                        {status.toUpperCase()}
                      </span>
                      <button
                        onClick={() => copyShareLink(session)}
                        title="Copy student submission link"
                        className="p-2 text-slate-500 hover:text-blue-600 hover:bg-blue-50 rounded-xl transition"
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

        <div className="bg-white rounded-3xl border border-slate-200/80 shadow-sm overflow-hidden">
          <div className="p-5 sm:px-6 border-b border-slate-100 flex items-center justify-between">
            <div>
              <h2 className="font-bold text-slate-900">Live Student Check-Ins</h2>
              <p className="text-xs text-slate-500 mt-0.5">Real-time submissions as they arrive</p>
            </div>
            <Link
              to="/records"
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-blue-50 text-blue-700 hover:bg-blue-100 text-xs font-semibold transition"
            >
              Full Sheet <ArrowUpRight className="w-3.5 h-3.5" />
            </Link>
          </div>
          <div className="divide-y divide-slate-100">
            {attendance.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-500">
                No student submissions recorded yet.
              </div>
            ) : (
              attendance.slice(0, 6).map((item) => (
                <div
                  key={item.id}
                  className="p-4 sm:px-6 flex items-center justify-between gap-3 hover:bg-slate-50/70 transition"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Avatar
                      src={item.photoUrl}
                      name={item.studentName}
                      seed={item.studentId}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-slate-900 truncate">
                        {item.studentName}
                      </p>
                      <p className="text-xs text-slate-500 truncate mt-0.5">
                        <span className="font-mono font-semibold text-blue-700">
                          {item.studentId}
                        </span>{' '}
                        · {item.sessionTitle}
                      </p>
                    </div>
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

      {/* At-Risk Warning Card */}
      {atRiskStudents.length > 0 && (
        <div className="bg-white rounded-3xl border border-rose-200/90 shadow-sm overflow-hidden">
          <div className="p-5 sm:px-6 border-b border-rose-100 bg-gradient-to-r from-rose-50/80 to-orange-50/40 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="w-10 h-10 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center shadow-sm">
                <AlertTriangle className="w-5 h-5" />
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
              className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold shadow-sm transition"
            >
              Review in Week / Month Sheet <ArrowUpRight className="w-3.5 h-3.5" />
            </Link>
          </div>
          <div className="p-4 sm:p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {atRiskStudents.slice(0, 9).map((st) => (
              <div
                key={st.studentId}
                className="rounded-2xl border border-slate-200/90 hover:border-rose-200 px-4 py-3 flex items-center justify-between gap-2 transition"
              >
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-900 truncate">{st.studentName}</p>
                  <p className="text-[11px] font-mono text-slate-500">{st.studentId}</p>
                </div>
                <div className="text-right shrink-0">
                  <span className="inline-flex px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-50 text-rose-700 border border-rose-200 tabular-nums">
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
