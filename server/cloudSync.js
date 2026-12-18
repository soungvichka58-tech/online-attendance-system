// Optional Cloud Database Persistence Adapter (Supabase / PostgREST or Cloud JSON Webhook)
// Zero external npm dependencies — uses Node 18+ built-in global fetch.
//
// Supported environment variables:
//   1) Supabase (recommended free Postgres cloud DB):
//      SUPABASE_URL=https://<project-ref>.supabase.co
//      SUPABASE_SERVICE_ROLE_KEY=<service-role-or-secret-key>
//      SUPABASE_STATE_TABLE=gicb_kv_store   (optional, defaults to gicb_kv_store)
//      SUPABASE_STATE_ROW_ID=primary        (optional, defaults to primary)
//
//      Required SQL table in Supabase SQL Editor:
//      CREATE TABLE IF NOT EXISTS public.gicb_kv_store (
//        id text PRIMARY KEY,
//        state jsonb NOT NULL,
//        updated_at timestamptz NOT NULL DEFAULT now()
//      );
//
//   2) Custom Cloud JSON Endpoint (optional alternative):
//      CLOUD_STATE_URL=https://your-worker-or-db.example.com/gicb-state
//      CLOUD_STATE_TOKEN=<bearer-token>

export const SUPABASE_SETUP_SQL = `CREATE TABLE IF NOT EXISTS public.gicb_kv_store (
  id text PRIMARY KEY,
  state jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);`;

export function createCloudSyncAdapter(env = process.env) {
  const supabaseUrl = String(env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const supabaseKey = String(
    env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY || ''
  ).trim();
  const supabaseTable = String(env.SUPABASE_STATE_TABLE || 'gicb_kv_store').trim();
  const rowId = String(env.SUPABASE_STATE_ROW_ID || 'primary').trim();

  const customUrl = String(env.CLOUD_STATE_URL || '').trim();
  const customToken = String(env.CLOUD_STATE_TOKEN || '').trim();

  const provider =
    supabaseUrl && supabaseKey
      ? 'supabase'
      : customUrl
      ? 'custom_http'
      : 'local_only';

  let lastSyncedAt = null;
  let lastError = null;
  let syncing = false;

  const pullState = async () => {
    if (provider === 'local_only') return null;
    try {
      if (provider === 'supabase') {
        const url = `${supabaseUrl}/rest/v1/${encodeURIComponent(
          supabaseTable
        )}?id=eq.${encodeURIComponent(rowId)}&select=state,updated_at`;
        const res = await fetch(url, {
          method: 'GET',
          headers: {
            apikey: supabaseKey,
            Authorization: `Bearer ${supabaseKey}`,
            Accept: 'application/json',
          },
        });
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          throw new Error(`Supabase pull failed (${res.status}): ${text.slice(0, 180)}`);
        }
        const rows = await res.json();
        lastSyncedAt = new Date().toISOString();
        lastError = null;
        if (Array.isArray(rows) && rows[0]?.state && typeof rows[0].state === 'object') {
          return rows[0].state;
        }
        return null;
      }

      if (provider === 'custom_http') {
        const res = await fetch(customUrl, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            ...(customToken ? { Authorization: `Bearer ${customToken}` } : {}),
          },
        });
        if (res.status === 404) return null;
        if (!res.ok) {
          throw new Error(`Cloud pull failed (${res.status})`);
        }
        const payload = await res.json();
        lastSyncedAt = new Date().toISOString();
        lastError = null;
        return payload?.state && typeof payload.state === 'object' ? payload.state : payload;
      }
    } catch (err) {
      lastError = err.message || 'Cloud pull error';
      console.warn('[gicb-cloud-sync] Pull warning:', lastError);
    }
    return null;
  };

  const pushState = async (state) => {
    if (provider === 'local_only') return { synced: false, provider };
    syncing = true;
    try {
      if (provider === 'supabase') {
        const url = `${supabaseUrl}/rest/v1/${encodeURIComponent(
          supabaseTable
        )}?on_conflict=id`;
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            apikey: supabaseKey,
            Authorization: `Bearer ${supabaseKey}`,
            'Content-Type': 'application/json',
            Prefer: 'resolution=merge-duplicates,return=minimal',
          },
          body: JSON.stringify([
            {
              id: rowId,
              state,
              updated_at: new Date().toISOString(),
            },
          ]),
        });
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          throw new Error(`Supabase push failed (${res.status}): ${text.slice(0, 180)}`);
        }
        lastSyncedAt = new Date().toISOString();
        lastError = null;
        return { synced: true, provider, synced_at: lastSyncedAt };
      }

      if (provider === 'custom_http') {
        const res = await fetch(customUrl, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            ...(customToken ? { Authorization: `Bearer ${customToken}` } : {}),
          },
          body: JSON.stringify({
            id: rowId,
            state,
            updated_at: new Date().toISOString(),
          }),
        });
        if (!res.ok) {
          throw new Error(`Cloud push failed (${res.status})`);
        }
        lastSyncedAt = new Date().toISOString();
        lastError = null;
        return { synced: true, provider, synced_at: lastSyncedAt };
      }
    } catch (err) {
      lastError = err.message || 'Cloud push error';
      console.warn('[gicb-cloud-sync] Push warning:', lastError);
      return { synced: false, provider, error: lastError };
    } finally {
      syncing = false;
    }
    return { synced: false, provider };
  };

  const getStatus = (dbFilePath) => ({
    provider,
    cloud_configured: provider !== 'local_only',
    local_file: dbFilePath ? 'enabled' : 'memory_only',
    supabase_table: provider === 'supabase' ? supabaseTable : null,
    last_synced_at: lastSyncedAt,
    last_error: lastError,
    syncing,
    setup_sql: SUPABASE_SETUP_SQL,
  });

  return {
    provider,
    isConfigured: provider !== 'local_only',
    pullState,
    pushState,
    getStatus,
  };
}
