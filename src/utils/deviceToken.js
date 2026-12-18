const STORAGE_KEY = 'gicb_device_token';

const randomToken = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '');
  }
  let out = '';
  for (let i = 0; i < 32; i += 1) {
    out += Math.floor(Math.random() * 16).toString(16);
  }
  return out;
};

export function getOrCreateDeviceToken() {
  if (typeof window === 'undefined') return '';
  try {
    const existing = window.localStorage.getItem(STORAGE_KEY);
    if (existing && /^[a-zA-Z0-9_-]{12,80}$/.test(existing)) {
      return existing;
    }
    const created = `dev_${randomToken()}`;
    window.localStorage.setItem(STORAGE_KEY, created);
    return created;
  } catch {
    return '';
  }
}
