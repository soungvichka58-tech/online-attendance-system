import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import * as XLSX from 'xlsx';
import { parseRosterRows, parseRosterFile, normalizeStudentId, isValidStudentId, compareRoster, rosterToMap, rosterFromMap, listNameFromFilename, sortStudents, sortAttendanceRecords, MAX_ROSTER_SIZE } from '../src/utils/roster.js';
import { validateLocationSettings, distanceInMeters, checkStudentLocation, getCurrentPosition } from '../src/utils/location.js';
import { buildSessionRestrictions, locationSettingsFromSession } from '../src/utils/sessionRestrictions.js';
import { buildOrderedAttendanceRows, generateAttendanceCSV, generatePeriodAttendanceCSV } from '../src/utils/exportExcel.js';
import { formatDateOnly, getMonthBounds, getWeekBounds, isWithinBounds } from '../src/utils/dateUtils.js';
import { DEFAULT_CLASS_STUDENTS } from '../src/data/defaultClassRoster.js';
import { generateQrMatrix } from '../src/utils/qrCode.js';
import { isValidPhotoUrl } from '../src/utils/imageUtils.js';
import { createLocalApiHandler } from '../server/localApiPlugin.js';

const header = ['Student ID', 'Full Name'];
const classroom = { requiresLocation: true, latitude: 11.5564, longitude: 104.9282, radiusMeters: 100 };
const position = (latitude, longitude, accuracy = 5) => ({ coords: { latitude, longitude, accuracy } });

const buildTestHeaders = (cookie = '', extraHeaders = {}) => {
  const out = {};
  if (cookie) {
    out.cookie = cookie;
    for (const part of String(cookie).split(';')) {
      const idx = part.indexOf('=');
      if (idx > 0 && part.slice(0, idx).trim() === 'csrf_token') {
        out['x-csrf-token'] = decodeURIComponent(part.slice(idx + 1).trim());
      }
    }
  }
  return { ...out, ...extraHeaders };
};

test('imports reordered headers, normalizes IDs, preserves leading zeros and Unicode names', () => {
  const students = parseRosterRows([[], ['Full Name', 'Student ID'], ['  សុខ   ដារ៉ា ', '  ab_01 '], [], ['Jane Doe', '00123']]);
  assert.deepEqual(students, [{ studentId: 'AB_01', studentName: 'សុខ ដារ៉ា' }, { studentId: '00123', studentName: 'Jane Doe' }]);
});

test('rejects duplicate IDs after case and whitespace normalization', () => {
  assert.throws(() => parseRosterRows([header, ['ab01', 'Student One'], [' AB01 ', 'Student Two']]), /Duplicate Student ID/);
});

test('rejects invalid IDs instead of silently merging punctuation', () => {
  assert.equal(normalizeStudentId(' st/01 '), 'ST/01');
  assert.equal(isValidStudentId('ST/01'), false);
  for (const id of ['A', '', 'A'.repeat(31), 'ST 01', 'ST.01']) {
    assert.throws(() => parseRosterRows([header, [id, 'Student One']]), /Student ID/);
  }
});

test('rejects missing headers, empty files, missing names and partly invalid rosters', () => {
  assert.throws(() => parseRosterRows([]), /empty/);
  assert.throws(() => parseRosterRows([header]), /at least one/);
  assert.throws(() => parseRosterRows([['Email', 'Name'], ['one@example.com', 'Student One']]), /header row/);
  assert.throws(() => parseRosterRows([header, ['ST01', 'Student One'], ['ST02', '']]), /Row 3/);
});

test('accepts 2,000 students and rejects larger rosters without truncation', () => {
  const rows = Array.from({ length: MAX_ROSTER_SIZE }, (_, i) => [`ST${i}`, `Student ${i}`]);
  assert.equal(parseRosterRows([header, ...rows]).length, MAX_ROSTER_SIZE);
  assert.throws(() => parseRosterRows([header, ...rows, ['EXTRA', 'Extra Student']]), /up to 2000/);
});

test('reads CSV bytes and preserves numeric-looking student IDs', () => {
  const bytes = new TextEncoder().encode('Student ID,Full Name\r\n00123,Jane Doe\r\n');
  assert.deepEqual(parseRosterFile(bytes), [{ studentId: '00123', studentName: 'Jane Doe' }]);
});

test('reads actual Excel bytes including formatted leading-zero IDs', () => {
  const sheet = XLSX.utils.aoa_to_sheet([header, [123, 'Jane Doe']]);
  sheet.A2.z = '00000';
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, 'Students');
  assert.equal(parseRosterFile(XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }))[0].studentId, '00123');
});

test('rejects multiple worksheets instead of silently ignoring student lists', () => {
  const workbook = XLSX.utils.book_new();
  for (const name of ['Class A', 'Class B']) XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([header, ['ST01', 'Student One']]), name);
  assert.throws(() => parseRosterFile(XLSX.write(workbook, { type: 'array', bookType: 'xlsx' })), /exactly one worksheet/);
});

test('matches attendance by normalized ID while retaining roster names and absent students', () => {
  const students = parseRosterRows([header, ['ST01', 'Roster Name'], ['ST02', 'Absent Student']]);
  const records = [{ studentId: ' st01 ', studentName: 'Submitted Name' }, { studentId: 'EXTRA', studentName: 'Unlisted Student' }];
  const rows = compareRoster(students, records);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].studentName, 'Roster Name');
  assert.equal(rows[0].attendance.studentName, 'Submitted Name');
  assert.equal(rows[1].attendance, null);
});

test('validates zero coordinates, coordinate limits and radius limits', () => {
  assert.deepEqual(validateLocationSettings({ ...classroom, latitude: '0', longitude: '0', radiusMeters: '10' }), { latitude: 0, longitude: 0, radiusMeters: 10 });
  for (const invalid of [{ latitude: '' }, { latitude: null }, { latitude: 91 }, { longitude: 181 }, { longitude: NaN }, { radiusMeters: 0 }, { radiusMeters: 9 }, { radiusMeters: 5001 }, { radiusMeters: 10.5 }]) {
    assert.throws(() => validateLocationSettings({ ...classroom, ...invalid }));
  }
  assert.equal(validateLocationSettings({ requiresLocation: false }), null);
});

test('calculates distances correctly including crossing the date line', () => {
  assert.equal(distanceInMeters(0, 0, 0, 0), 0);
  assert.ok(Math.abs(distanceInMeters(0, 0, 0, 1) - 111194.927) < 1);
  assert.ok(distanceInMeters(0, 179.999, 0, -179.999) < 223);
});

test('allows nearby location and rejects out-of-range location and poor accuracy', () => {
  assert.equal(checkStudentLocation(position(classroom.latitude, classroom.longitude), classroom).distanceMeters, 0);
  assert.throws(() => checkStudentLocation(position(11.5664, 104.9282), classroom), /Move within 100 m/);
  assert.throws(() => checkStudentLocation(position(11.5564, 104.9282, 101), classroom), /accuracy/);
  assert.throws(() => checkStudentLocation(position(NaN, 104.9282), classroom), /invalid location/);
});

test('handles points just inside and outside the configured boundary', () => {
  const target = { requiresLocation: true, latitude: 0, longitude: 0, radiusMeters: 100 };
  const longitudeAtMeters = (meters) => meters / 6371000 * 180 / Math.PI;
  assert.ok(checkStudentLocation(position(0, longitudeAtMeters(99.9)), target).distanceMeters < 100);
  assert.throws(() => checkStudentLocation(position(0, longitudeAtMeters(100.1)), target), /Move within/);
});

