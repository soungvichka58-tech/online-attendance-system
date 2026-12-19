import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadDotEnvFiles } from './loadEnv.js';
import { cleanText, isValidStudentId, normalizeStudentId } from '../src/utils/roster.js';

loadDotEnvFiles();
import { checkStudentLocation } from '../src/utils/location.js';
import { isValidPhotoUrl } from '../src/utils/imageUtils.js';
import { DEFAULT_CLASS_LIST_NAME, DEFAULT_CLASS_STUDENTS } from '../src/data/defaultClassRoster.js';
import { createCloudSyncAdapter } from './cloudSync.js';
import {
  createTelegramClient,
  escapeTelegramHtml,
  formatLeaveRequestTelegramMessage,
  formatSessionOpenTelegramMessage,
  formatSessionSummaryTelegramMessage,
  maskBotToken,
} from './telegramNotifier.js';

const SESSION_COOKIE = 'attendflow_session';
const STUDENT_SESSION_COOKIE = 'attendflow_student_session';
const DEVICE_COOKIE = 'attendflow_device_id';
const CSRF_COOKIE = 'csrf_token';
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const JOIN_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const detectLanIpv4Addresses = () => {
  let nets;
  try {
    nets = os.networkInterfaces();
  } catch {
    return [];
  }
  const scored = [];
  for (const [name, list] of Object.entries(nets || {})) {
    const lower = name.toLowerCase();
    const isVirtual =
      lower.includes('wsl') ||
      lower.includes('vethernet') ||
      lower.includes('docker') ||
      lower.includes('vmware') ||
      lower.includes('virtualbox') ||
      lower.includes('loopback');
    for (const info of list || []) {
      const fam = info.family === 'IPv4' || info.family === 4;
      if (!fam || info.internal || !info.address) continue;
      if (info.address.startsWith('169.254.')) continue;
      let score = isVirtual ? 1 : 10;
      if (lower.includes('wi-fi') || lower.includes('wifi') || lower.includes('wlan')) {
        score += 5;
      }
      if (info.address.startsWith('192.168.')) score += 3;
      else if (info.address.startsWith('10.')) score += 2;
      scored.push({ address: info.address, interface: name, score });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored;
};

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
  studentAccounts: {},
  studentSessionsByToken: {},
  profiles: {},
  studentPhotos: {},
  seededDefaultLists: {},
  lists: [],
  attendanceSessions: [],
  attendanceRecords: [],
  leaveRequests: [],
  deviceLocks: {},
  deviceSecret: '',
  telegramConfigs: {},
});

