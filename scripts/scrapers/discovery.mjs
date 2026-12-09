/**
 * General-Purpose ATS & Career Page Discovery Scraper
 * Uses Google Custom Search JSON API (GOOGLE_CSE_API_KEY + GOOGLE_CSE_CX) on a rotating
 * hourly query budget, validates each candidate URL via a lightweight live HTTP check,
 * and normalizes through classifyDomainJob + resolveWorkMode + resolveIndiaEligibility.
 *
 * All jobs are tagged `platform: 'Discovered'` with lower confidence/ranking tier until verified.
 */

import crypto from 'node:crypto';
import { fetchWithRetry } from '../lib/http_client.mjs';
import { validateJob } from '../lib/job_schema.mjs';
import { classifyDomainJob, resolveWorkMode, resolveIndiaEligibility, extractExperience } from '../lib/normalize.mjs';
import { extractCitySlugs, extractWholeWordSkills, stripHtmlOnce } from '../lib/text_utils.mjs';

const DISCOVERY_QUERIES = [
  'site:boards.greenhouse.io ("software engineer" OR "product manager") India',
  'site:jobs.lever.co ("software engineer" OR "ml engineer" OR "product designer") India',
  'site:jobs.ashbyhq.com ("engineer" OR "product manager" OR "ai") India',
  'site:careers.* ("software engineer" OR "product manager") (Bengaluru OR Hyderabad OR Pune OR Remote)',
  'site:boards.greenhouse.io ("intern" OR "internship") (software OR data OR design) India',
  'site:jobs.lever.co ("intern" OR "internship") (software OR product OR ml) India'
];

const MAX_QUERIES_PER_RUN = 2;       // Modest hourly API quota & latency budget
const MAX_VERIFY_PER_QUERY = 5;      // Cap live verification fetches per query
const DISCOVERY_BUDGET_MS = 45000;   // Hard time budget

export function isPlausibleJobUrl(rawUrl = '') {
  try {
    const u = new URL(rawUrl);
    if (!['http:', 'https:'].includes(u.protocol)) return false;
    const host = u.hostname.toLowerCase();
    const p = u.pathname.toLowerCase();
    if (host.includes('greenhouse.io')) return /\/jobs\/\d+/.test(p);
    if (host.includes('lever.co')) return /^\/[a-z0-9_-]+\/[a-f0-9-]{8,}/i.test(p);
    if (host.includes('ashbyhq.com')) return /^\/[a-z0-9_-]+\/[a-f0-9-]{8,}/i.test(p);
    return /\/(jobs?|careers?|openings?|positions?|roles?)\//i.test(p) && p.length > 6;
  } catch {
    return false;
  }
}

