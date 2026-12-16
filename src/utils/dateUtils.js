export const toValidDate = (timestamp) => {
  if (!timestamp) return null;
  const date = timestamp?.toDate ? timestamp.toDate() : timestamp instanceof Date ? timestamp : new Date(timestamp);
  return Number.isNaN(date.getTime()) ? null : date;
};

export const formatDateTime = (timestamp) => {
  const date = toValidDate(timestamp);
  if (!date) return '—';
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
};

export const formatDateOnly = (timestamp) => {
  const date = toValidDate(timestamp);
  if (!date) return '—';
  const pad = (n) => (n < 10 ? '0' + n : String(n));
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

export const formatTimeOnly = (timestamp) => {
  const date = toValidDate(timestamp);
  if (!date) return '—';
  return new Intl.DateTimeFormat('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(date);
};

export const formatCheckInTimestamp = (timestamp) => {
  const date = toValidDate(timestamp);
  if (!date) return '';
  const pad = (n) => (n < 10 ? '0' + n : String(n));
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
};

export const getSessionComputedStatus = (session) => {
  if (!session) return 'closed';
  if (session.status === 'closed') return 'closed';

  const now = new Date();
  const opensAt = toValidDate(session.opensAt);
  const closesAt = toValidDate(session.closesAt);
  if (!opensAt || !closesAt) return 'closed';

  if (now < opensAt) return 'scheduled';
  if (now > closesAt) return 'expired';
  return 'open';
};

export const formatRelativeDuration = (ms) => {
  const totalMinutes = Math.max(1, Math.round(Math.abs(ms) / 60000));
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours < 24) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
};

export const getSessionTimeHint = (session) => {
  if (!session) return '';
  const status = getSessionComputedStatus(session);
  const now = Date.now();
  const opensAt = toValidDate(session.opensAt);
  const closesAt = toValidDate(session.closesAt);

  if (status === 'open' && closesAt) {
    return `${formatRelativeDuration(closesAt.getTime() - now)} remaining`;
  }
  if (status === 'scheduled' && opensAt) {
    return `Opens in ${formatRelativeDuration(opensAt.getTime() - now)}`;
  }
  if (status === 'closed') {
    return 'Closed manually';
  }
  return closesAt ? `Ended ${formatDateTime(closesAt)}` : 'Expired';
};

export const toDateTimeLocalString = (dateObj) => {
  const date = toValidDate(dateObj) || new Date();
  const pad = (n) => (n < 10 ? '0' + n : String(n));
  return (
    date.getFullYear() +
    '-' +
    pad(date.getMonth() + 1) +
    '-' +
    pad(date.getDate()) +
    'T' +
    pad(date.getHours()) +
    ':' +
    pad(date.getMinutes())
  );
};

export const formatShortMonthDay = (timestamp) => {
  const date = toValidDate(timestamp);
  if (!date) return '—';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
  }).format(date);
};

export const shiftDays = (referenceDate, days) => {
  const base = toValidDate(referenceDate) || new Date();
  const next = new Date(base);
  next.setDate(next.getDate() + days);
  return next;
};

export const getWeekBounds = (referenceDate = new Date()) => {
  const base = toValidDate(referenceDate) || new Date();
  const dayOfWeek = base.getDay(); // 0 (Sun) .. 6 (Sat)
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;

  const start = new Date(base.getFullYear(), base.getMonth(), base.getDate() + diffToMonday, 0, 0, 0, 0);
  const end = new Date(
    start.getFullYear(),
    start.getMonth(),
    start.getDate() + 6,
    23,
    59,
    59,
    999
  );

  const sameYear = start.getFullYear() === end.getFullYear();
  const startFmt = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(start);
  const endFmt = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(end);

  return {
    start,
    end,
    label: `${startFmt} – ${endFmt}`,
  };
};

export const toMonthInputString = (dateObj = new Date()) => {
  const d = toValidDate(dateObj) || new Date();
  const pad = (n) => (n < 10 ? '0' + n : String(n));
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
};

export const getMonthBounds = (yearMonthStr) => {
  const match = String(yearMonthStr || '').match(/^(\d{4})-(\d{2})$/);
  const now = new Date();
  const year = match ? Number(match[1]) : now.getFullYear();
  const monthIndex = match ? Number(match[2]) - 1 : now.getMonth();

  const start = new Date(year, monthIndex, 1, 0, 0, 0, 0);
  const end = new Date(year, monthIndex + 1, 0, 23, 59, 59, 999);
  const label = new Intl.DateTimeFormat('en-US', {
    month: 'long',
    year: 'numeric',
  }).format(start);

  return { start, end, label };
};

export const isWithinBounds = (timestamp, bounds) => {
  if (!bounds) return true;
  const date = toValidDate(timestamp);
  if (!date) return false;
  const ms = date.getTime();
  return ms >= bounds.start.getTime() && ms <= bounds.end.getTime();
};

