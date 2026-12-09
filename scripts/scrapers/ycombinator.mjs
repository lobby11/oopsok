/**
 * Y Combinator Jobs Scraper (https://www.ycombinator.com/jobs & /companies/{slug}/jobs)
 *
 * Verified markup: Inertia.js `[data-page]` JSON (`WaasJobListingsPage`, `WaasShowJobsPage`, `WaasShowJobPage`).
 * Coverage: Crawls /jobs/location/india + /jobs + 50+ India-hiring YC companies from scripts/data/yc_companies.json.
 * Freshness policy: YC exposes coarse relative timestamps ("2 days", "about 2 months") rather than
 * hour-exact ISO dates, so open jobs are retained with `postedAtConfidence: 'relative' | 'coarse' | 'unknown'`
 * instead of a 1-hour cutoff that would drop nearly all valid postings.
 * Classification: Deferred until full job description is fetched (cached per job ID in yc_seen_ids.json).
 */

import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { fetchWithRetry, sleep } from '../lib/http_client.mjs';
import { validateJob } from '../lib/job_schema.mjs';
import { isSupabaseWriteEnabled, loadYcCacheFromSupabase, saveYcCacheToSupabase } from '../lib/supabase.mjs';
import { resolveWorkMode, resolveIndiaEligibility, extractExperience } from '../lib/normalize.mjs';
import { extractCitySlugs, extractWholeWordSkills } from '../lib/text_utils.mjs';
import { classifySoftwareDevJob } from '../lib/role_classifier.mjs';
import { classifyProductJob } from '../lib/product_classifier.mjs';
import { classifyDesignJob } from '../lib/design_classifier.mjs';
import { classifyMlAiJob } from '../lib/ml_ai_classifier.mjs';

const __dir = dirname(fileURLToPath(import.meta.url));
const COMPANIES_PATH = join(__dir, '../data/yc_companies.json');
const SEEN_PATH      = join(__dir, '../../public/data/yc_seen_ids.json');
const AUDIT_PATH     = join(__dir, '../../public/data/audit.json');
const CONCURRENCY    = 2;

function loadCompanies() {
  if (!existsSync(COMPANIES_PATH)) return [];
  try { return JSON.parse(readFileSync(COMPANIES_PATH, 'utf8')); } catch { return []; }
}

async function loadSeenCache() {
  if (existsSync(SEEN_PATH)) {
    try {
      const data = JSON.parse(readFileSync(SEEN_PATH, 'utf8'));
      return {
        openIds: Array.isArray(data.openIds) ? data.openIds : [],
        descriptions: data.descriptions && typeof data.descriptions === 'object' ? data.descriptions : {}
      };
    } catch {}
  }
  if (isSupabaseWriteEnabled()) {
    const remote = await loadYcCacheFromSupabase().catch(() => null);
    if (remote && typeof remote === 'object') {
      return {
        openIds: Array.isArray(remote.openIds) ? remote.openIds : [],
        descriptions: remote.descriptions && typeof remote.descriptions === 'object' ? remote.descriptions : {}
      };
    }
  }
  return { openIds: [], descriptions: {} };
}

async function saveSeenCache(cache) {
  writeFileSync(SEEN_PATH, JSON.stringify(cache, null, 2), 'utf8');
  if (isSupabaseWriteEnabled()) {
    await saveYcCacheToSupabase(cache);
  }
}

function loadAudit() {
  if (!existsSync(AUDIT_PATH)) return {};
  try { return JSON.parse(readFileSync(AUDIT_PATH, 'utf8')); } catch { return {}; }
}

function saveAudit(data) {
  writeFileSync(AUDIT_PATH, JSON.stringify(data, null, 2), 'utf8');
}

