/**
 * OOPSOK — Standalone Production Server
 * Native Node.js HTTP server with zero external dependencies
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { loadEnv } from './scripts/lib/env.mjs';
import { isSupabaseReadEnabled, fetchActiveJobsFromSupabase } from './scripts/lib/supabase.mjs';
import { runIngestion } from './scripts/ingest.mjs';

loadEnv();

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, 'public');
const PORT = process.env.PORT || 3001;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

let snapshotCache = { path: null, mtimeMs: 0, payload: null };

function readSnapshotIfValid(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    const stat = fs.statSync(filePath);
    if (snapshotCache.path === filePath && snapshotCache.mtimeMs === stat.mtimeMs && snapshotCache.payload) {
      return snapshotCache.payload;
    }
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    if (parsed && Array.isArray(parsed.jobs) && parsed.jobs.length > 0) {
      snapshotCache = { path: filePath, mtimeMs: stat.mtimeMs, payload: parsed };
      return parsed;
    }
  } catch (e) {}
  return null;
}

function getJobsSnapshot() {
  const dataPath = path.join(PUBLIC_DIR, 'data/jobs.json');
  const backupPath = path.join(PUBLIC_DIR, 'data/jobs.backup.json');
  const now = Date.now();

  const filterActive = (payload) => {
    if (!payload || !Array.isArray(payload.jobs)) return payload;
    const active = payload.jobs.filter((j) => {
      if (j.deadline) {
        const dMs = new Date(j.deadline).getTime();
        if (!isNaN(dMs) && dMs < now) return false;
      }
      if (j.expiresAt) {
        const eMs = new Date(j.expiresAt).getTime();
        if (!isNaN(eMs) && eMs < now) return false;
      }
      return true;
    });
    return { ...payload, total: active.length, jobs: active };
  };

  const primary = readSnapshotIfValid(dataPath);
  if (primary) return filterActive(primary);

  // Resilient fallback to Last Known Good snapshot
  const backup = readSnapshotIfValid(backupPath);
  if (backup) return filterActive(backup);

  return { refreshedAt: new Date().toISOString(), total: 0, sources: [], jobs: [] };
}

let supabaseCache = { fetchedAt: 0, payload: null };
const SUPABASE_CACHE_TTL_MS = 60 * 1000;

async function getJobsSnapshotAsync() {
  if (!isSupabaseReadEnabled()) {
    return getJobsSnapshot();
  }
  const now = Date.now();
  if (supabaseCache.payload && (now - supabaseCache.fetchedAt) < SUPABASE_CACHE_TTL_MS) {
    return supabaseCache.payload;
  }
  try {
    const jobs = await fetchActiveJobsFromSupabase();
    if (Array.isArray(jobs) && jobs.length > 0) {
      const payload = {
        refreshedAt: new Date(now).toISOString(),
        total: jobs.length,
        sources: [],
        jobs
      };
      supabaseCache = { fetchedAt: now, payload };
      return payload;
    }
  } catch (err) {
    console.warn('⚠️ [Supabase] Read fallback to local snapshot:', err.message);
  }
  return getJobsSnapshot();
}

// Automatic Hourly Ingestion Scheduler (Brabble Background Engine)
const SYNC_INTERVAL_MS = 60 * 60 * 1000; // 60 minutes
let lastSyncTimestamp = new Date();
let nextSyncTimestamp = new Date(Date.now() + SYNC_INTERVAL_MS);
let isSyncing = false;

async function triggerScheduledIngestion() {
  if (isSyncing) return;
  isSyncing = true;
  console.log(`⏰ [CRON] Executing scheduled hourly ingestion pass at ${new Date().toISOString()}...`);
  try {
    await execFileAsync(process.execPath, [path.join(__dirname, 'scripts/ingest.mjs')], {
      cwd: __dirname,
      timeout: 300000,
      maxBuffer: 15 * 1024 * 1024
    });
    lastSyncTimestamp = new Date();
    nextSyncTimestamp = new Date(Date.now() + SYNC_INTERVAL_MS);
    console.log(`✅ [CRON] Hourly pass completed. Next scheduled sync: ${nextSyncTimestamp.toISOString()}`);
  } catch (err) {
    console.error(`❌ [CRON] Hourly ingestion pass error:`, err.message);
  } finally {
    isSyncing = false;
  }
}

// Start recurring 60-minute automatic background sync
setInterval(triggerScheduledIngestion, SYNC_INTERVAL_MS);

const ALLOWED_ORIGINS = new Set([
  'http://localhost:3001',
  'http://localhost:3002',
  'http://127.0.0.1:3001',
  'http://127.0.0.1:3002',
  ...(process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',').map(s => s.trim()).filter(Boolean) : [])
]);

function setSecurityHeaders(req, res) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'"
  );
}

function isAuthorizedScrapeRequest(req) {
  const secret = process.env.INGEST_SECRET;
  if (secret) {
    return req.headers.authorization === `Bearer ${secret}`;
  }
  if (req.headers['x-forwarded-for'] || req.headers.forwarded) {
    return false;
  }
  const addr = req.socket?.remoteAddress || '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

async function handleRequest(req, res) {
  let reqUrl;
  try {
    reqUrl = new URL(req.url || '/', 'http://localhost');
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('Bad Request');
    return;
  }
  const pathname = reqUrl.pathname;

  setSecurityHeaders(req, res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // API 1: GET /api/jobs
  if (req.method === 'GET' && pathname === '/api/jobs') {
    const snapshot = await getJobsSnapshotAsync();
    let jobs = snapshot.jobs || [];

    const category = (reqUrl.searchParams.get('category') || '').slice(0, 40);
    const q = (reqUrl.searchParams.get('q') || '').trim().slice(0, 100).toLowerCase();
    const type = (reqUrl.searchParams.get('type') || '').slice(0, 40);
    const location = (reqUrl.searchParams.get('location') || '').slice(0, 60).toLowerCase();

    if (category) {
      if (category.toUpperCase() === 'INTERNSHIPS') {
        jobs = jobs.filter(j => j.jobType === 'INTERNSHIP');
      } else {
        jobs = jobs.filter(j => j.category === category.toUpperCase());
      }
    }

    if (type) {
      jobs = jobs.filter(j => j.jobType === type.toUpperCase());
    }

    if (location) {
      jobs = jobs.filter(j => j.location.toLowerCase().includes(location) || (j.citySlug && j.citySlug.includes(location)));
    }

    const platform = (reqUrl.searchParams.get('platform') || '').trim().slice(0, 60).toLowerCase();
    if (platform) {
      jobs = jobs.filter(j => (j.platform || '').toLowerCase().includes(platform));
    }

    if (q) {
      jobs = jobs.filter(j => 
        j.title.toLowerCase().includes(q) ||
        j.company.toLowerCase().includes(q) ||
        (j.platform && j.platform.toLowerCase().includes(q)) ||
        (j.skills && j.skills.some(s => s.toLowerCase().includes(q))) ||
        (j.subCategory && j.subCategory.toLowerCase().includes(q))
      );
    }

    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      refreshedAt: snapshot.refreshedAt,
      total: snapshot.total,
      filteredCount: jobs.length,
      sources: snapshot.sources || [],
      jobs: jobs
    }));
    return;
  }

  // API 2: GET /api/stats
  if (req.method === 'GET' && pathname === '/api/stats') {
    const snapshot = await getJobsSnapshotAsync();
    const jobs = snapshot.jobs || [];

    const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const weekly = jobs.filter(j => {
      const ts = new Date(j.firstSeenAt || j.postedAt).getTime();
      return !isNaN(ts) && ts > sevenDaysAgo;
    }).length;

    const stats = {
      total: jobs.length,
      weekly,
      engineering: jobs.filter(j => j.category === 'ENGINEERING').length,
      product: jobs.filter(j => j.category === 'PRODUCT').length,
      ml_ai: jobs.filter(j => j.category === 'ML_AI').length,
      design: jobs.filter(j => j.category === 'DESIGN').length,
      internships: jobs.filter(j => j.jobType === 'INTERNSHIP').length,
      sources: snapshot.sources || [],
      refreshedAt: snapshot.refreshedAt,
      lastSync: lastSyncTimestamp.toISOString(),
      nextSync: nextSyncTimestamp.toISOString(),
      syncIntervalMinutes: 60
    };

    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(stats));
    return;
  }

  // API 3: POST /api/scrape (Protected: localhost or INGEST_SECRET)
  if (req.method === 'POST' && pathname === '/api/scrape') {
    if (!isAuthorizedScrapeRequest(req)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, error: 'Forbidden' }));
      return;
    }
    try {
      const result = await runIngestion();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: true, total: result?.total || 0 }));
    } catch (err) {
      console.error('❌ [API /api/scrape] Error:', err.message);
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, error: 'Ingestion failed' }));
    }
    return;
  }

  // Deep linking: /job/:id -> serve index.html
  if (pathname.startsWith('/job/')) {
    const indexPath = path.join(PUBLIC_DIR, 'index.html');
    fs.readFile(indexPath, (err, data) => {
      if (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Internal Server Error');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(data);
    });
    return;
  }

  // Static File Serving with strict path.sep boundary check
  let decodedPath = '/';
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('Bad Request');
    return;
  }
  const safeRel = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
  const normalizedRel = safeRel.replace(/\\/g, '/');
  if (normalizedRel === 'data/seen_index.json' || normalizedRel === 'data/jobs.backup.json' || normalizedRel === 'data/source_windows.json') {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
    return;
  }
  const filePath = path.resolve(PUBLIC_DIR, safeRel);

  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
    return;
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      // Fallback to index.html for SPA routing
      const indexPath = path.join(PUBLIC_DIR, 'index.html');
      fs.readFile(indexPath, (readErr, content) => {
        if (readErr) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('404 Not Found');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(content);
      });
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      'Pragma': 'no-cache',
      'Expires': '0'
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

const HOST = process.env.HOST || '127.0.0.1';
const PORTS = [3001, 3002];
PORTS.forEach(port => {
  const s = http.createServer(handleRequest);
  s.listen(port, HOST, () => {
    console.log(`====================================================`);
    console.log(`🚀 ROON Server active at: http://localhost:${port}`);
    console.log(`📡 Ingestion Engine & APIs active at: /api/jobs, /api/stats`);
    console.log(`⏰ Automatic Ingestion Timer: Recurring every 60 minutes`);
    console.log(`====================================================`);
  });
  s.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.warn(`Notice: Port ${port} already bound, skipping duplicate.`);
    } else {
      console.error(`Port ${port} error:`, err);
    }
  });
});
