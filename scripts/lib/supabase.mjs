/**
 * Zero-dependency Supabase REST Client
 * Supports both new API keys (sb_publishable_... / sb_secret_...) and legacy JWT keys.
 */

function getConfig() {
  const url = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '';
  const secretKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  return { url, publishableKey, secretKey };
}

export function isSupabaseReadEnabled() {
  const { url, publishableKey, secretKey } = getConfig();
  return Boolean(url && (publishableKey || secretKey));
}

export function isSupabaseWriteEnabled() {
  const { url, secretKey } = getConfig();
  return Boolean(url && secretKey);
}

function buildHeaders(key, extra = {}) {
  const headers = {
    apikey: key,
    'Content-Type': 'application/json',
    ...extra
  };
  // Legacy JWT keys (eyJ...) also use Authorization: Bearer; new sb_ keys use apikey only
  if (key.startsWith('eyJ')) {
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}

export async function fetchActiveJobsFromSupabase() {
  const { url, publishableKey, secretKey } = getConfig();
  const key = publishableKey || secretKey;
  if (!url || !key) return null;

  const allRows = [];
  const pageSize = 1000;
  let offset = 0;

  while (true) {
    const endpoint = `${url}/rest/v1/jobs?select=payload&order=rank_tier.asc,posted_at.desc`;
    const res = await fetch(endpoint, {
      headers: buildHeaders(key, {
        Range: `${offset}-${offset + pageSize - 1}`
      }),
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) {
      throw new Error(`Supabase read jobs failed: HTTP ${res.status}`);
    }
    const batch = await res.json();
    if (!Array.isArray(batch) || batch.length === 0) break;
    for (const row of batch) {
      if (row && row.payload) allRows.push(row.payload);
    }
    if (batch.length < pageSize) break;
    offset += pageSize;
  }

  return allRows;
}

function toIsoOrNull(val) {
  if (!val) return null;
  const ms = new Date(val).getTime();
  return isNaN(ms) ? null : new Date(ms).toISOString();
}

export async function upsertJobsToSupabase(jobs) {
  const { url, secretKey } = getConfig();
  if (!url || !secretKey || !Array.isArray(jobs) || jobs.length === 0) return;

  const nowIso = new Date().toISOString();
  const chunkSize = 400;

  for (let i = 0; i < jobs.length; i += chunkSize) {
    const chunk = jobs.slice(i, i + chunkSize).map((j) => ({
      id: j.id,
      content_hash: j.contentHash || null,
      platform: j.platform || 'Direct',
      category: j.category || null,
      job_type: j.jobType || null,
      workplace_type: j.workplaceType || null,
      rank_tier: typeof j.rankTier === 'number' ? j.rankTier : 4,
      posted_at: toIsoOrNull(j.postedAt),
      first_seen_at: toIsoOrNull(j.firstSeenAt),
      deadline: toIsoOrNull(j.deadline),
      expires_at: toIsoOrNull(j.expiresAt),
      payload: j,
      updated_at: nowIso
    }));

    const res = await fetch(`${url}/rest/v1/jobs?on_conflict=id`, {
      method: 'POST',
      headers: buildHeaders(secretKey, {
        Prefer: 'resolution=merge-duplicates,return=minimal'
      }),
      body: JSON.stringify(chunk),
      signal: AbortSignal.timeout(20000)
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Supabase upsert jobs failed (${res.status}): ${errText.slice(0, 200)}`);
    }
  }

  // Prune expired rows AND stale rows no longer in active snapshot
  await fetch(`${url}/rest/v1/jobs?or=(expires_at.lt.${encodeURIComponent(nowIso)},deadline.lt.${encodeURIComponent(nowIso)})`, {
    method: 'DELETE',
    headers: buildHeaders(secretKey, { Prefer: 'return=minimal' }),
    signal: AbortSignal.timeout(15000)
  }).catch(() => {});

  try {
    const activeIds = new Set(jobs.map(j => j.id));
    const existingIds = [];
    let off = 0;
    while (true) {
      const idRes = await fetch(`${url}/rest/v1/jobs?select=id`, {
        headers: buildHeaders(secretKey, { Range: `${off}-${off + 999}` }),
        signal: AbortSignal.timeout(15000)
      });
      if (!idRes.ok) break;
      const batch = await idRes.json();
      if (!Array.isArray(batch) || batch.length === 0) break;
      for (const r of batch) existingIds.push(r.id);
      if (batch.length < 1000) break;
      off += 1000;
    }

    const staleIds = existingIds.filter(id => !activeIds.has(id));
    if (existingIds.length > 500 && jobs.length < existingIds.length * 0.5) {
      console.warn(`⚠️ [Supabase] Safety guard: skipping stale deletion (${jobs.length} incoming vs ${existingIds.length} existing).`);
    } else {
      for (let i = 0; i < staleIds.length; i += 100) {
        const slice = staleIds.slice(i, i + 100).map(id => `"${String(id).replace(/"/g, '')}"`).join(',');
        await fetch(`${url}/rest/v1/jobs?id=in.(${encodeURIComponent(slice)})`, {
          method: 'DELETE',
          headers: buildHeaders(secretKey, { Prefer: 'return=minimal' }),
          signal: AbortSignal.timeout(15000)
        }).catch(() => {});
      }
      if (staleIds.length > 0) {
        console.log(`🧹 [Supabase] Pruned ${staleIds.length} stale/irrelevant rows.`);
      }
    }
  } catch (e) {}
}