export function parseYcDataPage(html = '') {
  if (!html) return null;
  const $ = cheerio.load(html);
  const raw = $('[data-page]').attr('data-page');
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function parseYcRelativeAge(createdAt = '') {
  const s = String(createdAt || '').toLowerCase().trim();
  if (!s) return { ageMs: null, confidence: 'unknown' };
  if (/less than a minute|just now/i.test(s)) return { ageMs: 30 * 1000, confidence: 'relative' };

  const numMatch = s.match(/(\d+)/);
  const n = numMatch ? parseInt(numMatch[1], 10) : 1;

  if (/second/i.test(s)) return { ageMs: n * 1000, confidence: 'relative' };
  if (/minute/i.test(s)) return { ageMs: n * 60 * 1000, confidence: 'relative' };
  if (/hour/i.test(s))   return { ageMs: n * 60 * 60 * 1000, confidence: 'relative' };
  if (/day/i.test(s))    return { ageMs: n * 24 * 60 * 60 * 1000, confidence: 'relative' };
  if (/week/i.test(s))   return { ageMs: n * 7 * 24 * 60 * 60 * 1000, confidence: 'coarse' };
  if (/month/i.test(s))  return { ageMs: n * 30 * 24 * 60 * 60 * 1000, confidence: 'coarse' };
  if (/year/i.test(s))   return { ageMs: n * 365 * 24 * 60 * 60 * 1000, confidence: 'coarse' };

  return { ageMs: null, confidence: 'unknown' };
}

function classifyWithSharedClassifiers(title = '', jdText = '', skills = []) {
  const designCls = classifyDesignJob(title, jdText, '');
  if (designCls) return { category: designCls.category, subCategory: designCls.subCategory };

  const mlCls = classifyMlAiJob(title, jdText, '');
  if (mlCls && !mlCls.drop && mlCls.isPrimaryMl) {
    return { category: 'ML_AI', subCategory: mlCls.subCategory };
  }

  const prodCls = classifyProductJob(title, jdText, '');
  if (prodCls && !prodCls.drop) {
    return { category: prodCls.category, subCategory: prodCls.subCategory };
  }

  const engCls = classifySoftwareDevJob(title, jdText, skills);
  if (engCls && !engCls.drop) {
    return { category: engCls.category, subCategory: engCls.subCategory };
  }

  return null;
}

export function normalizeYcJob(item, jdText = '', companyMeta = null) {
  const title = (item.title || '').trim();
  const company = (item.companyName || companyMeta?.name || '').trim();
  const relUrl = item.url || '';
  if (!title || !company || !relUrl) return null;

  const jobUrl = relUrl.startsWith('http') ? relUrl : `https://www.ycombinator.com${relUrl}`;
  const loc = (item.location || companyMeta?.locations || '').trim() || null;

  const { workplaceType, workplacePolicy } = resolveWorkMode({ location: loc || '' }, jdText);

  // India eligibility check: keep India-based or India-eligible remote; drop US/Silicon Valley onsite
  const { indiaEligible, inIndia, remoteIndiaEligible } = resolveIndiaEligibility({
    location: loc || '',
    isRemote: workplaceType === 'REMOTE'
  });

  // If location is explicitly foreign non-remote, drop even for India-founded companies
  if (indiaEligible === false) return null;
  // If location is null/ambiguous, only keep if company is India-focused
  if (indiaEligible !== true && !companyMeta?.indiaFocused) return null;

  // Defer classification until full JD is available
  const rawSkills = Array.isArray(item.skills) ? item.skills : [];
  const cls = classifyWithSharedClassifiers(title, jdText, rawSkills);
  if (!cls) return null;

  const isIntern = /intern/i.test(item.type || '') || /\b(intern|internship|interns|fresher|new grad|trainee)\b/i.test(title);
  const { ageMs, confidence } = parseYcRelativeAge(item.createdAt);
  // Decoupled freshness: intern/fresher roles stay open up to 60d (rolling); general/senior roles capped at 7d when exact/relative
  if (!isIntern && ageMs !== null && ageMs > 7 * 24 * 60 * 60 * 1000 && confidence === 'relative') return null;
  const postedAt = ageMs !== null ? new Date(Date.now() - ageMs).toISOString() : null;

  const { citySlug: extractedSlug, citySlugs } = extractCitySlugs(
    [loc, companyMeta?.locations].filter(Boolean),
    workplaceType === 'REMOTE'
  );
  const citySlug = extractedSlug || (inIndia ? 'india' : (loc ? 'global' : null));

  const exp = extractExperience(title, jdText, isIntern);
  const expLabel = isIntern
    ? 'Internship'
    : (item.minExperience && /\d/.test(item.minExperience) ? item.minExperience.trim() : exp.label);

  const salaryLabel = item.salaryRange && /\d/.test(item.salaryRange) ? item.salaryRange.trim() : null;
  const skills = extractWholeWordSkills(rawSkills, `${title} ${jdText}`, 6);

  const hash = crypto.createHash('md5').update(`yc-${item.id || jobUrl}`).digest('hex').slice(0, 12);
  const id = `yc-${hash}`;

  const job = {
    id,
    title,
    company,
    category: cls.category,
    subCategory: cls.subCategory,
    jobType: isIntern ? 'INTERNSHIP' : (/contract/i.test(item.type || '') ? 'CONTRACT' : (/part/i.test(item.type || '') ? 'PART_TIME' : 'FULL_TIME')),
    experienceLevel: isIntern ? 'FRESHER' : exp.level,
    experienceLabel: expLabel,
    roleLevel: isIntern ? 'Intern' : null,
    workplaceType,
    workplacePolicy,
    timing: isIntern ? 'Internship' : (/contract/i.test(item.type || '') ? 'Contract' : 'Full Time'),
    location: loc,
    citySlug,
    citySlugs,
    salary: salaryLabel ? { label: salaryLabel, minInr: null, maxInr: null } : null,
    openings: null,
    skills,
    platform: 'Y Combinator',
    applyUrl: jobUrl,
    shareUrl: `/job/${id}`,
    postedAt,
    postedAtConfidence: confidence,
    deadline: null,
    expiresAt: null,
    indiaEligible: indiaEligible ?? (companyMeta?.indiaFocused ? true : null),
    inIndia,
    remoteIndiaEligible,
    contentHash: hash,
    _jdText: jdText ? jdText.slice(0, 2500) : undefined
  };

  const { valid, fieldErrors } = validateJob(job);
  if (!valid) {
    console.warn(`[Y Combinator] Zod fail for "${title}":`, fieldErrors);
    return null;
  }
  return job;
}

async function poolMap(items, fn, concurrency) {
  const results = [];
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

export async function scrapeYCombinator() {
  const companies = loadCompanies();
  const seenCache = await loadSeenCache();
  const audit     = loadAudit();
  const startMs   = Date.now();

  const candidateMap = new Map(); // url -> { item, companyMeta }
  let pagesOk = 0, pagesFail = 0;

  // 1. Fetch India landing + global landing + each India-hiring company's /jobs page
  const targets = [
    { url: 'https://www.ycombinator.com/jobs/location/india', companyMeta: null },
    { url: 'https://www.ycombinator.com/jobs', companyMeta: null },
    ...companies.map(c => ({ url: `https://www.ycombinator.com/companies/${c.slug}/jobs`, companyMeta: c }))
  ];

  await poolMap(targets, async (target) => {
    await sleep(150);
    const res = await fetchWithRetry(target.url, { timeoutMs: 15000, retries: 2, retryBaseMs: 1500 });
    if (!res.ok) {
      pagesFail++;
      return;
    }
    const parsed = parseYcDataPage(res.text);
    const postings = parsed?.props?.jobPostings;
    if (!Array.isArray(postings)) {
      pagesFail++;
      return;
    }
    pagesOk++;
    for (const item of postings) {
      const relUrl = item.url || '';
      if (!relUrl) continue;
      if (!candidateMap.has(relUrl)) {
        candidateMap.set(relUrl, { item, companyMeta: target.companyMeta });
      }
    }
  }, CONCURRENCY);

  console.log(`[Y Combinator] Stage 1: ${pagesOk}/${targets.length} pages ok, ${candidateMap.size} unique postings found (${Date.now() - startMs}ms)`);

  // 2. Pre-filter obvious US-only onsite postings before fetching detail pages
  const toProcess = [];
  let preFiltered = 0;
  for (const entry of candidateMap.values()) {
    const { item, companyMeta } = entry;
    const loc = (item.location || '').trim();
    const isRemote = /\bremote\b/i.test(loc);
    const { indiaEligible } = resolveIndiaEligibility({ location: loc, isRemote });
    if (indiaEligible === false || (indiaEligible !== true && !companyMeta?.indiaFocused)) {
      preFiltered++;
      continue;
    }
    toProcess.push(entry);
  }

  // 3. Fetch full job description (with cache in yc_seen_ids.json)
  let detailFetched = 0, detailCached = 0;
  const nextDescriptions = {};

  await poolMap(toProcess, async (entry) => {
    const { item } = entry;
    const key = String(item.id || item.url);
    if (seenCache.descriptions[key]) {
      entry.jdText = seenCache.descriptions[key];
      nextDescriptions[key] = entry.jdText;
      detailCached++;
      return;
    }
    await sleep(150);
    const fullUrl = item.url.startsWith('http') ? item.url : `https://www.ycombinator.com${item.url}`;
    const res = await fetchWithRetry(fullUrl, { timeoutMs: 15000, retries: 2, retryBaseMs: 1500 });
    if (res.ok) {
      const parsed = parseYcDataPage(res.text);
      const desc = parsed?.props?.job?.description || '';
      entry.jdText = desc;
      if (desc) nextDescriptions[key] = desc.slice(0, 3000);
      detailFetched++;
    } else {
      entry.jdText = '';
    }
  }, CONCURRENCY);

  // 4. Normalize & classify with full JD
  const jobs = [];
  const openIds = [];
  let droppedClassify = 0;

  for (const { item, companyMeta, jdText } of toProcess) {
    const job = normalizeYcJob(item, jdText, companyMeta);
    if (!job) {
      droppedClassify++;
      continue;
    }
    jobs.push(job);
    openIds.push(job.id);
  }

  // Diff closed IDs
  const openSet = new Set(openIds);
  const closedIds = (seenCache.openIds || []).filter(id => !openSet.has(id));

  await saveSeenCache({ openIds, descriptions: nextDescriptions });

  audit.ycombinator = {
    runAt: new Date().toISOString(),
    pagesOk,
    pagesFail,
    candidatesFound: candidateMap.size,
    preFilteredNonIndia: preFiltered,
    detailFetched,
    detailCached,
    kept: jobs.length,
    droppedClassify,
    closedIds: closedIds.length,
    elapsedMs: Date.now() - startMs
  };
  saveAudit(audit);

  const status = pagesFail > 0 && pagesOk === 0 ? 'error' : (pagesFail > 0 ? 'partial' : 'ok');
  console.log(`[Y Combinator] Done: ${jobs.length} kept (${detailFetched} detail fetched, ${detailCached} cached, ${preFiltered} non-India skipped, ${closedIds.length} closed) in ${Date.now() - startMs}ms`);
  return { jobs, status, closedIds, audit: audit.ycombinator };
}
