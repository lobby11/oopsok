import { fetchActiveJobsFromSupabase, isSupabaseReadEnabled } from '../scripts/lib/supabase.mjs';
import fs from 'node:fs';
import path from 'node:path';

function filterActive(jobs) {
  const now = Date.now();
  return (jobs || []).filter((j) => {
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
}

export async function loadSnapshotJobs() {
  if (isSupabaseReadEnabled()) {
    try {
      const remoteJobs = await fetchActiveJobsFromSupabase();
      if (Array.isArray(remoteJobs) && remoteJobs.length > 0) {
        return { jobs: filterActive(remoteJobs), refreshedAt: new Date().toISOString(), origin: 'supabase' };
      }
    } catch (err) {
      console.warn('[Vercel /api/jobs] Supabase read warning:', err.message);
    }
  }
  const fallbackPath = path.resolve(process.cwd(), 'public/data/jobs.json');
  if (fs.existsSync(fallbackPath)) {
    const snap = JSON.parse(fs.readFileSync(fallbackPath, 'utf-8'));
    return { jobs: filterActive(snap.jobs || []), refreshedAt: snap.refreshedAt || new Date().toISOString(), origin: 'static-fallback' };
  }
  return { jobs: [], refreshedAt: new Date().toISOString(), origin: 'empty' };
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  const snap = await loadSnapshotJobs();
  const total = snap.jobs.length;
  let jobs = snap.jobs;

  const category = String(req.query.category || '').slice(0, 40);
  const q = String(req.query.q || '').trim().slice(0, 100).toLowerCase();
  const type = String(req.query.type || '').slice(0, 40);
  const location = String(req.query.location || '').slice(0, 60).toLowerCase();
  const platform = String(req.query.platform || '').trim().slice(0, 60).toLowerCase();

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
    jobs = jobs.filter(j => (j.location || '').toLowerCase().includes(location) || (j.citySlug && j.citySlug.includes(location)));
  }
  if (platform) {
    jobs = jobs.filter(j => (j.platform || '').toLowerCase().includes(platform));
  }
  if (q) {
    jobs = jobs.filter(j =>
      (j.title || '').toLowerCase().includes(q) ||
      (j.company || '').toLowerCase().includes(q) ||
      (j.platform && j.platform.toLowerCase().includes(q)) ||
      (j.skills && j.skills.some(s => s.toLowerCase().includes(q))) ||
      (j.subCategory && j.subCategory.toLowerCase().includes(q))
    );
  }

  res.setHeader('Cache-Control', 's-maxage=30, stale-while-revalidate=60');
  res.status(200).json({
    origin: snap.origin,
    refreshedAt: snap.refreshedAt,
    total,
    filteredCount: jobs.length,
    sources: [],
    jobs
  });
}

