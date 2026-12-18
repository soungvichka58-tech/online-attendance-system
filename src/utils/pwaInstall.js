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

  useEffect(() => {
    listeners.add(setCanInstall);
    setCanInstall(Boolean(deferredInstallPrompt));
    return () => listeners.delete(setCanInstall);
  }, []);

  return {
    canInstall,
    installApp: promptInstallApp,
  };
}
