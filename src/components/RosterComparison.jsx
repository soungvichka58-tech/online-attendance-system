import React, { useMemo, useState } from 'react';
import {
  ArrowUpDown,
  CheckCheck,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  RefreshCw,
  Search,
  UserPlus,
  Undo2,
  X,
} from 'lucide-react';
import {
  buildOrderedAttendanceRows,
  exportAttendanceToCSV,
  exportAttendanceToExcel,
} from '../utils/exportExcel';
import { cleanText, isValidStudentId, normalizeStudentId } from '../utils/roster';
import Avatar from './Avatar';
import toast from 'react-hot-toast';

const RosterComparison = ({
  students,
  records,
  session,
  expectedTotal,
  onRefresh,
  onManualCheckIn,
  onRemoveCheckIn,
  onMarkAllPresent,
  onUploadStudentPhoto,
}) => {
  const [filter, setFilter] = useState('all');
  const [sortBy, setSortBy] = useState('name');
  const [search, setSearch] = useState('');
  const [busyStudentId, setBusyStudentId] = useState('');
  const [markingAll, setMarkingAll] = useState(false);

  const [showManualForm, setShowManualForm] = useState(false);
  const [manualId, setManualId] = useState('');
  const [manualName, setManualName] = useState('');

  const hasRoster = Array.isArray(students) && students.length > 0;

  const allRows = useMemo(
    () =>
      buildOrderedAttendanceRows(session, records, {
        rosterStudents: hasRoster ? students : null,
        sortBy,
        includeAbsent: true,
      }),
    [session, records, hasRoster, students, sortBy]
  );

  const totalExpected = hasRoster
    ? students.length
    : Math.max(allRows.length, Number(expectedTotal || session?.expectedStudents) || 0);
  const presentCount = useMemo(
    () => allRows.filter((r) => r.checkedIn).length,
    [allRows]
  );
  const notCheckedInCount = hasRoster
    ? allRows.filter((r) => !r.checkedIn).length
    : Math.max(0, totalExpected - presentCount);
  const attendancePct =
    totalExpected > 0 ? Math.min(100, Math.round((presentCount / totalExpected) * 100)) : 0;

  const visibleRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    const filtered = allRows.filter((row) => {
      if (filter === 'present' && !row.checkedIn) return false;
      if (filter === 'absent' && row.checkedIn) return false;
      if (!query) return true;
      return `${row.studentId} ${row.studentName} ${row.status}`
        .toLowerCase()
        .includes(query);
    });
    return filtered.map((row, idx) => ({ ...row, displayNo: idx + 1 }));
  }, [allRows, filter, search]);

  const handleDownload = (format) => {
    try {
      const targetMeta = session || { title: 'Class Roster', className: 'Class' };
      const opts = {
        rosterStudents: hasRoster ? students : null,
        sortBy,
        includeAbsent: filter !== 'present',
      };
      if (format === 'csv') {
        exportAttendanceToCSV(targetMeta, records, opts);
        toast.success('CSV attendance table downloaded!');
      } else {
        exportAttendanceToExcel(targetMeta, records, opts);
        toast.success('Excel attendance table downloaded!');
      }
    } catch (err) {
      toast.error(err.message || 'Export failed.');
    }
  };

  const handleSetStatus = async (studentId, studentName, statusType) => {
    if (statusType === 'absent') {
      return handleUndo(studentId);
    }
    if (!onManualCheckIn) return;
    setBusyStudentId(studentId);
    try {
      await onManualCheckIn({ studentId, studentName, statusType });
    } finally {
      setBusyStudentId('');
    }
  };

  const handleUndo = async (studentId) => {
    if (!onRemoveCheckIn) return;
    setBusyStudentId(studentId);
    try {
      await onRemoveCheckIn(studentId);
    } finally {
      setBusyStudentId('');
    }
  };

  const handleManualFormSubmit = async (e) => {
    e.preventDefault();
    if (!onManualCheckIn) return;
    const sid = normalizeStudentId(manualId);
    const sname = cleanText(manualName);
    if (!isValidStudentId(sid)) {
      toast.error('Student ID must contain 2–30 letters, numbers, underscores, or hyphens.');
      return;
    }
    if (sname.length < 2) {
      toast.error('Enter the student name (at least 2 characters).');
      return;
    }
    setBusyStudentId(sid);
    try {
      await onManualCheckIn({ studentId: sid, studentName: sname });
      setManualId('');
      setManualName('');
      setShowManualForm(false);
    } finally {
      setBusyStudentId('');
    }
  };

  const handleMarkAll = async () => {
    if (!onMarkAllPresent || markingAll) return;
    setMarkingAll(true);
    try {
      await onMarkAllPresent();
    } finally {
      setMarkingAll(false);
    }
  };

  const canExport = allRows.length > 0;

  return (
    <section className="rounded-3xl border border-slate-200/90 bg-white shadow-sm overflow-hidden flex flex-col">
      <div className="p-5 border-b border-slate-100 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900">
              Attendance Sheet ({presentCount} / {totalExpected})
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Present: <span className="font-semibold text-emerald-700">{presentCount}</span> · Not checked in:{' '}
              <span className="font-semibold text-slate-700">{notCheckedInCount}</span> ·{' '}
              <span className="font-semibold text-indigo-600">{attendancePct}%</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onMarkAllPresent && hasRoster && notCheckedInCount > 0 && (
              <button
                type="button"
                disabled={markingAll}
                onClick={handleMarkAll}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold shadow-sm transition"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                <span>{markingAll ? 'Marking…' : 'Mark All Present'}</span>
              </button>
            )}
            {onManualCheckIn && (
              <button
                type="button"
                onClick={() => setShowManualForm((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-semibold transition"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>Manual Check-in</span>
              </button>
            )}
            <button
              type="button"
              disabled={!canExport}
              onClick={() => handleDownload('csv')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white text-xs font-semibold shadow-sm transition"
            >
              <Download className="w-3.5 h-3.5" />
              <span>CSV</span>
            </button>
            <button
              type="button"
              disabled={!canExport}
              onClick={() => handleDownload('xlsx')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-45 text-slate-700 text-xs font-semibold transition"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Excel</span>
            </button>
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                title="Refresh attendance"
                className="p-1.5 rounded-xl border border-slate-200 text-slate-500 hover:text-indigo-600 hover:bg-slate-50 transition"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="h-2.5 w-full rounded-full bg-slate-100 overflow-hidden">
          <div
            className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-blue-600 transition-all duration-300"
            style={{ width: `${attendancePct}%` }}
          />
        </div>

        {showManualForm && onManualCheckIn && (
          <form
            onSubmit={handleManualFormSubmit}
            className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
          >
            <input
              type="text"
              required
              value={manualId}
              onChange={(e) => setManualId(e.target.value)}
              placeholder="Student ID (e.g. E20240672)"
              className="sm:w-44 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono uppercase focus:ring-2 focus:ring-indigo-600 outline-none"
            />
            <input
              type="text"
              required
              value={manualName}
              onChange={(e) => setManualName(e.target.value)}
              placeholder="Student Name (e.g. SOUNG VICHKA)"
              className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs focus:ring-2 focus:ring-indigo-600 outline-none"
            />
            <div className="flex items-center gap-1.5">
              <button
                type="submit"
                disabled={Boolean(busyStudentId)}
                className="rounded-lg bg-indigo-600 hover:bg-indigo-700 px-3 py-1.5 text-xs font-semibold text-white transition disabled:opacity-50"
              >
                Mark Present (manual)
              </button>
              <button
                type="button"
                onClick={() => setShowManualForm(false)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          {hasRoster ? (
            <div className="inline-flex rounded-xl bg-slate-100 p-1 w-fit">
              {[
                { key: 'all', label: `All (${allRows.length})` },
                { key: 'present', label: `Present (${presentCount})` },
                { key: 'absent', label: `Not checked in (${allRows.length - presentCount})` },
              ].map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setFilter(tab.key)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition ${
                    filter === tab.key
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          ) : (
            <div className="text-xs text-slate-500">
              Ordered alphabetically by Student Name (A → Z)
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 sm:flex-initial sm:w-52">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
              <input
                aria-label="Search students"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search ID or Name…"
                className="w-full rounded-xl border border-slate-300 pl-8 pr-7 py-1.5 text-xs focus:ring-2 focus:ring-indigo-600 outline-none"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-600"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1">
              <ArrowUpDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <select
                aria-label="Sort attendance table"
                value={sortBy}
                onChange={(event) => setSortBy(event.target.value)}
                className="rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:ring-2 focus:ring-indigo-600 outline-none"
              >
                <option value="name">Name (A → Z)</option>
                <option value="id">Student ID (A → Z)</option>
                {hasRoster && <option value="list">List Order</option>}
                <option value="time-asc">Check-in Time (Earliest)</option>
                <option value="time-desc">Check-in Time (Latest)</option>
              </select>
            </div>
          </div>
        </div>
      </div>

      {allRows.length === 0 ? (
        <div className="p-12 text-center text-sm text-slate-500">
          No students have checked in yet. Select a class list on the left or share the check-in link with your class.
        </div>
      ) : visibleRows.length === 0 ? (
        <div className="p-10 text-center text-sm text-slate-500">
          No rows match your current filter.
        </div>
      ) : (
        <div className="overflow-x-auto max-h-[34rem]">
          <table className="w-full text-left text-sm border-collapse">
            <thead className="bg-slate-50 text-xs font-semibold text-slate-600 sticky top-0 border-b border-slate-200">
              <tr>
                <th className="py-3 px-3.5 w-12">No.</th>
                <th className="py-3 px-3.5">Student ID</th>
                <th className="py-3 px-3.5">Student Name</th>
                <th className="py-3 px-3.5">Check-in Time</th>
                <th className="py-3 px-3.5 text-right">Distance (m)</th>
                <th className="py-3 px-3.5">Status</th>
                {(onManualCheckIn || onRemoveCheckIn) && (
                  <th className="py-3 px-3.5 text-right">Action</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleRows.map((row) => {
                const isBusy = busyStudentId === row.studentId;
                return (
                  <tr key={row.studentId} className="hover:bg-blue-50/35 transition">
                    <td className="py-2.5 px-3.5 text-xs text-slate-400 font-semibold tabular-nums">
                      {row.displayNo}
                    </td>
                    <td className="py-2.5 px-3.5 font-mono text-xs sm:text-sm font-bold text-blue-700">
                      {row.studentId}
                    </td>
                    <td className="py-2.5 px-3.5 font-semibold text-slate-900">
                      <div className="flex items-center gap-2.5">
                        <Avatar
                          src={row.photoUrl}
                          name={row.studentName}
                          seed={row.studentId}
                          size="sm"
                          editable={Boolean(onUploadStudentPhoto)}
                          onPhotoChange={
                            onUploadStudentPhoto
                              ? (url) => onUploadStudentPhoto(row.studentId, url)
                              : undefined
                          }
                          uploadTitle={`Upload photo for ${row.studentName}`}
                        />
                        <span>{row.studentName}</span>
                      </div>
                    </td>
                    <td className="py-2.5 px-3.5 text-xs text-slate-600 tabular-nums whitespace-nowrap">
                      {row.submittedAtFormatted || ''}
                    </td>
                    <td className="py-2.5 px-3.5 text-xs text-slate-700 tabular-nums text-right">
                      {row.distanceMeters !== null ? row.distanceMeters : ''}
                    </td>
                    <td className="py-2.5 px-3.5 whitespace-nowrap">
                      {row.status === 'Present' ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                          <CheckCircle2 className="w-3 h-3" />
                          Present
                        </span>
                      ) : row.status === 'Present (manual)' ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                          <CheckCircle2 className="w-3 h-3" />
                          Present (manual)
                        </span>
                      ) : row.status === 'Late' ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                          Late
                        </span>
                      ) : row.status === 'Excused' ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-sky-50 text-sky-700 border border-sky-200">
                          Excused
                        </span>
                      ) : (
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-600">
                          Not checked in
                        </span>
                      )}
                    </td>
                    {(onManualCheckIn || onRemoveCheckIn) && (
                      <td className="py-2.5 px-3.5 text-right whitespace-nowrap">
                        {!row.checkedIn && onManualCheckIn ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                handleSetStatus(row.studentId, row.studentName, 'present')
                              }
                              className="px-2 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-semibold transition disabled:opacity-50"
                            >
                              Present
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                handleSetStatus(row.studentId, row.studentName, 'late')
                              }
                              className="px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 text-xs font-semibold transition disabled:opacity-50"
                            >
                              Late
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                handleSetStatus(row.studentId, row.studentName, 'excused')
                              }
                              className="px-2 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-700 text-xs font-semibold transition disabled:opacity-50"
                            >
                              Excused
                            </button>
                          </div>
                        ) : row.checkedIn ? (
                          <select
                            aria-label={`Change status for ${row.studentName}`}
                            disabled={isBusy}
                            value={row.statusType || 'present'}
                            onChange={(e) =>
                              handleSetStatus(row.studentId, row.studentName, e.target.value)
                            }
                            className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 focus:ring-2 focus:ring-indigo-600 outline-none disabled:opacity-50"
                          >
                            <option value="present">Present</option>
                            <option value="late">Late</option>
                            <option value="excused">Excused</option>
                            {onRemoveCheckIn && <option value="absent">Not checked in</option>}
                          </select>
                        ) : null}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};

export default RosterComparison;
