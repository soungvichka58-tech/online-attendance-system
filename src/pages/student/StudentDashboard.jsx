import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import {
  Camera,
  Check,
  CheckCircle2,
  ClipboardList,
  Clock,
  Download,
  FileCheck2,
  FileText,
  ImagePlus,
  Lock,
  LogOut,
  Mail,
  MapPin,
  Printer,
  Radio,
  RefreshCw,
  Save,
  Search,
  Send,
  Settings as SettingsIcon,
  ShieldAlert,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import { useStudentAuth } from '../../context/StudentAuthContext';
import {
  checkInFromStudentAccount,
  fetchStudentSessions,
  submitStudentLeaveRequest,
} from '../../api/studentPortal';
import {
  onStudentRealtime,
  onStudentRealtimeStatus,
  startStudentRealtime,
  stopStudentRealtime,
  STUDENT_ATTENDANCE_REMOVED,
  STUDENT_ATTENDANCE_UPDATED,
  STUDENT_LEAVE_UPDATED,
  STUDENT_SESSIONS_CHANGED,
} from '../../api/studentRealtime';
import {
  formatCheckInTimestamp,
  formatDateTime,
  getSessionComputedStatus,
  getSessionTimeHint,
} from '../../utils/dateUtils';
import { checkStudentLocation, getCurrentPosition } from '../../utils/location';
import { locationSettingsFromSession } from '../../utils/sessionRestrictions';
import { processProfileImageFile } from '../../utils/imageUtils';
import { usePwaInstall } from '../../utils/pwaInstall';
import Avatar from '../../components/Avatar';
import toast from 'react-hot-toast';

const LEAVE_REASONS = [
  { value: 'sick', label: 'Sick Leave / Medical' },
  { value: 'personal', label: 'Family / Personal Emergency' },
  { value: 'academic', label: 'University / Competition Event' },
  { value: 'other', label: 'Other Reason' },
];

const toMonthKey = (dateObj) => {
  if (!dateObj || Number.isNaN(dateObj.getTime())) return '';
  return `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, '0')}`;
};

const formatMonthLabel = (ym) => {
  const [y, m] = String(ym || '').split('-').map(Number);
  if (!y || !m) return ym;
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
  });
};

const csvCell = (val) => {
  const str = String(val ?? '');
  return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
};

const escapeHtml = (val) =>
  String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const formatStudentRowStatus = (sess, computed) => {
  const att = sess.myAttendance;
  if (att) {
    if (att.statusType === 'excused') return 'Excused';
    if (att.statusType === 'late') return 'Late';
    return att.manual ? 'Present (manual)' : 'Present';
  }
  if (sess.myLeaveRequest?.status === 'pending') return 'Leave Pending';
  if (computed === 'open') return 'Open now';
  if (computed === 'scheduled') return 'Upcoming';
  return 'Not checked in';
};

