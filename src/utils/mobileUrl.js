import { useEffect, useState } from 'react';
import { api } from '../api/client';

let cachedLanIp = null;
let fetchPromise = null;

const isLoopbackHost = (hostname) =>
  hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';

export async function fetchLanIp() {
  if (cachedLanIp) return cachedLanIp;
  if (!fetchPromise) {
    fetchPromise = api('/api/v1/attendflow/public/network-info', { noRefresh: true })
      .then((data) => {
        cachedLanIp = data?.primary_lan_ip || null;
        return cachedLanIp;
      })
      .catch(() => null);
  }
  return fetchPromise;
}

export function buildOriginWithHost(hostOverride) {
  if (typeof window === 'undefined') return '';
  if (!hostOverride) return window.location.origin;
  const portPart = window.location.port ? `:${window.location.port}` : '';
  return `${window.location.protocol}//${hostOverride}${portPart}`;
}

// Returns a phone-reachable origin:
// - In cloud deployments (Render/Railway/custom HTTPS domain), returns window.location.origin.
// - On a laptop opened via localhost:5173 or localhost:3000, replaces localhost with the
//   laptop's Wi-Fi/Hotspot LAN IPv4 (e.g. http://192.168.1.25:5173) so phones can scan & open!
export function useShareableOrigin() {
  const [origin, setOrigin] = useState(() =>
    typeof window !== 'undefined' ? window.location.origin : ''
  );
  const [isLocalhost, setIsLocalhost] = useState(() =>
    typeof window !== 'undefined' ? isLoopbackHost(window.location.hostname) : false
  );
  const [lanIp, setLanIp] = useState(cachedLanIp);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const loopback = isLoopbackHost(window.location.hostname);
    setIsLocalhost(loopback);
    if (!loopback) {
      setOrigin(window.location.origin);
      return;
    }
    fetchLanIp().then((ip) => {
      if (ip) {
        setLanIp(ip);
        setOrigin(buildOriginWithHost(ip));
      }
    });
  }, []);

  return {
    origin,
    isLocalhost,
    lanIp,
  };
}