test('builds the session request and reads location settings back without losing zero', () => {
  const list = { id: 'list-1', name: 'I3 GIC', studentCount: 64 };
  const data = buildSessionRestrictions(list, { ...classroom, latitude: 0, longitude: 0 });
  assert.deepEqual(data, { roster_list_id: 'list-1', location: { latitude: 0, longitude: 0, radius_meters: 100 } });
  const session = { requiresLocation: true, location: { latitude: 0, longitude: 0 }, radiusMeters: 100 };
  assert.deepEqual(locationSettingsFromSession(session), { ...classroom, latitude: 0, longitude: 0 });
  assert.deepEqual(buildSessionRestrictions(null, { requiresLocation: false }), { roster_list_id: null, location: null });
  assert.throws(() => buildSessionRestrictions(null, { ...classroom, radiusMeters: 5 }));
});

test('reads the school class list format with title rows, Khmer names and groups', () => {
  const sheet = XLSX.utils.aoa_to_sheet([
    ['Institute of Technology'], ['Class list I3-GIC'], [], [],
    ['No', 'ID', 'Name', 'Name_KH', 'Groupe'],
    [1, 'e20241406', 'AN THEARAYUK', 'អាន ធារាយុ', 'A'],
    [2, 'e20240202', 'CHAB  SOMAO', 'ចាប សុម៉ៅ', 'A'],
    [64, 'e20241358', 'YEM SIVELENG', 'យ៉េម ស៊ីវឡេង', 'B'],
    ['', '', '', '', ''], [65, '', '', '', ''],
  ]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, 'Sheet1');
  const students = parseRosterFile(XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }));
  assert.deepEqual(students, [
    { studentId: 'E20241406', studentName: 'AN THEARAYUK', nameKh: 'អាន ធារាយុ', group: 'A' },
    { studentId: 'E20240202', studentName: 'CHAB SOMAO', nameKh: 'ចាប សុម៉ៅ', group: 'A' },
    { studentId: 'E20241358', studentName: 'YEM SIVELENG', nameKh: 'យ៉េម ស៊ីវឡេង', group: 'B' },
  ]);
});

test('does not mistake the Khmer name or row number columns for the ID and name', () => {
  const students = parseRosterRows([['No', 'Name_KH', 'Name', 'ID'], [1, 'សុខ', 'SOK DARA', 'e01']]);
  assert.deepEqual(students, [{ studentId: 'E01', studentName: 'SOK DARA', nameKh: 'សុខ' }]);
  assert.throws(() => parseRosterRows([['No', 'Name_KH'], [1, 'សុខ']]), /header row/);
});

test('keeps the file order when a saved list is read back', () => {
  const students = parseRosterRows([header, ['ZZ9', 'Last Alphabetically'], ['AA1', 'First Alphabetically']]);
  const reversedMap = Object.fromEntries(Object.entries(rosterToMap(students)).reverse());
  assert.deepEqual(rosterFromMap(reversedMap).map((student) => student.studentId), ['ZZ9', 'AA1']);
  assert.equal(listNameFromFilename('I3-GIC_LIST.xlsx'), 'I3-GIC LIST');
});

test('requests fresh high-accuracy location and explains permission, timeout and HTTPS failures', async () => {
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const secureDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'isSecureContext');
  try {
    Object.defineProperty(globalThis, 'isSecureContext', { configurable: true, value: false });
    await assert.rejects(getCurrentPosition(), /HTTPS/);
    Object.defineProperty(globalThis, 'isSecureContext', { configurable: true, value: true });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
    await assert.rejects(getCurrentPosition(), /does not support/);
    let receivedOptions;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { geolocation: { getCurrentPosition(success, error, options) { receivedOptions = options; success(position(0, 0)); } } } });
    assert.equal((await getCurrentPosition()).coords.latitude, 0);
    assert.deepEqual(receivedOptions, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
    for (const [code, message] of [[1, /denied/], [2, /unavailable/], [3, /timed out/]]) {
      navigator.geolocation.getCurrentPosition = (success, error) => error({ code });
      await assert.rejects(getCurrentPosition(), message);
    }
  } finally {
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
    else delete globalThis.navigator;
    if (secureDescriptor) Object.defineProperty(globalThis, 'isSecureContext', secureDescriptor);
    else delete globalThis.isSecureContext;
  }
});

test('sorts class members alphabetically by name, ID, group, or original list order', () => {
  const roster = [
    { studentId: 'E10', studentName: 'Zara Sok', group: 'B' },
    { studentId: 'E02', studentName: 'An Thearayuk', group: 'A' },
    { studentId: 'E01', studentName: 'Chab Somao', group: 'A' },
  ];
  assert.deepEqual(sortStudents(roster, 'name').map((s) => s.studentName), [
    'An Thearayuk',
    'Chab Somao',
    'Zara Sok',
  ]);
  assert.deepEqual(sortStudents(roster, 'id').map((s) => s.studentId), ['E01', 'E02', 'E10']);
  assert.deepEqual(sortStudents(roster, 'group').map((s) => s.studentName), [
    'An Thearayuk',
    'Chab Somao',
    'Zara Sok',
  ]);
  assert.deepEqual(sortStudents(roster, 'list').map((s) => s.studentId), ['E10', 'E02', 'E01']);
});

test('parses ID and Noms header and verifies the 32-student default class roster', () => {
  const parsed = parseRosterRows([
    ['ID', 'Noms'],
    ['e20240435', 'PAO SOPOREAP'],
    ['e20240672', 'SOUNG VICHKA'],
    ['e20241358', 'YEM SIVELENG'],
  ]);
  assert.deepEqual(parsed, [
    { studentId: 'E20240435', studentName: 'PAO SOPOREAP' },
    { studentId: 'E20240672', studentName: 'SOUNG VICHKA' },
    { studentId: 'E20241358', studentName: 'YEM SIVELENG' },
  ]);
  assert.equal(DEFAULT_CLASS_STUDENTS.length, 32);
  assert.deepEqual(
    sortStudents(DEFAULT_CLASS_STUDENTS, 'name').map((s) => s.studentId),
    DEFAULT_CLASS_STUDENTS.map((s) => s.studentId)
  );
});

test('generates simple 6-column CSV with Present, Present (manual), and Not checked in', () => {
  const roster = [
    { studentId: 'E20241358', studentName: 'YEM SIVELENG' },
    { studentId: 'E20241406', studentName: 'An Thearayuk' },
    { studentId: 'E20230366', studentName: 'CHOUP BUNTREE' },
    { studentId: 'E20241299', studentName: 'DAM PECH' },
  ];
  const records = [
    {
      studentId: 'e20241406',
      studentName: 'An Thearayuk',
      submittedAt: new Date(2026, 11, 16, 8, 15, 5),
      distanceMeters: 4.2,
      manual: false,
    },
    {
      studentId: 'E20241299',
      studentName: 'DAM PECH',
      submittedAt: new Date(2026, 11, 16, 8, 20, 0),
      manual: true,
    },
  ];
  const session = { title: 'Discrete Mathematics', className: 'I3-GIC' };

  const ordered = buildOrderedAttendanceRows(session, records, {
    rosterStudents: roster,
    sortBy: 'name',
  });
  assert.deepEqual(
    ordered.map((r) => [r.no, r.studentId, r.studentName, r.distanceMeters, r.status]),
    [
      [1, 'E20241406', 'An Thearayuk', 4, 'Present'],
      [2, 'E20230366', 'CHOUP BUNTREE', null, 'Not checked in'],
      [3, 'E20241299', 'DAM PECH', null, 'Present (manual)'],
      [4, 'E20241358', 'YEM SIVELENG', null, 'Not checked in'],
    ]
  );

  const csv = generateAttendanceCSV(session, records, {
    rosterStudents: roster,
    sortBy: 'name',
  });
  assert.equal(
    csv.startsWith('\uFEFFNo.,Student ID,Student Name,Check-in Time,Distance (m),Status\r\n'),
    true
  );
  assert.equal(csv.includes('1,E20241406,An Thearayuk,2026-12-16 08:15:05,4,Present\r\n'), true);
  assert.equal(csv.includes('2,E20230366,CHOUP BUNTREE,,,Not checked in\r\n'), true);
  assert.equal(csv.includes('3,E20241299,DAM PECH,2026-12-16 08:20:00,,Present (manual)\r\n'), true);
});

