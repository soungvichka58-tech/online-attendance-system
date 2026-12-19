import { api } from './client.js';
import { buildSessionRestrictions } from '../utils/sessionRestrictions.js';
import { getOrCreateDeviceToken } from '../utils/deviceToken.js';

const BASE = '/api/v1/attendflow';
const toDate = (value) => (value ? new Date(value) : null);

// The pages use camelCase objects with Date values; the API uses snake_case JSON.

export const mapStudent = (s) => ({
  studentId: s.student_id,
  studentName: s.student_name,
  ...(s.name_kh ? { nameKh: s.name_kh } : {}),
  ...(s.group ? { group: s.group } : {}),
  ...(s.photo_url ? { photoUrl: s.photo_url } : {}),
});

const mapList = (list) => ({
  id: list.id,
  name: list.name,
  studentCount: list.student_count,
  createdAt: toDate(list.created_at),
  // Summaries carry a 5-student preview; a full list carries every student.
  students: (list.students || list.preview || []).map(mapStudent),
  sessionCount: list.session_count ?? 0,
});

export const mapSession = (s) => ({
  id: s.id,
  joinCode: s.join_code ?? null,
  title: s.title,
  className: s.class_name,
  expectedStudents: s.expected_students,
  opensAt: toDate(s.opens_at),
  closesAt: toDate(s.closes_at),
  status: s.status,
  createdAt: toDate(s.created_at),
  lateAfterMinutes: s.late_after_minutes ?? null,
  preventBuddyCheckin: s.prevent_buddy_checkin !== false,
  deviceLockCount: s.device_lock_count ?? 0,
  requiresRoster: Boolean(s.requires_roster),
  rosterCount: s.roster_count ?? 0,
  rosterListId: s.roster_list_id ?? null,
  rosterListName: s.roster_list_name ?? null,
  requiresLocation: Boolean(s.requires_location),
  location: s.location ?? null,
  radiusMeters: s.radius_meters ?? null,
  attendanceCount: s.attendance_count ?? 0,
  telegramNotified: Boolean(s.telegram_notified),
});

export const mapAttendance = (r) => ({
  id: r.id,
  sessionId: r.session_id,
  sessionTitle: r.session_title,
  className: r.class_name,
  studentId: r.student_id,
  studentIdNormalized: r.student_id,
  studentName: r.student_name,
  submittedAt: toDate(r.submitted_at),
  statusType: r.status_type || 'present',
  manual: Boolean(r.manual || r.is_manual || r.source === 'manual'),
  photoUrl: r.photo_url || '',
  location: r.location ?? null,
  locationAccuracy: r.accuracy_meters ?? null,
  distanceMeters: r.distance_meters ?? null,
  allowedRadiusMeters: r.allowed_radius_meters ?? null,
});

// Profile

export const fetchProfile = async () => {
  const p = await api(`${BASE}/profile`);
  return {
    displayName: p.display_name,
    totalExpectedStudents: p.total_expected_students,
    photoUrl: p.photo_url || '',
  };
};

export const saveProfile = async ({ displayName, totalExpectedStudents, photoUrl }) => {
  const body = {};
  if (displayName !== undefined) body.display_name = displayName || '';
  if (totalExpectedStudents !== undefined) {
    body.total_expected_students = Number(totalExpectedStudents) || 32;
  }
  if (photoUrl !== undefined) body.photo_url = photoUrl || '';

  const p = await api(`${BASE}/profile`, {
    method: 'PUT',
    body,
  });
  return {
    displayName: p.display_name,
    totalExpectedStudents: p.total_expected_students,
    photoUrl: p.photo_url || '',
  };
};

// Classmate profile photos

export const fetchStudentPhotos = async () => {
  const res = await api(`${BASE}/student-photos`);
  return res?.photos || {};
};

export const fetchStudentDirectoryMeta = async () => {
  const res = await api(`${BASE}/student-photos`);
  return {
    photos: res?.photos || {},
    accounts: res?.accounts || {},
  };
};

export const resetStudentAccountPassword = async (studentId) =>
  api(`${BASE}/student-accounts/${encodeURIComponent(studentId)}/reset-password`, {
    method: 'POST',
  });

export const saveStudentPhoto = async (studentId, photoUrl) =>
  api(`${BASE}/student-photos/${encodeURIComponent(studentId)}`, {
    method: 'PUT',
    body: { photo_url: photoUrl || '' },
  });

