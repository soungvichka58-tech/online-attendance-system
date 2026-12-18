import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowUpDown,
  AlertTriangle,
  CalendarRange,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileSpreadsheet,
  List,
  Pencil,
  Plus,
  Search,
  Table2,
  X,
} from 'lucide-react';
import {
  fetchAllAttendance,
  fetchSessions,
  fetchStudentList,
  fetchStudentLists,
  manualCheckInStudent,
  markAllSessionStudentsPresent,
  removeStudentAttendance,
  renameSession,
  saveSession,
} from '../../api/attendflow';
import { useAuth } from '../../context/AuthContext';
import {
  formatCheckInTimestamp,
  formatShortMonthDay,
  getMonthBounds,
  getWeekBounds,
  isWithinBounds,
  shiftDays,
  toMonthInputString,
} from '../../utils/dateUtils';
import {
  buildPeriodAttendanceMatrix,
  exportAttendanceToCSV,
  exportAttendanceToExcel,
  exportPeriodAttendanceToCSV,
  exportPeriodAttendanceToExcel,
} from '../../utils/exportExcel';
import { normalizeStudentId, sortAttendanceRecords } from '../../utils/roster';
import { emptyLocationSettings } from '../../utils/sessionRestrictions';
import { DEFAULT_CLASS_STUDENTS } from '../../data/defaultClassRoster';
import Avatar from '../../components/Avatar';
import toast from 'react-hot-toast';