test('sorts attendance records and formats local date without UTC day shift', () => {
  const localMidnight = new Date(2026, 11, 16, 0, 30, 0);
  assert.equal(formatDateOnly(localMidnight), '2026-12-16');

  const records = [
    { studentId: 'ST2', studentName: 'Sok Dara', submittedAt: new Date(2026, 11, 16, 9, 0) },
    { studentId: 'ST1', studentName: 'An Bona', submittedAt: new Date(2026, 11, 16, 10, 0) },
  ];
  assert.deepEqual(sortAttendanceRecords(records, 'name').map((r) => r.studentName), ['An Bona', 'Sok Dara']);
  assert.deepEqual(sortAttendanceRecords(records, 'time-desc').map((r) => r.studentId), ['ST1', 'ST2']);
});

test('local API handles auth, rosters, sessions, public check-in, and persistence without 500 errors', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'attendflow-api-test-'));
  const dbFilePath = path.join(tmpDir, 'attendflow.json');

  const callApi = async (api, method, url, { body, cookie = '' } = {}) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.headers = buildTestHeaders(cookie);
    req.destroy = () => {};

    let statusCode = 200;
    const headers = {};
    let rawBody = '';

    const res = {
      get statusCode() {
        return statusCode;
      },
      set statusCode(v) {
        statusCode = v;
      },
      setHeader(k, v) {
        headers[k.toLowerCase()] = v;
      },
      end(chunk = '') {
        rawBody += String(chunk);
      },
    };

    const promise = api.handleHttpRequest(req, res, () => {});
    if (body !== undefined) {
      req.emit('data', Buffer.from(JSON.stringify(body), 'utf8'));
    }
    req.emit('end');
    await promise;

    const setCookie = headers['set-cookie'];
    const nextCookie = Array.isArray(setCookie)
      ? setCookie.map((c) => c.split(';')[0]).join('; ')
      : cookie;

    return {
      status: statusCode,
      data: rawBody ? JSON.parse(rawBody) : null,
      cookie: nextCookie,
    };
  };

  try {
    const api = createLocalApiHandler({ dbFilePath });

    // Unauthenticated /me returns 401 (never 500)
    const unauth = await callApi(api, 'GET', '/api/v1/auth/me');
    assert.equal(unauth.status, 401);

    // Register teacher
    const reg = await callApi(api, 'POST', '/api/v1/auth/register', {
      body: {
        full_name: 'Dr. Sokha',
        email: 'sokha@itc.edu.kh',
        password: 'password123',
      },
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.data.user.email, 'sokha@itc.edu.kh');
    const authCookie = reg.cookie;

    // Auto-seeds 32-student default class list on first GET /lists
    const seededLists = await callApi(api, 'GET', '/api/v1/attendflow/lists', { cookie: authCookie });
    assert.equal(seededLists.status, 200);
    assert.equal(seededLists.data.length, 1);
    assert.equal(seededLists.data[0].student_count, 32);

    // Save custom class list
    const savedList = await callApi(api, 'POST', '/api/v1/attendflow/lists', {
      cookie: authCookie,
      body: {
        name: 'I3-GIC',
        students: [
          { student_id: 'e20241406', student_name: 'AN THEARAYUK', name_kh: 'អាន ធារាយុ', group: 'A' },
          { student_id: 'e20240202', student_name: 'CHAB SOMAO', name_kh: 'ចាប សុម៉ៅ', group: 'A' },
        ],
      },
    });
    assert.equal(savedList.status, 201);

    // Create open session
    const now = Date.now();
    const createdSession = await callApi(api, 'POST', '/api/v1/attendflow/sessions', {
      cookie: authCookie,
      body: {
        title: 'Web Dev Lecture 1',
        class_name: 'I3-GIC',
        expected_students: 2,
        opens_at: new Date(now - 60_000).toISOString(),
        closes_at: new Date(now + 3600_000).toISOString(),
        roster_list_id: savedList.data.id,
        location: null,
      },
    });
    assert.equal(createdSession.status, 201);
    const sessionId = createdSession.data.id;

    // Public lookup + check-in
    const lookupOk = await callApi(api, 'GET', `/api/v1/attendflow/public/sessions/${sessionId}/students/e20241406`);
    assert.equal(lookupOk.status, 200);
    assert.equal(lookupOk.data.student_name, 'AN THEARAYUK');

    const lookupMissing = await callApi(api, 'GET', `/api/v1/attendflow/public/sessions/${sessionId}/students/UNKNOWN99`);
    assert.equal(lookupMissing.status, 404);
    assert.equal(lookupMissing.data.error.code, 'not_on_list');

    const checkInRes = await callApi(api, 'POST', `/api/v1/attendflow/public/sessions/${sessionId}/check-in`, {
      body: { student_id: 'e20241406', student_name: 'typed anything' },
    });
    assert.equal(checkInRes.status, 201);
    assert.equal(checkInRes.data.student_name, 'AN THEARAYUK');

    // Duplicate check-in blocked with 409
    const dupRes = await callApi(api, 'POST', `/api/v1/attendflow/public/sessions/${sessionId}/check-in`, {
      body: { student_id: 'E20241406', student_name: 'AN THEARAYUK' },
    });
    assert.equal(dupRes.status, 409);
    assert.equal(dupRes.data.error.code, 'already_checked_in');

    // Manual check-in + reset
    const manualRes = await callApi(api, 'POST', `/api/v1/attendflow/sessions/${sessionId}/manual-check-in`, {
      cookie: authCookie,
      body: { student_id: 'e20240202', student_name: 'CHAB SOMAO' },
    });
    assert.equal(manualRes.status, 201);
    assert.equal(manualRes.data.manual, true);

    const resetRes = await callApi(api, 'DELETE', `/api/v1/attendflow/sessions/${sessionId}/attendance/e20240202`, {
      cookie: authCookie,
    });
    assert.equal(resetRes.status, 204);

    // Batch create multiple sessions with blank titles (to name later) + inline rename + mark-all-present
    const batchRes = await callApi(api, 'POST', '/api/v1/attendflow/sessions/batch', {
      cookie: authCookie,
      body: {
        sessions: [
          {
            title: '',
            class_name: '',
            opens_at: new Date(now).toISOString(),
            closes_at: new Date(now + 3600_000).toISOString(),
            roster_list_id: savedList.data.id,
          },
          {
            title: '',
            class_name: '',
            opens_at: new Date(now + 7 * 86400_000).toISOString(),
            closes_at: new Date(now + 7 * 86400_000 + 3600_000).toISOString(),
            roster_list_id: savedList.data.id,
          },
        ],
      },
    });
    assert.equal(batchRes.status, 201);
    assert.equal(batchRes.data.length, 2);
    assert.equal(batchRes.data[0].title, 'Session 2');
    assert.equal(batchRes.data[1].title, 'Session 3');

    const renamedRes = await callApi(api, 'PATCH', `/api/v1/attendflow/sessions/${batchRes.data[0].id}`, {
      cookie: authCookie,
      body: { title: 'Discrete Mathematics W1' },
    });
    assert.equal(renamedRes.status, 200);
    assert.equal(renamedRes.data.title, 'Discrete Mathematics W1');

    const markAllRes = await callApi(api, 'POST', `/api/v1/attendflow/sessions/${batchRes.data[0].id}/mark-all-present`, {
      cookie: authCookie,
    });
    assert.equal(markAllRes.status, 200);
    assert.equal(markAllRes.data.length, 2);

    // Reload from disk and verify persistence
    const reloadedApi = createLocalApiHandler({ dbFilePath });
    const me = await callApi(reloadedApi, 'GET', '/api/v1/auth/me', { cookie: authCookie });
    assert.equal(me.status, 200);
    const records = await callApi(reloadedApi, 'GET', `/api/v1/attendflow/sessions/${sessionId}/attendance`, {
      cookie: authCookie,
    });
    assert.equal(records.status, 200);
    assert.equal(records.data.length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('computes weekly/monthly bounds and generates multi-session period CSV matrix', () => {
  const wed = new Date(2026, 11, 16, 14, 0, 0);
  const week = getWeekBounds(wed);
  assert.equal(isWithinBounds(new Date(2026, 11, 14, 0, 0, 0), week), true); // Monday
  assert.equal(isWithinBounds(new Date(2026, 11, 20, 23, 59, 0), week), true); // Sunday
  assert.equal(isWithinBounds(new Date(2026, 11, 21, 0, 0, 1), week), false);

  const month = getMonthBounds('2026-12');
  assert.equal(isWithinBounds(new Date(2026, 11, 31, 23, 0, 0), month), true);
  assert.equal(isWithinBounds(new Date(2027, 0, 1, 0, 0, 0), month), false);

  const students = [
    { studentId: 'E02', studentName: 'Sok Dara' },
    { studentId: 'E01', studentName: 'An Bona' },
  ];
  const sessions = [
    { id: 's2', title: 'Session 2', opensAt: new Date(2026, 11, 16, 8, 0) },
    { id: 's1', title: 'Session 1', opensAt: new Date(2026, 11, 14, 8, 0) },
  ];
  const records = [
    { sessionId: 's1', studentId: 'E01', studentName: 'An Bona', manual: false },
    { sessionId: 's2', studentId: 'E01', studentName: 'An Bona', manual: true },
  ];

  const csv = generatePeriodAttendanceCSV('Week_Dec14', students, sessions, records);
  assert.equal(
    csv.startsWith('\uFEFFNo.,Student ID,Student Name,Session 1 (Dec 14),Session 2 (Dec 16),Present,Not checked in,Rate (%)\r\n'),
    true
  );
  assert.equal(csv.includes('1,E01,An Bona,Present,Present (manual),2,0,100%\r\n'), true);
  assert.equal(csv.endsWith('2,E02,Sok Dara,Not checked in,Not checked in,0,2,0%'), true);
});

test('generates valid ISO/IEC 18004 QR matrices for short codes and full URLs', () => {
  const shortGrid = generateQrMatrix('K7M4P2');
  assert.equal(shortGrid.length, 21); // Version 1
  assert.equal(shortGrid[0][0], true);
  assert.equal(shortGrid[3][3], true);
  assert.equal(shortGrid[1][1], false);
  assert.equal(shortGrid[21 - 8][8], true); // Dark module

  const urlGrid = generateQrMatrix('http://localhost:5173/attend/K7M4P2');
  assert.equal(urlGrid.length, 29); // Version 3 (35 bytes)
  assert.equal(urlGrid[0][28], true); // Top-right finder corner
  assert.equal(urlGrid[28][0], true); // Bottom-left finder corner
  assert.equal(urlGrid[29 - 8][8], true); // Dark module
});

test('supports 6-char join codes, auto-late, excused status, list editing, and backup/restore', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'attendflow-pro-test-'));
  const dbFilePath = path.join(tmpDir, 'attendflow.json');

  const callApi = async (api, method, url, { body, cookie = '' } = {}) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.headers = buildTestHeaders(cookie);
    req.destroy = () => {};
    let statusCode = 200;
    const headers = {};
    let rawBody = '';
    const res = {
      get statusCode() {
        return statusCode;
      },
      set statusCode(v) {
        statusCode = v;
      },
      setHeader(k, v) {
        headers[k.toLowerCase()] = v;
      },
      end(chunk = '') {
        rawBody += String(chunk);
      },
    };
    const p = api.handleHttpRequest(req, res, () => {});
    if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body), 'utf8'));
    req.emit('end');
    await p;
    const setCookie = headers['set-cookie'];
    const nextCookie = Array.isArray(setCookie)
      ? setCookie.map((c) => c.split(';')[0]).join('; ')
      : cookie;
    return {
      status: statusCode,
      data: rawBody ? JSON.parse(rawBody) : null,
      cookie: nextCookie,
    };
  };

  try {
    const api = createLocalApiHandler({ dbFilePath });
    const reg = await callApi(api, 'POST', '/api/v1/auth/register', {
      body: { full_name: 'Prof. Vichka', email: 'vichka@itc.edu.kh', password: 'password123' },
    });
    const cookie = reg.cookie;

    // Create list & update it with PUT
    const listRes = await callApi(api, 'POST', '/api/v1/attendflow/lists', {
      cookie,
      body: {
        name: 'Group A',
        students: [{ student_id: 'E01', student_name: 'Student One' }],
      },
    });
    const updatedList = await callApi(api, 'PUT', `/api/v1/attendflow/lists/${listRes.data.id}`, {
      cookie,
      body: {
        name: 'Group A Updated',
        students: [
          { student_id: 'E01', student_name: 'Student One' },
          { student_id: 'E02', student_name: 'Student Two' },
        ],
      },
    });
    assert.equal(updatedList.status, 200);
    assert.equal(updatedList.data.student_count, 2);

    // Create session opened 20 min ago with 10-min late threshold
    const now = Date.now();
    const sess = await callApi(api, 'POST', '/api/v1/attendflow/sessions', {
      cookie,
      body: {
        title: 'Algorithms',
        class_name: 'Group A Updated',
        opens_at: new Date(now - 20 * 60_000).toISOString(),
        closes_at: new Date(now + 40 * 60_000).toISOString(),
        late_after_minutes: 10,
        roster_list_id: listRes.data.id,
      },
    });
    assert.equal(sess.status, 201);
    assert.equal(sess.data.join_code.length, 6);

    // Student checks in using the 6-character join_code -> auto-marked Late
    const lateCheckIn = await callApi(
      api,
      'POST',
      `/api/v1/attendflow/public/sessions/${sess.data.join_code}/check-in`,
      { body: { student_id: 'e01', student_name: 'Student One' } }
    );
    assert.equal(lateCheckIn.status, 201);
    assert.equal(lateCheckIn.data.status_type, 'late');

    // Teacher marks E02 as Excused
    const excusedRes = await callApi(
      api,
      'POST',
      `/api/v1/attendflow/sessions/${sess.data.id}/manual-check-in`,
      {
        cookie,
        body: { student_id: 'E02', student_name: 'Student Two', status_type: 'excused' },
      }
    );
    assert.equal(excusedRes.status, 201);
    assert.equal(excusedRes.data.status_type, 'excused');

    // Verify 6-column CSV renders Late and Excused
    const csv = generateAttendanceCSV(
      { title: 'Algorithms', className: 'Group A' },
      [
        { studentId: 'E01', studentName: 'Student One', statusType: 'late', submittedAt: new Date(2026, 11, 16, 9, 25) },
        { studentId: 'E02', studentName: 'Student Two', statusType: 'excused', manual: true, submittedAt: new Date(2026, 11, 16, 9, 30) },
      ],
      {
        rosterStudents: [
          { studentId: 'E01', studentName: 'Student One' },
          { studentId: 'E02', studentName: 'Student Two' },
        ],
      }
    );
    assert.equal(csv.includes(',Late\r\n'), true);
    assert.equal(csv.endsWith(',Excused'), true);

    // Backup & Restore into a brand-new DB
    const backup = await callApi(api, 'GET', '/api/v1/attendflow/backup', { cookie });
    assert.equal(backup.status, 200);
    assert.equal(backup.data.sessions.length, 1);

    const dbFile2 = path.join(tmpDir, 'restored.json');
    const api2 = createLocalApiHandler({ dbFilePath: dbFile2 });
    const reg2 = await callApi(api2, 'POST', '/api/v1/auth/register', {
      body: { full_name: 'Prof. Vichka 2', email: 'v2@itc.edu.kh', password: 'password123' },
    });
    const restoreRes = await callApi(api2, 'POST', '/api/v1/attendflow/restore', {
      cookie: reg2.cookie,
      body: backup.data,
    });
    assert.equal(restoreRes.status, 200);
    assert.equal(restoreRes.data.sessions_count, 1);
    assert.equal(restoreRes.data.attendance_count, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('supports admin profile photos and classmate photo lookup and upload on check-in', async () => {
  const samplePhoto1 = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==';
  const samplePhoto2 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

  assert.equal(isValidPhotoUrl(samplePhoto1), true);
  assert.equal(isValidPhotoUrl('javascript:alert(1)'), false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'attendflow-photos-test-'));
  const dbFilePath = path.join(tmpDir, 'attendflow.json');

  const callApi = async (api, method, url, { body, cookie = '' } = {}) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.headers = buildTestHeaders(cookie);
    req.destroy = () => {};
    let statusCode = 200;
    const headers = {};
    let rawBody = '';
    const res = {
      get statusCode() {
        return statusCode;
      },
      set statusCode(v) {
        statusCode = v;
      },
      setHeader(k, v) {
        headers[k.toLowerCase()] = v;
      },
      end(chunk = '') {
        rawBody += String(chunk);
      },
    };
    const p = api.handleHttpRequest(req, res, () => {});
    if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body), 'utf8'));
    req.emit('end');
    await p;
    const setCookie = headers['set-cookie'];
    const nextCookie = Array.isArray(setCookie)
      ? setCookie.map((c) => c.split(';')[0]).join('; ')
      : cookie;
    return {
      status: statusCode,
      data: rawBody ? JSON.parse(rawBody) : null,
      cookie: nextCookie,
    };
  };

  try {
    const api = createLocalApiHandler({ dbFilePath });
    const reg = await callApi(api, 'POST', '/api/v1/auth/register', {
      body: { full_name: 'Admin Vichka', email: 'admin@gicb.edu.kh', password: 'password123' },
    });
    const cookie = reg.cookie;

    // Admin uploads profile photo, then updates display_name without losing photo
    const savedAdminPhoto = await callApi(api, 'PUT', '/api/v1/attendflow/profile', {
      cookie,
      body: { photo_url: samplePhoto1 },
    });
    assert.equal(savedAdminPhoto.status, 200);
    assert.equal(savedAdminPhoto.data.photo_url, samplePhoto1);

    const updatedName = await callApi(api, 'PUT', '/api/v1/attendflow/profile', {
      cookie,
      body: { display_name: 'Admin Soung Vichka', total_expected_students: 32 },
    });
    assert.equal(updatedName.data.photo_url, samplePhoto1);

    // Seed default 32-student list & upload classmate photo for E20240672
    const lists = await callApi(api, 'GET', '/api/v1/attendflow/lists', { cookie });
    const defaultListId = lists.data[0].id;

    const bulkUpload = await callApi(api, 'POST', '/api/v1/attendflow/student-photos/bulk', {
      cookie,
      body: { photos: { e20240672: samplePhoto1 } },
    });
    assert.equal(bulkUpload.status, 200);
    assert.equal(bulkUpload.data.updated_count, 1);

    // Create open session with default 32-student list
    const now = Date.now();
    const sess = await callApi(api, 'POST', '/api/v1/attendflow/sessions', {
      cookie,
      body: {
        title: 'GICB Session',
        class_name: 'I3-GIC',
        opens_at: new Date(now - 60_000).toISOString(),
        closes_at: new Date(now + 3600_000).toISOString(),
        roster_list_id: defaultListId,
      },
    });

    // When classmate enters ID E20240672, lookup returns their photo immediately
    const lookup = await callApi(
      api,
      'GET',
      `/api/v1/attendflow/public/sessions/${sess.data.join_code}/students/e20240672`
    );
    assert.equal(lookup.status, 200);
    assert.equal(lookup.data.student_name, 'SOUNG VICHKA');
    assert.equal(lookup.data.photo_url, samplePhoto1);

    // Classmate updates their own photo from the check-in screen
    const selfPhoto = await callApi(
      api,
      'PUT',
      `/api/v1/attendflow/public/sessions/${sess.data.join_code}/students/e20240672/photo`,
      { body: { photo_url: samplePhoto2 } }
    );
    assert.equal(selfPhoto.status, 200);
    assert.equal(selfPhoto.data.photo_url, samplePhoto2);

    // Check-in record carries the updated photo_url
    const checkIn = await callApi(
      api,
      'POST',
      `/api/v1/attendflow/public/sessions/${sess.data.join_code}/check-in`,
      { body: { student_id: 'e20240672', student_name: 'SOUNG VICHKA' } }
    );
    assert.equal(checkIn.status, 201);
    assert.equal(checkIn.data.photo_url, samplePhoto2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('provisions 32 classmate accounts with ID password, Gmail linking, session check-in, and history', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'attendflow-classmates-test-'));
  const dbFilePath = path.join(tmpDir, 'attendflow.json');

  const callApi = async (api, method, url, { body, cookie = '' } = {}) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.headers = buildTestHeaders(cookie);
    req.destroy = () => {};
    let statusCode = 200;
    const headers = {};
    let rawBody = '';
    const res = {
      get statusCode() {
        return statusCode;
      },
      set statusCode(v) {
        statusCode = v;
      },
      setHeader(k, v) {
        headers[k.toLowerCase()] = v;
      },
      end(chunk = '') {
        rawBody += String(chunk);
      },
    };
    const p = api.handleHttpRequest(req, res, () => {});
    if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body), 'utf8'));
    req.emit('end');
    await p;
    const setCookie = headers['set-cookie'];
    const nextCookie = Array.isArray(setCookie)
      ? setCookie.map((c) => c.split(';')[0]).join('; ')
      : cookie;
    return {
      status: statusCode,
      data: rawBody ? JSON.parse(rawBody) : null,
      cookie: nextCookie,
    };
  };

  try {
    const api = createLocalApiHandler({ dbFilePath });

    // 1. Classmate logs in immediately with Student ID as both ID and password (case-insensitive)
    const badLogin = await callApi(api, 'POST', '/api/v1/student/auth/login', {
      body: { login_id: 'e20240672', password: 'wrongpassword' },
    });
    assert.equal(badLogin.status, 401);

    const loginById = await callApi(api, 'POST', '/api/v1/student/auth/login', {
      body: { login_id: 'e20240672', password: 'e20240672' },
    });
    assert.equal(loginById.status, 200);
    assert.equal(loginById.data.student.student_id, 'E20240672');
    assert.equal(loginById.data.student.student_name, 'SOUNG VICHKA');
    const studentCookie = loginById.cookie;

    // 2. Classmate sets their new Gmail address (with current password verification), then logs in using their new Gmail!
    const updatedGmail = await callApi(api, 'PUT', '/api/v1/student/profile', {
      cookie: studentCookie,
      body: { email: 'soungvichka58@gmail.com', current_password: 'e20240672' },
    });
    assert.equal(updatedGmail.status, 200);
    assert.equal(updatedGmail.data.email, 'soungvichka58@gmail.com');

    const loginByGmail = await callApi(api, 'POST', '/api/v1/student/auth/login', {
      body: { login_id: 'soungvichka58@gmail.com', password: 'E20240672' },
    });
    assert.equal(loginByGmail.status, 200);
    assert.equal(loginByGmail.data.student.student_id, 'E20240672');

    // 3. Admin creates two sessions; classmate views them & submits attendance for Lecture 1
    const adminReg = await callApi(api, 'POST', '/api/v1/auth/register', {
      body: { full_name: 'Admin', email: 'admin@gicb.edu.kh', password: 'password123' },
    });
    const adminCookie = adminReg.cookie;
    const lists = await callApi(api, 'GET', '/api/v1/attendflow/lists', { cookie: adminCookie });
    const defaultListId = lists.data[0].id;

    const now = Date.now();
    const s1 = await callApi(api, 'POST', '/api/v1/attendflow/sessions', {
      cookie: adminCookie,
      body: {
        title: 'Lecture 1',
        class_name: 'GICB',
        opens_at: new Date(now - 60_000).toISOString(),
        closes_at: new Date(now + 3600_000).toISOString(),
        roster_list_id: defaultListId,
      },
    });
    const s2 = await callApi(api, 'POST', '/api/v1/attendflow/sessions', {
      cookie: adminCookie,
      body: {
        title: 'Lecture 2',
        class_name: 'GICB',
        opens_at: new Date(now - 7200_000).toISOString(),
        closes_at: new Date(now - 3600_000).toISOString(),
        roster_list_id: defaultListId,
      },
    });
    assert.equal(s1.status, 201);
    assert.equal(s2.status, 201);

    const submitFromAccount = await callApi(
      api,
      'POST',
      `/api/v1/student/sessions/${s1.data.id}/check-in`,
      { cookie: loginByGmail.cookie }
    );
    assert.equal(submitFromAccount.status, 201);
    assert.equal(submitFromAccount.data.student_id, 'E20240672');

    // 4. Classmate sees session-by-session history (Lecture 1 Present, Lecture 2 null)
    const historyRes = await callApi(api, 'GET', '/api/v1/student/sessions', {
      cookie: loginByGmail.cookie,
    });
    assert.equal(historyRes.status, 200);
    assert.equal(historyRes.data.sessions.length, 2);
    const lec1 = historyRes.data.sessions.find((x) => x.id === s1.data.id);
    const lec2 = historyRes.data.sessions.find((x) => x.id === s2.data.id);
    assert.equal(lec1.my_attendance.status_type, 'present');
    assert.equal(lec2.my_attendance, null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('enforces anti-proxy device lock, classmate leave request approval to Excused, and cloud DB status', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'attendflow-upgrades-test-'));
  const dbFilePath = path.join(tmpDir, 'attendflow.json');

  const mergeCookies = (existingCookie, setCookieHeader) => {
    const map = new Map();
    for (const part of String(existingCookie || '').split(';')) {
      const idx = part.indexOf('=');
      if (idx > 0) map.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
    }
    if (Array.isArray(setCookieHeader)) {
      for (const item of setCookieHeader) {
        const kv = item.split(';')[0];
        const idx = kv.indexOf('=');
        if (idx > 0) {
          const k = kv.slice(0, idx).trim();
          const v = kv.slice(idx + 1).trim();
          if (v) map.set(k, v);
          else map.delete(k);
        }
      }
    }
    return Array.from(map.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  };

  const callApi = async (api, method, url, { body, cookie = '' } = {}) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.headers = buildTestHeaders(cookie);
    req.destroy = () => {};
    let statusCode = 200;
    const headers = {};
    let rawBody = '';
    const res = {
      get statusCode() {
        return statusCode;
      },
      set statusCode(v) {
        statusCode = v;
      },
      setHeader(k, v) {
        headers[k.toLowerCase()] = v;
      },
      end(chunk = '') {
        rawBody += String(chunk);
      },
    };
    const p = api.handleHttpRequest(req, res, () => {});
    if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body), 'utf8'));
    req.emit('end');
    await p;
    return {
      status: statusCode,
      data: rawBody ? JSON.parse(rawBody) : null,
      cookie: mergeCookies(cookie, headers['set-cookie']),
    };
  };

  try {
    const api = createLocalApiHandler({ dbFilePath, cloudEnv: {} });

    // Register Admin & create open session with default 32-classmate list
    const adminReg = await callApi(api, 'POST', '/api/v1/auth/register', {
      body: { full_name: 'Admin GICB', email: 'admin@gicb.edu.kh', password: 'password123' },
    });
    const adminCookie = adminReg.cookie;

    // Cloud storage status defaults to local_only when env vars are unset
    const stStatus = await callApi(api, 'GET', '/api/v1/attendflow/storage-status', {
      cookie: adminCookie,
    });
    assert.equal(stStatus.status, 200);
    assert.equal(stStatus.data.provider, 'local_only');
    assert.equal(stStatus.data.cloud_configured, false);

    const lists = await callApi(api, 'GET', '/api/v1/attendflow/lists', { cookie: adminCookie });
    const listId = lists.data[0].id;
    const now = Date.now();

    const sess = await callApi(api, 'POST', '/api/v1/attendflow/sessions', {
      cookie: adminCookie,
      body: {
        title: 'Software Engineering W4',
        class_name: 'GICB',
        opens_at: new Date(now - 60_000).toISOString(),
        closes_at: new Date(now + 3600_000).toISOString(),
        roster_list_id: listId,
        prevent_buddy_checkin: true,
      },
    });
    assert.equal(sess.status, 201);
    assert.equal(sess.data.prevent_buddy_checkin, true);

    // 1. Anti-Proxy ("Buddy Check-In") Test on same phone browser:
    // Student A (E20240672) logs in and checks in on phoneCookie
    const loginA = await callApi(api, 'POST', '/api/v1/student/auth/login', {
      body: { login_id: 'E20240672', password: 'E20240672' },
    });
    assert.equal(loginA.status, 200);
    let phoneCookie = loginA.cookie;
    assert.equal(phoneCookie.includes('attendflow_device_id='), true);

    const checkInA = await callApi(
      api,
      'POST',
      `/api/v1/student/sessions/${sess.data.id}/check-in`,
      { cookie: phoneCookie, body: { device_token: 'dev_samephone123456789' } }
    );
    assert.equal(checkInA.status, 201);
    phoneCookie = checkInA.cookie;

    // Student A logs out on that phone, and Friend B (E20240435) logs in on the SAME phone
    const logoutA = await callApi(api, 'POST', '/api/v1/student/auth/logout', {
      cookie: phoneCookie,
    });
    assert.equal(logoutA.status, 204);
    phoneCookie = logoutA.cookie;
    // Device cookie remains intact across student logout
    assert.equal(phoneCookie.includes('attendflow_device_id='), true);

    const loginB = await callApi(api, 'POST', '/api/v1/student/auth/login', {
      cookie: phoneCookie,
      body: { login_id: 'E20240435', password: 'E20240435' },
    });
    assert.equal(loginB.status, 200);
    phoneCookie = loginB.cookie;

    // Friend B tries to submit attendance from Student A's phone -> BLOCKED 403!
    const buddyAttempt = await callApi(
      api,
      'POST',
      `/api/v1/student/sessions/${sess.data.id}/check-in`,
      { cookie: phoneCookie, body: { device_token: 'dev_samephone123456789' } }
    );
    assert.equal(buddyAttempt.status, 403);
    assert.equal(buddyAttempt.data.error.code, 'device_already_used');

    // Public QR form on the same phone is ALSO blocked for Friend B
    const buddyPublicAttempt = await callApi(
      api,
      'POST',
      `/api/v1/attendflow/public/sessions/${sess.data.join_code}/check-in`,
      {
        cookie: phoneCookie,
        body: { student_id: 'E20240435', device_token: 'dev_samephone123456789' },
      }
    );
    assert.equal(buddyPublicAttempt.status, 403);
    assert.equal(buddyPublicAttempt.data.error.code, 'device_already_used');

    // 2. Leave / Permission Request Workflow:
    // Classmate C (E20241358) logs in on their own phone and submits a Sick Leave request
    const loginC = await callApi(api, 'POST', '/api/v1/student/auth/login', {
      body: { login_id: 'E20241358', password: 'E20241358' },
    });
    assert.equal(loginC.status, 200);
    const cookieC = loginC.cookie;

    const leaveSubmit = await callApi(
      api,
      'POST',
      `/api/v1/student/sessions/${sess.data.id}/leave-request`,
      {
        cookie: cookieC,
        body: {
          reason_type: 'sick',
          reason_text: 'Hospital visit for dengue fever checkup',
        },
      }
    );
    assert.equal(leaveSubmit.status, 201);
    assert.equal(leaveSubmit.data.status, 'pending');

    // Admin sees pending leave request in inbox and approves it
    const adminInbox = await callApi(api, 'GET', '/api/v1/attendflow/leave-requests', {
      cookie: adminCookie,
    });
    assert.equal(adminInbox.status, 200);
    assert.equal(adminInbox.data.length, 1);
    assert.equal(adminInbox.data[0].student_id, 'E20241358');

    const approvedRes = await callApi(
      api,
      'PATCH',
      `/api/v1/attendflow/leave-requests/${leaveSubmit.data.id}`,
      {
        cookie: adminCookie,
        body: { status: 'approved', reviewer_note: 'Get well soon!' },
      }
    );
    assert.equal(approvedRes.status, 200);
    assert.equal(approvedRes.data.leave_request.status, 'approved');
    assert.equal(approvedRes.data.attendance_record.status_type, 'excused');

    // Classmate C now sees both Excused attendance and Approved leave request on their session history!
    const historyC = await callApi(api, 'GET', '/api/v1/student/sessions', {
      cookie: cookieC,
    });
    assert.equal(historyC.status, 200);
    const cSess = historyC.data.sessions.find((x) => x.id === sess.data.id);
    assert.equal(cSess.my_attendance.status_type, 'excused');
    assert.equal(cSess.my_leave_request.status, 'approved');
    assert.equal(cSess.my_leave_request.reviewer_note, 'Get well soon!');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('auto-detects Telegram class group, auto-announces new open sessions, and posts attendance summaries', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'attendflow-telegram-test-'));
  const dbFilePath = path.join(tmpDir, 'attendflow.json');

  const sentMessages = [];
  const fakeTelegramFetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : {};
    if (url.endsWith('/getMe')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          result: { id: 998877, username: 'gicb_class_bot', first_name: 'GICB Class Bot' },
        }),
      };
    }
    if (url.endsWith('/getUpdates')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          result: [
            {
              update_id: 1,
              message: {
                chat: { id: -10055667788, title: 'GICB Year 3 Official Group', type: 'supergroup' },
                text: '/start',
              },
            },
          ],
        }),
      };
    }
    if (url.endsWith('/sendMessage')) {
      sentMessages.push(body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          result: { message_id: sentMessages.length, chat: { id: body.chat_id } },
        }),
      };
    }
    return {
      ok: false,
      status: 404,
      json: async () => ({ ok: false, description: 'Unknown Telegram method' }),
    };
  };

  const callApi = async (api, method, url, { body, cookie = '' } = {}) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.headers = buildTestHeaders(cookie);
    req.destroy = () => {};
    let statusCode = 200;
    const headers = {};
    let rawBody = '';
    const res = {
      get statusCode() {
        return statusCode;
      },
      set statusCode(v) {
        statusCode = v;
      },
      setHeader(k, v) {
        headers[k.toLowerCase()] = v;
      },
      end(chunk = '') {
        rawBody += String(chunk);
      },
    };
    const p = api.handleHttpRequest(req, res, () => {});
    if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body), 'utf8'));
    req.emit('end');
    await p;
    const setCookie = headers['set-cookie'];
    const nextCookie = Array.isArray(setCookie)
      ? setCookie.map((c) => c.split(';')[0]).join('; ')
      : cookie;
    return {
      status: statusCode,
      data: rawBody ? JSON.parse(rawBody) : null,
      cookie: nextCookie,
    };
  };

  try {
    const api = createLocalApiHandler({
      dbFilePath,
      cloudEnv: {},
      telegramFetch: fakeTelegramFetch,
    });

    const adminReg = await callApi(api, 'POST', '/api/v1/auth/register', {
      body: { full_name: 'Admin GICB', email: 'admin@gicb.edu.kh', password: 'password123' },
    });
    const adminCookie = adminReg.cookie;

    // 1. Detect class Telegram group from @BotFather token
    const detected = await callApi(api, 'POST', '/api/v1/attendflow/telegram/detect-chats', {
      cookie: adminCookie,
      body: { bot_token: '123456789:ABCDEF_test_secret_token_9876' },
    });
    assert.equal(detected.status, 200);
    assert.equal(detected.data.bot.username, 'gicb_class_bot');
    assert.equal(detected.data.chats.length, 1);
    assert.equal(detected.data.chats[0].chat_id, '-10055667788');
    assert.equal(detected.data.chats[0].title, 'GICB Year 3 Official Group');

    // 2. Save Telegram configuration & verify Bot Token is masked on GET
    const savedTg = await callApi(api, 'PUT', '/api/v1/attendflow/telegram', {
      cookie: adminCookie,
      body: {
        enabled: true,
        bot_token: '123456789:ABCDEF_test_secret_token_9876',
        chat_id: '-10055667788',
        chat_title: 'GICB Year 3 Official Group',
        public_base_url: 'https://gicb-attendance.onrender.com',
        auto_notify_open: true,
        auto_notify_close: false,
        include_absent_names: false,
      },
    });
    assert.equal(savedTg.status, 200);
    assert.equal(savedTg.data.configured, true);
    assert.equal(savedTg.data.has_bot_token, true);
    assert.equal(savedTg.data.bot_username, 'gicb_class_bot');
    assert.equal(savedTg.data.bot_token_masked.includes('••••••••'), true);

    // 3. Send test message
    const testMsg = await callApi(api, 'POST', '/api/v1/attendflow/telegram/test', {
      cookie: adminCookie,
    });
    assert.equal(testMsg.status, 200);
    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].chat_id, '-10055667788');
    assert.equal(sentMessages[0].text.includes('GICB Attendance Bot Connected'), true);

    // 4. Creating an open session automatically posts announcement + inline buttons to Telegram
    const lists = await callApi(api, 'GET', '/api/v1/attendflow/lists', { cookie: adminCookie });
    const listId = lists.data[0].id;
    const now = Date.now();
    const sess = await callApi(api, 'POST', '/api/v1/attendflow/sessions', {
      cookie: adminCookie,
      body: {
        title: 'Computer Networks Lecture 5',
        class_name: 'GICB',
        opens_at: new Date(now - 60_000).toISOString(),
        closes_at: new Date(now + 3600_000).toISOString(),
        roster_list_id: listId,
      },
    });
    assert.equal(sess.status, 201);
    assert.equal(sess.data.telegram_notified, true);
    assert.equal(sentMessages.length, 2);
    assert.equal(sentMessages[1].text.includes('Computer Networks Lecture 5'), true);
    assert.equal(
      sentMessages[1].text.includes('https://gicb-attendance.onrender.com/student'),
      true
    );
    assert.equal(Array.isArray(sentMessages[1].reply_markup.inline_keyboard), true);

    // 5. Post session attendance summary to Telegram
    await callApi(
      api,
      'POST',
      `/api/v1/attendflow/sessions/${sess.data.id}/manual-check-in`,
      {
        cookie: adminCookie,
        body: { student_id: 'E20240672', student_name: 'SOUNG VICHKA', status_type: 'present' },
      }
    );
    const summaryRes = await callApi(
      api,
      'POST',
      `/api/v1/attendflow/sessions/${sess.data.id}/notify-telegram`,
      {
        cookie: adminCookie,
        body: { kind: 'summary' },
      }
    );
    assert.equal(summaryRes.status, 200);
    assert.equal(sentMessages.length, 3);
    assert.equal(sentMessages[2].text.includes('Attendance Summary'), true);
    assert.equal(sentMessages[2].text.includes('(1 / 32)'), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('enforces CSRF tokens, login rate limiting, admin registration lock, and student password verification', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'attendflow-security-test-'));
  const dbFilePath = path.join(tmpDir, 'attendflow.json');

  const callSecApi = async (
    api,
    method,
    url,
    { body, cookie = '', omitCsrf = false, customHeaders = {} } = {}
  ) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    const baseHeaders = buildTestHeaders(cookie, customHeaders);
    if (omitCsrf) delete baseHeaders['x-csrf-token'];
    req.headers = baseHeaders;
    req.destroy = () => {};
    let statusCode = 200;
    const headers = {};
    let rawBody = '';
    const res = {
      get statusCode() {
        return statusCode;
      },
      set statusCode(v) {
        statusCode = v;
      },
      setHeader(k, v) {
        headers[k.toLowerCase()] = v;
      },
      end(chunk = '') {
        rawBody += String(chunk);
      },
    };
    const p = api.handleHttpRequest(req, res, () => {});
    if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body), 'utf8'));
    req.emit('end');
    await p;
    const setCookie = headers['set-cookie'];
    const nextCookie = Array.isArray(setCookie)
      ? setCookie.map((c) => c.split(';')[0]).join('; ')
      : cookie;
    return {
      status: statusCode,
      data: rawBody ? JSON.parse(rawBody) : null,
      cookie: nextCookie,
    };
  };

  try {
    const api = createLocalApiHandler({
      dbFilePath,
      cloudEnv: {},
      adminInviteCode: 'GICB-INVITE-2026',
    });

    // 1. First Admin registers without needing invite code
    const firstAdmin = await callSecApi(api, 'POST', '/api/v1/auth/register', {
      body: { full_name: 'Primary Admin', email: 'admin1@gicb.edu.kh', password: 'password123' },
    });
    assert.equal(firstAdmin.status, 201);

    // 2. Second public Admin registration is locked without valid invite_code
    const blockedSecond = await callSecApi(api, 'POST', '/api/v1/auth/register', {
      body: { full_name: 'Intruder', email: 'hacker@gicb.edu.kh', password: 'password123' },
    });
    assert.equal(blockedSecond.status, 403);
    assert.equal(blockedSecond.data.error.code, 'registration_locked');

    // Valid invite_code allows authorized co-admin registration
    const validCoAdmin = await callSecApi(api, 'POST', '/api/v1/auth/register', {
      body: {
        full_name: 'Co-Admin',
        email: 'admin2@gicb.edu.kh',
        password: 'password123',
        invite_code: 'GICB-INVITE-2026',
      },
    });
    assert.equal(validCoAdmin.status, 201);

    // 3. CSRF enforcement on authenticated state-changing requests
    const missingCsrf = await callSecApi(api, 'PUT', '/api/v1/attendflow/profile', {
      cookie: firstAdmin.cookie,
      omitCsrf: true,
      body: { display_name: 'Forged Name' },
    });
    assert.equal(missingCsrf.status, 403);
    assert.equal(missingCsrf.data.error.code, 'csrf_invalid');

    const mismatchedCsrf = await callSecApi(api, 'PUT', '/api/v1/attendflow/profile', {
      cookie: firstAdmin.cookie,
      customHeaders: { 'x-csrf-token': 'wrong_token_value' },
      body: { display_name: 'Forged Name' },
    });
    assert.equal(mismatchedCsrf.status, 403);
    assert.equal(mismatchedCsrf.data.error.code, 'csrf_invalid');

    const validCsrf = await callSecApi(api, 'PUT', '/api/v1/attendflow/profile', {
      cookie: firstAdmin.cookie,
      body: { display_name: 'Verified Admin' },
    });
    assert.equal(validCsrf.status, 200);
    assert.equal(validCsrf.data.display_name, 'Verified Admin');

    // 4. Student profile requires current_password and strong 8+ char password != Student ID
    const stLogin = await callSecApi(api, 'POST', '/api/v1/student/auth/login', {
      body: { login_id: 'E20240672', password: 'E20240672' },
    });
    assert.equal(stLogin.status, 200);

    const noCurrentPw = await callSecApi(api, 'PUT', '/api/v1/student/profile', {
      cookie: stLogin.cookie,
      body: { email: 'vichka@gmail.com' },
    });
    assert.equal(noCurrentPw.status, 401);
    assert.equal(noCurrentPw.data.error.code, 'invalid_current_password');

    const sameAsIdPw = await callSecApi(api, 'PUT', '/api/v1/student/profile', {
      cookie: stLogin.cookie,
      body: { current_password: 'E20240672', new_password: 'E20240672' },
    });
    assert.equal(sameAsIdPw.status, 400);
    assert.equal(sameAsIdPw.data.error.code, 'weak_password');

    const shortPw = await callSecApi(api, 'PUT', '/api/v1/student/profile', {
      cookie: stLogin.cookie,
      body: { current_password: 'E20240672', new_password: 'short1' },
    });
    assert.equal(shortPw.status, 400);
    assert.equal(shortPw.data.error.code, 'weak_password');

    const strongPw = await callSecApi(api, 'PUT', '/api/v1/student/profile', {
      cookie: stLogin.cookie,
      body: {
        current_password: 'E20240672',
        email: 'vichka@gmail.com',
        new_password: 'StrongPassword2026!',
      },
    });
    assert.equal(strongPw.status, 200);
    assert.equal(strongPw.data.has_custom_password, true);

    // 5. Brute-force login rate limit blocks 6th attempt from an IP with 429
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const res = await callSecApi(api, 'POST', '/api/v1/auth/login', {
        customHeaders: { 'x-forwarded-for': '203.0.113.99' },
        body: { email: 'admin1@gicb.edu.kh', password: 'wrongpassword' },
      });
      assert.equal(res.status, 401);
    }
    const sixthAttempt = await callSecApi(api, 'POST', '/api/v1/auth/login', {
      customHeaders: { 'x-forwarded-for': '203.0.113.99' },
      body: { email: 'admin1@gicb.edu.kh', password: 'password123' },
    });
    assert.equal(sixthAttempt.status, 429);
    assert.equal(sixthAttempt.data.error.code, 'too_many_attempts');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
