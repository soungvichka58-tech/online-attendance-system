// Real-time WebSocket stream for signed-in GICB classmates (/ws?role=student)
import { API_URL } from './client.js';

const CLOSE_UNAUTHORIZED = 4401;
const CLOSE_POLICY = 1008;

const studentSocketUrl = () => {
  const explicit = import.meta.env?.VITE_WS_URL;
  if (explicit) {
    const sep = explicit.includes('?') ? '&' : '?';
    return `${explicit}${sep}role=student`;
  }
  if (API_URL) return `${API_URL.replace(/^http/, 'ws')}/ws?role=student`;
  return `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/ws?role=student`;
};

const listeners = new Map();
const statusListeners = new Set();
let socket = null;
let wanted = false;
let connected = false;
let retryDelay = 1000;
let retryTimer = null;

const setConnected = (next) => {
  if (connected === next) return;
  connected = next;
  statusListeners.forEach((fn) => {
    try {
      fn(connected);
    } catch (err) {
      console.error(err);
    }
  });
};

const deliver = (message) => {
  (listeners.get(message.type) || []).forEach((handler) => {
    try {
      handler(message.data);
    } catch (err) {
      console.error(err);
    }
  });
};

function connect() {
  if (!wanted || socket || typeof WebSocket === 'undefined') return;
  const current = new WebSocket(studentSocketUrl());
  socket = current;

  current.onopen = () => {
    retryDelay = 1000;
    setConnected(true);
  };

  current.onmessage = (event) => {
    try {
      deliver(JSON.parse(event.data));
    } catch {
      // Ignore non-JSON frames
    }
  };

  current.onclose = (event) => {
    if (socket === current) socket = null;
    setConnected(false);
    if (!wanted) return;
    if (event.code === CLOSE_POLICY || event.code === CLOSE_UNAUTHORIZED) {
      wanted = false;
      return;
    }
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 20000);
  };
}

export function startStudentRealtime() {
  wanted = true;
  connect();
}

export function stopStudentRealtime() {
  wanted = false;
  clearTimeout(retryTimer);
  setConnected(false);
  socket?.close();
  socket = null;
}

export function onStudentRealtime(type, handler) {
  if (!listeners.has(type)) listeners.set(type, new Set());
  listeners.get(type).add(handler);
  return () => listeners.get(type)?.delete(handler);
}

export function onStudentRealtimeStatus(handler) {
  statusListeners.add(handler);
  handler(connected);
  return () => statusListeners.delete(handler);
}

export const STUDENT_SESSIONS_CHANGED = 'student.sessions.changed';
export const STUDENT_ATTENDANCE_UPDATED = 'student.attendance.updated';
export const STUDENT_ATTENDANCE_REMOVED = 'student.attendance.removed';
export const STUDENT_LEAVE_UPDATED = 'student.leave_request.updated';
