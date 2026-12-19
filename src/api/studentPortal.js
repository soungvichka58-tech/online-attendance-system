import { api } from './client.js';
import { getOrCreateDeviceToken } from '../utils/deviceToken.js';

const BASE = '/api/v1/student';
const toDate = (v) => (v ? new Date(v) : null);

export const mapStudentAccount = (s) => ({
  studentId: s.student_id,
  studentName: s.student_name,
  email: s.email || '',
  photoUrl: s.photo_url || '',
  hasCustomPassword: Boolean(s.has_custom_password),
});

export const mapLeaveRequest = (lr) =>
  lr
    ? {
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
      }
    : null;

export const mapStudentSession = (s) => ({
  id: s.id,
  joinCode: s.join_code || '',
  title: s.title,
  className: s.class_name,
  opensAt: toDate(s.opens_at),
  closesAt: toDate(s.closes_at),
  publicStatus: s.status,
  status: s.status === 'closed' ? 'closed' : 'active',
  lateAfterMinutes: s.late_after_minutes ?? null,
  preventBuddyCheckin: s.prevent_buddy_checkin !== false,
  requiresLocation: Boolean(s.requires_location),
  location: s.location ?? null,
  radiusMeters: s.radius_meters ?? null,
  myAttendance: s.my_attendance
    ? {
        id: s.my_attendance.id,
        statusType: s.my_attendance.status_type || 'present',
        manual: Boolean(s.my_attendance.manual),
        submittedAt: toDate(s.my_attendance.submitted_at),
        distanceMeters: s.my_attendance.distance_meters ?? null,
        locationAccuracy: s.my_attendance.accuracy_meters ?? null,
      }
    : null,
  myLeaveRequest: mapLeaveRequest(s.my_leave_request),
});

export const fetchStudentMe = async () =>
  mapStudentAccount(await api(`${BASE}/auth/me`, { noRefresh: true }));

export const loginStudentAccount = async (loginId, password) => {
  const res = await api(`${BASE}/auth/login`, {
    method: 'POST',
    noRefresh: true,
    body: { login_id: loginId, password },
  });
  return mapStudentAccount(res.student);
};

export const logoutStudentAccount = () =>
  api(`${BASE}/auth/logout`, { method: 'POST', noRefresh: true });

export const updateStudentAccountProfile = async ({
  email,
  photoUrl,
  currentPassword,
  newPassword,
}) => {
  const body = {};
  if (email !== undefined) body.email = email;
  if (photoUrl !== undefined) body.photo_url = photoUrl;
  if (currentPassword !== undefined) body.current_password = currentPassword;
  if (newPassword !== undefined) body.new_password = newPassword;

  const res = await api(`${BASE}/profile`, {
    method: 'PUT',
    noRefresh: true,
    body,
  });
  return mapStudentAccount(res);
};

export const fetchStudentSessions = async () => {
  const res = await api(`${BASE}/sessions`, { noRefresh: true });
  return {
    student: mapStudentAccount(res.student),
    sessions: (res.sessions || []).map(mapStudentSession),
  };
};

export const checkInFromStudentAccount = async (sessionId, { location } = {}) => {
  const deviceToken = getOrCreateDeviceToken();
  return api(`${BASE}/sessions/${encodeURIComponent(sessionId)}/check-in`, {
    method: 'POST',
    noRefresh: true,
    body: {
      ...(location ? { location } : {}),
      ...(deviceToken ? { device_token: deviceToken } : {}),
    },
  });
};

export const fetchStudentLeaveRequests = async () =>
  ((await api(`${BASE}/leave-requests`, { noRefresh: true })) || []).map(mapLeaveRequest);

export const submitStudentLeaveRequest = async (
  sessionId,
  { reasonType = 'sick', reasonText = '', attachmentUrl = '' }
) =>
  mapLeaveRequest(
    await api(`${BASE}/sessions/${encodeURIComponent(sessionId)}/leave-request`, {
      method: 'POST',
      noRefresh: true,
      body: {
        reason_type: reasonType,
        reason_text: reasonText,
        attachment_url: attachmentUrl || '',
      },
    })
  );