export const saveStudentPhotosBulk = async (photos) =>
  api(`${BASE}/student-photos/bulk`, {
    method: 'POST',
    body: { photos },
  });

// Saved student lists

export const fetchStudentLists = async () => (await api(`${BASE}/lists`)).map(mapList);

export const fetchStudentList = async (listId) => mapList(await api(`${BASE}/lists/${encodeURIComponent(listId)}`));

export const createStudentList = async ({ name, students }) => mapList(await api(`${BASE}/lists`, {
  method: 'POST',
  body: {
    name,
    students: students.map((s) => ({
      student_id: s.studentId,
      student_name: s.studentName,
      name_kh: s.nameKh || '',
      group: s.group || '',
    })),
  },
}));

export const updateStudentList = async (listId, { name, students }) =>
  mapList(
    await api(`${BASE}/lists/${encodeURIComponent(listId)}`, {
      method: 'PUT',
      body: {
        name,
        students: students.map((s) => ({
          student_id: s.studentId,
          student_name: s.studentName,
          name_kh: s.nameKh || '',
          group: s.group || '',
        })),
      },
    })
  );

export const deleteStudentList = (listId) => api(`${BASE}/lists/${encodeURIComponent(listId)}`, { method: 'DELETE' });

// Sessions and attendance

export const fetchSessions = async () => (await api(`${BASE}/sessions`)).map(mapSession);

export const fetchSession = async (id) => mapSession(await api(`${BASE}/sessions/${encodeURIComponent(id)}`));

export const setSessionStatus = async (id, status) => mapSession(await api(
  `${BASE}/sessions/${encodeURIComponent(id)}/status`, { method: 'PATCH', body: { status } },
));