export function normalizeDiscoveryCandidate(item, pageText = '') {
  const titleRaw = (item.title || '').replace(/\s*[-|–]\s*(Greenhouse|Lever|Ashby|Careers|Jobs).*$/i, '').trim();
  const url = (item.link || '').trim();
  if (!titleRaw || !isPlausibleJobUrl(url)) return null;

  const snippet = stripHtmlOnce(`${item.snippet || ''} ${pageText.slice(0, 2000)}`);
  const cls = classifyDomainJob(titleRaw, snippet, []);
  if (!cls) return null;

  // Extract company from ATS path or title separator when available
  let company = null;
  try {
    const u = new URL(url);
    const parts = u.pathname.split('/').filter(Boolean);
    if ((u.hostname.includes('greenhouse.io') || u.hostname.includes('lever.co') || u.hostname.includes('ashbyhq.com')) && parts[0]) {
      company = parts[0].replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    }
  } catch {}
  if (!company) return null;

  const wm = resolveWorkMode({ location: snippet.slice(0, 300) }, snippet);
  const { indiaEligible, inIndia, remoteIndiaEligible } = resolveIndiaEligibility({
    location: snippet.slice(0, 400),
    isRemote: wm.workplaceType === 'REMOTE'
  });
  if (indiaEligible === false) return null;

  const isIntern = /\b(intern|internship|interns)\b/i.test(titleRaw);
  const exp = extractExperience(titleRaw, snippet, isIntern);
  const { citySlug, citySlugs } = extractCitySlugs([snippet.slice(0, 300)], wm.workplaceType === 'REMOTE');
  const hash = crypto.createHash('md5').update(`disc-${url}`).digest('hex').slice(0, 12);

  const job = {
    id: `dsc-${hash}`,
    title: titleRaw,
    company,
    category: cls.category,
    canonicalRole: cls.canonicalRole,
    subCategory: cls.subCategory,
    roleLevel: cls.roleLevel ?? null,
    jobType: isIntern ? 'INTERNSHIP' : 'FULL_TIME',
    experienceLevel: exp.level,
    experienceLabel: exp.label,
    workplaceType: wm.workplaceType,
    workplacePolicy: wm.workplacePolicy,
    timing: isIntern ? 'Internship' : 'Full Time',
    location: inIndia ? 'India' : (wm.workplaceType === 'REMOTE' ? 'Remote' : null),
    citySlug: citySlug ?? null,
    citySlugs,
    salary: null,
    openings: null,
    skills: extractWholeWordSkills([], `${titleRaw} ${snippet}`, 6),
    platform: 'Discovered',
    applyUrl: url,
    shareUrl: `/job/dsc-${hash}`,
    postedAt: null,
    postedAtConfidence: 'unknown',
    deadline: null,
    expiresAt: null,
    indiaEligible: indiaEligible ?? null,
    inIndia,
    remoteIndiaEligible,
    roleConfidence: Math.min(cls.roleConfidence || 0.7, 0.7),
    classificationSource: 'search_discovery',
    contentHash: hash
  };

  const { valid } = validateJob(job);
  return valid ? job : null;
}

export async function scrapeDiscovery() {
  const apiKey = process.env.GOOGLE_CSE_API_KEY;
  const cx = process.env.GOOGLE_CSE_CX;
  if (!apiKey || !cx) {
    console.log('[Discovery] GOOGLE_CSE_API_KEY / GOOGLE_CSE_CX not set — skipping.');
    return { jobs: [], status: 'skipped' };
  }

  const startMs = Date.now();
  const hourBucket = new Date().getUTCHours();
  const queries = [];
  for (let i = 0; i < MAX_QUERIES_PER_RUN; i++) {
    queries.push(DISCOVERY_QUERIES[(hourBucket + i) % DISCOVERY_QUERIES.length]);
  }

  const jobs = [];
  const seen = new Set();
  let failed = 0;

  for (const q of queries) {
    if (Date.now() - startMs > DISCOVERY_BUDGET_MS) break;
    const cseUrl = `https://www.googleapis.com/customsearch/v1?key=${encodeURIComponent(apiKey)}&cx=${encodeURIComponent(cx)}&q=${encodeURIComponent(q)}&num=${MAX_VERIFY_PER_QUERY}&dateRestrict=d7`;
    const res = await fetchWithRetry(cseUrl, { timeoutMs: 10000, retries: 1 });
    if (!res.ok) { failed++; continue; }

    let items = [];
    try { items = JSON.parse(res.text)?.items || []; } catch { failed++; continue; }

    for (const item of items.slice(0, MAX_VERIFY_PER_QUERY)) {
      if (Date.now() - startMs > DISCOVERY_BUDGET_MS) break;
      const url = (item.link || '').trim();
      if (!isPlausibleJobUrl(url) || seen.has(url)) continue;
      seen.add(url);

      // Lightweight live verification to confirm posting isn't 404/removed
      const liveRes = await fetchWithRetry(url, { timeoutMs: 8000, retries: 0 });
      if (!liveRes.ok) continue;
      const pageText = stripHtmlOnce(liveRes.text);
      if (/\b(job not found|no longer accepting|position has been filled|404)\b/i.test(pageText.slice(0, 600))) continue;

      const job = normalizeDiscoveryCandidate(item, pageText);
      if (job) jobs.push(job);
    }
  }

  const status = failed === queries.length ? 'error' : (failed > 0 ? 'partial' : 'ok');
  console.log(`[Discovery] Done: ${jobs.length} live verified discovered jobs`);
  return { jobs, status };
}
