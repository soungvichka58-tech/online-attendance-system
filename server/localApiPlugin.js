import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { cleanText, isValidStudentId, normalizeStudentId } from '../src/utils/roster.js';
import { checkStudentLocation } from '../src/utils/location.js';
import { DEFAULT_CLASS_LIST_NAME, DEFAULT_CLASS_STUDENTS } from '../src/data/defaultClassRoster.js';

const SESSION_COOKIE = 'attendflow_session';
const CSRF_COOKIE = 'csrf_token';
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const JOIN_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const generateUniqueJoinCode = (existingSessions) => {
  const taken = new Set(existingSessions.map((s) => s.join_code).filter(Boolean));
  for (let attempt = 0; attempt < 50; attempt += 1) {
    let code = '';
    for (let i = 0; i < 6; i += 1) {
      code += JOIN_CODE_CHARS[crypto.randomInt(0, JOIN_CODE_CHARS.length)];
    }
    if (!taken.has(code)) return code;
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase();
};

const defaultDb = () => ({
  users: [],
  sessionsByToken: {},
  profiles: {},
  seededDefaultLists: {},
  lists: [],
  attendanceSessions: [],
  attendanceRecords: [],
});

export function createAttendFlowStore(dbFilePath) {
  let state = defaultDb();

  const load = () => {
    if (!dbFilePath || !fs.existsSync(dbFilePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(dbFilePath, 'utf8'));
      state = { ...defaultDb(), ...parsed };
    } catch (err) {
      console.warn('[attendflow-local] Could not parse existing DB file, starting fresh:', err.message);
    }
  };

  const save = () => {
    if (!dbFilePath) return;
    fs.mkdirSync(path.dirname(dbFilePath), { recursive: true });
    const tmpFile = `${dbFilePath}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmpFile, dbFilePath);
  };

  load();

  return {
    get state() {
      return state;
    },
    save,
  };
}

const hashPassword = (password, salt = crypto.randomBytes(16).toString('hex')) => {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
};

const verifyPassword = (password, stored) => {
  const [salt, expectedHex] = String(stored || '').split(':');
  if (!salt || !expectedHex) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
};

const parseCookies = (cookieHeader) => {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
};

const computePublicSessionStatus = (session) => {
  if (session.status === 'closed') return 'closed';
  const now = Date.now();
  const opensAt = new Date(session.opens_at).getTime();
  const closesAt = new Date(session.closes_at).getTime();
  if (now < opensAt) return 'scheduled';
  if (now > closesAt) return 'expired';
  return 'open';
};

const encodeWsFrame = (opcode, payloadBuffer) => {
  const len = payloadBuffer.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuffer]);
};

const encodeWsCloseFrame = (code) => {
  const payload = Buffer.alloc(2);
  payload.writeUInt16BE(code, 0);
  return encodeWsFrame(0x08, payload);
};

export function createLocalApiHandler({ dbFilePath } = {}) {
  const store = createAttendFlowStore(dbFilePath);
  const wsClientsByUser = new Map(); // userId -> Set<net.Socket>

  const broadcastToUser = (userId, type, data) => {
    const sockets = wsClientsByUser.get(userId);
    if (!sockets || sockets.size === 0) return;
    const payload = Buffer.from(JSON.stringify({ type, data }), 'utf8');
    const frame = encodeWsFrame(0x01, payload);
    for (const socket of sockets) {
      if (socket.destroyed) {
        sockets.delete(socket);
      } else {
        try {
          socket.write(frame);
        } catch {
          sockets.delete(socket);
        }
      }
    }
  };

  const getAuthenticatedUser = (req) => {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE];
    if (!token) return null;
    const userId = store.state.sessionsByToken[token];
    if (!userId) return null;
    return store.state.users.find((u) => u.id === userId) || null;
  };

  const setSessionCookies = (res, userId) => {
    const sessionToken = crypto.randomBytes(24).toString('hex');
    const csrfToken = crypto.randomBytes(16).toString('hex');
    store.state.sessionsByToken[sessionToken] = userId;
    store.save();
    res.setHeader('Set-Cookie', [
      `${SESSION_COOKIE}=${encodeURIComponent(sessionToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`,
      `${CSRF_COOKIE}=${encodeURIComponent(csrfToken)}; Path=/; SameSite=Lax; Max-Age=2592000`,
    ]);
  };

  const clearSessionCookies = (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE];
    if (token && store.state.sessionsByToken[token]) {
      delete store.state.sessionsByToken[token];
      store.save();
    }
    res.setHeader('Set-Cookie', [
      `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
      `${CSRF_COOKIE}=; Path=/; SameSite=Lax; Max-Age=0`,
    ]);
  };

  const sendJson = (res, status, data) => {
    const body = JSON.stringify(data);
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(body);
  };

  const sendError = (res, status, code, message, details) => {
    sendJson(res, status, {
      error: {
        code,
        message,
        ...(details ? { details } : {}),
      },
    });
  };

  const readJsonBody = (req) =>
    new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > 6 * 1024 * 1024) {
          reject(new Error('Request payload too large.'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (chunks.length === 0) {
          resolve({});
          return;
        }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(new Error('Invalid JSON payload.'));
        }
      });
      req.on('error', reject);
    });

  const ensureSessionJoinCode = (session) => {
    if (!session.join_code) {
      session.join_code = generateUniqueJoinCode(store.state.attendanceSessions);
      store.save();
    }
    return session.join_code;
  };

  const findSessionByIdOrCode = (idOrCode) => {
    const raw = String(idOrCode || '').trim();
    const upper = raw.toUpperCase();
    return (
      store.state.attendanceSessions.find(
        (s) => s.id === raw || (s.join_code && s.join_code.toUpperCase() === upper)
      ) || null
    );
  };

  const formatSessionResponse = (session) => {
    const joinCode = ensureSessionJoinCode(session);
    const attendanceCount = store.state.attendanceRecords.filter(
      (r) => r.session_id === session.id
    ).length;
    return {
      id: session.id,
      join_code: joinCode,
      title: session.title,
      class_name: session.class_name,
      expected_students: session.expected_students,
      opens_at: session.opens_at,
      closes_at: session.closes_at,
      status: session.status,
      created_at: session.created_at,
      late_after_minutes: session.late_after_minutes ?? null,
      requires_roster: Boolean(session.requires_roster),
      roster_count: session.roster_count ?? 0,
      roster_list_id: session.roster_list_id ?? null,
      roster_list_name: session.roster_list_name ?? null,
      requires_location: Boolean(session.requires_location),
      location: session.location ?? null,
      radius_meters: session.radius_meters ?? null,
      attendance_count: attendanceCount,
    };
  };

  const formatListSummary = (list, includeAllStudents = false) => {
    const sessionCount = store.state.attendanceSessions.filter(
      (s) => s.teacher_id === list.teacher_id && s.roster_list_id === list.id
    ).length;
    return {
      id: list.id,
      name: list.name,
      student_count: list.students.length,
      created_at: list.created_at,
      preview: list.students.slice(0, 5),
      ...(includeAllStudents ? { students: list.students } : {}),
      session_count: sessionCount,
    };
  };

  const resolveSessionRosterStudents = (session) => {
    if (!session.requires_roster) return null;
    if (session.roster_list_id) {
      const liveList = store.state.lists.find((l) => l.id === session.roster_list_id);
      if (liveList) return liveList.students;
    }
    return Array.isArray(session.roster_snapshot) ? session.roster_snapshot : null;
  };

  const handleHttpRequest = async (req, res, next) => {
    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const pathname = parsedUrl.pathname;

    if (!pathname.startsWith('/api/')) {
      return next?.();
    }

    const method = (req.method || 'GET').toUpperCase();

    try {
      // --- AUTH ROUTES ---
      if (pathname === '/api/v1/auth/me' && method === 'GET') {
        const user = getAuthenticatedUser(req);
        if (!user) return sendError(res, 401, 'unauthorized', 'Not signed in.');
        return sendJson(res, 200, { id: user.id, email: user.email, full_name: user.full_name });
      }

      if (pathname === '/api/v1/auth/refresh' && method === 'POST') {
        const user = getAuthenticatedUser(req);
        if (!user) return sendError(res, 401, 'unauthorized', 'Session expired.');
        return sendJson(res, 200, {
          user: { id: user.id, email: user.email, full_name: user.full_name },
        });
      }

      if (pathname === '/api/v1/auth/register' && method === 'POST') {
        const body = await readJsonBody(req);
        const email = String(body.email || '').trim().toLowerCase();
        const fullName = cleanText(body.full_name || '');
        const password = String(body.password || '');

        if (!email || !email.includes('@')) {
          return sendError(res, 400, 'invalid_email', 'Please enter a valid email address.');
        }
        if (fullName.length < 2) {
          return sendError(res, 400, 'invalid_name', 'Full name must be at least 2 characters.');
        }
        if (password.length < 8) {
          return sendError(res, 400, 'weak_password', 'Password must be at least 8 characters.');
        }
        if (store.state.users.some((u) => u.email === email)) {
          return sendError(res, 409, 'email_taken', 'This email is already registered.');
        }

        const user = {
          id: crypto.randomUUID(),
          email,
          full_name: fullName,
          password_hash: hashPassword(password),
          created_at: new Date().toISOString(),
        };
        store.state.users.push(user);
        store.state.profiles[user.id] = {
          display_name: fullName,
          total_expected_students: 40,
        };
        setSessionCookies(res, user.id);
        return sendJson(res, 201, {
          user: { id: user.id, email: user.email, full_name: user.full_name },
        });
      }

      if (pathname === '/api/v1/auth/login' && method === 'POST') {
        const body = await readJsonBody(req);
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        const user = store.state.users.find((u) => u.email === email);
        if (!user || !verifyPassword(password, user.password_hash)) {
          return sendError(res, 401, 'invalid_credentials', 'Invalid email or password.');
        }
        setSessionCookies(res, user.id);
        return sendJson(res, 200, {
          user: { id: user.id, email: user.email, full_name: user.full_name },
        });
      }

      if (pathname === '/api/v1/auth/logout' && method === 'POST') {
        clearSessionCookies(req, res);
        res.statusCode = 204;
        return res.end();
      }

      // --- PUBLIC STUDENT CHECK-IN ROUTES ---
      const pubSessionMatch = pathname.match(/^\/api\/v1\/attendflow\/public\/sessions\/([^/]+)$/);
      if (pubSessionMatch && method === 'GET') {
        const sessionKey = decodeURIComponent(pubSessionMatch[1]);
        const session = findSessionByIdOrCode(sessionKey);
        if (!session) return sendError(res, 404, 'not_found', 'Attendance session not found.');
        return sendJson(res, 200, {
          id: session.id,
          join_code: ensureSessionJoinCode(session),
          title: session.title,
          class_name: session.class_name,
          opens_at: session.opens_at,
          closes_at: session.closes_at,
          status: computePublicSessionStatus(session),
          late_after_minutes: session.late_after_minutes ?? null,
          requires_roster: Boolean(session.requires_roster),
          requires_location: Boolean(session.requires_location),
          location: session.location ?? null,
          radius_meters: session.radius_meters ?? null,
        });
      }

      const pubLookupMatch = pathname.match(
        /^\/api\/v1\/attendflow\/public\/sessions\/([^/]+)\/students\/([^/]+)$/
      );
      if (pubLookupMatch && method === 'GET') {
        const sessionKey = decodeURIComponent(pubLookupMatch[1]);
        const studentId = normalizeStudentId(decodeURIComponent(pubLookupMatch[2]));
        const session = findSessionByIdOrCode(sessionKey);
        if (!session) return sendError(res, 404, 'not_found', 'Attendance session not found.');

        const pubStatus = computePublicSessionStatus(session);
        if (pubStatus !== 'open') {
          return sendError(
            res,
            403,
            pubStatus === 'closed' ? 'session_closed' : 'session_not_open',
            'This attendance session is not open.'
          );
        }

        const roster = resolveSessionRosterStudents(session);
        if (!roster) {
          return sendError(res, 404, 'not_on_list', 'This session does not use a class list.');
        }
        const found = roster.find((s) => normalizeStudentId(s.student_id) === studentId);
        if (!found) {
          return sendError(res, 404, 'not_on_list', `Student ID "${studentId}" is not on the class list.`);
        }
        return sendJson(res, 200, found);
      }

      const pubCheckInMatch = pathname.match(
        /^\/api\/v1\/attendflow\/public\/sessions\/([^/]+)\/check-in$/
      );
      if (pubCheckInMatch && method === 'POST') {
        const sessionKey = decodeURIComponent(pubCheckInMatch[1]);
        const session = findSessionByIdOrCode(sessionKey);
        if (!session) return sendError(res, 404, 'not_found', 'Attendance session not found.');

        const pubStatus = computePublicSessionStatus(session);
        if (pubStatus !== 'open') {
          return sendError(
            res,
            403,
            pubStatus === 'closed' ? 'session_closed' : 'session_not_open',
            'This attendance session is no longer accepting submissions.'
          );
        }

        const body = await readJsonBody(req);
        const studentId = normalizeStudentId(body.student_id);
        if (!isValidStudentId(studentId)) {
          return sendError(
            res,
            400,
            'invalid_student_id',
            'Student ID must contain 2–30 letters, numbers, underscores, or hyphens.'
          );
        }

        const duplicate = store.state.attendanceRecords.some(
          (r) => r.session_id === session.id && normalizeStudentId(r.student_id) === studentId
        );
        if (duplicate) {
          return sendError(
            res,
            409,
            'already_checked_in',
            `Student ID "${studentId}" has already submitted attendance for this session.`
          );
        }

        let studentName = cleanText(body.student_name);
        if (session.requires_roster) {
          const roster = resolveSessionRosterStudents(session);
          if (!roster) {
            return sendError(
              res,
              400,
              'roster_unavailable',
              'The class list for this session is unavailable. Please contact your instructor.'
            );
          }
          const listed = roster.find((s) => normalizeStudentId(s.student_id) === studentId);
          if (!listed) {
            return sendError(
              res,
              403,
              'not_on_list',
              `Student ID "${studentId}" was not found in the class list for ${session.class_name}.`
            );
          }
          studentName = listed.student_name;
        } else if (studentName.length < 2 || studentName.length > 100) {
          return sendError(res, 400, 'invalid_name', 'Please enter your full name (2–100 characters).');
        }

        let verifiedLocation = null;
        let accuracyMeters = null;
        let distanceMeters = null;
        let allowedRadiusMeters = null;

        if (session.requires_location && session.location) {
          if (!body.location || typeof body.location !== 'object') {
            return sendError(res, 400, 'location_required', 'Classroom GPS location is required for this session.');
          }
          try {
            const locCheck = checkStudentLocation(
              {
                coords: {
                  latitude: Number(body.location.latitude),
                  longitude: Number(body.location.longitude),
                  accuracy: Number(body.location.accuracy),
                },
              },
              {
                requiresLocation: true,
                latitude: session.location.latitude,
                longitude: session.location.longitude,
                radiusMeters: session.radius_meters,
              }
            );
            verifiedLocation = {
              latitude: locCheck.latitude,
              longitude: locCheck.longitude,
            };
            accuracyMeters = locCheck.accuracy;
            distanceMeters = locCheck.distanceMeters;
            allowedRadiusMeters = session.radius_meters;
          } catch (locErr) {
            return sendError(res, 403, 'location_out_of_range', locErr.message);
          }
        }

        const nowMs = Date.now();
        const lateThresholdMs =
          Number(session.late_after_minutes) > 0
            ? new Date(session.opens_at).getTime() + Number(session.late_after_minutes) * 60_000
            : null;
        const autoStatusType = lateThresholdMs && nowMs > lateThresholdMs ? 'late' : 'present';

        const record = {
          id: crypto.randomUUID(),
          teacher_id: session.teacher_id,
          session_id: session.id,
          session_title: session.title,
          class_name: session.class_name,
          student_id: studentId,
          student_name: studentName,
          submitted_at: new Date(nowMs).toISOString(),
          status_type: autoStatusType,
          manual: false,
          location: verifiedLocation,
          accuracy_meters: accuracyMeters,
          distance_meters: distanceMeters,
          allowed_radius_meters: allowedRadiusMeters,
        };

        store.state.attendanceRecords.unshift(record);
        store.save();

        broadcastToUser(session.teacher_id, 'attendflow.attendance.created', record);
        return sendJson(res, 201, record);
      }

      // --- AUTHENTICATED TEACHER ATTENDFLOW ROUTES ---
      const user = getAuthenticatedUser(req);
      if (!user) {
        return sendError(res, 401, 'unauthorized', 'Authentication required.');
      }

      if (pathname === '/api/v1/attendflow/profile') {
        if (method === 'GET') {
          const profile = store.state.profiles[user.id] || {
            display_name: user.full_name,
            total_expected_students: 40,
          };
          return sendJson(res, 200, profile);
        }
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          const profile = {
            display_name: cleanText(body.display_name) || user.full_name,
            total_expected_students: Math.min(2000, Math.max(1, Number(body.total_expected_students) || 40)),
          };
          store.state.profiles[user.id] = profile;
          store.save();
          return sendJson(res, 200, profile);
        }
      }

      if (pathname === '/api/v1/attendflow/lists') {
        if (method === 'GET') {
          if (!store.state.seededDefaultLists) store.state.seededDefaultLists = {};
          const userHasAnyList = store.state.lists.some((l) => l.teacher_id === user.id);
          if (!userHasAnyList && !store.state.seededDefaultLists[user.id]) {
            store.state.lists.unshift({
              id: crypto.randomUUID(),
              teacher_id: user.id,
              name: DEFAULT_CLASS_LIST_NAME,
              students: DEFAULT_CLASS_STUDENTS.map((s) => ({
                student_id: s.studentId,
                student_name: s.studentName,
              })),
              created_at: new Date().toISOString(),
            });
            store.state.seededDefaultLists[user.id] = true;
            store.save();
          }

          const lists = store.state.lists
            .filter((l) => l.teacher_id === user.id && !l.deleted_at)
            .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
            .map((l) => formatListSummary(l, false));
          return sendJson(res, 200, lists);
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const name = cleanText(body.name);
          if (!name || name.length > 80) {
            return sendError(res, 400, 'invalid_list_name', 'List name must be 1–80 characters.');
          }
          const rawStudents = Array.isArray(body.students) ? body.students : [];
          if (rawStudents.length === 0 || rawStudents.length > 2000) {
            return sendError(res, 400, 'invalid_students', 'Include between 1 and 2,000 students.');
          }

          const seen = new Set();
          const students = [];
          for (const item of rawStudents) {
            const sid = normalizeStudentId(item.student_id);
            const sname = cleanText(item.student_name);
            if (!isValidStudentId(sid) || sname.length < 2) {
              return sendError(res, 400, 'invalid_student_row', `Invalid student entry "${sid}".`);
            }
            if (seen.has(sid)) {
              return sendError(res, 400, 'duplicate_student_id', `Duplicate Student ID "${sid}".`);
            }
            seen.add(sid);
            students.push({
              student_id: sid,
              student_name: sname,
              ...(cleanText(item.name_kh) ? { name_kh: cleanText(item.name_kh) } : {}),
              ...(cleanText(item.group) ? { group: cleanText(item.group) } : {}),
            });
          }

          const newList = {
            id: crypto.randomUUID(),
            teacher_id: user.id,
            name,
            students,
            created_at: new Date().toISOString(),
          };
          store.state.lists.unshift(newList);
          store.save();
          return sendJson(res, 201, formatListSummary(newList, true));
        }
      }

      const listIdMatch = pathname.match(/^\/api\/v1\/attendflow\/lists\/([^/]+)$/);
      if (listIdMatch) {
        const listId = decodeURIComponent(listIdMatch[1]);
        const list = store.state.lists.find(
          (l) => l.id === listId && l.teacher_id === user.id && !l.deleted_at
        );
        if (!list) return sendError(res, 404, 'not_found', 'Student list not found.');

        if (method === 'GET') {
          return sendJson(res, 200, formatListSummary(list, true));
        }
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          const name = cleanText(body.name) || list.name;
          if (name.length > 80) {
            return sendError(res, 400, 'invalid_list_name', 'List name must be 1–80 characters.');
          }
          const rawStudents = Array.isArray(body.students) ? body.students : [];
          if (rawStudents.length === 0 || rawStudents.length > 2000) {
            return sendError(res, 400, 'invalid_students', 'Include between 1 and 2,000 students.');
          }
          const seen = new Set();
          const students = [];
          for (const item of rawStudents) {
            const sid = normalizeStudentId(item.student_id);
            const sname = cleanText(item.student_name);
            if (!isValidStudentId(sid) || sname.length < 2) {
              return sendError(res, 400, 'invalid_student_row', `Invalid student entry "${sid}".`);
            }
            if (seen.has(sid)) {
              return sendError(res, 400, 'duplicate_student_id', `Duplicate Student ID "${sid}".`);
            }
            seen.add(sid);
            students.push({
              student_id: sid,
              student_name: sname,
              ...(cleanText(item.name_kh) ? { name_kh: cleanText(item.name_kh) } : {}),
              ...(cleanText(item.group) ? { group: cleanText(item.group) } : {}),
            });
          }

          list.name = name;
          list.students = students;
          store.state.attendanceSessions.forEach((s) => {
            if (s.teacher_id === user.id && s.roster_list_id === list.id) {
              s.roster_list_name = list.name;
              s.roster_count = students.length;
              s.expected_students = students.length;
              s.roster_snapshot = students;
            }
          });
          store.save();
          return sendJson(res, 200, formatListSummary(list, true));
        }
        if (method === 'DELETE') {
          list.deleted_at = new Date().toISOString();
          store.save();
          res.statusCode = 204;
          return res.end();
        }
      }

      if (pathname === '/api/v1/attendflow/sessions/batch' && method === 'POST') {
        const body = await readJsonBody(req);
        const items = Array.isArray(body.sessions) ? body.sessions : [];
        if (items.length === 0 || items.length > 60) {
          return sendError(res, 400, 'invalid_batch', 'Create between 1 and 60 sessions at once.');
        }

        const existingCount = store.state.attendanceSessions.filter(
          (s) => s.teacher_id === user.id
        ).length;

        const created = [];
        for (let idx = 0; idx < items.length; idx += 1) {
          const item = items[idx] || {};
          const opensAt = new Date(item.opens_at);
          const closesAt = new Date(item.closes_at);
          if (
            Number.isNaN(opensAt.getTime()) ||
            Number.isNaN(closesAt.getTime()) ||
            closesAt <= opensAt
          ) {
            return sendError(
              res,
              400,
              'invalid_window',
              `Session ${idx + 1}: Closing time must be after opening time.`
            );
          }

          let rosterList = null;
          if (item.roster_list_id) {
            rosterList = store.state.lists.find(
              (l) => l.id === item.roster_list_id && l.teacher_id === user.id && !l.deleted_at
            );
            if (!rosterList) {
              return sendError(res, 404, 'list_not_found', 'Selected student list was not found.');
            }
          }

          const autoNumber = existingCount + idx + 1;
          const title = cleanText(item.title) || `Session ${autoNumber}`;
          const className = cleanText(item.class_name) || rosterList?.name || 'My Class';
          const hasLoc = Boolean(item.location && typeof item.location === 'object');

          const lateMins =
            Number(item.late_after_minutes) > 0
              ? Math.min(180, Math.round(Number(item.late_after_minutes)))
              : null;

          const session = {
            id: crypto.randomUUID(),
            join_code: generateUniqueJoinCode([...store.state.attendanceSessions, ...created]),
            teacher_id: user.id,
            title,
            class_name: className,
            expected_students: rosterList
              ? rosterList.students.length
              : Math.min(2000, Math.max(1, Number(item.expected_students) || 40)),
            opens_at: opensAt.toISOString(),
            closes_at: closesAt.toISOString(),
            status: 'active',
            created_at: new Date(Date.now() + idx).toISOString(),
            late_after_minutes: lateMins,
            requires_roster: Boolean(rosterList),
            roster_count: rosterList ? rosterList.students.length : 0,
            roster_list_id: rosterList ? rosterList.id : null,
            roster_list_name: rosterList ? rosterList.name : null,
            roster_snapshot: rosterList ? rosterList.students : null,
            requires_location: hasLoc,
            location: hasLoc
              ? {
                  latitude: Number(item.location.latitude),
                  longitude: Number(item.location.longitude),
                }
              : null,
            radius_meters: hasLoc ? Number(item.location.radius_meters) || 100 : null,
          };
          created.push(session);
        }

        // Unshift in reverse so latest date/index ordering is clean
        for (const s of created) {
          store.state.attendanceSessions.unshift(s);
        }
        store.save();
        return sendJson(res, 201, created.map(formatSessionResponse));
      }

      if (pathname === '/api/v1/attendflow/sessions') {
        if (method === 'GET') {
          const sessions = store.state.attendanceSessions
            .filter((s) => s.teacher_id === user.id)
            .sort((a, b) => new Date(b.opens_at || b.created_at) - new Date(a.opens_at || a.created_at))
            .map(formatSessionResponse);
          return sendJson(res, 200, sessions);
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const opensAt = new Date(body.opens_at);
          const closesAt = new Date(body.closes_at);

          if (Number.isNaN(opensAt.getTime()) || Number.isNaN(closesAt.getTime()) || closesAt <= opensAt) {
            return sendError(res, 400, 'invalid_window', 'Closing time must be after opening time.');
          }

          let rosterList = null;
          if (body.roster_list_id) {
            rosterList = store.state.lists.find(
              (l) => l.id === body.roster_list_id && l.teacher_id === user.id && !l.deleted_at
            );
            if (!rosterList) {
              return sendError(res, 404, 'list_not_found', 'Selected student list was not found.');
            }
          }

          const nextNum =
            store.state.attendanceSessions.filter((s) => s.teacher_id === user.id).length + 1;
          const title = cleanText(body.title) || `Session ${nextNum}`;
          const className = cleanText(body.class_name) || rosterList?.name || 'My Class';

          const lateMins =
            Number(body.late_after_minutes) > 0
              ? Math.min(180, Math.round(Number(body.late_after_minutes)))
              : null;

          const hasLoc = Boolean(body.location && typeof body.location === 'object');
          const session = {
            id: crypto.randomUUID(),
            join_code: generateUniqueJoinCode(store.state.attendanceSessions),
            teacher_id: user.id,
            title,
            class_name: className,
            expected_students: rosterList
              ? rosterList.students.length
              : Math.min(2000, Math.max(1, Number(body.expected_students) || 40)),
            opens_at: opensAt.toISOString(),
            closes_at: closesAt.toISOString(),
            status: 'active',
            created_at: new Date().toISOString(),
            late_after_minutes: lateMins,
            requires_roster: Boolean(rosterList),
            roster_count: rosterList ? rosterList.students.length : 0,
            roster_list_id: rosterList ? rosterList.id : null,
            roster_list_name: rosterList ? rosterList.name : null,
            roster_snapshot: rosterList ? rosterList.students : null,
            requires_location: hasLoc,
            location: hasLoc
              ? {
                  latitude: Number(body.location.latitude),
                  longitude: Number(body.location.longitude),
                }
              : null,
            radius_meters: hasLoc ? Number(body.location.radius_meters) || 100 : null,
          };

          store.state.attendanceSessions.unshift(session);
          store.save();
          return sendJson(res, 201, formatSessionResponse(session));
        }
      }

      const sessionStatusMatch = pathname.match(
        /^\/api\/v1\/attendflow\/sessions\/([^/]+)\/status$/
      );
      if (sessionStatusMatch && method === 'PATCH') {
        const sessionId = decodeURIComponent(sessionStatusMatch[1]);
        const session = store.state.attendanceSessions.find(
          (s) => s.id === sessionId && s.teacher_id === user.id
        );
        if (!session) return sendError(res, 404, 'not_found', 'Session not found.');
        const body = await readJsonBody(req);
        session.status = body.status === 'closed' ? 'closed' : 'active';
        store.save();
        return sendJson(res, 200, formatSessionResponse(session));
      }

      const sessionMarkAllMatch = pathname.match(
        /^\/api\/v1\/attendflow\/sessions\/([^/]+)\/mark-all-present$/
      );
      if (sessionMarkAllMatch && method === 'POST') {
        const sessionId = decodeURIComponent(sessionMarkAllMatch[1]);
        const session = store.state.attendanceSessions.find(
          (s) => s.id === sessionId && s.teacher_id === user.id
        );
        if (!session) return sendError(res, 404, 'not_found', 'Session not found.');

        const body = await readJsonBody(req);
        const fallbackStudents = Array.isArray(body.students) ? body.students : null;
        const roster =
          resolveSessionRosterStudents(session) ||
          (fallbackStudents
            ? fallbackStudents.map((s) => ({
                student_id: normalizeStudentId(s.student_id || s.studentId),
                student_name: cleanText(s.student_name || s.studentName),
              }))
            : null);

        if (!roster || roster.length === 0) {
          return sendError(res, 400, 'no_roster', 'Attach or select a class list first.');
        }

        const existingIds = new Set(
          store.state.attendanceRecords
            .filter((r) => r.session_id === session.id)
            .map((r) => normalizeStudentId(r.student_id))
        );

        const nowIso = new Date().toISOString();
        const added = [];
        for (const student of roster) {
          const sid = normalizeStudentId(student.student_id);
          if (!sid || existingIds.has(sid)) continue;
          existingIds.add(sid);
          const rec = {
            id: crypto.randomUUID(),
            teacher_id: session.teacher_id,
            session_id: session.id,
            session_title: session.title,
            class_name: session.class_name,
            student_id: sid,
            student_name: cleanText(student.student_name),
            submitted_at: nowIso,
            manual: true,
            location: null,
            accuracy_meters: null,
            distance_meters: null,
            allowed_radius_meters: null,
          };
          store.state.attendanceRecords.unshift(rec);
          added.push(rec);
        }
        if (added.length > 0) store.save();

        const allSessionRecords = store.state.attendanceRecords
          .filter((r) => r.session_id === session.id)
          .sort((a, b) => new Date(b.submitted_at) - new Date(a.submitted_at));
        return sendJson(res, 200, allSessionRecords);
      }

      const sessionManualMatch = pathname.match(
        /^\/api\/v1\/attendflow\/sessions\/([^/]+)\/manual-check-in$/
      );
      if (sessionManualMatch && method === 'POST') {
        const sessionId = decodeURIComponent(sessionManualMatch[1]);
        const session = store.state.attendanceSessions.find(
          (s) => s.id === sessionId && s.teacher_id === user.id
        );
        if (!session) return sendError(res, 404, 'not_found', 'Session not found.');

        const body = await readJsonBody(req);
        const studentId = normalizeStudentId(body.student_id);
        if (!isValidStudentId(studentId)) {
          return sendError(
            res,
            400,
            'invalid_student_id',
            'Student ID must contain 2–30 letters, numbers, underscores, or hyphens.'
          );
        }

        const allowedStatusTypes = new Set(['present', 'late', 'excused']);
        const requestedStatus = allowedStatusTypes.has(body.status_type)
          ? body.status_type
          : 'present';

        const existing = store.state.attendanceRecords.find(
          (r) => r.session_id === session.id && normalizeStudentId(r.student_id) === studentId
        );
        if (existing) {
          existing.status_type = requestedStatus;
          existing.manual = true;
          store.save();
          return sendJson(res, 200, existing);
        }

        let studentName = cleanText(body.student_name);
        const roster = resolveSessionRosterStudents(session);
        if (roster) {
          const listed = roster.find((s) => normalizeStudentId(s.student_id) === studentId);
          if (listed) studentName = listed.student_name;
        }
        if (studentName.length < 2 || studentName.length > 100) {
          return sendError(res, 400, 'invalid_name', 'Student name must be 2–100 characters.');
        }

        const record = {
          id: crypto.randomUUID(),
          teacher_id: session.teacher_id,
          session_id: session.id,
          session_title: session.title,
          class_name: session.class_name,
          student_id: studentId,
          student_name: studentName,
          submitted_at: new Date().toISOString(),
          status_type: requestedStatus,
          manual: true,
          location: null,
          accuracy_meters: null,
          distance_meters: null,
          allowed_radius_meters: null,
        };
        store.state.attendanceRecords.unshift(record);
        store.save();
        broadcastToUser(session.teacher_id, 'attendflow.attendance.created', record);
        return sendJson(res, 201, record);
      }

      const sessionDeleteAttMatch = pathname.match(
        /^\/api\/v1\/attendflow\/sessions\/([^/]+)\/attendance\/([^/]+)$/
      );
      if (sessionDeleteAttMatch && method === 'DELETE') {
        const sessionId = decodeURIComponent(sessionDeleteAttMatch[1]);
        const targetStudentId = normalizeStudentId(decodeURIComponent(sessionDeleteAttMatch[2]));
        const session = store.state.attendanceSessions.find(
          (s) => s.id === sessionId && s.teacher_id === user.id
        );
        if (!session) return sendError(res, 404, 'not_found', 'Session not found.');

        store.state.attendanceRecords = store.state.attendanceRecords.filter(
          (r) => !(r.session_id === sessionId && normalizeStudentId(r.student_id) === targetStudentId)
        );
        store.save();
        res.statusCode = 204;
        return res.end();
      }

      const sessionAttMatch = pathname.match(
        /^\/api\/v1\/attendflow\/sessions\/([^/]+)\/attendance$/
      );
      if (sessionAttMatch && method === 'GET') {
        const sessionId = decodeURIComponent(sessionAttMatch[1]);
        const session = store.state.attendanceSessions.find(
          (s) => s.id === sessionId && s.teacher_id === user.id
        );
        if (!session) return sendError(res, 404, 'not_found', 'Session not found.');
        const records = store.state.attendanceRecords
          .filter((r) => r.session_id === sessionId)
          .sort((a, b) => new Date(b.submitted_at) - new Date(a.submitted_at));
        return sendJson(res, 200, records);
      }

      const sessionIdMatch = pathname.match(/^\/api\/v1\/attendflow\/sessions\/([^/]+)$/);
      if (sessionIdMatch) {
        const sessionId = decodeURIComponent(sessionIdMatch[1]);
        const sessionIndex = store.state.attendanceSessions.findIndex(
          (s) => s.id === sessionId && s.teacher_id === user.id
        );
        if (sessionIndex < 0) return sendError(res, 404, 'not_found', 'Session not found.');
        const session = store.state.attendanceSessions[sessionIndex];

        if (method === 'GET') {
          return sendJson(res, 200, formatSessionResponse(session));
        }
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          if (body.title !== undefined) {
            session.title = cleanText(body.title) || session.title || 'Untitled Session';
          }
          if (body.class_name !== undefined) {
            session.class_name = cleanText(body.class_name) || session.class_name || 'My Class';
          }
          store.state.attendanceRecords.forEach((r) => {
            if (r.session_id === session.id) {
              r.session_title = session.title;
              r.class_name = session.class_name;
            }
          });
          store.save();
          return sendJson(res, 200, formatSessionResponse(session));
        }
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          const title = cleanText(body.title) || session.title || 'Untitled Session';
          const className = cleanText(body.class_name) || session.class_name || 'My Class';
          const opensAt = new Date(body.opens_at);
          const closesAt = new Date(body.closes_at);

          if (Number.isNaN(opensAt.getTime()) || Number.isNaN(closesAt.getTime()) || closesAt <= opensAt) {
            return sendError(res, 400, 'invalid_window', 'Closing time must be after opening time.');
          }

          let rosterList = null;
          if (body.roster_list_id) {
            rosterList = store.state.lists.find(
              (l) => l.id === body.roster_list_id && l.teacher_id === user.id && !l.deleted_at
            );
            if (!rosterList && body.roster_list_id === session.roster_list_id && session.roster_snapshot) {
              rosterList = {
                id: session.roster_list_id,
                name: session.roster_list_name,
                students: session.roster_snapshot,
              };
            }
            if (!rosterList) {
              return sendError(res, 404, 'list_not_found', 'Selected student list was not found.');
            }
          }

          const hasLoc = Boolean(body.location && typeof body.location === 'object');
          session.title = title;
          session.class_name = className;
          session.expected_students = rosterList
            ? rosterList.students.length
            : Math.min(2000, Math.max(1, Number(body.expected_students) || 40));
          session.opens_at = opensAt.toISOString();
          session.closes_at = closesAt.toISOString();
          session.late_after_minutes =
            Number(body.late_after_minutes) > 0
              ? Math.min(180, Math.round(Number(body.late_after_minutes)))
              : null;
          session.requires_roster = Boolean(rosterList);
          session.roster_count = rosterList ? rosterList.students.length : 0;
          session.roster_list_id = rosterList ? rosterList.id : null;
          session.roster_list_name = rosterList ? rosterList.name : null;
          session.roster_snapshot = rosterList ? rosterList.students : null;
          session.requires_location = hasLoc;
          session.location = hasLoc
            ? {
                latitude: Number(body.location.latitude),
                longitude: Number(body.location.longitude),
              }
            : null;
          session.radius_meters = hasLoc ? Number(body.location.radius_meters) || 100 : null;

          // Keep denormalized title & class_name on existing session records in sync
          store.state.attendanceRecords.forEach((r) => {
            if (r.session_id === session.id) {
              r.session_title = session.title;
              r.class_name = session.class_name;
            }
          });

          store.save();
          return sendJson(res, 200, formatSessionResponse(session));
        }
        if (method === 'DELETE') {
          store.state.attendanceSessions.splice(sessionIndex, 1);
          store.state.attendanceRecords = store.state.attendanceRecords.filter(
            (r) => r.session_id !== sessionId
          );
          store.save();
          res.statusCode = 204;
          return res.end();
        }
      }

      if (pathname === '/api/v1/attendflow/attendance' && method === 'GET') {
        const records = store.state.attendanceRecords
          .filter((r) => r.teacher_id === user.id)
          .sort((a, b) => new Date(b.submitted_at) - new Date(a.submitted_at));
        return sendJson(res, 200, records);
      }

      if (pathname === '/api/v1/attendflow/backup' && method === 'GET') {
        const profile = store.state.profiles[user.id] || {
          display_name: user.full_name,
          total_expected_students: 40,
        };
        const lists = store.state.lists.filter((l) => l.teacher_id === user.id && !l.deleted_at);
        const sessions = store.state.attendanceSessions.filter((s) => s.teacher_id === user.id);
        const attendance = store.state.attendanceRecords.filter((r) => r.teacher_id === user.id);
        return sendJson(res, 200, {
          version: 1,
          exported_at: new Date().toISOString(),
          profile,
          lists,
          sessions,
          attendance,
        });
      }

      if (pathname === '/api/v1/attendflow/restore' && method === 'POST') {
        const body = await readJsonBody(req);
        if (!body || typeof body !== 'object' || !Array.isArray(body.sessions)) {
          return sendError(res, 400, 'invalid_backup', 'Invalid AttendFlow backup file.');
        }

        if (body.profile && typeof body.profile === 'object') {
          store.state.profiles[user.id] = {
            display_name: cleanText(body.profile.display_name) || user.full_name,
            total_expected_students: Math.min(
              2000,
              Math.max(1, Number(body.profile.total_expected_students) || 40)
            ),
          };
        }

        const existingListIds = new Set(store.state.lists.map((l) => l.id));
        let restoredLists = 0;
        for (const l of Array.isArray(body.lists) ? body.lists : []) {
          if (!l?.id || !Array.isArray(l.students)) continue;
          const entry = { ...l, teacher_id: user.id };
          delete entry.deleted_at;
          if (existingListIds.has(l.id)) {
            const idx = store.state.lists.findIndex(
              (x) => x.id === l.id && x.teacher_id === user.id
            );
            if (idx >= 0) store.state.lists[idx] = entry;
          } else {
            store.state.lists.push(entry);
            existingListIds.add(l.id);
          }
          restoredLists += 1;
        }

        const existingSessionIds = new Set(store.state.attendanceSessions.map((s) => s.id));
        let restoredSessions = 0;
        for (const s of body.sessions) {
          if (!s?.id || !s?.opens_at || !s?.closes_at) continue;
          const entry = {
            ...s,
            teacher_id: user.id,
            join_code:
              s.join_code || generateUniqueJoinCode(store.state.attendanceSessions),
          };
          if (existingSessionIds.has(s.id)) {
            const idx = store.state.attendanceSessions.findIndex(
              (x) => x.id === s.id && x.teacher_id === user.id
            );
            if (idx >= 0) store.state.attendanceSessions[idx] = entry;
          } else {
            store.state.attendanceSessions.push(entry);
            existingSessionIds.add(s.id);
          }
          restoredSessions += 1;
        }

        const existingRecordIds = new Set(store.state.attendanceRecords.map((r) => r.id));
        let restoredRecords = 0;
        for (const r of Array.isArray(body.attendance) ? body.attendance : []) {
          if (!r?.id || !r?.session_id || !r?.student_id) continue;
          const entry = { ...r, teacher_id: user.id };
          if (existingRecordIds.has(r.id)) {
            const idx = store.state.attendanceRecords.findIndex(
              (x) => x.id === r.id && x.teacher_id === user.id
            );
            if (idx >= 0) store.state.attendanceRecords[idx] = entry;
          } else {
            store.state.attendanceRecords.push(entry);
            existingRecordIds.add(r.id);
          }
          restoredRecords += 1;
        }

        store.save();
        return sendJson(res, 200, {
          lists_count: restoredLists,
          sessions_count: restoredSessions,
          attendance_count: restoredRecords,
        });
      }

      return sendError(res, 404, 'not_found', `API route not found: ${method} ${pathname}`);
    } catch (err) {
      console.error('[attendflow-local]', err);
      return sendError(res, 500, 'internal_error', err.message || 'Internal server error.');
    }
  };

  const attachWebSocketUpgrade = (httpServer) => {
    if (!httpServer) return;
    httpServer.on('upgrade', (req, socket) => {
      const parsedUrl = new URL(req.url || '/', 'http://localhost');
      if (parsedUrl.pathname !== '/ws') return;

      const key = req.headers['sec-websocket-key'];
      if (!key) {
        socket.destroy();
        return;
      }

      const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
          '\r\n',
        ].join('\r\n')
      );

      const user = getAuthenticatedUser(req);
      if (!user) {
        socket.end(encodeWsCloseFrame(4401));
        return;
      }

      if (!wsClientsByUser.has(user.id)) {
        wsClientsByUser.set(user.id, new Set());
      }
      const userSet = wsClientsByUser.get(user.id);
      userSet.add(socket);

      const cleanup = () => userSet.delete(socket);
      socket.on('close', cleanup);
      socket.on('error', cleanup);
      socket.on('data', (buf) => {
        if (buf.length < 2) return;
        const opcode = buf[0] & 0x0f;
        if (opcode === 0x08) {
          cleanup();
          socket.end();
        } else if (opcode === 0x09) {
          // Respond to ping with empty pong
          try {
            socket.write(encodeWsFrame(0x0a, Buffer.alloc(0)));
          } catch {
            cleanup();
          }
        }
      });
    });
  };

  return {
    handleHttpRequest,
    attachWebSocketUpgrade,
    store,
  };
}

export function attendFlowLocalApiPlugin(options = {}) {
  const dbFilePath =
    options.dbFilePath || path.resolve(process.cwd(), '.data', 'attendflow.json');

  return {
    name: 'attendflow-local-api',
    configureServer(server) {
      const api = createLocalApiHandler({ dbFilePath });
      server.middlewares.use(api.handleHttpRequest);
      api.attachWebSocketUpgrade(server.httpServer);
    },
    configurePreviewServer(server) {
      const api = createLocalApiHandler({ dbFilePath });
      server.middlewares.use(api.handleHttpRequest);
      api.attachWebSocketUpgrade(server.httpServer);
    },
  };
}