const AttendanceRecords = () => {
  const { user } = useAuth();
  const [records, setRecords] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [lists, setLists] = useState([]);
  const [selectedListId, setSelectedListId] = useState('');
  const [rosterStudents, setRosterStudents] = useState(DEFAULT_CLASS_STUDENTS);
  const [loading, setLoading] = useState(true);

  // View & Period controls
  const [viewTab, setViewTab] = useState('grid'); // 'grid' | 'list'
  const [periodMode, setPeriodMode] = useState('week'); // 'week' | 'month' | 'all'
  const [weekCursor, setWeekCursor] = useState(() => new Date());
  const [monthValue, setMonthValue] = useState(() => toMonthInputString(new Date()));

  // Filters & sorting
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSession, setSelectedSession] = useState('all');
  const [sortBy, setSortBy] = useState('name');
  const [onlyAtRisk, setOnlyAtRisk] = useState(false);

  // Interactive cell / header busy states
  const [busyCell, setBusyCell] = useState('');
  const [busySessionCol, setBusySessionCol] = useState('');
  const [addingSession, setAddingSession] = useState(false);
  const [editingColId, setEditingColId] = useState(null);
  const [editingColTitle, setEditingColTitle] = useState('');

  useEffect(() => {
    const loadData = async () => {
      if (!user) return;
      setLoading(true);
      try {
        const [attList, sessList, savedLists] = await Promise.all([
          fetchAllAttendance(),
          fetchSessions(),
          fetchStudentLists().catch(() => []),
        ]);
        setRecords(attList);
        setSessions(sessList);
        setLists(savedLists);
        if (savedLists.length > 0) {
          setSelectedListId(savedLists[0].id);
        }
      } catch (err) {
        console.error(err);
        toast.error('Failed to load attendance records.');
      } finally {
        setLoading(false);
      }
    };

    loadData();
  }, [user]);

  useEffect(() => {
    let cancelled = false;
    if (!selectedListId) {
      setRosterStudents(DEFAULT_CLASS_STUDENTS);
      return undefined;
    }
    fetchStudentList(selectedListId)
      .then((full) => {
        if (!cancelled && full?.students?.length) {
          setRosterStudents(full.students);
        }
      })
      .catch(() => {
        if (!cancelled) setRosterStudents(DEFAULT_CLASS_STUDENTS);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedListId]);

  const activeBounds = useMemo(() => {
    if (periodMode === 'week') return getWeekBounds(weekCursor);
    if (periodMode === 'month') return getMonthBounds(monthValue);
    return null;
  }, [periodMode, weekCursor, monthValue]);

  const periodLabel = useMemo(() => {
    if (periodMode === 'week') return `Week_${activeBounds.label}`;
    if (periodMode === 'month') return `Month_${activeBounds.label}`;
    return 'All_Sessions';
  }, [periodMode, activeBounds]);

  const periodSessions = useMemo(
    () =>
      sessions.filter((s) =>
        activeBounds ? isWithinBounds(s.opensAt || s.createdAt, activeBounds) : true
      ),
    [sessions, activeBounds]
  );

  const baseMatrix = useMemo(
    () => buildPeriodAttendanceMatrix(rosterStudents, periodSessions, records),
    [rosterStudents, periodSessions, records]
  );

  const atRiskCount = useMemo(
    () =>
      baseMatrix.sessions.length > 0
        ? baseMatrix.rows.filter((r) => r.ratePct < 80).length
        : 0,
    [baseMatrix]
  );

  const matrix = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q && !onlyAtRisk) return baseMatrix;
    return {
      sessions: baseMatrix.sessions,
      rows: baseMatrix.rows
        .filter((r) => {
          if (onlyAtRisk && r.ratePct >= 80) return false;
          if (!q) return true;
          return (
            r.studentId.toLowerCase().includes(q) ||
            r.studentName.toLowerCase().includes(q)
          );
        })
        .map((r, i) => ({ ...r, no: i + 1 })),
    };
  }, [baseMatrix, searchQuery, onlyAtRisk]);

  const filteredListRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const periodSessionIds = new Set(periodSessions.map((s) => s.id));
    const filtered = records.filter((rec) => {
      if (activeBounds && !periodSessionIds.has(rec.sessionId) && !isWithinBounds(rec.submittedAt, activeBounds)) {
        return false;
      }
      if (selectedSession !== 'all' && rec.sessionId !== selectedSession) return false;
      if (!q) return true;
      return (
        rec.studentId?.toLowerCase().includes(q) ||
        rec.studentName?.toLowerCase().includes(q)
      );
    });
    return sortAttendanceRecords(filtered, sortBy);
  }, [records, periodSessions, activeBounds, selectedSession, searchQuery, sortBy]);

  const handleToggleCell = async (student, cell) => {
    const key = `${cell.sessionId}::${student.studentId}`;
    if (busyCell) return;
    setBusyCell(key);
    try {
      // Cycle: absent -> present -> late -> excused -> absent
      const current = cell.checkedIn ? cell.statusType || 'present' : 'absent';
      const nextStatus =
        current === 'absent'
          ? 'present'
          : current === 'present'
          ? 'late'
          : current === 'late'
          ? 'excused'
          : 'absent';

      if (nextStatus === 'absent') {
        const norm = normalizeStudentId(student.studentId);
        await removeStudentAttendance(cell.sessionId, norm);
        setRecords((prev) =>
          prev.filter(
            (r) => !(r.sessionId === cell.sessionId && normalizeStudentId(r.studentId) === norm)
          )
        );
      } else {
        const saved = await manualCheckInStudent(cell.sessionId, {
          studentId: student.studentId,
          studentName: student.studentName,
          statusType: nextStatus,
        });
        setRecords((prev) => {
          const exists = prev.some((r) => r.id === saved.id);
          return exists ? prev.map((r) => (r.id === saved.id ? saved : r)) : [saved, ...prev];
        });
      }
    } catch (err) {
      toast.error(err.message || 'Could not update attendance.');
    } finally {
      setBusyCell('');
    }
  };

  const handleMarkSessionColumnAllPresent = async (sess) => {
    if (busySessionCol) return;
    setBusySessionCol(sess.id);
    try {
      const updatedSessionRecords = await markAllSessionStudentsPresent(sess.id, rosterStudents);
      setRecords((prev) => {
        const otherSessions = prev.filter((r) => r.sessionId !== sess.id);
        return [...updatedSessionRecords, ...otherSessions];
      });
      toast.success(`Marked all present for "${sess.title}"!`);
    } catch (err) {
      toast.error(err.message || 'Could not mark all present.');
    } finally {
      setBusySessionCol('');
    }
  };

  const handleQuickAddSessionInPeriod = async () => {
    if (addingSession) return;
    setAddingSession(true);
    try {
      const chosenList = lists.find((l) => l.id === selectedListId) || lists[0] || null;
      let start = new Date();
      if (activeBounds && !isWithinBounds(start, activeBounds)) {
        start = new Date(activeBounds.start);
        start.setHours(8, 0, 0, 0);
      }
      const end = new Date(start.getTime() + 60 * 60 * 1000);
      const created = await saveSession({
        rosterList: chosenList,
        locationSettings: emptyLocationSettings(),
        sessionData: {
          title: '', // Auto-named Session N — rename inline anytime
          className: chosenList?.name || 'My Class',
          expectedStudents: chosenList?.studentCount || rosterStudents.length || 32,
          opensAt: start,
          closesAt: end,
        },
      });
      setSessions((prev) => [created, ...prev]);
      toast.success(`Added "${created.title}" — click cells to record or ✏️ to rename!`);
    } catch (err) {
      toast.error(err.message || 'Could not add session.');
    } finally {
      setAddingSession(false);
    }
  };

  const handleCommitColumnRename = async (sessionId) => {
    const clean = editingColTitle.trim();
    if (!clean) {
      setEditingColId(null);
      return;
    }
    try {
      const updated = await renameSession(sessionId, { title: clean });
      setSessions((prev) => prev.map((s) => (s.id === sessionId ? { ...s, ...updated } : s)));
      setRecords((prev) =>
        prev.map((r) => (r.sessionId === sessionId ? { ...r, sessionTitle: updated.title } : r))
      );
      setEditingColId(null);
      toast.success('Session renamed!');
    } catch (err) {
      toast.error(err.message || 'Could not rename session.');
    }
  };

  const handleExport = (format) => {
    try {
      if (viewTab === 'grid') {
        if (format === 'csv') {
          exportPeriodAttendanceToCSV(periodLabel, rosterStudents, matrix.sessions, records);
          toast.success('Weekly/Monthly CSV sheet downloaded!');
        } else {
          exportPeriodAttendanceToExcel(periodLabel, rosterStudents, matrix.sessions, records);
          toast.success('Weekly/Monthly Excel sheet downloaded!');
        }
      } else {
        const activeSessionObj =
          selectedSession !== 'all' ? sessions.find((s) => s.id === selectedSession) : null;
        const meta = {
          title: activeSessionObj?.title || periodLabel,
          className: activeSessionObj?.className || 'Class',
        };
        if (format === 'csv') {
          exportAttendanceToCSV(meta, filteredListRecords, { sortBy });
          toast.success('Ordered 6-column CSV exported!');
        } else {
          exportAttendanceToExcel(meta, filteredListRecords, { sortBy });
          toast.success('Ordered 6-column Excel exported!');
        }
      }
    } catch (err) {
      toast.error(err.message || 'Export failed.');
    }
  };

  const canExport =
    viewTab === 'grid'
      ? matrix.rows.length > 0 && matrix.sessions.length > 0
      : filteredListRecords.length > 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Weekly &amp; Monthly Attendance</h1>
          <p className="text-sm text-slate-500 mt-1">
            Click any cell to record attendance in one tap, add sessions anytime, and rename session titles whenever you want.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={addingSession}
            onClick={handleQuickAddSessionInPeriod}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-sm font-semibold shadow-sm transition"
          >
            <Plus className="w-4 h-4" />
            <span>{addingSession ? 'Adding…' : 'Quick Add Session'}</span>
          </button>

          <button
            type="button"
            onClick={() => handleExport('csv')}
            disabled={!canExport}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white text-sm font-semibold shadow-sm transition"
          >
            <Download className="w-4 h-4" />
            <span>Export CSV</span>
          </button>

          <button
            type="button"
            onClick={() => handleExport('xlsx')}
            disabled={!canExport}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-45 text-slate-700 text-sm font-semibold shadow-sm transition"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>Excel</span>
          </button>
        </div>
      </div>

      {/* Period & View Toolbar */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-4 sm:p-5 space-y-4">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex rounded-xl bg-slate-100 p-1">
              {[
                { key: 'week', label: 'By Week' },
                { key: 'month', label: 'By Month' },
                { key: 'all', label: 'All Time' },
              ].map((p) => (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => setPeriodMode(p.key)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                    periodMode === p.key
                      ? 'bg-white text-indigo-700 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {periodMode === 'week' && (
              <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2 py-1">
                <button
                  type="button"
                  onClick={() => setWeekCursor((d) => shiftDays(d, -7))}
                  className="p-1 rounded-lg hover:bg-white text-slate-600"
                  title="Previous week"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="px-2 text-xs font-semibold text-slate-800 tabular-nums">
                  {activeBounds?.label}
                </span>
                <button
                  type="button"
                  onClick={() => setWeekCursor((d) => shiftDays(d, 7))}
                  className="p-1 rounded-lg hover:bg-white text-slate-600"
                  title="Next week"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setWeekCursor(new Date())}
                  className="ml-1 px-2 py-0.5 rounded-md bg-indigo-100 text-indigo-700 text-[11px] font-semibold hover:bg-indigo-200"
                >
                  This Week
                </button>
              </div>
            )}

            {periodMode === 'month' && (
              <div className="inline-flex items-center gap-2">
                <CalendarRange className="w-4 h-4 text-indigo-600" />
                <input
                  type="month"
                  value={monthValue}
                  onChange={(e) => setMonthValue(e.target.value)}
                  className="rounded-xl border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 focus:ring-2 focus:ring-indigo-600 outline-none"
                />
              </div>
            )}
          </div>

          <div className="inline-flex rounded-xl bg-slate-100 p-1 w-fit">
            <button
              type="button"
              onClick={() => setViewTab('grid')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                viewTab === 'grid'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Table2 className="w-3.5 h-3.5" />
              <span>Easy Record Grid ({periodSessions.length} sessions)</span>
            </button>
            <button
              type="button"
              onClick={() => setViewTab('list')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                viewTab === 'list'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <List className="w-3.5 h-3.5" />
              <span>6-Column Log ({filteredListRecords.length})</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-1">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-2.5" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Student ID or Name…"
              className="w-full pl-10 pr-8 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm focus:ring-2 focus:ring-indigo-600 outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {viewTab === 'grid' ? (
            <select
              value={selectedListId}
              onChange={(e) => setSelectedListId(e.target.value)}
              className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm bg-white focus:ring-2 focus:ring-indigo-600 outline-none"
            >
              {lists.length === 0 ? (
                <option value="">My Class List (32 Students)</option>
              ) : (
                lists.map((l) => (
                  <option key={l.id} value={l.id}>
                    Class List: {l.name} ({l.studentCount} students)
                  </option>
                ))
              )}
            </select>
          ) : (
            <select
              value={selectedSession}
              onChange={(e) => setSelectedSession(e.target.value)}
              className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm bg-white focus:ring-2 focus:ring-indigo-600 outline-none"
            >
              <option value="all">All Sessions in Period</option>
              {periodSessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title} ({formatShortMonthDay(s.opensAt || s.createdAt)})
                </option>
              ))}
            </select>
          )}

          {viewTab === 'grid' && baseMatrix.sessions.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <button
                type="button"
                onClick={() => setOnlyAtRisk((v) => !v)}
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl font-semibold border transition ${
                  onlyAtRisk
                    ? 'bg-rose-600 text-white border-rose-600 shadow-sm'
                    : atRiskCount > 0
                    ? 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
                    : 'bg-slate-50 text-slate-600 border-slate-200'
                }`}
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>
                  {onlyAtRisk
                    ? `Showing At-Risk <80% (${atRiskCount})`
                    : `At-Risk <80%: ${atRiskCount}`}
                </span>
              </button>
              <span className="text-slate-500">
                Tap cell: <strong>—</strong> → <strong className="text-emerald-700">Present</strong> →{' '}
                <strong className="text-amber-700">Late</strong> →{' '}
                <strong className="text-sky-700">Excused</strong>
              </span>
            </div>
          )}

          {viewTab === 'list' && (
            <div className="relative">
              <ArrowUpDown className="w-4 h-4 text-slate-400 absolute left-3.5 top-2.5 pointer-events-none" />
              <select
                aria-label="Sort records"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
                className="w-full pl-10 pr-3.5 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm font-medium bg-slate-50 focus:ring-2 focus:ring-indigo-600 outline-none"
              >
                <option value="name">Sort: Student Name (A → Z)</option>
                <option value="id">Sort: Student ID (A → Z)</option>
                <option value="time-desc">Sort: Newest First</option>
                <option value="time-asc">Sort: Oldest First</option>
              </select>
            </div>
          )}
        </div>
      </div>

      {/* Main Content */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
        {loading ? (
          <div className="p-12 flex justify-center">
            <div className="w-8 h-8 border-4 border-indigo-600 border-t-transparent rounded-full animate-spin" />
          </div>
        ) : viewTab === 'grid' ? (
          matrix.sessions.length === 0 ? (
            <div className="p-12 text-center space-y-4">
              <p className="text-sm text-slate-600">
                No sessions scheduled in{' '}
                <strong>{activeBounds ? activeBounds.label : 'this period'}</strong> yet.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  disabled={addingSession}
                  onClick={handleQuickAddSessionInPeriod}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold shadow-sm transition"
                >
                  <Plus className="w-4 h-4" />
                  <span>Quick Add Session Now (Name Later)</span>
                </button>
                <Link
                  to="/sessions/new"
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 text-sm font-semibold transition"
                >
                  <span>Create Multiple Weekly / Monthly Sessions</span>
                </Link>
              </div>
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[38rem]">
              <table className="w-full text-left text-sm border-collapse">
                <thead className="bg-slate-50 text-xs font-semibold text-slate-600 sticky top-0 z-10 border-b border-slate-200">
                  <tr>
                    <th className="py-3 px-3 w-11 bg-slate-50">No.</th>
                    <th className="py-3 px-3 bg-slate-50">Student ID</th>
                    <th className="py-3 px-3 min-w-[180px] bg-slate-50">Student Name</th>
                    {matrix.sessions.map((sess) => {
                      const isRenaming = editingColId === sess.id;
                      const isColBusy = busySessionCol === sess.id;
                      return (
                        <th
                          key={sess.id}
                          className="py-2.5 px-3 min-w-[155px] text-center border-l border-slate-200/80 bg-slate-50 align-top"
                        >
                          {isRenaming ? (
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                autoFocus
                                value={editingColTitle}
                                onChange={(e) => setEditingColTitle(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') handleCommitColumnRename(sess.id);
                                  if (e.key === 'Escape') setEditingColId(null);
                                }}
                                className="w-28 px-2 py-1 rounded border border-indigo-400 text-xs font-semibold text-slate-900 outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => handleCommitColumnRename(sess.id)}
                                className="p-1 rounded bg-emerald-600 text-white"
                              >
                                <Check className="w-3 h-3" />
                              </button>
                            </div>
                          ) : (
                            <div className="space-y-1">
                              <div className="flex items-center justify-center gap-1">
                                <Link
                                  to={`/sessions/${sess.id}`}
                                  className="font-bold text-slate-900 hover:text-indigo-600 truncate max-w-[115px]"
                                  title={sess.title}
                                >
                                  {sess.title}
                                </Link>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingColId(sess.id);
                                    setEditingColTitle(sess.title || '');
                                  }}
                                  title="Rename session"
                                  className="p-0.5 text-slate-400 hover:text-indigo-600"
                                >
                                  <Pencil className="w-3 h-3" />
                                </button>
                                <Link
                                  to={`/sessions/${sess.id}`}
                                  title="Open session"
                                  className="p-0.5 text-slate-400 hover:text-indigo-600"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                </Link>
                              </div>
                              <div className="text-[11px] font-normal text-slate-500">
                                {formatShortMonthDay(sess.opensAt || sess.createdAt)}
                              </div>
                              <button
                                type="button"
                                disabled={isColBusy}
                                onClick={() => handleMarkSessionColumnAllPresent(sess)}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[10px] font-semibold transition disabled:opacity-50"
                              >
                                <CheckCheck className="w-3 h-3" />
                                <span>{isColBusy ? 'Saving…' : 'All Present'}</span>
                              </button>
                            </div>
                          )}
                        </th>
                      );
                    })}
                    <th className="py-3 px-3 text-center border-l border-slate-200 bg-slate-50">
                      Present
                    </th>
                    <th className="py-3 px-3 text-center bg-slate-50">Rate</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {matrix.rows.map((row) => (
                    <tr key={row.studentId} className="hover:bg-slate-50/70 transition">
                      <td className="py-2.5 px-3 text-xs text-slate-500 tabular-nums">{row.no}</td>
                      <td className="py-2.5 px-3 font-mono text-xs sm:text-sm font-semibold text-slate-900">
                        {row.studentId}
                      </td>
                      <td className="py-2.5 px-3 font-medium text-slate-900">
                        <div className="flex items-center gap-2">
                          <Avatar
                            src={row.photoUrl}
                            name={row.studentName}
                            seed={row.studentId}
                            size="xs"
                          />
                          <span>{row.studentName}</span>
                        </div>
                      </td>
                      {row.cells.map((cell) => {
                        const cellKey = `${cell.sessionId}::${row.studentId}`;
                        const isCellBusy = busyCell === cellKey;
                        return (
                          <td
                            key={cell.sessionId}
                            className="py-2 px-2 text-center border-l border-slate-100"
                          >
                            <button
                              type="button"
                              disabled={Boolean(busyCell)}
                              onClick={() => handleToggleCell(row, cell)}
                              title="Click to cycle: Present → Late → Excused → Not checked in"
                              className={`w-full py-1.5 px-2 rounded-lg text-xs font-semibold transition ${
                                isCellBusy
                                  ? 'bg-slate-100 text-slate-400'
                                  : cell.statusType === 'late'
                                  ? 'bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200'
                                  : cell.statusType === 'excused'
                                  ? 'bg-sky-50 hover:bg-sky-100 text-sky-700 border border-sky-200'
                                  : cell.checkedIn
                                  ? 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200'
                                  : 'bg-slate-50 hover:bg-indigo-50 text-slate-400 hover:text-indigo-700 border border-transparent hover:border-indigo-200'
                              }`}
                            >
                              {isCellBusy
                                ? '…'
                                : cell.statusType === 'late'
                                ? 'Late'
                                : cell.statusType === 'excused'
                                ? 'Excused'
                                : cell.checkedIn
                                ? '✓ Present'
                                : '—'}
                            </button>
                          </td>
                        );
                      })}
                      <td className="py-2.5 px-3 text-center font-semibold text-slate-800 tabular-nums border-l border-slate-200/80">
                        {row.presentCount} / {matrix.sessions.length}
                      </td>
                      <td className="py-2.5 px-3 text-center tabular-nums">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-full text-xs font-semibold ${
                            row.ratePct >= 80
                              ? 'bg-emerald-50 text-emerald-700'
                              : row.ratePct >= 50
                              ? 'bg-amber-50 text-amber-700'
                              : 'bg-rose-50 text-rose-700'
                          }`}
                        >
                          {row.ratePct}%
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : filteredListRecords.length === 0 ? (
          <div className="p-12 text-center text-sm text-slate-500">
            No attendance check-ins recorded in this period yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="py-3.5 px-4 w-12">No.</th>
                  <th className="py-3.5 px-4">Student ID</th>
                  <th className="py-3.5 px-4">Student Name</th>
                  {selectedSession === 'all' && <th className="py-3.5 px-4">Session</th>}
                  <th className="py-3.5 px-4">Check-in Time</th>
                  <th className="py-3.5 px-4 text-right">Distance (m)</th>
                  <th className="py-3.5 px-4">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredListRecords.map((rec, idx) => (
                  <tr key={rec.id} className="hover:bg-slate-50/70 transition">
                    <td className="py-3 px-4 text-xs text-slate-500 tabular-nums">{idx + 1}</td>
                    <td className="py-3 px-4 font-mono font-semibold text-slate-900">
                      {rec.studentId}
                    </td>
                    <td className="py-3 px-4 font-medium text-slate-900">
                      <div className="flex items-center gap-2.5">
                        <Avatar
                          src={rec.photoUrl}
                          name={rec.studentName}
                          seed={rec.studentId}
                          size="xs"
                        />
                        <span>{rec.studentName}</span>
                      </div>
                    </td>
                    {selectedSession === 'all' && (
                      <td className="py-3 px-4 text-xs text-slate-600">{rec.sessionTitle}</td>
                    )}
                    <td className="py-3 px-4 text-xs text-slate-600 tabular-nums whitespace-nowrap">
                      {formatCheckInTimestamp(rec.submittedAt)}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-700 tabular-nums text-right">
                      {!rec.manual && Number.isFinite(rec.distanceMeters)
                        ? Math.round(rec.distanceMeters)
                        : ''}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      {rec.statusType === 'excused' ? (
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-sky-50 text-sky-700 border border-sky-200">
                          Excused
                        </span>
                      ) : rec.statusType === 'late' ? (
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                          Late
                        </span>
                      ) : rec.manual ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                          <CheckCircle2 className="w-3 h-3" />
                          Present (manual)
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                          <CheckCircle2 className="w-3 h-3" />
                          Present
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export default AttendanceRecords;