export function createAttendFlowStore(dbFilePath, { cloudEnv } = {}) {
  let state = defaultDb();
  const cloud = createCloudSyncAdapter(cloudEnv || process.env);
  let cloudPushTimer = null;

  const writeLocalDisk = () => {
    if (!dbFilePath) return;
    fs.mkdirSync(path.dirname(dbFilePath), { recursive: true });
    const tmpFile = `${dbFilePath}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmpFile, dbFilePath);
  };

  const load = () => {
    if (!dbFilePath || !fs.existsSync(dbFilePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(dbFilePath, 'utf8'));
      state = { ...defaultDb(), ...parsed };
    } catch (err) {
      console.warn('[attendflow-local] Could not parse existing DB file, starting fresh:', err.message);
    }
  };

  const scheduleCloudPush = () => {
    if (!cloud.isConfigured) return;
    clearTimeout(cloudPushTimer);
    cloudPushTimer = setTimeout(() => {
      cloud.pushState(state).catch(() => {});
    }, 350);
    if (typeof cloudPushTimer.unref === 'function') {
      cloudPushTimer.unref();
    }
  };

  const save = () => {
    writeLocalDisk();
    scheduleCloudPush();
  };

  const initCloud = async () => {
    if (!cloud.isConfigured) return false;
    const remoteState = await cloud.pullState();
    if (remoteState && typeof remoteState === 'object') {
      state = { ...defaultDb(), ...state, ...remoteState };
      writeLocalDisk();
      return true;
    }
    // Seed remote DB with local state if remote row doesn't exist yet
    await cloud.pushState(state);
    return true;
  };

  const syncCloudNow = async () => cloud.pushState(state);
  const getStorageStatus = () => cloud.getStatus(dbFilePath);

  load();

  return {
    get state() {
      return state;
    },
    save,
    initCloud,
    syncCloudNow,
    getStorageStatus,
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

export function createLocalApiHandler({
  dbFilePath,
  cloudEnv,
  telegramFetch,
  adminInviteCode,
} = {}) {
  const store = createAttendFlowStore(dbFilePath, { cloudEnv });
  const telegram = createTelegramClient({ fetchFn: telegramFetch });
  const wsClientsByUser = new Map(); // teacher userId -> Set<net.Socket>
  const wsClientsByStudent = new Map(); // normalized studentId -> Set<net.Socket>

  // Rate-limiter for login & registration endpoints
  const loginAttempts = new Map(); // key -> { count, resetAt }

  const checkRateLimit = (key, maxAttempts = 5, windowMs = 15 * 60 * 1000) => {
    const now = Date.now();
    // Periodic cleanup so memory never grows unbounded
    if (loginAttempts.size > 5000) {
      for (const [k, v] of loginAttempts.entries()) {
        if (now > v.resetAt) loginAttempts.delete(k);
      }
    }
    const entry = loginAttempts.get(key);
    if (!entry || now > entry.resetAt) {
      loginAttempts.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }
    entry.count += 1;
    return entry.count <= maxAttempts;
  };

  const getClientIp = (req) =>
    String(req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || 'local')
      .split(',')[0]
      .trim() || 'local';

  const writeFrameToSocketSet = (sockets, frame) => {
    if (!sockets || sockets.size === 0) return;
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

  const broadcastToUser = (userId, type, data) => {
    const sockets = wsClientsByUser.get(userId);
    if (!sockets || sockets.size === 0) return;
    const payload = Buffer.from(JSON.stringify({ type, data }), 'utf8');
    writeFrameToSocketSet(sockets, encodeWsFrame(0x01, payload));
  };

  const broadcastToStudent = (studentId, type, data) => {
    const norm = normalizeStudentId(studentId);
    const sockets = wsClientsByStudent.get(norm);
    if (!sockets || sockets.size === 0) return;
    const payload = Buffer.from(JSON.stringify({ type, data }), 'utf8');
    writeFrameToSocketSet(sockets, encodeWsFrame(0x01, payload));
  };

  const broadcastToAllStudents = (type, data) => {
    if (wsClientsByStudent.size === 0) return;
    const payload = Buffer.from(JSON.stringify({ type, data }), 'utf8');
    const frame = encodeWsFrame(0x01, payload);
    for (const sockets of wsClientsByStudent.values()) {
      writeFrameToSocketSet(sockets, frame);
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
    const headersToSet = [
      `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
    ];
    if (!cookies[STUDENT_SESSION_COOKIE]) {
      headersToSet.push(`${CSRF_COOKIE}=; Path=/; SameSite=Lax; Max-Age=0`);
    }
    res.setHeader('Set-Cookie', headersToSet);
  };

  const ensureCsrfCookie = (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    if (!cookies[CSRF_COOKIE]) {
      const csrfToken = crypto.randomBytes(16).toString('hex');
      res.setHeader('Set-Cookie', [
        `${CSRF_COOKIE}=${encodeURIComponent(csrfToken)}; Path=/; SameSite=Lax; Max-Age=2592000`,
      ]);
    }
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
    const deviceLockCount = Object.keys(store.state.deviceLocks?.[session.id] || {}).length;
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
      prevent_buddy_checkin: session.prevent_buddy_checkin !== false,
      device_lock_count: deviceLockCount,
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

  // --- Anti-Proxy ("Buddy Check-In") Device Lock Helpers ---
  const ensureDeviceSecret = () => {
    if (!store.state.deviceSecret) {
      store.state.deviceSecret = crypto.randomBytes(32).toString('hex');
      store.save();
    }
    return store.state.deviceSecret;
  };

  const signDeviceId = (deviceId) => {
    const sig = crypto
      .createHmac('sha256', ensureDeviceSecret())
      .update(deviceId)
      .digest('hex')
      .slice(0, 32);
    return `${deviceId}.${sig}`;
  };

  const readVerifiedCookieDeviceId = (req) => {
    const cookies = parseCookies(req.headers.cookie);
    const raw = cookies[DEVICE_COOKIE];
    if (!raw || typeof raw !== 'string') return null;
    const [deviceId, sig] = raw.split('.');
    if (!deviceId || !sig || deviceId.length < 12) return null;
    const expected = signDeviceId(deviceId).split('.')[1];
    if (sig.length !== expected.length) return null;
    const ok = crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
    return ok ? deviceId : null;
  };

  const buildDeviceSetCookieHeader = (deviceId) =>
    `${DEVICE_COOKIE}=${encodeURIComponent(
      signDeviceId(deviceId)
    )}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`;

  const normalizeClientDeviceToken = (token) => {
    const clean = String(token || '')
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '');
    return clean.length >= 12 && clean.length <= 80 ? `ct:${clean}` : null;
  };

  const checkAntiProxyDevice = (req, session, targetStudentId, rawClientToken) => {
    const cookieDevId = readVerifiedCookieDeviceId(req);
    const clientKey = normalizeClientDeviceToken(
      rawClientToken || req.headers['x-device-token']
    );
    const normStudent = normalizeStudentId(targetStudentId);

    if (session.prevent_buddy_checkin !== false) {
      const locks = store.state.deviceLocks?.[session.id] || {};
      const checkKeys = [
        cookieDevId ? `ck:${cookieDevId}` : null,
        clientKey,
      ].filter(Boolean);

      for (const k of checkKeys) {
        const lockedBy = locks[k];
        if (lockedBy && normalizeStudentId(lockedBy.student_id) !== normStudent) {
          return {
            allowed: false,
            lockedByStudentId: lockedBy.student_id,
          };
        }
      }
    }

    const effectiveCookieDevId = cookieDevId || crypto.randomBytes(16).toString('hex');
    return {
      allowed: true,
      cookieDeviceId: effectiveCookieDevId,
      needsSetCookie: !cookieDevId,
      clientKey,
    };
  };

  const commitAntiProxyDeviceLock = (res, session, studentId, studentName, checkResult) => {
    if (!store.state.deviceLocks) store.state.deviceLocks = {};
    if (!store.state.deviceLocks[session.id]) store.state.deviceLocks[session.id] = {};
    const entry = {
      student_id: normalizeStudentId(studentId),
      student_name: cleanText(studentName),
      locked_at: new Date().toISOString(),
    };
    if (checkResult.cookieDeviceId) {
      store.state.deviceLocks[session.id][`ck:${checkResult.cookieDeviceId}`] = entry;
    }
    if (checkResult.clientKey) {
      store.state.deviceLocks[session.id][checkResult.clientKey] = entry;
    }
    if (checkResult.needsSetCookie && checkResult.cookieDeviceId) {
      res.setHeader('Set-Cookie', [buildDeviceSetCookieHeader(checkResult.cookieDeviceId)]);
    }
  };

  const removeDeviceLocksForStudent = (sessionId, studentId) => {
    const locks = store.state.deviceLocks?.[sessionId];
    if (!locks) return;
    const norm = normalizeStudentId(studentId);
    for (const [k, v] of Object.entries(locks)) {
      if (normalizeStudentId(v?.student_id) === norm) {
        delete locks[k];
      }
    }
  };

  const formatLeaveRequestResponse = (lr) => ({
    id: lr.id,
    session_id: lr.session_id,
    session_title: lr.session_title,
    class_name: lr.class_name,
    teacher_id: lr.teacher_id,
    student_id: lr.student_id,
    student_name: lr.student_name,
    photo_url: getStudentPhoto(lr.student_id),
    reason_type: lr.reason_type || 'sick',
    reason_text: lr.reason_text || '',
    attachment_url: lr.attachment_url || '',
    status: lr.status || 'pending',
    reviewer_note: lr.reviewer_note || '',
    created_at: lr.created_at,
    reviewed_at: lr.reviewed_at || null,
  });

  const getStudentPhoto = (studentId) => {
    if (!store.state.studentPhotos) store.state.studentPhotos = {};
    const norm = normalizeStudentId(studentId);
    return store.state.studentPhotos[norm] || '';
  };

  const setStudentPhoto = (studentId, photoUrl) => {
    if (!store.state.studentPhotos) store.state.studentPhotos = {};
    const norm = normalizeStudentId(studentId);
    if (!photoUrl) {
      delete store.state.studentPhotos[norm];
    } else {
      store.state.studentPhotos[norm] = photoUrl;
    }
  };

  const withStudentPhoto = (student) => ({
    ...student,
    photo_url: getStudentPhoto(student.student_id) || student.photo_url || '',
  });

  const withAttendancePhoto = (record) => ({
    ...record,
    photo_url: getStudentPhoto(record.student_id) || record.photo_url || '',
  });

  // Ensure all 32 default classmates (plus any roster students) have an account
  // whose initial password is their Student ID.
  const ensureStudentAccount = (studentId, studentName) => {
    if (!store.state.studentAccounts) store.state.studentAccounts = {};
    const normId = normalizeStudentId(studentId);
    if (!isValidStudentId(normId)) return null;
    const existing = store.state.studentAccounts[normId];
    if (!existing) {
      store.state.studentAccounts[normId] = {
        student_id: normId,
        student_name: cleanText(studentName) || normId,
        email: '',
        custom_password_hash: null,
        created_at: new Date().toISOString(),
      };
      return store.state.studentAccounts[normId];
    }
    if (studentName && cleanText(studentName) && existing.student_name !== cleanText(studentName)) {
      existing.student_name = cleanText(studentName);
    }
    return existing;
  };

  // Seed the 32 default classmates on startup if not yet present
  (() => {
    let added = false;
    if (!store.state.studentAccounts) store.state.studentAccounts = {};
    if (!store.state.studentSessionsByToken) store.state.studentSessionsByToken = {};
    for (const s of DEFAULT_CLASS_STUDENTS) {
      const norm = normalizeStudentId(s.studentId);
      if (!store.state.studentAccounts[norm]) {
        ensureStudentAccount(norm, s.studentName);
        added = true;
      }
    }
    for (const list of store.state.lists || []) {
      if (list.deleted_at) continue;
      for (const s of list.students || []) {
        const norm = normalizeStudentId(s.student_id);
        if (!store.state.studentAccounts[norm]) {
          ensureStudentAccount(norm, s.student_name);
          added = true;
        }
      }
    }
    if (added) store.save();
  })();

  const formatStudentAccountPublic = (acc) => ({
    student_id: acc.student_id,
    student_name: acc.student_name,
    email: acc.email || '',
    photo_url: getStudentPhoto(acc.student_id),
    has_custom_password: Boolean(acc.custom_password_hash),
  });

  const getAuthenticatedStudent = (req) => {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[STUDENT_SESSION_COOKIE];
    if (!token || !store.state.studentSessionsByToken) return null;
    const studentId = store.state.studentSessionsByToken[token];
    if (!studentId) return null;
    return store.state.studentAccounts?.[studentId] || null;
  };

  const setStudentSessionCookie = (req, res, studentId) => {
    if (!store.state.studentSessionsByToken) store.state.studentSessionsByToken = {};
    const token = crypto.randomBytes(24).toString('hex');
    const csrfToken = crypto.randomBytes(16).toString('hex');
    const existingDeviceId = readVerifiedCookieDeviceId(req);
    const cookiesToSet = [
      `${STUDENT_SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`,
      `${CSRF_COOKIE}=${encodeURIComponent(csrfToken)}; Path=/; SameSite=Lax; Max-Age=2592000`,
    ];
    if (!existingDeviceId) {
      cookiesToSet.push(buildDeviceSetCookieHeader(crypto.randomBytes(16).toString('hex')));
    }
    store.state.studentSessionsByToken[token] = studentId;
    store.save();
    res.setHeader('Set-Cookie', cookiesToSet);
  };

  const clearStudentSessionCookie = (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[STUDENT_SESSION_COOKIE];
    if (token && store.state.studentSessionsByToken?.[token]) {
      delete store.state.studentSessionsByToken[token];
      store.save();
    }
    res.setHeader('Set-Cookie', [
      `${STUDENT_SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
    ]);
  };

  const formatListSummary = (list, includeAllStudents = false) => {
    const sessionCount = store.state.attendanceSessions.filter(
      (s) => s.teacher_id === list.teacher_id && s.roster_list_id === list.id
    ).length;
    const enrichedPreview = list.students.slice(0, 5).map(withStudentPhoto);
    return {
      id: list.id,
      name: list.name,
      student_count: list.students.length,
      created_at: list.created_at,
      preview: enrichedPreview,
      ...(includeAllStudents ? { students: list.students.map(withStudentPhoto) } : {}),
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

  // --- Telegram Class Group Bot Helpers ---
  const getTeacherTelegramConfig = (teacherId) => {
    if (!store.state.telegramConfigs) store.state.telegramConfigs = {};
    const saved = store.state.telegramConfigs[teacherId] || {};
    const envToken = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
    const envChatId = String(process.env.TELEGRAM_CHAT_ID || '').trim();
    const botToken = saved.bot_token !== undefined ? String(saved.bot_token) : envToken;
    const chatId = saved.chat_id !== undefined ? String(saved.chat_id) : envChatId;

    return {
      enabled: saved.enabled !== undefined ? Boolean(saved.enabled) : Boolean(botToken && chatId),
      bot_token: botToken,
      bot_username: saved.bot_username || '',
      chat_id: chatId,
      chat_title: saved.chat_title || '',
      public_base_url: saved.public_base_url || '',
      auto_notify_open: saved.auto_notify_open !== false,
      auto_notify_close: Boolean(saved.auto_notify_close),
      include_absent_names: Boolean(saved.include_absent_names),
      notify_leave_requests: Boolean(saved.notify_leave_requests),
      last_sent_at: saved.last_sent_at || null,
      last_error: saved.last_error || null,
    };
  };

  const formatTelegramConfigPublic = (cfg) => ({
    enabled: Boolean(cfg.enabled),
    configured: Boolean(cfg.bot_token && cfg.chat_id),
    has_bot_token: Boolean(cfg.bot_token),
    bot_token_masked: maskBotToken(cfg.bot_token),
    bot_username: cfg.bot_username || '',
    chat_id: cfg.chat_id || '',
    chat_title: cfg.chat_title || '',
    public_base_url: cfg.public_base_url || '',
    auto_notify_open: cfg.auto_notify_open !== false,
    auto_notify_close: Boolean(cfg.auto_notify_close),
    include_absent_names: Boolean(cfg.include_absent_names),
    notify_leave_requests: Boolean(cfg.notify_leave_requests),
    last_sent_at: cfg.last_sent_at || null,
    last_error: cfg.last_error || null,
  });

  const resolveTelegramBaseUrl = (cfg, req, explicitOrigin) => {
    const configuredUrl = String(cfg.public_base_url || explicitOrigin || '').trim().replace(/\/+$/, '');
    if (configuredUrl) {
      if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(configuredUrl)) {
        const lan = detectLanIpv4Addresses()[0]?.address;
        if (lan) {
          return configuredUrl.replace(/\/\/(localhost|127\.0\.0\.1)/i, `//${lan}`);
        }
      }
      return configuredUrl;
    }
    const hostHeader = String(req?.headers?.host || '').trim();
    if (!hostHeader) return '';
    const proto = req?.headers?.['x-forwarded-proto'] === 'https' ? 'https' : 'http';
    if (/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(hostHeader)) {
      const lan = detectLanIpv4Addresses()[0]?.address;
      const portPart = hostHeader.includes(':') ? `:${hostHeader.split(':')[1]}` : '';
      if (lan) return `${proto}://${lan}${portPart}`;
    }
    return `${proto}://${hostHeader}`;
  };

  const recordTelegramOutcome = (teacherId, { ok, errorMessage }) => {
    if (!store.state.telegramConfigs) store.state.telegramConfigs = {};
    const existing = store.state.telegramConfigs[teacherId] || {};
    if (ok) {
      existing.last_sent_at = new Date().toISOString();
      existing.last_error = null;
    } else {
      existing.last_error = errorMessage || 'Telegram send failed';
    }
    store.state.telegramConfigs[teacherId] = existing;
    store.save();
  };

  const dispatchSessionTelegramNotification = async (
    teacherId,
    session,
    { kind = 'open', req, explicitOrigin } = {}
  ) => {
    const cfg = getTeacherTelegramConfig(teacherId);
    if (!cfg.bot_token || !cfg.chat_id) {
      throw new Error('Connect your Telegram Bot Token and Class Group Chat ID in Settings first.');
    }
    const baseUrl = resolveTelegramBaseUrl(cfg, req, explicitOrigin);
    let msg;
    if (kind === 'summary') {
      const records = store.state.attendanceRecords.filter((r) => r.session_id === session.id);
      const roster = resolveSessionRosterStudents(session) || [];
      msg = formatSessionSummaryTelegramMessage(session, records, roster, {
        includeAbsentNames: cfg.include_absent_names,
      });
    } else {
      msg = formatSessionOpenTelegramMessage(session, { baseUrl });
    }
    try {
      const sent = await telegram.sendHtmlMessage({
        botToken: cfg.bot_token,
        chatId: cfg.chat_id,
        text: msg.text,
        replyMarkup: msg.replyMarkup,
      });
      recordTelegramOutcome(teacherId, { ok: true });
      return sent;
    } catch (err) {
      recordTelegramOutcome(teacherId, { ok: false, errorMessage: err.message });
      throw err;
    }
  };

  const handleHttpRequest = async (req, res, next) => {
    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const pathname = parsedUrl.pathname;

    if (!pathname.startsWith('/api/')) {
      return next?.();
    }

    const method = (req.method || 'GET').toUpperCase();

    try {
      // Enforce CSRF double-submit token on authenticated state-changing requests
      const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
      const CSRF_EXEMPT = new Set([
        '/api/v1/auth/login',
        '/api/v1/auth/register',
        '/api/v1/student/auth/login',
      ]);

      if (
        UNSAFE_METHODS.has(method) &&
        !CSRF_EXEMPT.has(pathname) &&
        !pathname.startsWith('/api/v1/attendflow/public/')
      ) {
        const cookies = parseCookies(req.headers.cookie);
        const cookieToken = String(cookies[CSRF_COOKIE] || '');
        const headerToken = String(req.headers['x-csrf-token'] || '');
        const bufA = Buffer.from(cookieToken);
        const bufB = Buffer.from(headerToken);
        const csrfValid =
          bufA.length > 0 &&
          bufA.length === bufB.length &&
          crypto.timingSafeEqual(bufA, bufB);
        if (!csrfValid) {
          return sendError(
            res,
            403,
            'csrf_invalid',
            'Invalid or missing CSRF security token.'
          );
        }
      }

      // --- AUTH ROUTES ---
      if (pathname === '/api/v1/auth/me' && method === 'GET') {
        const user = getAuthenticatedUser(req);
        if (!user) return sendError(res, 401, 'unauthorized', 'Not signed in.');
        ensureCsrfCookie(req, res);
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
        const clientIp = getClientIp(req);
        if (!checkRateLimit(`${pathname}:${clientIp}`)) {
          return sendError(
            res,
            429,
            'too_many_attempts',
            'Too many login attempts. Please wait 15 minutes.'
          );
        }

        const body = await readJsonBody(req);
        const inviteRequired = String(
          adminInviteCode !== undefined ? adminInviteCode : process.env.ADMIN_INVITE_CODE || ''
        ).trim();
        const hasExistingAdmin = store.state.users.length > 0;

        // Block public signups after the first admin is created unless invite code matches
        if (hasExistingAdmin && (!inviteRequired || body.invite_code !== inviteRequired)) {
          return sendError(res, 403, 'registration_locked', 'Admin registration is locked.');
        }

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
        const clientIp = getClientIp(req);
        if (!checkRateLimit(`${pathname}:${clientIp}`)) {
          return sendError(
            res,
            429,
            'too_many_attempts',
            'Too many login attempts. Please wait 15 minutes.'
          );
        }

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

      // --- CLASSMATE / STUDENT ACCOUNT ROUTES ---
      if (pathname === '/api/v1/student/auth/me' && method === 'GET') {
        const studentAcc = getAuthenticatedStudent(req);
        if (!studentAcc) return sendError(res, 401, 'unauthorized', 'Not signed in as a student.');
        ensureCsrfCookie(req, res);
        return sendJson(res, 200, formatStudentAccountPublic(studentAcc));
      }

      if (pathname === '/api/v1/student/auth/login' && method === 'POST') {
        const clientIp = getClientIp(req);
        const body = await readJsonBody(req);
        const rawLogin = String(body.login_id || body.email || body.student_id || '').trim();
        const rawPassword = String(body.password || '');

        // Key per IP + login target so 5 brute-force attempts lock out that target,
        // while 32 classmates on the same classroom Wi-Fi can still sign into their own IDs
        const targetKey = normalizeStudentId(rawLogin) || rawLogin.toLowerCase() || 'anon';
        if (!checkRateLimit(`${pathname}:${clientIp}:${targetKey}`)) {
          return sendError(
            res,
            429,
            'too_many_attempts',
            'Too many login attempts. Please wait 15 minutes.'
          );
        }

        if (!rawLogin || !rawPassword) {
          return sendError(res, 400, 'missing_credentials', 'Enter your Student ID (or Gmail) and password.');
        }

        const accounts = Object.values(store.state.studentAccounts || {});
        const normLoginId = normalizeStudentId(rawLogin);
        const lowerLoginEmail = rawLogin.toLowerCase();

        const account = accounts.find(
          (acc) =>
            acc.student_id === normLoginId ||
            (acc.email && acc.email.toLowerCase() === lowerLoginEmail)
        );

        if (!account) {
          return sendError(
            res,
            401,
            'invalid_credentials',
            'Student ID or Gmail not found in the class roster.'
          );
        }

        const passwordValid = account.custom_password_hash
          ? verifyPassword(rawPassword, account.custom_password_hash)
          : normalizeStudentId(rawPassword) === account.student_id;

        if (!passwordValid) {
          return sendError(res, 401, 'invalid_credentials', 'Incorrect password.');
        }

        setStudentSessionCookie(req, res, account.student_id);
        return sendJson(res, 200, { student: formatStudentAccountPublic(account) });
      }

      if (pathname === '/api/v1/student/auth/logout' && method === 'POST') {
        clearStudentSessionCookie(req, res);
        res.statusCode = 204;
        return res.end();
      }

      if (pathname === '/api/v1/student/profile' && method === 'PUT') {
        const studentAcc = getAuthenticatedStudent(req);
        if (!studentAcc) return sendError(res, 401, 'unauthorized', 'Student sign-in required.');

        const body = await readJsonBody(req);

        // Require current password before changing email or password
        if (body.email !== undefined || body.new_password !== undefined) {
          const currentPw = String(body.current_password || '');
          const validCurrent = studentAcc.custom_password_hash
            ? verifyPassword(currentPw, studentAcc.custom_password_hash)
            : normalizeStudentId(currentPw) === studentAcc.student_id;

          if (!validCurrent) {
            return sendError(
              res,
              401,
              'invalid_current_password',
              'Current password is incorrect.'
            );
          }
        }

        if (body.email !== undefined) {
          const nextEmail = String(body.email || '').trim().toLowerCase();
          if (nextEmail) {
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail)) {
              return sendError(res, 400, 'invalid_email', 'Please enter a valid Gmail / email address.');
            }
            const duplicate = Object.values(store.state.studentAccounts || {}).some(
              (acc) =>
                acc.student_id !== studentAcc.student_id &&
                acc.email &&
                acc.email.toLowerCase() === nextEmail
            );
            if (duplicate) {
              return sendError(res, 409, 'email_taken', 'This email is already linked to another classmate.');
            }
          }
          studentAcc.email = nextEmail;
        }

        if (body.photo_url !== undefined) {
          const candidatePhoto = body.photo_url ? String(body.photo_url) : '';
          if (!isValidPhotoUrl(candidatePhoto)) {
            return sendError(res, 400, 'invalid_photo', 'Invalid profile photo.');
          }
          setStudentPhoto(studentAcc.student_id, candidatePhoto);
        }

        if (body.new_password !== undefined && String(body.new_password).trim() !== '') {
          const nextPw = String(body.new_password);
          if (nextPw.length < 8 || normalizeStudentId(nextPw) === studentAcc.student_id) {
            return sendError(
              res,
              400,
              'weak_password',
              'New password must be at least 8 characters and different from your Student ID.'
            );
          }
          studentAcc.custom_password_hash = hashPassword(nextPw);
        }

        store.save();
        return sendJson(res, 200, formatStudentAccountPublic(studentAcc));
      }

      if (pathname === '/api/v1/student/sessions' && method === 'GET') {
        const studentAcc = getAuthenticatedStudent(req);
        if (!studentAcc) return sendError(res, 401, 'unauthorized', 'Student sign-in required.');

        const sid = studentAcc.student_id;
        const myRecordsBySession = new Map();
        for (const rec of store.state.attendanceRecords || []) {
          if (normalizeStudentId(rec.student_id) === sid) {
            myRecordsBySession.set(rec.session_id, rec);
          }
        }
        const myLeavesBySession = new Map();
        for (const lr of store.state.leaveRequests || []) {
          if (normalizeStudentId(lr.student_id) === sid) {
            myLeavesBySession.set(lr.session_id, lr);
          }
        }

        const eligibleSessions = (store.state.attendanceSessions || [])
          .filter((sess) => {
            if (myRecordsBySession.has(sess.id) || myLeavesBySession.has(sess.id)) return true;
            if (!sess.requires_roster) return true;
            const roster = resolveSessionRosterStudents(sess) || [];
            return roster.some((s) => normalizeStudentId(s.student_id) === sid);
          })
          .sort(
            (a, b) =>
              new Date(b.opens_at || b.created_at) - new Date(a.opens_at || a.created_at)
          )
          .map((sess) => {
            const myRec = myRecordsBySession.get(sess.id) || null;
            const myLeave = myLeavesBySession.get(sess.id) || null;
            return {
              id: sess.id,
              join_code: ensureSessionJoinCode(sess),
              title: sess.title,
              class_name: sess.class_name,
              opens_at: sess.opens_at,
              closes_at: sess.closes_at,
              status: computePublicSessionStatus(sess),
              late_after_minutes: sess.late_after_minutes ?? null,
              prevent_buddy_checkin: sess.prevent_buddy_checkin !== false,
              requires_location: Boolean(sess.requires_location),
              location: sess.location ?? null,
              radius_meters: sess.radius_meters ?? null,
              my_attendance: myRec
                ? {
                    id: myRec.id,
                    status_type: myRec.status_type || 'present',
                    manual: Boolean(myRec.manual),
                    submitted_at: myRec.submitted_at,
                    distance_meters: myRec.distance_meters ?? null,
                    accuracy_meters: myRec.accuracy_meters ?? null,
                  }
                : null,
              my_leave_request: myLeave ? formatLeaveRequestResponse(myLeave) : null,
            };
          });

        return sendJson(res, 200, {
          student: formatStudentAccountPublic(studentAcc),
          sessions: eligibleSessions,
        });
      }

      if (pathname === '/api/v1/student/leave-requests' && method === 'GET') {
        const studentAcc = getAuthenticatedStudent(req);
        if (!studentAcc) return sendError(res, 401, 'unauthorized', 'Student sign-in required.');
        const sid = studentAcc.student_id;
        const items = (store.state.leaveRequests || [])
          .filter((lr) => normalizeStudentId(lr.student_id) === sid)
          .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
          .map(formatLeaveRequestResponse);
        return sendJson(res, 200, items);
      }

      const studentLeaveMatch = pathname.match(
        /^\/api\/v1\/student\/sessions\/([^/]+)\/leave-request$/
      );
      if (studentLeaveMatch && method === 'POST') {
        const studentAcc = getAuthenticatedStudent(req);
        if (!studentAcc) return sendError(res, 401, 'unauthorized', 'Student sign-in required.');

        const sessionKey = decodeURIComponent(studentLeaveMatch[1]);
        const session = findSessionByIdOrCode(sessionKey);
        if (!session) return sendError(res, 404, 'not_found', 'Attendance session not found.');

        const sid = studentAcc.student_id;
        if (session.requires_roster) {
          const roster = resolveSessionRosterStudents(session) || [];
          const listed = roster.some((s) => normalizeStudentId(s.student_id) === sid);
          if (!listed) {
            return sendError(
              res,
              403,
              'not_on_list',
              `Your ID (${sid}) is not assigned to ${session.class_name}.`
            );
          }
        }

        const body = await readJsonBody(req);
        const allowedReasons = new Set(['sick', 'personal', 'academic', 'other']);
        const reasonType = allowedReasons.has(body.reason_type) ? body.reason_type : 'sick';
        const reasonText = cleanText(body.reason_text || '');
        if (reasonText.length < 2 || reasonText.length > 500) {
          return sendError(
            res,
            400,
            'invalid_reason',
            'Please provide a brief reason (2–500 characters).'
          );
        }

        const attachmentUrl = body.attachment_url ? String(body.attachment_url) : '';
        if (attachmentUrl && !isValidPhotoUrl(attachmentUrl)) {
          return sendError(
            res,
            400,
            'invalid_attachment',
            'Supporting photo must be a valid JPG, PNG, or WebP image.'
          );
        }

        if (!store.state.leaveRequests) store.state.leaveRequests = [];
        const existing = store.state.leaveRequests.find(
          (lr) => lr.session_id === session.id && normalizeStudentId(lr.student_id) === sid
        );

        if (existing && existing.status === 'approved') {
          return sendError(
            res,
            409,
            'already_approved',
            'Your leave request for this session has already been approved.'
          );
        }

        let targetRequest;
        if (existing) {
          existing.reason_type = reasonType;
          existing.reason_text = reasonText;
          if (body.attachment_url !== undefined) existing.attachment_url = attachmentUrl;
          existing.status = 'pending';
          existing.reviewer_note = '';
          existing.reviewed_at = null;
          existing.created_at = new Date().toISOString();
          targetRequest = existing;
        } else {
          targetRequest = {
            id: crypto.randomUUID(),
            session_id: session.id,
            session_title: session.title,
            class_name: session.class_name,
            teacher_id: session.teacher_id,
            student_id: sid,
            student_name: studentAcc.student_name,
            reason_type: reasonType,
            reason_text: reasonText,
            attachment_url: attachmentUrl,
            status: 'pending',
            reviewer_note: '',
            created_at: new Date().toISOString(),
            reviewed_at: null,
          };
          store.state.leaveRequests.unshift(targetRequest);
        }

        store.save();
        const formatted = formatLeaveRequestResponse(targetRequest);
        broadcastToUser(session.teacher_id, 'attendflow.leave_request.created', formatted);

        const tgCfg = getTeacherTelegramConfig(session.teacher_id);
        if (tgCfg.enabled && tgCfg.notify_leave_requests && tgCfg.bot_token && tgCfg.chat_id) {
          const baseUrl = resolveTelegramBaseUrl(tgCfg, req, '');
          const msg = formatLeaveRequestTelegramMessage(formatted, { baseUrl });
          telegram
            .sendHtmlMessage({
              botToken: tgCfg.bot_token,
              chatId: tgCfg.chat_id,
              text: msg.text,
            })
            .then(() => recordTelegramOutcome(session.teacher_id, { ok: true }))
            .catch((err) =>
              recordTelegramOutcome(session.teacher_id, { ok: false, errorMessage: err.message })
            );
        }

        return sendJson(res, existing ? 200 : 201, formatted);
      }

      const studentCheckInMatch = pathname.match(
        /^\/api\/v1\/student\/sessions\/([^/]+)\/check-in$/
      );
      if (studentCheckInMatch && method === 'POST') {
        const studentAcc = getAuthenticatedStudent(req);
        if (!studentAcc) return sendError(res, 401, 'unauthorized', 'Student sign-in required.');

        const sessionKey = decodeURIComponent(studentCheckInMatch[1]);
        const session = findSessionByIdOrCode(sessionKey);
        if (!session) return sendError(res, 404, 'not_found', 'Attendance session not found.');

        const pubStatus = computePublicSessionStatus(session);
        if (pubStatus !== 'open') {
          return sendError(
            res,
            403,
            pubStatus === 'closed' ? 'session_closed' : 'session_not_open',
            'This attendance session is not open right now.'
          );
        }

        const sid = studentAcc.student_id;
        if (session.requires_roster) {
          const roster = resolveSessionRosterStudents(session) || [];
          const listed = roster.find((s) => normalizeStudentId(s.student_id) === sid);
          if (!listed) {
            return sendError(
              res,
              403,
              'not_on_list',
              `Your ID (${sid}) is not assigned to ${session.class_name}.`
            );
          }
        }

        const duplicate = store.state.attendanceRecords.some(
          (r) => r.session_id === session.id && normalizeStudentId(r.student_id) === sid
        );
        if (duplicate) {
          return sendError(
            res,
            409,
            'already_checked_in',
            'You have already submitted attendance for this session.'
          );
        }

        const body = await readJsonBody(req);

        const antiProxy = checkAntiProxyDevice(req, session, sid, body.device_token);
        if (!antiProxy.allowed) {
          return sendError(
            res,
            403,
            'device_already_used',
            'Anti-proxy protection: This device was already used to submit attendance for another classmate in this session. Ask your Admin for manual check-in if needed.'
          );
        }

        let verifiedLocation = null;
        let accuracyMeters = null;
        let distanceMeters = null;
        let allowedRadiusMeters = null;

        if (session.requires_location && session.location) {
          if (!body.location || typeof body.location !== 'object') {
            return sendError(
              res,
              400,
              'location_required',
              'Classroom GPS location is required for this session.'
            );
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
          student_id: sid,
          student_name: studentAcc.student_name,
          submitted_at: new Date(nowMs).toISOString(),
          status_type: autoStatusType,
          manual: false,
          location: verifiedLocation,
          accuracy_meters: accuracyMeters,
          distance_meters: distanceMeters,
          allowed_radius_meters: allowedRadiusMeters,
        };

        store.state.attendanceRecords.unshift(record);
        commitAntiProxyDeviceLock(res, session, sid, studentAcc.student_name, antiProxy);
        store.save();

        const enriched = withAttendancePhoto(record);
        broadcastToUser(session.teacher_id, 'attendflow.attendance.created', enriched);
        broadcastToStudent(sid, 'student.attendance.updated', enriched);
        return sendJson(res, 201, enriched);
      }

      // --- PUBLIC STUDENT CHECK-IN ROUTES ---
      if (pathname === '/api/v1/attendflow/public/network-info' && method === 'GET') {
        const candidates = detectLanIpv4Addresses();
        return sendJson(res, 200, {
          primary_lan_ip: candidates[0]?.address || null,
          interfaces: candidates,
        });
      }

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
        return sendJson(res, 200, withStudentPhoto(found));
      }

      const pubStudentPhotoMatch = pathname.match(
        /^\/api\/v1\/attendflow\/public\/sessions\/([^/]+)\/students\/([^/]+)\/photo$/
      );
      if (pubStudentPhotoMatch && (method === 'GET' || method === 'PUT')) {
        const sessionKey = decodeURIComponent(pubStudentPhotoMatch[1]);
        const studentId = normalizeStudentId(decodeURIComponent(pubStudentPhotoMatch[2]));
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
        if (!isValidStudentId(studentId)) {
          return sendError(res, 400, 'invalid_student_id', 'Invalid Student ID.');
        }

        if (method === 'GET') {
          return sendJson(res, 200, {
            student_id: studentId,
            photo_url: getStudentPhoto(studentId),
          });
        }

        if (session.requires_roster) {
          const roster = resolveSessionRosterStudents(session) || [];
          const listed = roster.some((s) => normalizeStudentId(s.student_id) === studentId);
          if (!listed) {
            return sendError(
              res,
              404,
              'not_on_list',
              `Student ID "${studentId}" is not on the class list.`
            );
          }
        }

        const body = await readJsonBody(req);
        const nextPhoto = body.photo_url ? String(body.photo_url) : '';
        if (!isValidPhotoUrl(nextPhoto)) {
          return sendError(
            res,
            400,
            'invalid_photo',
            'Invalid image format or size. Upload a JPG, PNG, or WebP photo.'
          );
        }
        setStudentPhoto(studentId, nextPhoto);
        store.save();
        return sendJson(res, 200, {
          student_id: studentId,
          photo_url: getStudentPhoto(studentId),
        });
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

        const antiProxyPub = checkAntiProxyDevice(req, session, studentId, body.device_token);
        if (!antiProxyPub.allowed) {
          return sendError(
            res,
            403,
            'device_already_used',
            'Anti-proxy protection: This device was already used to submit attendance for another classmate in this session. Ask your Admin for manual check-in if needed.'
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

        if (body.photo_url !== undefined) {
          const candidatePhoto = body.photo_url ? String(body.photo_url) : '';
          if (!isValidPhotoUrl(candidatePhoto)) {
            return sendError(res, 400, 'invalid_photo', 'Invalid profile photo data.');
          }
          if (candidatePhoto) setStudentPhoto(studentId, candidatePhoto);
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
        commitAntiProxyDeviceLock(res, session, studentId, studentName, antiProxyPub);
        store.save();

        const enrichedRecord = withAttendancePhoto(record);
        broadcastToUser(session.teacher_id, 'attendflow.attendance.created', enrichedRecord);
        broadcastToStudent(studentId, 'student.attendance.updated', enrichedRecord);
        return sendJson(res, 201, enrichedRecord);
      }

      // --- AUTHENTICATED TEACHER ATTENDFLOW ROUTES ---
      const user = getAuthenticatedUser(req);
      if (!user) {
        return sendError(res, 401, 'unauthorized', 'Authentication required.');
      }

      if (pathname === '/api/v1/attendflow/profile') {
        const existingProfile = store.state.profiles[user.id] || {
          display_name: user.full_name,
          total_expected_students: 32,
          photo_url: '',
        };
        if (method === 'GET') {
          return sendJson(res, 200, {
            display_name: existingProfile.display_name || user.full_name,
            total_expected_students: existingProfile.total_expected_students || 32,
            photo_url: existingProfile.photo_url || '',
          });
        }
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          let nextPhoto = existingProfile.photo_url || '';
          if (body.photo_url !== undefined) {
            const candidate = body.photo_url ? String(body.photo_url) : '';
            if (!isValidPhotoUrl(candidate)) {
              return sendError(res, 400, 'invalid_photo', 'Invalid profile photo.');
            }
            nextPhoto = candidate;
          }
          const profile = {
            display_name:
              body.display_name !== undefined
                ? cleanText(body.display_name) || user.full_name
                : existingProfile.display_name || user.full_name,
            total_expected_students:
              body.total_expected_students !== undefined
                ? Math.min(2000, Math.max(1, Number(body.total_expected_students) || 32))
                : existingProfile.total_expected_students || 32,
            photo_url: nextPhoto,
          };
          store.state.profiles[user.id] = profile;
          store.save();
          return sendJson(res, 200, profile);
        }
      }

      if (pathname === '/api/v1/attendflow/student-photos' && method === 'GET') {
        if (!store.state.studentPhotos) store.state.studentPhotos = {};
        const accountsMeta = {};
        for (const [sid, acc] of Object.entries(store.state.studentAccounts || {})) {
          accountsMeta[sid] = {
            email: acc.email || '',
            has_custom_password: Boolean(acc.custom_password_hash),
          };
        }
        return sendJson(res, 200, {
          photos: store.state.studentPhotos,
          accounts: accountsMeta,
        });
      }

      const resetPwMatch = pathname.match(
        /^\/api\/v1\/attendflow\/student-accounts\/([^/]+)\/reset-password$/
      );
      if (resetPwMatch && method === 'POST') {
        const sid = normalizeStudentId(decodeURIComponent(resetPwMatch[1]));
        const acc = store.state.studentAccounts?.[sid];
        if (!acc) return sendError(res, 404, 'not_found', 'Student account not found.');
        acc.custom_password_hash = null;
        store.save();
        return sendJson(res, 200, { student_id: sid, has_custom_password: false });
      }

      if (pathname === '/api/v1/attendflow/student-photos/bulk' && method === 'POST') {
        const body = await readJsonBody(req);
        const incoming = body?.photos && typeof body.photos === 'object' ? body.photos : {};
        const entries = Object.entries(incoming);
        if (entries.length > 500) {
          return sendError(res, 400, 'too_many_photos', 'Upload up to 500 photos per batch.');
        }
        let updatedCount = 0;
        for (const [rawId, rawPhoto] of entries) {
          const sid = normalizeStudentId(rawId);
          if (!isValidStudentId(sid)) continue;
          const photoStr = rawPhoto ? String(rawPhoto) : '';
          if (!isValidPhotoUrl(photoStr)) {
            return sendError(res, 400, 'invalid_photo', `Invalid photo data for "${sid}".`);
          }
          setStudentPhoto(sid, photoStr);
          updatedCount += 1;
        }
        store.save();
        return sendJson(res, 200, {
          updated_count: updatedCount,
          photos: store.state.studentPhotos || {},
        });
      }

      const singlePhotoMatch = pathname.match(
        /^\/api\/v1\/attendflow\/student-photos\/([^/]+)$/
      );
      if (singlePhotoMatch && method === 'PUT') {
        const sid = normalizeStudentId(decodeURIComponent(singlePhotoMatch[1]));
        if (!isValidStudentId(sid)) {
          return sendError(res, 400, 'invalid_student_id', 'Invalid Student ID.');
        }
        const body = await readJsonBody(req);
        const photoStr = body.photo_url ? String(body.photo_url) : '';
        if (!isValidPhotoUrl(photoStr)) {
          return sendError(res, 400, 'invalid_photo', 'Invalid photo format or size.');
        }
        setStudentPhoto(sid, photoStr);
        store.save();
        return sendJson(res, 200, {
          student_id: sid,
          photo_url: getStudentPhoto(sid),
        });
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
          for (const st of students) {
            ensureStudentAccount(st.student_id, st.student_name);
          }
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
          for (const st of students) {
            ensureStudentAccount(st.student_id, st.student_name);
          }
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
            prevent_buddy_checkin: item.prevent_buddy_checkin !== false,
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
        const formattedBatch = created.map(formatSessionResponse);
        broadcastToAllStudents('student.sessions.changed', {
          action: 'batch_created',
          count: formattedBatch.length,
          titles: formattedBatch.map((s) => s.title),
        });

        const tgCfgBatch = getTeacherTelegramConfig(user.id);
        if (
          body.notify_telegram !== false &&
          tgCfgBatch.enabled &&
          tgCfgBatch.auto_notify_open &&
          tgCfgBatch.bot_token &&
          tgCfgBatch.chat_id
        ) {
          const openOnes = created.filter((s) => computePublicSessionStatus(s) === 'open');
          for (const openSess of openOnes) {
            dispatchSessionTelegramNotification(user.id, openSess, {
              kind: 'open',
              req,
              explicitOrigin: body.share_origin,
            }).catch(() => {});
          }
        }

        return sendJson(res, 201, formattedBatch);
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
            prevent_buddy_checkin: body.prevent_buddy_checkin !== false,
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
          const formattedSession = formatSessionResponse(session);
          broadcastToAllStudents('student.sessions.changed', {
            action: 'created',
            session: formattedSession,
          });

          let telegramNotified = false;
          const tgCfg = getTeacherTelegramConfig(user.id);
          if (
            body.notify_telegram !== false &&
            tgCfg.enabled &&
            tgCfg.auto_notify_open &&
            tgCfg.bot_token &&
            tgCfg.chat_id &&
            computePublicSessionStatus(session) === 'open'
          ) {
            try {
              await dispatchSessionTelegramNotification(user.id, session, {
                kind: 'open',
                req,
                explicitOrigin: body.share_origin,
              });
              telegramNotified = true;
            } catch {
              telegramNotified = false;
            }
          }

          return sendJson(res, 201, {
            ...formattedSession,
            telegram_notified: telegramNotified,
          });
        }
      }

      const sessionDeviceLocksMatch = pathname.match(
        /^\/api\/v1\/attendflow\/sessions\/([^/]+)\/device-locks$/
      );
      if (sessionDeviceLocksMatch && method === 'DELETE') {
        const sessionId = decodeURIComponent(sessionDeviceLocksMatch[1]);
        const session = store.state.attendanceSessions.find(
          (s) => s.id === sessionId && s.teacher_id === user.id
        );
        if (!session) return sendError(res, 404, 'not_found', 'Session not found.');
        if (store.state.deviceLocks?.[sessionId]) {
          delete store.state.deviceLocks[sessionId];
          store.save();
        }
        return sendJson(res, 200, formatSessionResponse(session));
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
        const wasClosed = session.status === 'closed';
        session.status = body.status === 'closed' ? 'closed' : 'active';
        store.save();
        const formattedStatusSess = formatSessionResponse(session);
        broadcastToAllStudents('student.sessions.changed', {
          action: 'status_changed',
          session: formattedStatusSess,
        });

        const tgCfgClose = getTeacherTelegramConfig(user.id);
        if (
          !wasClosed &&
          session.status === 'closed' &&
          tgCfgClose.enabled &&
          tgCfgClose.auto_notify_close &&
          tgCfgClose.bot_token &&
          tgCfgClose.chat_id
        ) {
          dispatchSessionTelegramNotification(user.id, session, {
            kind: 'summary',
            req,
          }).catch(() => {});
        }

        return sendJson(res, 200, formattedStatusSess);
      }

      const sessionNotifyTgMatch = pathname.match(
        /^\/api\/v1\/attendflow\/sessions\/([^/]+)\/notify-telegram$/
      );
      if (sessionNotifyTgMatch && method === 'POST') {
        const sessionId = decodeURIComponent(sessionNotifyTgMatch[1]);
        const session = store.state.attendanceSessions.find(
          (s) => s.id === sessionId && s.teacher_id === user.id
        );
        if (!session) return sendError(res, 404, 'not_found', 'Session not found.');
        const body = await readJsonBody(req);
        const kind = body.kind === 'summary' ? 'summary' : 'open';
        try {
          const sent = await dispatchSessionTelegramNotification(user.id, session, {
            kind,
            req,
            explicitOrigin: body.share_origin,
          });
          return sendJson(res, 200, { sent: true, kind, ...sent });
        } catch (err) {
          return sendError(
            res,
            400,
            'telegram_error',
            err.message || 'Could not send message to Telegram.'
          );
        }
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
        if (added.length > 0) {
          store.save();
          for (const rec of added) {
            broadcastToStudent(rec.student_id, 'student.attendance.updated', withAttendancePhoto(rec));
          }
        }

        const allSessionRecords = store.state.attendanceRecords
          .filter((r) => r.session_id === session.id)
          .sort((a, b) => new Date(b.submitted_at) - new Date(a.submitted_at))
          .map(withAttendancePhoto);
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
          const enrichedExisting = withAttendancePhoto(existing);
          broadcastToStudent(studentId, 'student.attendance.updated', enrichedExisting);
          return sendJson(res, 200, enrichedExisting);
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
        const enrichedManual = withAttendancePhoto(record);
        broadcastToUser(session.teacher_id, 'attendflow.attendance.created', enrichedManual);
        broadcastToStudent(studentId, 'student.attendance.updated', enrichedManual);
        return sendJson(res, 201, enrichedManual);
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
        removeDeviceLocksForStudent(sessionId, targetStudentId);
        store.save();
        broadcastToStudent(targetStudentId, 'student.attendance.removed', {
          session_id: sessionId,
          student_id: targetStudentId,
        });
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
          .sort((a, b) => new Date(b.submitted_at) - new Date(a.submitted_at))
          .map(withAttendancePhoto);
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
          const formattedPatched = formatSessionResponse(session);
          broadcastToAllStudents('student.sessions.changed', {
            action: 'updated',
            session: formattedPatched,
          });
          return sendJson(res, 200, formattedPatched);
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
          if (body.prevent_buddy_checkin !== undefined) {
            session.prevent_buddy_checkin = body.prevent_buddy_checkin !== false;
          }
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
          const formattedUpdated = formatSessionResponse(session);
          broadcastToAllStudents('student.sessions.changed', {
            action: 'updated',
            session: formattedUpdated,
          });
          return sendJson(res, 200, formattedUpdated);
        }
        if (method === 'DELETE') {
          store.state.attendanceSessions.splice(sessionIndex, 1);
          store.state.attendanceRecords = store.state.attendanceRecords.filter(
            (r) => r.session_id !== sessionId
          );
          store.state.leaveRequests = (store.state.leaveRequests || []).filter(
            (lr) => lr.session_id !== sessionId
          );
          if (store.state.deviceLocks?.[sessionId]) {
            delete store.state.deviceLocks[sessionId];
          }
          store.save();
          broadcastToAllStudents('student.sessions.changed', {
            action: 'deleted',
            session_id: sessionId,
          });
          res.statusCode = 204;
          return res.end();
        }
      }

      if (pathname === '/api/v1/attendflow/leave-requests' && method === 'GET') {
        const items = (store.state.leaveRequests || [])
          .filter((lr) => lr.teacher_id === user.id)
          .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
          .map(formatLeaveRequestResponse);
        return sendJson(res, 200, items);
      }

      const leaveReviewMatch = pathname.match(/^\/api\/v1\/attendflow\/leave-requests\/([^/]+)$/);
      if (leaveReviewMatch && method === 'PATCH') {
        const leaveId = decodeURIComponent(leaveReviewMatch[1]);
        const leaveReq = (store.state.leaveRequests || []).find(
          (lr) => lr.id === leaveId && lr.teacher_id === user.id
        );
        if (!leaveReq) return sendError(res, 404, 'not_found', 'Leave request not found.');

        const body = await readJsonBody(req);
        if (body.status !== 'approved' && body.status !== 'rejected') {
          return sendError(res, 400, 'invalid_status', 'Status must be "approved" or "rejected".');
        }

        leaveReq.status = body.status;
        leaveReq.reviewer_note = cleanText(body.reviewer_note || '');
        leaveReq.reviewed_at = new Date().toISOString();

        let attendanceRecord = null;
        if (body.status === 'approved') {
          const session = store.state.attendanceSessions.find(
            (s) => s.id === leaveReq.session_id && s.teacher_id === user.id
          );
          if (session) {
            const sid = normalizeStudentId(leaveReq.student_id);
            const existingRec = store.state.attendanceRecords.find(
              (r) => r.session_id === session.id && normalizeStudentId(r.student_id) === sid
            );
            if (existingRec) {
              existingRec.status_type = 'excused';
              existingRec.manual = true;
              attendanceRecord = withAttendancePhoto(existingRec);
            } else {
              const newRec = {
                id: crypto.randomUUID(),
                teacher_id: session.teacher_id,
                session_id: session.id,
                session_title: session.title,
                class_name: session.class_name,
                student_id: sid,
                student_name: leaveReq.student_name,
                submitted_at: new Date().toISOString(),
                status_type: 'excused',
                manual: true,
                location: null,
                accuracy_meters: null,
                distance_meters: null,
                allowed_radius_meters: null,
              };
              store.state.attendanceRecords.unshift(newRec);
              attendanceRecord = withAttendancePhoto(newRec);
            }
            broadcastToUser(session.teacher_id, 'attendflow.attendance.created', attendanceRecord);
            broadcastToStudent(sid, 'student.attendance.updated', attendanceRecord);
          }
        }

        store.save();
        const formattedLeave = formatLeaveRequestResponse(leaveReq);
        broadcastToStudent(leaveReq.student_id, 'student.leave_request.updated', formattedLeave);
        return sendJson(res, 200, {
          leave_request: formattedLeave,
          attendance_record: attendanceRecord,
        });
      }

      if (pathname === '/api/v1/attendflow/storage-status' && method === 'GET') {
        return sendJson(res, 200, store.getStorageStatus());
      }

      if (pathname === '/api/v1/attendflow/cloud-sync' && method === 'POST') {
        const result = await store.syncCloudNow();
        return sendJson(res, 200, {
          ...result,
          status: store.getStorageStatus(),
        });
      }

      // --- TELEGRAM CLASS GROUP BOT ROUTES ---
      if (pathname === '/api/v1/attendflow/telegram' && method === 'GET') {
        return sendJson(res, 200, formatTelegramConfigPublic(getTeacherTelegramConfig(user.id)));
      }

      if (pathname === '/api/v1/attendflow/telegram' && method === 'PUT') {
        const body = await readJsonBody(req);
        const current = getTeacherTelegramConfig(user.id);

        let nextToken = current.bot_token;
        if (body.clear_bot_token) {
          nextToken = '';
        } else if (typeof body.bot_token === 'string' && body.bot_token.trim() !== '') {
          nextToken = body.bot_token.trim();
        }

        let botUsername = current.bot_username;
        if (nextToken && (nextToken !== current.bot_token || !botUsername)) {
          try {
            const info = await telegram.getBotInfo(nextToken);
            botUsername = info.username || info.first_name || '';
          } catch (err) {
            return sendError(
              res,
              400,
              'invalid_telegram_token',
              `Telegram rejected this Bot Token: ${err.message}`
            );
          }
        }
        if (!nextToken) botUsername = '';

        const nextChatId =
          body.chat_id !== undefined ? String(body.chat_id || '').trim() : current.chat_id;

        if (nextChatId && /^-?\d{1,5}$/.test(nextChatId)) {
          return sendError(
            res,
            400,
            'incomplete_chat_id',
            `"${nextChatId}" is only a prefix, not a complete Telegram Group Chat ID (full IDs look like -1002345678901 or -4567890123). Click "Open Telegram & Pick Class Group" or "Detect My Telegram Group" to fill it automatically.`
          );
        }
        const nextChatTitle =
          body.chat_title !== undefined
            ? cleanText(body.chat_title || '')
            : current.chat_title;
        const nextBaseUrl =
          body.public_base_url !== undefined
            ? String(body.public_base_url || '').trim().replace(/\/+$/, '')
            : current.public_base_url;

        if (!store.state.telegramConfigs) store.state.telegramConfigs = {};
        store.state.telegramConfigs[user.id] = {
          enabled:
            body.enabled !== undefined
              ? Boolean(body.enabled)
              : Boolean(nextToken && nextChatId),
          bot_token: nextToken,
          bot_username: botUsername,
          chat_id: nextChatId,
          chat_title: nextChatTitle,
          public_base_url: nextBaseUrl,
          auto_notify_open:
            body.auto_notify_open !== undefined
              ? Boolean(body.auto_notify_open)
              : current.auto_notify_open,
          auto_notify_close:
            body.auto_notify_close !== undefined
              ? Boolean(body.auto_notify_close)
              : current.auto_notify_close,
          include_absent_names:
            body.include_absent_names !== undefined
              ? Boolean(body.include_absent_names)
              : current.include_absent_names,
          notify_leave_requests:
            body.notify_leave_requests !== undefined
              ? Boolean(body.notify_leave_requests)
              : current.notify_leave_requests,
          last_sent_at: current.last_sent_at,
          last_error: null,
        };
        store.save();
        return sendJson(
          res,
          200,
          formatTelegramConfigPublic(getTeacherTelegramConfig(user.id))
        );
      }

      if (pathname === '/api/v1/attendflow/telegram/detect-chats' && method === 'POST') {
        const body = await readJsonBody(req);
        const current = getTeacherTelegramConfig(user.id);
        const tokenToUse =
          typeof body.bot_token === 'string' && body.bot_token.trim()
            ? body.bot_token.trim()
            : current.bot_token;

        if (!tokenToUse) {
          return sendError(
            res,
            400,
            'missing_token',
            'Paste your Telegram Bot Token from @BotFather first.'
          );
        }

        try {
          const [botInfo, chats] = await Promise.all([
            telegram.getBotInfo(tokenToUse),
            telegram.detectRecentChats(tokenToUse),
          ]);
          return sendJson(res, 200, {
            bot: botInfo,
            chats,
          });
        } catch (err) {
          return sendError(
            res,
            400,
            'telegram_error',
            err.message || 'Could not detect chats from Telegram.'
          );
        }
      }

      if (pathname === '/api/v1/attendflow/telegram/test' && method === 'POST') {
        const body = await readJsonBody(req);
        const current = getTeacherTelegramConfig(user.id);
        const tokenToUse =
          typeof body.bot_token === 'string' && body.bot_token.trim()
            ? body.bot_token.trim()
            : current.bot_token;
        const chatIdToUse =
          typeof body.chat_id === 'string' && body.chat_id.trim()
            ? body.chat_id.trim()
            : current.chat_id;

        if (!tokenToUse || !chatIdToUse) {
          return sendError(
            res,
            400,
            'missing_telegram_config',
            'Enter both your Telegram Bot Token and Class Group Chat ID first.'
          );
        }

        const baseUrl = resolveTelegramBaseUrl(
          { ...current, public_base_url: body.public_base_url ?? current.public_base_url },
          req,
          body.share_origin
        );

        try {
          const botInfo = await telegram.getBotInfo(tokenToUse);
          const sent = await telegram.sendHtmlMessage({
            botToken: tokenToUse,
            chatId: chatIdToUse,
            text: [
              `✅ <b>GICB Attendance Bot Connected!</b>`,
              ``,
              `🤖 <b>Bot:</b> @${escapeTelegramHtml(botInfo.username || botInfo.first_name)}`,
              `🏫 New attendance sessions created by Admin will be announced in this group automatically.`,
              ...(baseUrl
                ? [`🔗 <b>Classmate Portal:</b> ${escapeTelegramHtml(`${baseUrl}/student`)}`]
                : []),
            ].join('\n'),
          });
          recordTelegramOutcome(user.id, { ok: true });
          return sendJson(res, 200, {
            ok: true,
            bot: botInfo,
            ...sent,
          });
        } catch (err) {
          recordTelegramOutcome(user.id, { ok: false, errorMessage: err.message });
          return sendError(
            res,
            400,
            'telegram_error',
            err.message || 'Telegram test message failed.'
          );
        }
      }

      if (pathname === '/api/v1/attendflow/attendance' && method === 'GET') {
        const records = store.state.attendanceRecords
          .filter((r) => r.teacher_id === user.id)
          .sort((a, b) => new Date(b.submitted_at) - new Date(a.submitted_at))
          .map(withAttendancePhoto);
        return sendJson(res, 200, records);
      }

      if (pathname === '/api/v1/attendflow/backup' && method === 'GET') {
        const profile = store.state.profiles[user.id] || {
          display_name: user.full_name,
          total_expected_students: 32,
          photo_url: '',
        };
        const lists = store.state.lists.filter((l) => l.teacher_id === user.id && !l.deleted_at);
        const sessions = store.state.attendanceSessions.filter((s) => s.teacher_id === user.id);
        const attendance = store.state.attendanceRecords.filter((r) => r.teacher_id === user.id);
        const leaveRequests = (store.state.leaveRequests || []).filter(
          (lr) => lr.teacher_id === user.id
        );
        return sendJson(res, 200, {
          version: 1,
          exported_at: new Date().toISOString(),
          profile,
          student_photos: store.state.studentPhotos || {},
          student_accounts: store.state.studentAccounts || {},
          lists,
          sessions,
          attendance,
          leave_requests: leaveRequests,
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
              Math.max(1, Number(body.profile.total_expected_students) || 32)
            ),
            photo_url: isValidPhotoUrl(body.profile.photo_url)
              ? body.profile.photo_url || ''
              : '',
          };
        }

        if (body.student_photos && typeof body.student_photos === 'object') {
          for (const [sid, pUrl] of Object.entries(body.student_photos)) {
            const norm = normalizeStudentId(sid);
            if (isValidStudentId(norm) && isValidPhotoUrl(pUrl) && pUrl) {
              setStudentPhoto(norm, String(pUrl));
            }
          }
        }

        if (body.student_accounts && typeof body.student_accounts === 'object') {
          if (!store.state.studentAccounts) store.state.studentAccounts = {};
          for (const [sid, acc] of Object.entries(body.student_accounts)) {
            const norm = normalizeStudentId(sid);
            if (!isValidStudentId(norm) || !acc || typeof acc !== 'object') continue;
            store.state.studentAccounts[norm] = {
              student_id: norm,
              student_name: cleanText(acc.student_name) || norm,
              email: String(acc.email || '').trim().toLowerCase(),
              custom_password_hash: acc.custom_password_hash || null,
              created_at: acc.created_at || new Date().toISOString(),
            };
          }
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

        if (!store.state.leaveRequests) store.state.leaveRequests = [];
        const existingLeaveIds = new Set(store.state.leaveRequests.map((lr) => lr.id));
        for (const lr of Array.isArray(body.leave_requests) ? body.leave_requests : []) {
          if (!lr?.id || !lr?.session_id || !lr?.student_id) continue;
          const entry = { ...lr, teacher_id: user.id };
          if (existingLeaveIds.has(lr.id)) {
            const idx = store.state.leaveRequests.findIndex(
              (x) => x.id === lr.id && x.teacher_id === user.id
            );
            if (idx >= 0) store.state.leaveRequests[idx] = entry;
          } else {
            store.state.leaveRequests.push(entry);
            existingLeaveIds.add(lr.id);
          }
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

      const requestedRole = parsedUrl.searchParams.get('role');
      let targetSet = null;

      if (requestedRole === 'student') {
        const studentAcc = getAuthenticatedStudent(req);
        if (!studentAcc) {
          socket.end(encodeWsCloseFrame(4401));
          return;
        }
        const sid = normalizeStudentId(studentAcc.student_id);
        if (!wsClientsByStudent.has(sid)) {
          wsClientsByStudent.set(sid, new Set());
        }
        targetSet = wsClientsByStudent.get(sid);
      } else {
        const user = getAuthenticatedUser(req);
        if (user) {
          if (!wsClientsByUser.has(user.id)) {
            wsClientsByUser.set(user.id, new Set());
          }
          targetSet = wsClientsByUser.get(user.id);
        } else {
          const studentAcc = getAuthenticatedStudent(req);
          if (!studentAcc) {
            socket.end(encodeWsCloseFrame(4401));
            return;
          }
          const sid = normalizeStudentId(studentAcc.student_id);
          if (!wsClientsByStudent.has(sid)) {
            wsClientsByStudent.set(sid, new Set());
          }
          targetSet = wsClientsByStudent.get(sid);
        }
      }

      targetSet.add(socket);

      const cleanup = () => targetSet.delete(socket);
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
      api.store.initCloud().catch(() => {});
      server.middlewares.use(api.handleHttpRequest);
      api.attachWebSocketUpgrade(server.httpServer);
    },
    configurePreviewServer(server) {
      const api = createLocalApiHandler({ dbFilePath });
      api.store.initCloud().catch(() => {});
      server.middlewares.use(api.handleHttpRequest);
      api.attachWebSocketUpgrade(server.httpServer);
    },
  };
}
