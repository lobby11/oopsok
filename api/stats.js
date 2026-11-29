import { loadSnapshotJobs } from './jobs.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  const snap = await loadSnapshotJobs();
  const jobs = snap.jobs || [];
  const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const weekly = jobs.filter(j => {
    const ts = new Date(j.firstSeenAt || j.postedAt).getTime();
    return !isNaN(ts) && ts > sevenDaysAgo;
  }).length;

  res.setHeader('Cache-Control', 's-maxage=30, stale-while-revalidate=60');
  res.status(200).json({
    origin: snap.origin,
    total: jobs.length,
    weekly,
    engineering: jobs.filter(j => j.category === 'ENGINEERING').length,
    product: jobs.filter(j => j.category === 'PRODUCT').length,
    ml_ai: jobs.filter(j => j.category === 'ML_AI').length,
    design: jobs.filter(j => j.category === 'DESIGN').length,
    internships: jobs.filter(j => j.jobType === 'INTERNSHIP').length,
    refreshedAt: snap.refreshedAt
  });
}