export async function markClosedJobsInSupabase(closedIds = []) {
  const { url, secretKey } = getConfig();
  if (!url || !secretKey || !Array.isArray(closedIds) || closedIds.length === 0) return;

  const nowIso = new Date().toISOString();
  for (let i = 0; i < closedIds.length; i += 100) {
    const slice = closedIds.slice(i, i + 100).map(id => `"${String(id).replace(/"/g, '')}"`).join(',');
    const endpoint = `${url}/rest/v1/jobs?id=in.(${encodeURIComponent(slice)})`;
    const res = await fetch(endpoint, {
      method: 'PATCH',
      headers: buildHeaders(secretKey, { Prefer: 'return=minimal' }),
      body: JSON.stringify({ status: 'closed', closed_at: nowIso }),
      signal: AbortSignal.timeout(15000)
    }).catch(() => null);
    if (res && !res.ok) {
      await fetch(endpoint, {
        method: 'PATCH',
        headers: buildHeaders(secretKey, { Prefer: 'return=minimal' }),
        body: JSON.stringify({ status: 'closed' }),
        signal: AbortSignal.timeout(15000)
      }).catch(() => {});
    }
  }
  console.log(`🗄️ [Supabase] Marked ${closedIds.length} closed jobs (preserved for Saved/Applied history).`);
}

export async function loadSourceWindowsFromSupabase() {
  const { url, secretKey } = getConfig();
  if (!url || !secretKey) return null;
  const res = await fetch(`${url}/rest/v1/source_windows?select=source_key,first_run_at,last_run_at`, {
    headers: buildHeaders(secretKey),
    signal: AbortSignal.timeout(10000)
  });
  if (!res.ok) return null;
  const rows = await res.json();
  const out = {};
  for (const r of rows || []) {
    out[r.source_key] = { firstRunAt: r.first_run_at, lastRunAt: r.last_run_at };
  }
  return out;
}

export async function saveSourceWindowsToSupabase(windows) {
  const { url, secretKey } = getConfig();
  if (!url || !secretKey || !windows) return;
  const rows = Object.entries(windows).map(([source_key, v]) => ({
    source_key,
    first_run_at: v.firstRunAt,
    last_run_at: v.lastRunAt
  }));
  if (rows.length === 0) return;
  await fetch(`${url}/rest/v1/source_windows?on_conflict=source_key`, {
    method: 'POST',
    headers: buildHeaders(secretKey, { Prefer: 'resolution=merge-duplicates,return=minimal' }),
    body: JSON.stringify(rows),
    signal: AbortSignal.timeout(10000)
  }).catch(() => {});
}

export async function loadSeenIndexFromSupabase() {
  const { url, secretKey } = getConfig();
  if (!url || !secretKey) return null;
  const out = {};
  const pageSize = 1000;
  let offset = 0;

  while (true) {
    const res = await fetch(`${url}/rest/v1/seen_index?select=key,first_seen_at,last_seen_at,posted_at,apply_url`, {
      headers: buildHeaders(secretKey, { Range: `${offset}-${offset + pageSize - 1}` }),
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) return null;
    const rows = await res.json();
    if (!Array.isArray(rows) || rows.length === 0) break;
    for (const r of rows) {
      if (r.key === '__yc_seen_cache__') continue;
      out[r.key] = {
        firstSeenAt: r.first_seen_at,
        lastSeenAt: r.last_seen_at,
        postedAt: r.posted_at,
        applyUrl: r.apply_url
      };
    }
    if (rows.length < pageSize) break;
    offset += pageSize;
  }
  return out;
}

export async function saveSeenIndexToSupabase(ledger) {
  const { url, secretKey } = getConfig();
  if (!url || !secretKey || !ledger) return;
  const entries = Object.entries(ledger).map(([key, v]) => ({
    key,
    first_seen_at: toIsoOrNull(v.firstSeenAt) || new Date().toISOString(),
    last_seen_at: toIsoOrNull(v.lastSeenAt) || new Date().toISOString(),
    posted_at: toIsoOrNull(v.postedAt),
    apply_url: v.applyUrl || null
  }));
  const chunkSize = 500;
  for (let i = 0; i < entries.length; i += chunkSize) {
    await fetch(`${url}/rest/v1/seen_index?on_conflict=key`, {
      method: 'POST',
      headers: buildHeaders(secretKey, { Prefer: 'resolution=merge-duplicates,return=minimal' }),
      body: JSON.stringify(entries.slice(i, i + chunkSize)),
      signal: AbortSignal.timeout(15000)
    }).catch(() => {});
  }
}

export async function loadYcCacheFromSupabase() {
  const { url, secretKey } = getConfig();
  if (!url || !secretKey) return null;
  try {
    const res = await fetch(`${url}/rest/v1/seen_index?key=eq.__yc_seen_cache__&select=apply_url`, {
      headers: buildHeaders(secretKey),
      signal: AbortSignal.timeout(10000)
    });
    if (!res.ok) return null;
    const rows = await res.json();
    if (!Array.isArray(rows) || !rows[0]?.apply_url) return null;
    return JSON.parse(rows[0].apply_url);
  } catch {
    return null;
  }
}

export async function saveYcCacheToSupabase(cache) {
  const { url, secretKey } = getConfig();
  if (!url || !secretKey || !cache) return;
  const nowIso = new Date().toISOString();
  await fetch(`${url}/rest/v1/seen_index?on_conflict=key`, {
    method: 'POST',
    headers: buildHeaders(secretKey, { Prefer: 'resolution=merge-duplicates,return=minimal' }),
    body: JSON.stringify([{
      key: '__yc_seen_cache__',
      first_seen_at: nowIso,
      last_seen_at: nowIso,
      posted_at: null,
      apply_url: JSON.stringify(cache)
    }]),
    signal: AbortSignal.timeout(15000)
  }).catch(() => {});
}
