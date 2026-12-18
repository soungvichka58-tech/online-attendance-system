import * as XLSX from 'xlsx';
import { compareNaturalText, compareRoster, normalizeStudentId } from './roster.js';
import { formatCheckInTimestamp, formatShortMonthDay, toValidDate } from './dateUtils.js';

export const SIMPLE_TABLE_HEADERS = [
  'No.',
  'Student ID',
  'Student Name',
  'Check-in Time',
  'Distance (m)',
  'Status',
];

export const ATTENDANCE_SORT_OPTIONS = [
  { value: 'name', label: 'Student Name (A → Z)' },
  { value: 'id', label: 'Student ID (A → Z)' },
  { value: 'list', label: 'Class List Order' },
  { value: 'time-asc', label: 'Check-in Time (Earliest)' },
  { value: 'time-desc', label: 'Check-in Time (Latest)' },
];

const slugifyTitle = (value, fallback) => {
  const cleaned = String(value ?? '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '')
    .replace(/\s+/g, '-');
  return cleaned || fallback;
};

const buildExportBaseName = (sessionData) => {
  const label = sessionData?.title || sessionData?.className || 'Report';
  return `attendance_${slugifyTitle(label, 'Report')}`;
};

const toTimestampMs = (value) => {
  const date = toValidDate(value);
  return date ? date.getTime() : null;
};

export const formatRecordStatus = (record) => {
  if (!record) return 'Not checked in';
  const st = String(record.statusType || 'present').toLowerCase();
  if (st === 'excused') return 'Excused';
  if (st === 'late') return 'Late';
  return record.manual ? 'Present (manual)' : 'Present';
};

const formatDistanceValue = (record) => {
  if (!record || record.manual) return null;
  return Number.isFinite(record.distanceMeters) ? Math.round(record.distanceMeters) : null;
};

export function buildOrderedAttendanceRows(sessionData, attendanceRecords, options = {}) {
  const records = Array.isArray(attendanceRecords) ? attendanceRecords : [];
  const rosterStudents = Array.isArray(options.rosterStudents) ? options.rosterStudents : null;
  const sortBy = options.sortBy || 'name';
  const includeAbsent = options.includeAbsent !== false;

  const defaultClass = sessionData?.className || '';
  const defaultSession = sessionData?.title || '';

  let rows = [];

  if (rosterStudents && rosterStudents.length > 0) {
    const compared = compareRoster(rosterStudents, records);
    const rosterIds = new Set(rosterStudents.map((s) => normalizeStudentId(s.studentId)));

    compared.forEach((entry, index) => {
      const att = entry.attendance;
      if (!att && !includeAbsent) return;
      rows.push({
        listIndex: index,
        studentId: entry.studentId || '',
        studentName: entry.studentName || att?.studentName || '',
        photoUrl: entry.photoUrl || att?.photoUrl || '',
        nameKh: entry.nameKh || '',
        group: entry.group || '',
        className: att?.className || defaultClass,
        sessionTitle: att?.sessionTitle || defaultSession,
        statusType: att ? att.statusType || 'present' : 'absent',
        manual: Boolean(att?.manual),
        checkedIn: Boolean(att),
        status: formatRecordStatus(att),
        submittedAt: att?.submittedAt || null,
        distanceMeters: formatDistanceValue(att),
      });
    });

    // Preserve any submissions from IDs outside the current roster
    records.forEach((rec, idx) => {
      const normId = rec.studentIdNormalized || normalizeStudentId(rec.studentId);
      if (rosterIds.has(normId)) return;
      rows.push({
        listIndex: rosterStudents.length + idx,
        studentId: rec.studentId || '',
        studentName: rec.studentName || '',
        photoUrl: rec.photoUrl || '',
        nameKh: '',
        group: '',
        className: rec.className || defaultClass,
        sessionTitle: rec.sessionTitle || defaultSession,
        statusType: rec.statusType || 'present',
        manual: Boolean(rec.manual),
        checkedIn: true,
        status: formatRecordStatus(rec),
        submittedAt: rec.submittedAt || null,
        distanceMeters: formatDistanceValue(rec),
      });
    });
  } else {
    rows = records.map((rec, index) => ({
      listIndex: index,
      studentId: rec.studentId || '',
      studentName: rec.studentName || '',
      photoUrl: rec.photoUrl || '',
      nameKh: rec.nameKh || '',
      group: rec.group || '',
      className: rec.className || defaultClass,
      sessionTitle: rec.sessionTitle || defaultSession,
      statusType: rec.statusType || 'present',
      manual: Boolean(rec.manual),
      checkedIn: true,
      status: formatRecordStatus(rec),
      submittedAt: rec.submittedAt || null,
      distanceMeters: formatDistanceValue(rec),
    }));
  }

  const sorted = [...rows].sort((a, b) => {
    if (sortBy === 'list') {
      return a.listIndex - b.listIndex;
    }
    if (sortBy === 'id') {
      return (
        compareNaturalText(a.studentId, b.studentId) ||
        compareNaturalText(a.studentName, b.studentName) ||
        a.listIndex - b.listIndex
      );
    }
    if (sortBy === 'group') {
      if (Boolean(a.group) !== Boolean(b.group)) return a.group ? -1 : 1;
      const gDiff = compareNaturalText(a.group, b.group);
      if (gDiff !== 0) return gDiff;
      return (
        compareNaturalText(a.studentName, b.studentName) ||
        compareNaturalText(a.studentId, b.studentId)
      );
    }
    if (sortBy === 'time-asc' || sortBy === 'time-desc') {
      const tA = toTimestampMs(a.submittedAt);
      const tB = toTimestampMs(b.submittedAt);
      if (tA === null && tB === null) {
        return compareNaturalText(a.studentName, b.studentName) || compareNaturalText(a.studentId, b.studentId);
      }
      if (tA === null) return 1;
      if (tB === null) return -1;
      const diff = sortBy === 'time-asc' ? tA - tB : tB - tA;
      if (diff !== 0) return diff;
    }
    // Default: alphabetical by Student Name (A -> Z), tie-break by Student ID
    return (
      compareNaturalText(a.studentName, b.studentName) ||
      compareNaturalText(a.studentId, b.studentId) ||
      a.listIndex - b.listIndex
    );
  });

  return sorted.map((row, idx) => ({
    ...row,
    no: idx + 1,
    submittedAtFormatted: row.submittedAt ? formatCheckInTimestamp(row.submittedAt) : '',
  }));
}

const escapeCsvCell = (value) => {
  const text = String(value ?? '');
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
};

export function generateAttendanceCSV(sessionData, attendanceRecords, options = {}) {
  const rows = buildOrderedAttendanceRows(sessionData, attendanceRecords, options);
  const csvLines = [SIMPLE_TABLE_HEADERS.map(escapeCsvCell).join(',')];

  for (const row of rows) {
    const cells = [
      row.no,
      row.studentId,
      row.studentName,
      row.submittedAtFormatted,
      row.distanceMeters ?? '',
      row.status,
    ];
    csvLines.push(cells.map(escapeCsvCell).join(','));
  }

  const body = csvLines.join('\r\n');
  return options.bom === false ? body : `\uFEFF${body}`;
}

export const exportAttendanceToCSV = (sessionData, attendanceRecords, options = {}) => {
  const csvContent = generateAttendanceCSV(sessionData, attendanceRecords, options);
  const filename = `${buildExportBaseName(sessionData)}.csv`;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

export const exportAttendanceToExcel = (sessionData, attendanceRecords, options = {}) => {
  const rows = buildOrderedAttendanceRows(sessionData, attendanceRecords, options);
  const baseName = buildExportBaseName(sessionData);

  const data = [SIMPLE_TABLE_HEADERS];
  rows.forEach((row) => {
    data.push([
      row.no,
      row.studentId,
      row.studentName,
      row.submittedAtFormatted,
      row.distanceMeters ?? '',
      row.status,
    ]);
  });

  const worksheet = XLSX.utils.aoa_to_sheet(data);
  worksheet['!cols'] = [
    { wch: 6 },
    { wch: 15 },
    { wch: 28 },
    { wch: 22 },
    { wch: 14 },
    { wch: 18 },
  ];

  const workbook = XLSX.utils.book_new();
  // Excel sheet tab names allow at most 31 characters
  const sheetName = baseName.replace(/[:\\/?*[\]]/g, '').slice(0, 31) || 'Attendance';
  XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);
  XLSX.writeFile(workbook, `${baseName}.xlsx`);
};

export function buildPeriodAttendanceMatrix(students, sessions, attendanceRecords) {
  const orderedSessions = [...(Array.isArray(sessions) ? sessions : [])].sort((a, b) => {
    const tA = toTimestampMs(a.opensAt || a.createdAt) || 0;
    const tB = toTimestampMs(b.opensAt || b.createdAt) || 0;
    return tA - tB;
  });

  const sessionIds = new Set(orderedSessions.map((s) => s.id));
  const relevantRecords = (Array.isArray(attendanceRecords) ? attendanceRecords : []).filter((r) =>
    sessionIds.has(r.sessionId)
  );

  // Map: `${sessionId}::${normalizedStudentId}` -> record
  const recordLookup = new Map();
  for (const rec of relevantRecords) {
    const normId = rec.studentIdNormalized || normalizeStudentId(rec.studentId);
    if (normId) recordLookup.set(`${rec.sessionId}::${normId}`, rec);
  }

  // Merge roster students + any unlisted students who checked into one of these sessions
  const studentMap = new Map();
  for (const s of Array.isArray(students) ? students : []) {
    const normId = normalizeStudentId(s.studentId);
    if (normId && !studentMap.has(normId)) {
      studentMap.set(normId, {
        studentId: normId,
        studentName: s.studentName || '',
        photoUrl: s.photoUrl || '',
      });
    }
  }
  for (const rec of relevantRecords) {
    const normId = rec.studentIdNormalized || normalizeStudentId(rec.studentId);
    if (normId && !studentMap.has(normId)) {
      studentMap.set(normId, {
        studentId: normId,
        studentName: rec.studentName || '',
        photoUrl: rec.photoUrl || '',
      });
    } else if (normId && rec.photoUrl && !studentMap.get(normId).photoUrl) {
      studentMap.get(normId).photoUrl = rec.photoUrl;
    }
  }

  const sortedStudents = Array.from(studentMap.values()).sort(
    (a, b) =>
      compareNaturalText(a.studentName, b.studentName) ||
      compareNaturalText(a.studentId, b.studentId)
  );

  const totalSessions = orderedSessions.length;

  const rows = sortedStudents.map((student, idx) => {
    let presentCount = 0;
    let lateCount = 0;
    let excusedCount = 0;

    const cells = orderedSessions.map((sess) => {
      const rec = recordLookup.get(`${sess.id}::${student.studentId}`) || null;
      const st = rec ? String(rec.statusType || 'present').toLowerCase() : 'absent';
      if (rec) {
        if (st === 'excused') excusedCount += 1;
        else if (st === 'late') {
          presentCount += 1;
          lateCount += 1;
        } else {
          presentCount += 1;
        }
      }
      return {
        sessionId: sess.id,
        checkedIn: Boolean(rec),
        statusType: st,
        manual: Boolean(rec?.manual),
        status: formatRecordStatus(rec),
        record: rec,
      };
    });

    const absentCount = Math.max(0, totalSessions - presentCount - excusedCount);
    const ratePct =
      totalSessions > 0
        ? Math.round(((presentCount + excusedCount) / totalSessions) * 100)
        : 0;

    return {
      no: idx + 1,
      studentId: student.studentId,
      studentName: student.studentName,
      photoUrl: student.photoUrl || '',
      cells,
      presentCount,
      lateCount,
      excusedCount,
      absentCount,
      ratePct,
    };
  });

  return { sessions: orderedSessions, rows };
}

export function generatePeriodAttendanceCSV(
  periodLabel,
  students,
  sessions,
  attendanceRecords,
  options = {}
) {
  const { sessions: orderedSessions, rows } = buildPeriodAttendanceMatrix(
    students,
    sessions,
    attendanceRecords
  );

  const sessionHeaders = orderedSessions.map((s) => {
    const dayStr = formatShortMonthDay(s.opensAt || s.createdAt);
    return dayStr !== '—' ? `${s.title} (${dayStr})` : s.title;
  });

  const headers = [
    'No.',
    'Student ID',
    'Student Name',
    ...sessionHeaders,
    'Present',
    'Not checked in',
    'Rate (%)',
  ];

  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    const cells = [
      row.no,
      row.studentId,
      row.studentName,
      ...row.cells.map((c) => c.status),
      row.presentCount,
      row.absentCount,
      `${row.ratePct}%`,
    ];
    lines.push(cells.map(escapeCsvCell).join(','));
  }

  const body = lines.join('\r\n');
  return options.bom === false ? body : `\uFEFF${body}`;
}

