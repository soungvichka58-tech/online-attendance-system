import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpDown, Download, FileSpreadsheet, Users } from 'lucide-react';
import { fetchAllAttendance, fetchSessions, fetchStudentList } from '../../api/attendflow';
import { useAuth } from '../../context/AuthContext';
import {
  ATTENDANCE_SORT_OPTIONS,
  exportAttendanceToCSV,
  exportAttendanceToExcel,
} from '../../utils/exportExcel';
import { formatDateTime, getSessionComputedStatus } from '../../utils/dateUtils';
import toast from 'react-hot-toast';

const ExportReports = () => {
  const { user } = useAuth();
  const [sessions, setSessions] = useState([]);
  const [attendance, setAttendance] = useState([]);
  const [loading, setLoading] = useState(true);
  const [sortBy, setSortBy] = useState('name');
  const [includeAbsent, setIncludeAbsent] = useState(true);
  const [exportingKey, setExportingKey] = useState('');
  const rosterCacheRef = useRef(new Map());

  useEffect(() => {
    const load = async () => {
      if (!user) return;
      setLoading(true);
      try {
        const [sessionList, attendanceList] = await Promise.all([
          fetchSessions(),
          fetchAllAttendance(),
        ]);
        setSessions(sessionList);
        setAttendance(attendanceList);
      } catch {
        toast.error('Failed to load export data.');
      } finally {
        setLoading(false);
      }
    };
    load();
  }, [user]);

  const loadSessionRoster = async (session) => {
    if (!session?.requiresRoster || !session?.rosterListId) return null;
    if (rosterCacheRef.current.has(session.rosterListId)) {
      return rosterCacheRef.current.get(session.rosterListId);
    }
    try {
      const list = await fetchStudentList(session.rosterListId);
      rosterCacheRef.current.set(session.rosterListId, list.students);
      return list.students;
    } catch {
      return null;
    }
  };

  const exportAll = (format) => {
    try {
      const meta = { title: 'All Sessions', className: 'All Classes' };
      if (format === 'csv') {
        exportAttendanceToCSV(meta, attendance, { sortBy });
        toast.success('Ordered CSV report downloaded!');
      } else {
        exportAttendanceToExcel(meta, attendance, { sortBy });
        toast.success('Ordered Excel workbook downloaded!');
      }
    } catch (err) {
      toast.error(err.message);
    }
  };

  const exportSingleSession = async (session, format) => {
    const busyId = `${session.id}:${format}`;
    setExportingKey(busyId);
    try {
      const sessionRecords = attendance.filter((a) => a.sessionId === session.id);
      const rosterStudents = await loadSessionRoster(session);
      const options = {
        rosterStudents,
        sortBy,
        includeAbsent,
      };
      if (format === 'csv') {
        exportAttendanceToCSV(session, sessionRecords, options);
        toast.success(`Exported "${session.title}" to CSV!`);
      } else {
        exportAttendanceToExcel(session, sessionRecords, options);
        toast.success(`Exported "${session.title}" to Excel!`);
      }
    } catch (err) {
      toast.error(err.message || 'Export failed.');
    } finally {
      setExportingKey('');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Export Attendance Reports</h1>
          <p className="text-sm text-slate-500 mt-1">
            Download ordered CSV or Excel attendance sheets sorted by student name, ID, group, or check-in time.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={() => exportAll('csv')}
            disabled={attendance.length === 0}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-semibold shadow-sm transition"
          >
            <Download className="w-4 h-4" />
            <span>Export All CSV ({attendance.length})</span>
          </button>
          <button
            onClick={() => exportAll('xlsx')}
            disabled={attendance.length === 0}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-sm font-semibold shadow-sm transition"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>Export All Excel</span>
          </button>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <ArrowUpDown className="w-4 h-4 text-indigo-600" />
            <label htmlFor="export-sort" className="text-xs font-bold uppercase tracking-wider text-slate-600">
              Row Order:
            </label>
          </div>
          <select
            id="export-sort"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value)}
            className="rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-sm font-medium text-slate-800 focus:ring-2 focus:ring-indigo-600 outline-none"
          >
            {ATTENDANCE_SORT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <label className="inline-flex items-center gap-2.5 text-sm font-medium text-slate-700 cursor-pointer">
          <input
            type="checkbox"
            checked={includeAbsent}
            onChange={(e) => setIncludeAbsent(e.target.checked)}
            className="rounded text-indigo-600 focus:ring-indigo-600"
          />
          <span>Include absent students when session uses a class list</span>
        </label>
      </div>

      <div className="bg-white rounded-3xl border border-slate-200/80 shadow-sm overflow-hidden">
        <div className="p-5 border-b border-slate-100 flex items-center justify-between">
          <h2 className="font-bold text-slate-900">Export by Session</h2>
          <span className="text-xs font-medium text-slate-500">
            CSV files use UTF-8 encoding for Khmer &amp; international names
          </span>
        </div>

        {loading ? (
          <div className="p-12 flex justify-center">
            <div className="w-8 h-8 border-4 border-indigo-600 border-t-transparent rounded-full animate-spin" />
          </div>
        ) : sessions.length === 0 ? (
          <div className="p-12 text-center text-sm text-slate-500">No sessions available.</div>
        ) : (
          <div className="divide-y divide-slate-100">
            {sessions.map((s) => {
              const count = attendance.filter((a) => a.sessionId === s.id).length;
              const expected = Number(s.rosterCount || s.expectedStudents) || 0;
              const pct = expected > 0 ? Math.min(100, Math.round((count / expected) * 100)) : 0;
              const status = getSessionComputedStatus(s);
              const canExport = count > 0 || Boolean(s.requiresRoster);

              return (
                <div
                  key={s.id}
                  className="p-4 sm:px-6 flex flex-col md:flex-row md:items-center justify-between gap-4 hover:bg-slate-50/70 transition"
                >
                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-semibold text-slate-900">{s.title}</h3>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                          status === 'open'
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : status === 'scheduled'
                            ? 'bg-amber-50 text-amber-700 border border-amber-200'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {status.toUpperCase()}
                      </span>
                      {s.requiresRoster && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-50 text-indigo-700">
                          <Users className="w-3 h-3" />
                          {s.rosterListName || 'Class list'}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-500">
                      Class: <span className="font-medium text-slate-700">{s.className}</span> · Created{' '}
                      {formatDateTime(s.createdAt)} ·{' '}
                      <span className="text-indigo-600 font-semibold">
                        {count}
                        {expected ? ` / ${expected}` : ''} Present
                      </span>
                    </p>
                    {expected > 0 && (
                      <div className="h-1.5 max-w-xs rounded-full bg-slate-100 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-blue-600"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      onClick={() => exportSingleSession(s, 'csv')}
                      disabled={!canExport || Boolean(exportingKey)}
                      className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-semibold shadow-sm transition"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>
                        {exportingKey === `${s.id}:csv` ? 'Preparing…' : 'Download CSV'}
                      </span>
                    </button>
                    <button
                      onClick={() => exportSingleSession(s, 'xlsx')}
                      disabled={!canExport || Boolean(exportingKey)}
                      className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 text-slate-700 text-xs font-semibold transition"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5" />
                      <span>
                        {exportingKey === `${s.id}:xlsx` ? 'Preparing…' : 'Excel (.xlsx)'}
                      </span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

export default ExportReports;
