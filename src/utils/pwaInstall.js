import { useEffect, useState } from 'react';

let deferredInstallPrompt = null;
const listeners = new Set();

const notify = () => {
  const canInstall = Boolean(deferredInstallPrompt);
  listeners.forEach((fn) => fn(canInstall));
};

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    notify();
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    notify();
  });
}

export function detectDevicePlatform() {
  if (typeof navigator === 'undefined') {
    return { isIos: false, isAndroid: false, isMobile: false, isStandalone: false };
  }
  const ua = navigator.userAgent || '';
  const isIos =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);
  const isMobile = isIos || isAndroid || /Mobile/i.test(ua);
  const isStandalone =
    (typeof window !== 'undefined' &&
      window.matchMedia?.('(display-mode: standalone)')?.matches) ||
    Boolean(navigator.standalone);

  return { isIos, isAndroid, isMobile, isStandalone };
}

export function registerServiceWorker() {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  if (import.meta.env?.DEV) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

export async function promptInstallApp() {
  if (!deferredInstallPrompt) return false;
  const promptEvent = deferredInstallPrompt;
  deferredInstallPrompt = null;
  notify();
  try {
    promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    return choice?.outcome === 'accepted';
  } catch {
    return false;
  }
}

export function usePwaInstall() {
  const [canInstall, setCanInstall] = useState(Boolean(deferredInstallPrompt));
  const [platform, setPlatform] = useState(() => detectDevicePlatform());

  useEffect(() => {
    listeners.add(setCanInstall);
    setCanInstall(Boolean(deferredInstallPrompt));
    setPlatform(detectDevicePlatform());
    return () => listeners.delete(setCanInstall);
  }, []);

  return {
    canInstall,
    installApp: promptInstallApp,
    ...platform,
  };
}