export const exportPeriodAttendanceToCSV = (
  periodLabel,
  students,
  sessions,
  attendanceRecords
) => {
  const csvContent = generatePeriodAttendanceCSV(
    periodLabel,
    students,
    sessions,
    attendanceRecords
  );
  const filename = `attendance_${slugifyTitle(periodLabel, 'Summary')}.csv`;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

export const exportPeriodAttendanceToExcel = (
  periodLabel,
  students,
  sessions,
  attendanceRecords
) => {
  const { sessions: orderedSessions, rows } = buildPeriodAttendanceMatrix(
    students,
    sessions,
    attendanceRecords
  );

  const sessionHeaders = orderedSessions.map((s) => {
    const dayStr = formatShortMonthDay(s.opensAt || s.createdAt);
    return dayStr !== '—' ? `${s.title} (${dayStr})` : s.title;
  });

  const headers = [
    'No.',
    'Student ID',
    'Student Name',
    ...sessionHeaders,
    'Present',
    'Not checked in',
    'Rate (%)',
  ];

  const data = [headers];
  for (const row of rows) {
    data.push([
      row.no,
      row.studentId,
      row.studentName,
      ...row.cells.map((c) => c.status),
      row.presentCount,
      row.absentCount,
      `${row.ratePct}%`,
    ]);
  }

  const worksheet = XLSX.utils.aoa_to_sheet(data);
  worksheet['!cols'] = [
    { wch: 6 },
    { wch: 15 },
    { wch: 28 },
    ...orderedSessions.map(() => ({ wch: 20 })),
    { wch: 10 },
    { wch: 16 },
    { wch: 10 },
  ];

  const baseName = `attendance_${slugifyTitle(periodLabel, 'Summary')}`;
  const workbook = XLSX.utils.book_new();
  const sheetName = baseName.replace(/[:\\/?*[\]]/g, '').slice(0, 31) || 'Summary';
  XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);
  XLSX.writeFile(workbook, `${baseName}.xlsx`);
};