export const renameSession = async (id, { title, className }) =>
  mapSession(
    await api(`${BASE}/sessions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: {
        ...(title !== undefined ? { title } : {}),
        ...(className !== undefined ? { class_name: className } : {}),
      },
    })
  );

export const markAllSessionStudentsPresent = async (sessionId, students = null) =>
  (
    await api(`${BASE}/sessions/${encodeURIComponent(sessionId)}/mark-all-present`, {
      method: 'POST',
      body: students ? { students } : {},
    })
  ).map(mapAttendance);

export const deleteSession = (id) => api(`${BASE}/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const fetchSessionAttendance = async (id) => (
  await api(`${BASE}/sessions/${encodeURIComponent(id)}/attendance`)
).map(mapAttendance);

export const manualCheckInStudent = async (
  sessionId,
  { studentId, studentName, statusType = 'present' }
) =>
  mapAttendance(
    await api(`${BASE}/sessions/${encodeURIComponent(sessionId)}/manual-check-in`, {
      method: 'POST',
      body: {
        student_id: studentId,
        student_name: studentName || '',
        status_type: statusType,
      },
    })
  );

export const removeStudentAttendance = (sessionId, studentId) =>
  api(
    `${BASE}/sessions/${encodeURIComponent(sessionId)}/attendance/${encodeURIComponent(studentId)}`,
    { method: 'DELETE' }
  );

export const fetchAllAttendance = async () => (await api(`${BASE}/attendance`)).map(mapAttendance);

// Public check-in (no account)

export const fetchPublicSession = async (id) => {
  const s = await api(`${BASE}/public/sessions/${encodeURIComponent(id)}`, { noRefresh: true });
  return {
    id: s.id,
    joinCode: s.join_code ?? null,
    title: s.title,
    className: s.class_name,
    opensAt: toDate(s.opens_at),
    closesAt: toDate(s.closes_at),
    // The server's view of the session: open, scheduled, expired or closed.
    status: s.status === 'closed' ? 'closed' : 'active',
    publicStatus: s.status,
    lateAfterMinutes: s.late_after_minutes ?? null,
    requiresRoster: s.requires_roster,
    requiresLocation: s.requires_location,
    location: s.location,
    radiusMeters: s.radius_meters,
  };
};

export const lookupStudent = async (sessionId, studentId) => {
  try {
    return mapStudent(await api(
      `${BASE}/public/sessions/${encodeURIComponent(sessionId)}/students/${encodeURIComponent(studentId)}`,
      { noRefresh: true },
    ));
  } catch (err) {
    if (err.code === 'not_on_list') return null;
    throw err;
  }
};

export const fetchPublicStudentPhoto = async (sessionId, studentId) => {
  const res = await api(
    `${BASE}/public/sessions/${encodeURIComponent(sessionId)}/students/${encodeURIComponent(studentId)}/photo`,
    { noRefresh: true }
  );
  return res?.photo_url || '';
};

export const uploadPublicStudentPhoto = async (sessionId, studentId, photoUrl) => {
  const res = await api(
    `${BASE}/public/sessions/${encodeURIComponent(sessionId)}/students/${encodeURIComponent(studentId)}/photo`,
    {
      method: 'PUT',
      noRefresh: true,
      body: { photo_url: photoUrl || '' },
    }
  );
  return res?.photo_url || '';
};

export const checkIn = async (
  sessionId,
  { studentId, studentName, location, photoUrl }
) => {
  const deviceToken = getOrCreateDeviceToken();
  return mapAttendance(
    await api(`${BASE}/public/sessions/${encodeURIComponent(sessionId)}/check-in`, {
      method: 'POST',
      noRefresh: true,
      body: {
        student_id: studentId,
        student_name: studentName || '',
        ...(location ? { location } : {}),
        ...(photoUrl !== undefined ? { photo_url: photoUrl } : {}),
        ...(deviceToken ? { device_token: deviceToken } : {}),
      },
    })
  );
};

// Create (no sessionId) or update a session. Dates are Date objects; rosterList is a saved
// list or null; locationSettings comes from the location form.
export async function saveSession({
  sessionId,
  sessionData,
  rosterList,
  locationSettings,
  notifyTelegram,
  shareOrigin,
}) {
  const body = {
    title: sessionData.title || '',
    class_name: sessionData.className || '',
    expected_students: Number(sessionData.expectedStudents) || 40,
    opens_at: sessionData.opensAt.toISOString(),
    closes_at: sessionData.closesAt.toISOString(),
    late_after_minutes:
      Number(sessionData.lateAfterMinutes) > 0 ? Number(sessionData.lateAfterMinutes) : null,
    prevent_buddy_checkin: sessionData.preventBuddyCheckin !== false,
    ...(notifyTelegram !== undefined ? { notify_telegram: Boolean(notifyTelegram) } : {}),
    ...(shareOrigin ? { share_origin: shareOrigin } : {}),
    ...buildSessionRestrictions(rosterList, locationSettings),
  };
  const path = sessionId ? `${BASE}/sessions/${encodeURIComponent(sessionId)}` : `${BASE}/sessions`;
  return mapSession(await api(path, { method: sessionId ? 'PUT' : 'POST', body }));
}

export async function createSessionsBatch({
  sessions,
  rosterList,
  locationSettings,
  notifyTelegram,
  shareOrigin,
}) {
  const restrictions = buildSessionRestrictions(rosterList, locationSettings);
  const payload = sessions.map((s) => ({
    title: s.title || '',
    class_name: s.className || '',
    expected_students: Number(s.expectedStudents) || 40,
    opens_at: s.opensAt.toISOString(),
    closes_at: s.closesAt.toISOString(),
    late_after_minutes: Number(s.lateAfterMinutes) > 0 ? Number(s.lateAfterMinutes) : null,
    prevent_buddy_checkin: s.preventBuddyCheckin !== false,
    ...restrictions,
  }));
  const created = await api(`${BASE}/sessions/batch`, {
    method: 'POST',
    body: {
      sessions: payload,
      ...(notifyTelegram !== undefined ? { notify_telegram: Boolean(notifyTelegram) } : {}),
      ...(shareOrigin ? { share_origin: shareOrigin } : {}),
    },
  });
  return created.map(mapSession);
}

export const clearSessionDeviceLocks = async (sessionId) =>
  mapSession(
    await api(`${BASE}/sessions/${encodeURIComponent(sessionId)}/device-locks`, {
      method: 'DELETE',
    })
  );

// Leave / Excuse Requests (Admin Review)

export const mapAdminLeaveRequest = (lr) => ({
  id: lr.id,
  sessionId: lr.session_id,
  sessionTitle: lr.session_title,
  className: lr.class_name,
  studentId: lr.student_id,
  studentName: lr.student_name,
  photoUrl: lr.photo_url || '',
  reasonType: lr.reason_type || 'sick',
  reasonText: lr.reason_text || '',
  attachmentUrl: lr.attachment_url || '',
  status: lr.status || 'pending',
  reviewerNote: lr.reviewer_note || '',
  createdAt: toDate(lr.created_at),
  reviewedAt: toDate(lr.reviewed_at),
});

export const fetchAdminLeaveRequests = async () =>
  ((await api(`${BASE}/leave-requests`)) || []).map(mapAdminLeaveRequest);

export const reviewAdminLeaveRequest = async (
  leaveId,
  { status, reviewerNote = '' }
) => {
  const res = await api(`${BASE}/leave-requests/${encodeURIComponent(leaveId)}`, {
    method: 'PATCH',
    body: {
      status,
      reviewer_note: reviewerNote,
    },
  });
  return {
    leaveRequest: mapAdminLeaveRequest(res.leave_request),
    attendanceRecord: res.attendance_record ? mapAttendance(res.attendance_record) : null,
  };
};

// Cloud Storage & Sync Status

export const fetchStorageStatus = () => api(`${BASE}/storage-status`);

export const triggerCloudSync = () =>
  api(`${BASE}/cloud-sync`, { method: 'POST' });

export const exportBackupData = () => api(`${BASE}/backup`);

export const restoreBackupData = (backupPayload) =>
  api(`${BASE}/restore`, { method: 'POST', body: backupPayload });

// Telegram Class Group Bot

export const mapTelegramSettings = (cfg) => ({
  enabled: Boolean(cfg?.enabled),
  configured: Boolean(cfg?.configured),
  hasBotToken: Boolean(cfg?.has_bot_token),
  botTokenMasked: cfg?.bot_token_masked || '',
  botUsername: cfg?.bot_username || '',
  chatId: cfg?.chat_id || '',
  chatTitle: cfg?.chat_title || '',
  publicBaseUrl: cfg?.public_base_url || '',
  autoNotifyOpen: cfg?.auto_notify_open !== false,
  autoNotifyClose: Boolean(cfg?.auto_notify_close),
  includeAbsentNames: Boolean(cfg?.include_absent_names),
  notifyLeaveRequests: Boolean(cfg?.notify_leave_requests),
  lastSentAt: toDate(cfg?.last_sent_at),
  lastError: cfg?.last_error || null,
});

export const fetchTelegramSettings = async () =>
  mapTelegramSettings(await api(`${BASE}/telegram`));

export const saveTelegramSettings = async ({
  enabled,
  botToken,
  clearBotToken,
  chatId,
  chatTitle,
  publicBaseUrl,
  autoNotifyOpen,
  autoNotifyClose,
  includeAbsentNames,
  notifyLeaveRequests,
}) => {
  const body = {};
  if (enabled !== undefined) body.enabled = Boolean(enabled);
  if (botToken !== undefined && botToken !== '') body.bot_token = botToken;
  if (clearBotToken) body.clear_bot_token = true;
  if (chatId !== undefined) body.chat_id = chatId;
  if (chatTitle !== undefined) body.chat_title = chatTitle;
  if (publicBaseUrl !== undefined) body.public_base_url = publicBaseUrl;
  if (autoNotifyOpen !== undefined) body.auto_notify_open = Boolean(autoNotifyOpen);
  if (autoNotifyClose !== undefined) body.auto_notify_close = Boolean(autoNotifyClose);
  if (includeAbsentNames !== undefined) body.include_absent_names = Boolean(includeAbsentNames);
  if (notifyLeaveRequests !== undefined) body.notify_leave_requests = Boolean(notifyLeaveRequests);

  return mapTelegramSettings(await api(`${BASE}/telegram`, { method: 'PUT', body }));
};

export const detectTelegramChats = async ({ botToken } = {}) =>
  api(`${BASE}/telegram/detect-chats`, {
    method: 'POST',
    body: botToken ? { bot_token: botToken } : {},
  });

export const sendTelegramTestMessage = async ({
  botToken,
  chatId,
  publicBaseUrl,
  shareOrigin,
} = {}) =>
  api(`${BASE}/telegram/test`, {
    method: 'POST',
    body: {
      ...(botToken ? { bot_token: botToken } : {}),
      ...(chatId ? { chat_id: chatId } : {}),
      ...(publicBaseUrl !== undefined ? { public_base_url: publicBaseUrl } : {}),
      ...(shareOrigin ? { share_origin: shareOrigin } : {}),
    },
  });

export const notifySessionOnTelegram = async (
  sessionId,
  { kind = 'open', shareOrigin = '' } = {}
) =>
  api(`${BASE}/sessions/${encodeURIComponent(sessionId)}/notify-telegram`, {
    method: 'POST',
    body: {
      kind,
      ...(shareOrigin ? { share_origin: shareOrigin } : {}),
    },
  });