const StudentDashboard = () => {
  const { student, loading: authLoading, logoutStudent, updateProfile } = useStudentAuth();
  const navigate = useNavigate();
  const { canInstall, installApp } = usePwaInstall();

  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [liveConnected, setLiveConnected] = useState(false);
  const [, setClockTick] = useState(0);

  const [activeTab, setActiveTab] = useState('sessions'); // 'sessions' | 'profile'
  const [historyFilter, setHistoryFilter] = useState('all'); // 'all' | 'submitted' | 'open' | 'missed' | 'leave'
  const [monthFilter, setMonthFilter] = useState('all');
  const [classFilter, setClassFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [securityBannerDismissed, setSecurityBannerDismissed] = useState(false);

  const [submittingSessionId, setSubmittingSessionId] = useState('');
  const [submittingStage, setSubmittingStage] = useState('');

  // Leave / Excuse Modal state
  const [leaveModalSession, setLeaveModalSession] = useState(null);
  const [leaveReasonType, setLeaveReasonType] = useState('sick');
  const [leaveReasonText, setLeaveReasonText] = useState('');
  const [leaveAttachmentUrl, setLeaveAttachmentUrl] = useState('');
  const [submittingLeave, setSubmittingLeave] = useState(false);
  const leaveFileRef = useRef(null);

  // Profile & Gmail form state
  const [emailInput, setEmailInput] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const photoFileRef = useRef(null);

  useEffect(() => {
    if (student) {
      setEmailInput(student.email || '');
    }
  }, [student]);

  const loadSessions = useCallback(
    async ({ silent = false } = {}) => {
      if (!student) return;
      if (!silent) setLoading(true);
      try {
        const data = await fetchStudentSessions();
        setSessions(data.sessions);
      } catch (err) {
        console.error(err);
        if (!silent) toast.error(err.message || 'Unable to load your sessions.');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [student]
  );

  useEffect(() => {
    if (student) loadSessions();
  }, [student, loadSessions]);

  // Live ticking countdown every 15s so open/expired transitions & hints stay real-time
  useEffect(() => {
    const id = setInterval(() => setClockTick((n) => n + 1), 15000);
    return () => clearInterval(id);
  }, []);

  // Real-Time WebSocket updates for Classmate
  useEffect(() => {
    if (!student) return undefined;
    startStudentRealtime();

    const unsubStatus = onStudentRealtimeStatus(setLiveConnected);

    const unsubSessions = onStudentRealtime(STUDENT_SESSIONS_CHANGED, (payload) => {
      loadSessions({ silent: true });
      if (payload?.action === 'created' && payload?.session?.title) {
        toast.success(`New session opened: "${payload.session.title}"`, {
          id: `sess-new-${payload.session.id}`,
        });
      } else if (payload?.action === 'batch_created') {
        toast.success(`${payload.count} new attendance sessions published!`);
      }
    });

    const unsubAtt = onStudentRealtime(STUDENT_ATTENDANCE_UPDATED, (rec) => {
      loadSessions({ silent: true });
      if (rec?.status_type === 'excused') {
        toast.success(`Marked Excused for "${rec.session_title}"`, {
          id: `att-upd-${rec.id}`,
        });
      }
    });

    const unsubAttRemoved = onStudentRealtime(STUDENT_ATTENDANCE_REMOVED, () => {
      loadSessions({ silent: true });
    });

    const unsubLeave = onStudentRealtime(STUDENT_LEAVE_UPDATED, (lr) => {
      loadSessions({ silent: true });
      if (lr?.status === 'approved') {
        toast.success(`Your leave request for "${lr.session_title}" was approved (Excused)!`, {
          id: `lr-${lr.id}-approved`,
        });
      } else if (lr?.status === 'rejected') {
        toast.error(
          `Leave request for "${lr.session_title}" was declined${
            lr.reviewer_note ? `: ${lr.reviewer_note}` : '.'
          }`,
          { id: `lr-${lr.id}-rejected` }
        );
      }
    });

    return () => {
      unsubStatus();
      unsubSessions();
      unsubAtt();
      unsubAttRemoved();
      unsubLeave();
      stopStudentRealtime();
    };
  }, [student, loadSessions]);

  const stats = useMemo(() => {
    let openToSubmit = 0;
    let present = 0;
    let late = 0;
    let excused = 0;
    let missed = 0;
    let pendingLeaves = 0;

    for (const s of sessions) {
      const computed = getSessionComputedStatus(s);
      const att = s.myAttendance;
      if (s.myLeaveRequest?.status === 'pending') pendingLeaves += 1;
      if (att) {
        if (att.statusType === 'excused') excused += 1;
        else if (att.statusType === 'late') {
          present += 1;
          late += 1;
        } else {
          present += 1;
        }
      } else if (computed === 'open') {
        openToSubmit += 1;
      } else if (computed === 'closed' || computed === 'expired') {
        missed += 1;
      }
    }

    const gradedTotal = present + excused + missed;
    const ratePct =
      gradedTotal > 0 ? Math.round(((present + excused) / gradedTotal) * 100) : 100;

    return {
      total: sessions.length,
      openToSubmit,
      attended: present + excused,
      late,
      excused,
      missed,
      pendingLeaves,
      ratePct,
    };
  }, [sessions]);

  const openSessions = useMemo(
    () => sessions.filter((s) => getSessionComputedStatus(s) === 'open'),
    [sessions]
  );

  const monthOptions = useMemo(() => {
    const keys = new Set();
    for (const s of sessions) {
      const k = toMonthKey(s.opensAt);
      if (k) keys.add(k);
    }
    return Array.from(keys).sort().reverse();
  }, [sessions]);

  const classOptions = useMemo(() => {
    const names = new Set();
    for (const s of sessions) {
      if (s.className) names.add(s.className);
    }
    return Array.from(names).sort();
  }, [sessions]);

  const filteredSessions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sessions.filter((s) => {
      const computed = getSessionComputedStatus(s);
      const hasAtt = Boolean(s.myAttendance);
      if (historyFilter === 'submitted' && !hasAtt) return false;
      if (historyFilter === 'open' && computed !== 'open') return false;
      if (historyFilter === 'missed' && (hasAtt || computed === 'open' || computed === 'scheduled')) {
        return false;
      }
      if (historyFilter === 'leave' && !s.myLeaveRequest) return false;
      if (monthFilter !== 'all' && toMonthKey(s.opensAt) !== monthFilter) return false;
      if (classFilter !== 'all' && s.className !== classFilter) return false;
      if (!q) return true;
      return (
        s.title?.toLowerCase().includes(q) || s.className?.toLowerCase().includes(q)
      );
    });
  }, [sessions, historyFilter, monthFilter, classFilter, search]);

  const handleQuickSubmit = async (session) => {
    if (submittingSessionId) return;
    setSubmittingSessionId(session.id);
    try {
      let location;
      if (session.requiresLocation) {
        setSubmittingStage('Checking GPS…');
        const result = checkStudentLocation(
          await getCurrentPosition(),
          locationSettingsFromSession(session)
        );
        location = {
          latitude: result.latitude,
          longitude: result.longitude,
          accuracy: result.accuracy,
        };
      }
      setSubmittingStage('Submitting…');
      const rec = await checkInFromStudentAccount(session.id, { location });
      setSessions((prev) =>
        prev.map((s) =>
          s.id === session.id
            ? {
                ...s,
                myAttendance: {
                  id: rec.id,
                  statusType: rec.status_type || 'present',
                  manual: Boolean(rec.manual),
                  submittedAt: new Date(rec.submitted_at),
                  distanceMeters: rec.distance_meters ?? null,
                  locationAccuracy: rec.accuracy_meters ?? null,
                },
              }
            : s
        )
      );
      toast.success(`Attendance recorded for "${session.title}"!`);
    } catch (err) {
      toast.error(err.message || 'Unable to submit attendance.');
    } finally {
      setSubmittingSessionId('');
      setSubmittingStage('');
    }
  };

  const openLeaveModal = (sess) => {
    const existing = sess.myLeaveRequest;
    setLeaveModalSession(sess);
    setLeaveReasonType(existing?.reasonType || 'sick');
    setLeaveReasonText(existing?.reasonText || '');
    setLeaveAttachmentUrl(existing?.attachmentUrl || '');
  };

  const handleLeaveAttachmentPick = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await processProfileImageFile(file);
      setLeaveAttachmentUrl(dataUrl);
    } catch (err) {
      toast.error(err.message || 'Could not process image.');
    }
  };

  const handleSubmitLeaveRequest = async (e) => {
    e.preventDefault();
    if (!leaveModalSession || submittingLeave) return;
    if (leaveReasonText.trim().length < 2) {
      toast.error('Please enter a brief explanation for your leave request.');
      return;
    }
    setSubmittingLeave(true);
    try {
      const saved = await submitStudentLeaveRequest(leaveModalSession.id, {
        reasonType: leaveReasonType,
        reasonText: leaveReasonText.trim(),
        attachmentUrl: leaveAttachmentUrl,
      });
      setSessions((prev) =>
        prev.map((s) =>
          s.id === leaveModalSession.id ? { ...s, myLeaveRequest: saved } : s
        )
      );
      toast.success('Leave / excuse request sent to Admin!');
      setLeaveModalSession(null);
    } catch (err) {
      toast.error(err.message || 'Could not submit leave request.');
    } finally {
      setSubmittingLeave(false);
    }
  };

  const handleDownloadMyCSV = () => {
    if (!student) return;
    const header = [
      'No.',
      'Student ID',
      'Student Name',
      'Session',
      'Class',
      'Session Date',
      'Check-in Time',
      'Distance (m)',
      'Status',
    ];
    const lines = [header.join(',')];
    filteredSessions.forEach((sess, idx) => {
      const computed = getSessionComputedStatus(sess);
      const att = sess.myAttendance;
      const dist =
        att && !att.manual && Number.isFinite(att.distanceMeters)
          ? Math.round(att.distanceMeters)
          : '';
      lines.push(
        [
          idx + 1,
          csvCell(student.studentId),
          csvCell(student.studentName),
          csvCell(sess.title),
          csvCell(sess.className),
          csvCell(formatDateTime(sess.opensAt)),
          csvCell(att?.submittedAt ? formatCheckInTimestamp(att.submittedAt) : ''),
          dist,
          csvCell(formatStudentRowStatus(sess, computed)),
        ].join(',')
      );
    });

    const csv = `\uFEFF${lines.join('\r\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `GICB_Attendance_${student.studentId}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast.success('Personal attendance CSV downloaded!');
  };

  const handlePrintMyReport = () => {
    if (!student) return;
    const win = window.open('', '_blank', 'width=960,height=720');
    if (!win) {
      toast.error('Pop-up blocked — allow pop-ups to print or save as PDF.');
      return;
    }
    const rowsHtml = filteredSessions
      .map((sess, idx) => {
        const computed = getSessionComputedStatus(sess);
        const att = sess.myAttendance;
        const dist =
          att && !att.manual && Number.isFinite(att.distanceMeters)
            ? `${Math.round(att.distanceMeters)} m`
            : '—';
        return `<tr>
          <td>${idx + 1}</td>
          <td><strong>${escapeHtml(sess.title)}</strong></td>
          <td>${escapeHtml(sess.className)}</td>
          <td>${escapeHtml(formatDateTime(sess.opensAt))}</td>
          <td>${escapeHtml(att?.submittedAt ? formatCheckInTimestamp(att.submittedAt) : '—')}</td>
          <td style="text-align:right">${escapeHtml(dist)}</td>
          <td><strong>${escapeHtml(formatStudentRowStatus(sess, computed))}</strong></td>
        </tr>`;
      })
      .join('');

    win.document.write(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>GICB Attendance Report — ${escapeHtml(student.studentId)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; padding: 32px; }
    .hdr { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #0b3578; padding-bottom: 16px; margin-bottom: 20px; }
    .brand { display: flex; align-items: center; gap: 12px; }
    .brand img { width: 48px; height: 48px; border-radius: 999px; }
    .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 20px; }
    .card { border: 1px solid #cbd5e1; border-radius: 10px; padding: 12px; }
    .card .lbl { font-size: 11px; text-transform: uppercase; color: #64748b; font-weight: 700; }
    .card .val { font-size: 22px; font-weight: 800; margin-top: 4px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { border: 1px solid #e2e8f0; padding: 8px 10px; text-align: left; }
    th { background: #f1f5f9; font-weight: 700; }
    @media print { body { padding: 12px; } }
  </style>
</head>
<body>
  <div class="hdr">
    <div class="brand">
      <img src="/gic-logo.jpg" alt="GICB" />
      <div>
        <div style="font-size:20px;font-weight:800;color:#0b3578">GICB — Personal Attendance Report</div>
        <div style="font-size:13px;color:#475569">${escapeHtml(student.studentName)} (${escapeHtml(student.studentId)})${student.email ? ` · ${escapeHtml(student.email)}` : ''}</div>
      </div>
    </div>
    <div style="font-size:12px;color:#64748b;text-align:right">
      Generated ${escapeHtml(new Date().toLocaleString())}
    </div>
  </div>
  <div class="stats">
    <div class="card"><div class="lbl">Attendance Rate</div><div class="val">${stats.ratePct}%</div></div>
    <div class="card"><div class="lbl">Attended</div><div class="val">${stats.attended}</div></div>
    <div class="card"><div class="lbl">Excused</div><div class="val">${stats.excused}</div></div>
    <div class="card"><div class="lbl">Missed</div><div class="val">${stats.missed}</div></div>
  </div>
  <table>
    <thead>
      <tr><th>No.</th><th>Session</th><th>Class</th><th>Session Date</th><th>Check-in Time</th><th>Distance</th><th>Status</th></tr>
    </thead>
    <tbody>${rowsHtml || '<tr><td colspan="7" style="text-align:center">No sessions</td></tr>'}</tbody>
  </table>
  <script>window.onload = () => setTimeout(() => window.print(), 250);</script>
</body>
</html>`);
    win.document.close();
  };

  const handlePhotoUpload = async (dataUrl) => {
    await updateProfile({ photoUrl: dataUrl });
    toast.success(dataUrl ? 'Profile photo updated!' : 'Profile photo removed.');
  };

  const handlePhotoInputPick = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await processProfileImageFile(file);
      await handlePhotoUpload(dataUrl);
    } catch (err) {
      toast.error(err.message || 'Could not process image.');
    }
  };

  const handleSaveAccountSettings = async (e) => {
    e.preventDefault();
    const cleanEmail = emailInput.trim().toLowerCase();
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      toast.error('Please enter a valid Gmail address (e.g. yourname@gmail.com).');
      return;
    }
    if (!currentPassword.trim()) {
      toast.error('Please enter your current password to confirm changes.');
      return;
    }
    if (
      newPassword &&
      (newPassword.length < 8 ||
        newPassword.trim().toUpperCase() === String(student?.studentId || '').toUpperCase())
    ) {
      toast.error('New password must be at least 8 characters and different from your Student ID.');
      return;
    }

    setSavingProfile(true);
    try {
      await updateProfile({
        email: cleanEmail,
        currentPassword,
        ...(newPassword ? { newPassword } : {}),
      });
      setCurrentPassword('');
      setNewPassword('');
      toast.success('Account settings updated!');
    } catch (err) {
      toast.error(err.message || 'Could not update account settings.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSignOut = async () => {
    await logoutStudent();
    toast.success('Signed out');
    navigate('/student/login');
  };

  if (authLoading) {
    return (
      <div className="min-h-screen bg-gic-student-canvas flex items-center justify-center p-4">
        <div className="w-9 h-9 border-4 border-[#0d6efd] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!student) {
    return <Navigate to="/student/login" replace />;
  }

  const needsAccountSecuritySetup =
    !securityBannerDismissed && (!student.email || !student.hasCustomPassword);

  return (
    <div className="min-h-screen bg-gic-student-canvas py-6 px-4 sm:px-6">
      <div className="max-w-5xl mx-auto space-y-5 animate-fade-in-up">
        {/* Classmate Header Banner */}
        <div className="bg-gradient-to-br from-[#071d3d] via-[#0b3578] to-[#0a58ca] rounded-[28px] p-6 sm:p-7 text-white shadow-[0_24px_60px_-15px_rgba(30,58,138,0.25)] relative overflow-hidden">
          <div className="pointer-events-none absolute inset-0 bg-dot-grid opacity-35" />

          <div className="relative flex flex-col md:flex-row md:items-center justify-between gap-5">
            <div className="flex items-center gap-4">
              <Avatar
                src={student.photoUrl}
                name={student.studentName}
                seed={student.studentId}
                size="xl"
                toneClass="bg-[#0ca678]"
                editable
                onPhotoChange={handlePhotoUpload}
                uploadTitle="Upload or change your profile photo"
              />

              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 mb-1">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-white/15 border border-white/20 text-[11px] font-bold">
                    <img
                      src="/gic-logo.jpg"
                      alt="GICB"
                      className="w-4 h-4 rounded-full object-cover bg-white"
                    />
                    <span>GICB Classmate</span>
                  </span>
                  <span className="px-2.5 py-0.5 rounded-full bg-[#0ca678]/30 border border-emerald-300/40 font-mono text-xs font-extrabold text-emerald-100">
                    {student.studentId}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                      liveConnected
                        ? 'bg-emerald-400/20 border-emerald-300/40 text-emerald-100'
                        : 'bg-white/10 border-white/20 text-blue-100'
                    }`}
                    title={
                      liveConnected
                        ? 'Live push active — new sessions appear automatically'
                        : 'Connecting live stream…'
                    }
                  >
                    <Radio className="w-3 h-3" />
                    <span>{liveConnected ? 'Live Sync' : 'Standard'}</span>
                  </span>
                </div>

                <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight truncate">
                  {student.studentName}
                </h1>

                {student.email ? (
                  <p className="text-xs text-blue-100/90 mt-1 flex items-center gap-1.5">
                    <Mail className="w-3.5 h-3.5 text-sky-300" />
                    <span>{student.email}</span>
                    <button
                      type="button"
                      onClick={() => setActiveTab('profile')}
                      className="underline text-sky-200 hover:text-white ml-1 font-semibold"
                    >
                      Change
                    </button>
                  </p>
                ) : (
                  <button
                    type="button"
                    onClick={() => setActiveTab('profile')}
                    className="mt-1.5 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-400/20 border border-amber-300/40 text-amber-100 text-xs font-bold hover:bg-amber-400/30 transition"
                  >
                    <Mail className="w-3.5 h-3.5" />
                    <span>Add your Gmail address →</span>
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {canInstall && (
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await installApp();
                    if (ok) toast.success('GICB App installed!');
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500/25 hover:bg-emerald-500/40 border border-emerald-300/40 text-xs font-bold text-emerald-50 transition"
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  <span>Install App</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => loadSessions()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/12 hover:bg-white/20 border border-white/20 text-xs font-bold text-white transition"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Refresh</span>
              </button>
              <button
                type="button"
                onClick={handleSignOut}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-500/20 hover:bg-rose-500/35 border border-rose-300/30 text-xs font-bold text-rose-100 transition"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>

          {/* Navigation Tabs */}
          <div className="relative mt-6 pt-4 border-t border-white/15 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('sessions')}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-full text-xs font-bold transition ${
                activeTab === 'sessions'
                  ? 'bg-white text-blue-950 shadow-md'
                  : 'bg-white/10 text-blue-100 hover:bg-white/20'
              }`}
            >
              <ClipboardList className="w-3.5 h-3.5" />
              <span>Sessions &amp; My Attendance ({sessions.length})</span>
              {stats.openToSubmit > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-emerald-500 text-white text-[10px] font-extrabold">
                  {stats.openToSubmit} Open
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('profile')}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-full text-xs font-bold transition ${
                activeTab === 'profile'
                  ? 'bg-white text-blue-950 shadow-md'
                  : 'bg-white/10 text-blue-100 hover:bg-white/20'
              }`}
            >
              <SettingsIcon className="w-3.5 h-3.5" />
              <span>Account, Photo &amp; Gmail</span>
            </button>
          </div>
        </div>

        {/* First-Login Security Prompt */}
        {needsAccountSecuritySetup && activeTab !== 'profile' && (
          <div className="bg-amber-50/95 border border-amber-200 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-sm">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                <ShieldAlert className="w-5 h-5" />
              </div>
              <div>
                <p className="text-xs sm:text-sm font-extrabold text-amber-950">
                  Protect your GICB Classmate Account
                </p>
                <p className="text-xs text-amber-800 mt-0.5">
                  {!student.hasCustomPassword && !student.email
                    ? `Your password is still your Student ID (${student.studentId}) and no Gmail is linked yet.`
                    : !student.hasCustomPassword
                    ? `Your password is still your Student ID (${student.studentId}). Set a private password so classmates cannot log into your account.`
                    : 'Link your personal Gmail address so you can sign in with Gmail anytime.'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setActiveTab('profile')}
                className="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shadow-sm transition"
              >
                Secure Account →
              </button>
              <button
                type="button"
                onClick={() => setSecurityBannerDismissed(true)}
                className="p-1.5 rounded-lg text-amber-700 hover:bg-amber-100 transition"
                title="Dismiss"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Metrics Row */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white rounded-2xl border border-white p-4 shadow-sm">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Attendance Rate
            </p>
            <p className="text-2xl font-extrabold text-slate-900 mt-1 tabular-nums">
              {stats.ratePct}%
            </p>
            <div className="mt-2 h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#0ca678] to-[#0b63f6]"
                style={{ width: `${stats.ratePct}%` }}
              />
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-white p-4 shadow-sm">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Open to Submit
            </p>
            <p className="text-2xl font-extrabold text-[#0b63f6] mt-1 tabular-nums">
              {stats.openToSubmit}
            </p>
            <p className="text-xs text-slate-500 mt-1">Active right now</p>
          </div>

          <div className="bg-white rounded-2xl border border-white p-4 shadow-sm">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Attended
            </p>
            <p className="text-2xl font-extrabold text-[#14804a] mt-1 tabular-nums">
              {stats.attended}
            </p>
            <p className="text-xs text-slate-500 mt-1">
              {stats.late > 0 ? `${stats.late} late` : 'On time'}
              {stats.excused > 0 ? ` · ${stats.excused} excused` : ''}
            </p>
          </div>

          <div className="bg-white rounded-2xl border border-white p-4 shadow-sm">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Missed
            </p>
            <p className="text-2xl font-extrabold text-rose-600 mt-1 tabular-nums">
              {stats.missed}
            </p>
            <p className="text-xs text-slate-500 mt-1">
              {stats.pendingLeaves > 0
                ? `${stats.pendingLeaves} leave request pending`
                : 'Past unsubmitted'}
            </p>
          </div>
        </div>

        {activeTab === 'profile' ? (
          <div className="bg-white rounded-[28px] border border-white p-6 sm:p-8 shadow-sm max-w-2xl space-y-6">
            <div>
              <h2 className="text-lg font-extrabold text-slate-900">
                My Profile Photo, Gmail &amp; Password
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Update your classmate photo, link your personal Gmail address, and set a private password.
              </p>
            </div>

            {/* Profile Photo Box */}
            <div className="rounded-2xl border border-[#ccebd9] bg-[#eefaf3] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3.5">
                <Avatar
                  src={student.photoUrl}
                  name={student.studentName}
                  seed={student.studentId}
                  size="xl"
                  toneClass="bg-[#0ca678]"
                  editable
                  onPhotoChange={handlePhotoUpload}
                />
                <div>
                  <p className="text-sm font-extrabold text-slate-900">{student.studentName}</p>
                  <p className="text-xs font-mono font-bold text-[#14804a]">
                    ID {student.studentId}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Shown when you submit attendance and on the class roster.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <input
                  ref={photoFileRef}
                  type="file"
                  accept="image/*"
                  onChange={handlePhotoInputPick}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => photoFileRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0ca678] hover:bg-[#099268] text-white text-xs font-bold shadow-sm transition"
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>{student.photoUrl ? 'Change Photo' : 'Upload Photo'}</span>
                </button>
                {student.photoUrl && (
                  <button
                    type="button"
                    onClick={() => handlePhotoUpload('')}
                    className="p-2 rounded-xl border border-slate-200 bg-white text-slate-500 hover:text-rose-600 transition"
                    title="Remove photo"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            <form onSubmit={handleSaveAccountSettings} className="space-y-4">
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                  My Gmail Address
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                  <input
                    type="email"
                    value={emailInput}
                    onChange={(e) => setEmailInput(e.target.value)}
                    placeholder="yourname@gmail.com"
                    className="w-full pl-10 pr-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold text-slate-900 focus:border-blue-500 focus:ring-4 focus:ring-blue-500/10 outline-none"
                  />
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  Once saved, you can log in with either <strong>{student.studentId}</strong> or your Gmail address.
                </p>
              </div>

              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                  Current Password <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                  <input
                    type="password"
                    required
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder={
                      student.hasCustomPassword
                        ? 'Enter your current password'
                        : `Default: your Student ID (${student.studentId})`
                    }
                    className="w-full pl-10 pr-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold text-slate-900 focus:border-blue-500 focus:ring-4 focus:ring-blue-500/10 outline-none"
                  />
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  Required to protect your Gmail and password from unauthorized changes.
                </p>
              </div>

              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                  New Password (Recommended · 8+ characters, not your Student ID)
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                  <input
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="At least 8 characters (leave blank to keep current)"
                    className="w-full pl-10 pr-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold text-slate-900 focus:border-blue-500 focus:ring-4 focus:ring-blue-500/10 outline-none"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={savingProfile}
                className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-gradient-to-r from-[#0b63f6] via-[#2b5bf5] to-[#5b3df5] text-white text-sm font-bold shadow-md disabled:opacity-60 transition"
              >
                <Save className="w-4 h-4" />
                <span>{savingProfile ? 'Saving…' : 'Save Account Settings'}</span>
              </button>
            </form>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Open Sessions Ready to Submit */}
            {openSessions.length > 0 && (
              <div className="bg-white rounded-[28px] border border-blue-200/80 p-5 sm:p-6 shadow-sm space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-ping" />
                    <h2 className="text-base font-extrabold text-slate-900">
                      Open Attendance Sessions ({openSessions.length})
                    </h2>
                  </div>
                  <span className="text-xs font-medium text-slate-500">
                    Live push · One-tap check-in
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                  {openSessions.map((sess) => {
                    const att = sess.myAttendance;
                    const leave = sess.myLeaveRequest;
                    const isBusy = submittingSessionId === sess.id;
                    return (
                      <div
                        key={sess.id}
                        className={`rounded-2xl border p-4 flex flex-col justify-between gap-4 transition ${
                          att
                            ? 'border-[#ccebd9] bg-[#eefaf3]'
                            : 'border-blue-200 bg-gradient-to-br from-[#eef5ff] to-white'
                        }`}
                      >
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-bold uppercase tracking-wider text-[#1d5bbf]">
                              {sess.className}
                            </span>
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-white border border-slate-200 text-[11px] font-semibold text-slate-700">
                              <Clock className="w-3 h-3 text-blue-600" />
                              {getSessionTimeHint(sess)}
                            </span>
                          </div>
                          <h3 className="text-base font-extrabold text-slate-900">
                            {sess.title}
                          </h3>
                          <p className="text-xs text-slate-500">
                            Closes {formatDateTime(sess.closesAt)}
                          </p>
                          {sess.requiresLocation && (
                            <p className="inline-flex items-center gap-1 text-xs font-semibold text-[#1d5bbf]">
                              <MapPin className="w-3.5 h-3.5" />
                              Classroom GPS within {sess.radiusMeters} m
                            </p>
                          )}
                        </div>

                        {att ? (
                          <div className="flex items-center justify-between pt-2 border-t border-[#ccebd9]/80 text-xs">
                            <span className="inline-flex items-center gap-1.5 font-extrabold text-[#14804a]">
                              <Check className="w-4 h-4 stroke-[2.5]" />
                              {att.statusType === 'late'
                                ? 'Submitted (Late)'
                                : att.statusType === 'excused'
                                ? 'Excused'
                                : 'Attendance Submitted'}
                            </span>
                            <span className="text-slate-500 tabular-nums">
                              {formatDateTime(att.submittedAt)}
                            </span>
                          </div>
                        ) : (
                          <div className="space-y-2">
                            <button
                              type="button"
                              disabled={Boolean(submittingSessionId)}
                              onClick={() => handleQuickSubmit(sess)}
                              className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-[#0b63f6] via-[#2b5bf5] to-[#5b3df5] hover:from-[#0956d9] hover:to-[#4c2fe0] disabled:opacity-60 text-white text-xs sm:text-sm font-bold shadow-md flex items-center justify-center gap-2 transition"
                            >
                              <Send className="w-4 h-4" />
                              <span>
                                {isBusy
                                  ? submittingStage
                                  : sess.requiresLocation
                                  ? 'Verify GPS & Submit Attendance'
                                  : 'Submit My Attendance'}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openLeaveModal(sess)}
                              className="w-full py-2 px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 text-xs font-bold flex items-center justify-center gap-1.5 transition"
                            >
                              <FileText className="w-3.5 h-3.5 text-blue-600" />
                              <span>
                                {leave?.status === 'pending'
                                  ? 'Leave Request Pending (Edit)'
                                  : 'Absent / Sick? Request Excuse'}
                              </span>
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* My Attendance History by Sessions */}
            <div className="bg-white rounded-[28px] border border-white shadow-sm overflow-hidden">
              <div className="p-5 sm:p-6 border-b border-slate-100 space-y-4">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-extrabold text-slate-900">
                      My Attendance by Sessions
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Filter by month or subject, request leave for missed classes, or export your report.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={filteredSessions.length === 0}
                      onClick={handleDownloadMyCSV}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-xs font-bold transition disabled:opacity-50"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download CSV</span>
                    </button>
                    <button
                      type="button"
                      disabled={filteredSessions.length === 0}
                      onClick={handlePrintMyReport}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition disabled:opacity-50"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>Print / PDF</span>
                    </button>
                  </div>
                </div>

                {/* Filters Row: Status Pills + Month + Class + Search */}
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div className="inline-flex flex-wrap rounded-xl bg-slate-100 p-1 gap-1">
                    {[
                      { key: 'all', label: `All (${sessions.length})` },
                      { key: 'submitted', label: `Submitted (${stats.attended})` },
                      { key: 'open', label: `Open Now (${openSessions.length})` },
                      { key: 'missed', label: `Not Checked In (${stats.missed})` },
                      ...(sessions.some((s) => s.myLeaveRequest)
                        ? [{ key: 'leave', label: 'Leave Requests' }]
                        : []),
                    ].map((tab) => (
                      <button
                        key={tab.key}
                        type="button"
                        onClick={() => setHistoryFilter(tab.key)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${
                          historyFilter === tab.key
                            ? 'bg-white text-slate-900 shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {monthOptions.length > 0 && (
                      <select
                        value={monthFilter}
                        onChange={(e) => setMonthFilter(e.target.value)}
                        className="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700 focus:border-blue-500 outline-none"
                      >
                        <option value="all">All Months</option>
                        {monthOptions.map((m) => (
                          <option key={m} value={m}>
                            {formatMonthLabel(m)}
                          </option>
                        ))}
                      </select>
                    )}

                    {classOptions.length > 1 && (
                      <select
                        value={classFilter}
                        onChange={(e) => setClassFilter(e.target.value)}
                        className="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700 focus:border-blue-500 outline-none"
                      >
                        <option value="all">All Subjects</option>
                        {classOptions.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    )}

                    <div className="relative w-full sm:w-56">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3.5 top-2.5" />
                      <input
                        type="text"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Search session or class…"
                        className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 text-xs focus:border-blue-500 outline-none"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {loading ? (
                <div className="p-12 flex justify-center">
                  <div className="w-8 h-8 border-4 border-[#0d6efd] border-t-transparent rounded-full animate-spin" />
                </div>
              ) : filteredSessions.length === 0 ? (
                <div className="p-12 text-center text-sm text-slate-500">
                  {sessions.length === 0
                    ? 'No attendance sessions have been created by your Admin yet.'
                    : 'No sessions match your current filter.'}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-xs font-bold text-slate-600">
                        <th className="py-3.5 px-4 w-12">No.</th>
                        <th className="py-3.5 px-4">Session</th>
                        <th className="py-3.5 px-4">Class</th>
                        <th className="py-3.5 px-4">Session Date</th>
                        <th className="py-3.5 px-4">Check-in Time</th>
                        <th className="py-3.5 px-4 text-right">Distance (m)</th>
                        <th className="py-3.5 px-4">Status &amp; Excuse</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredSessions.map((sess, idx) => {
                        const att = sess.myAttendance;
                        const leave = sess.myLeaveRequest;
                        const computed = getSessionComputedStatus(sess);
                        const isBusy = submittingSessionId === sess.id;

                        return (
                          <tr key={sess.id} className="hover:bg-blue-50/35 transition">
                            <td className="py-3 px-4 text-xs text-slate-400 font-semibold tabular-nums">
                              {idx + 1}
                            </td>
                            <td className="py-3 px-4">
                              <p className="font-bold text-slate-900">{sess.title}</p>
                              {leave && (
                                <p className="text-[11px] text-slate-500 mt-0.5">
                                  Leave ({leave.reasonType}): {leave.reasonText}
                                  {leave.reviewerNote ? ` · Admin: "${leave.reviewerNote}"` : ''}
                                </p>
                              )}
                            </td>
                            <td className="py-3 px-4 text-xs text-slate-600">{sess.className}</td>
                            <td className="py-3 px-4 text-xs text-slate-500 tabular-nums whitespace-nowrap">
                              {formatDateTime(sess.opensAt)}
                            </td>
                            <td className="py-3 px-4 text-xs text-slate-600 tabular-nums whitespace-nowrap">
                              {att?.submittedAt ? formatCheckInTimestamp(att.submittedAt) : '—'}
                            </td>
                            <td className="py-3 px-4 text-xs text-slate-700 tabular-nums text-right">
                              {att && !att.manual && Number.isFinite(att.distanceMeters)
                                ? Math.round(att.distanceMeters)
                                : ''}
                            </td>
                            <td className="py-3 px-4 whitespace-nowrap">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {att ? (
                                  att.statusType === 'excused' ? (
                                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-sky-50 text-sky-700 border border-sky-200">
                                      <FileCheck2 className="w-3 h-3" />
                                      Excused
                                    </span>
                                  ) : att.statusType === 'late' ? (
                                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-50 text-amber-700 border border-amber-200">
                                      Late
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-[#eefaf3] text-[#14804a] border border-[#ccebd9]">
                                      <CheckCircle2 className="w-3 h-3" />
                                      {att.manual ? 'Present (manual)' : 'Present'}
                                    </span>
                                  )
                                ) : computed === 'open' ? (
                                  <button
                                    type="button"
                                    disabled={Boolean(submittingSessionId)}
                                    onClick={() => handleQuickSubmit(sess)}
                                    className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[#0b63f6] hover:bg-blue-700 text-white text-xs font-bold shadow-sm transition disabled:opacity-50"
                                  >
                                    <Send className="w-3 h-3" />
                                    <span>{isBusy ? 'Submitting…' : 'Submit Now'}</span>
                                  </button>
                                ) : computed === 'scheduled' ? (
                                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                                    Upcoming
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-600">
                                    Not checked in
                                  </span>
                                )}

                                {/* Leave Request Badge or Action Button */}
                                {!att && (
                                  <>
                                    {leave?.status === 'pending' ? (
                                      <button
                                        type="button"
                                        onClick={() => openLeaveModal(sess)}
                                        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-violet-50 text-violet-700 border border-violet-200 hover:bg-violet-100 transition"
                                        title="Click to edit your pending leave request"
                                      >
                                        <Clock className="w-3 h-3" />
                                        Leave Pending
                                      </button>
                                    ) : leave?.status === 'rejected' ? (
                                      <button
                                        type="button"
                                        onClick={() => openLeaveModal(sess)}
                                        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 transition"
                                        title={leave.reviewerNote || 'Declined — click to resubmit'}
                                      >
                                        Declined · Resubmit
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => openLeaveModal(sess)}
                                        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-white hover:bg-slate-50 text-slate-600 border border-slate-200 transition"
                                      >
                                        <FileText className="w-3 h-3 text-blue-600" />
                                        Request Excuse
                                      </button>
                                    )}
                                  </>
                                )}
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
        )}
      </div>

      {/* Leave / Excuse Request Modal */}
      {leaveModalSession && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-100 space-y-4 animate-fade-in-up">
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="text-[11px] font-bold uppercase tracking-wider text-blue-600">
                  Leave / Permission Request
                </span>
                <h3 className="text-lg font-extrabold text-slate-900 mt-0.5">
                  {leaveModalSession.title}
                </h3>
                <p className="text-xs text-slate-500">
                  {leaveModalSession.className} · {formatDateTime(leaveModalSession.opensAt)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLeaveModalSession(null)}
                className="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitLeaveRequest} className="space-y-4">
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                  Reason Category
                </label>
                <select
                  value={leaveReasonType}
                  onChange={(e) => setLeaveReasonType(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-semibold text-slate-900 focus:border-blue-500 outline-none"
                >
                  {LEAVE_REASONS.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                  Explanation for Admin *
                </label>
                <textarea
                  rows={3}
                  required
                  maxLength={500}
                  value={leaveReasonText}
                  onChange={(e) => setLeaveReasonText(e.target.value)}
                  placeholder="Example: High fever / hospital visit, attached medical note…"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:border-blue-500 outline-none resize-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                  Supporting Photo / Medical Note (Optional)
                </label>
                <input
                  ref={leaveFileRef}
                  type="file"
                  accept="image/*"
                  onChange={handleLeaveAttachmentPick}
                  className="hidden"
                />
                {leaveAttachmentUrl ? (
                  <div className="flex items-center justify-between gap-3 p-2.5 rounded-xl border border-emerald-200 bg-emerald-50/60">
                    <div className="flex items-center gap-2.5">
                      <img
                        src={leaveAttachmentUrl}
                        alt="Attachment"
                        className="w-11 h-11 rounded-lg object-cover border border-emerald-200"
                      />
                      <span className="text-xs font-bold text-emerald-800">
                        Photo attached
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setLeaveAttachmentUrl('')}
                      className="text-xs font-bold text-rose-600 hover:underline"
                    >
                      Remove
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => leaveFileRef.current?.click()}
                    className="w-full py-2.5 px-3.5 rounded-xl border border-dashed border-slate-300 hover:border-blue-400 bg-slate-50/70 text-xs font-bold text-slate-600 flex items-center justify-center gap-2 transition"
                  >
                    <ImagePlus className="w-4 h-4 text-blue-600" />
                    <span>Attach Doctor Note or Supporting Image</span>
                  </button>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setLeaveModalSession(null)}
                  className="px-4 py-2.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-50 transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingLeave}
                  className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#0b63f6] to-[#5b3df5] text-white text-xs font-bold shadow-md disabled:opacity-60 transition"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{submittingLeave ? 'Sending…' : 'Submit Leave Request'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default StudentDashboard;
