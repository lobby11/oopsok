/**
 * Unified VC Startup Job Boards Scraper (Getro-powered VC networks)
 * Covers Indian & Global VC portfolios (3one4 Capital, Accel, Khosla Ventures, General Catalyst).
 * Policy: Fetches postings created within the last 7 days (MAX_AGE_SEC = 7d) via Getro v2 search API
 * with defensive __NEXT_DATA__ fallback; feed_ranker prioritizes <1h jobs at the top.
 */

import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import { fetchWithRetry } from '../lib/http_client.mjs';
import { validateJob } from '../lib/job_schema.mjs';
import { resolveIndiaEligibility } from '../lib/normalize.mjs';
import { extractCitySlugs } from '../lib/text_utils.mjs';
import { classifySoftwareDevJob } from '../lib/role_classifier.mjs';
import { classifyProductJob } from '../lib/product_classifier.mjs';
import { classifyDesignJob } from '../lib/design_classifier.mjs';
import { classifyMlAiJob } from '../lib/ml_ai_classifier.mjs';

const VC_BOARDS = [
  { name: '3one4 Capital (Internships)', url: 'https://jobs.3one4capital.com/jobs?seniority=internship', isIndian: true, seniorityFilter: ['internship', 'entry'] },
  { name: '3one4 Capital', url: 'https://jobs.3one4capital.com/jobs', isIndian: true },
  { name: 'Accel India (Internships)', url: 'https://jobs.accel.com/jobs?locations=India&seniority=internship', isIndian: true, locationFilter: ['India'], seniorityFilter: ['internship', 'entry'] },
  { name: 'Accel', url: 'https://jobs.accel.com/jobs?locations=India', isIndian: true, locationFilter: ['India'] },
  { name: 'General Catalyst (India Internships)', url: 'https://jobs.generalcatalyst.com/jobs?locations=India&seniority=internship', isIndian: true, locationFilter: ['India'], seniorityFilter: ['internship', 'entry'] },
  { name: 'General Catalyst', url: 'https://jobs.generalcatalyst.com/jobs?locations=India', isIndian: true, locationFilter: ['India'] },
  { name: 'General Catalyst (Global)', url: 'https://jobs.generalcatalyst.com/jobs', isIndian: false },
  { name: 'Khosla Ventures', url: 'https://jobs.khoslaventures.com/jobs', isIndian: false }
];

const GENERAL_MAX_AGE_SEC = 90 * 60;          // 90m for general/senior roles
const INTERN_MAX_AGE_SEC = 21 * 24 * 60 * 60; // 21d rolling window for internships & entry-level roles
const MAX_PAGES = 6;                  // up to 300 newest jobs per board
const HITS_PER_PAGE = 50;

const PAST_SEED_STAGES = new Set(['series_a', 'series_b', 'series_c', 'series_d', 'series_e', 'growth', 'ipo', 'acquired']);

export function formatGetroSalary(item) {
  const isPublic = item.compensationPublic ?? item.compensation_public;
  if (!isPublic) return null;
  const minCents = item.compensationAmountMinCents ?? item.compensation_amount_min_cents;
  const maxCents = item.compensationAmountMaxCents ?? item.compensation_amount_max_cents;
  const min = minCents ? Math.round(minCents / 100) : null;
  const max = maxCents ? Math.round(maxCents / 100) : null;
  if (!min && !max) return null;
  const curr = (item.compensationCurrency || item.compensation_currency || 'USD').toUpperCase();
  const sym = curr === 'INR' ? '₹' : (curr === 'EUR' ? '€' : (curr === 'GBP' ? '£' : '$'));
  const periodRaw = item.compensationPeriod || item.compensation_period;
  const period = periodRaw ? `/${periodRaw}` : '';
  const fmt = (n) => (n >= 1000 ? `${Math.round(n / 1000)}K` : `${n}`);
  const label = min && max ? `${sym}${fmt(min)} - ${sym}${fmt(max)}${period}` : `${sym}${fmt(min || max)}${period}`;
  return { label, minInr: null, maxInr: null };
}

function classifyWithSharedClassifiers(title = '', skillNames = []) {
  const designCls = classifyDesignJob(title, '', '');
  if (designCls) return { category: designCls.category, subCategory: designCls.subCategory };

  const mlCls = classifyMlAiJob(title, '', '');
  if (mlCls && !mlCls.drop && mlCls.isPrimaryMl) {
    return { category: 'ML_AI', subCategory: mlCls.subCategory };
  }

  const prodCls = classifyProductJob(title, '', '');
  if (prodCls && !prodCls.drop) {
    return { category: prodCls.category, subCategory: prodCls.subCategory };
  }

  const engCls = classifySoftwareDevJob(title, '', skillNames);
  if (engCls && !engCls.drop) {
    return { category: engCls.category, subCategory: engCls.subCategory };
  }

  return null;
}

export function normalizeGetroJob(item, board, nowSec = Math.floor(Date.now() / 1000)) {
  const createdAt = item.createdAt ?? item.created_at;
  const title = (item.title || '').trim();
  const seniority = String(item.seniority || '').toLowerCase();
  const isIntern = seniority.includes('intern') || /\b(intern|internship|interns)\b/i.test(title);
  const isEntry = seniority.includes('entry') || seniority.includes('junior') || /\b(fresher|trainee|new grad|graduate)\b/i.test(title);
  const maxAgeSec = (isIntern || isEntry || board.seniorityFilter) ? INTERN_MAX_AGE_SEC : GENERAL_MAX_AGE_SEC;
  if (!createdAt || (nowSec - createdAt) > maxAgeSec) return null;

  const company = (item.organization?.name || '').trim();
  const applyUrl = (item.url || '').trim();
  if (!title || !company || !applyUrl) return null;

  const rawSkills = Array.isArray(item.skills) ? item.skills : [];
  const skillNames = rawSkills.map(s => (typeof s === 'string' ? s : s?.name)).filter(Boolean);

  const cls = classifyWithSharedClassifiers(title, skillNames);
  if (!cls) return null;

  const locArr = Array.isArray(item.locations)
    ? item.locations
    : (Array.isArray(item.searchable_locations) ? item.searchable_locations : []);
  const workModeRaw = String(item.workMode || item.work_mode || '').toLowerCase().trim();

  let workplaceType = null;
  let workplacePolicy = null;
  const locJoined = locArr.join(' ');
  if (workModeRaw.includes('remote') || /\bremote\b/i.test(locJoined)) {
    workplaceType = 'REMOTE';
    workplacePolicy = 'Remote';
  } else if (workModeRaw.includes('hybrid') || /\bhybrid\b/i.test(locJoined)) {
    workplaceType = 'HYBRID';
    workplacePolicy = 'Hybrid';
  } else if (workModeRaw === 'on_site' || workModeRaw === 'onsite') {
    workplaceType = 'ONSITE';
    workplacePolicy = 'In-Office';
  }

  const { indiaEligible, inIndia, remoteIndiaEligible } = resolveIndiaEligibility({
    location: locJoined,
    isRemote: workplaceType === 'REMOTE'
  });

  if (indiaEligible === false) return null;
  if (indiaEligible !== true && !board.isIndian) return null;

  const loc = locArr.length > 0 ? locArr.slice(0, 2).join(', ') : null;
  const { citySlug: extractedSlug, citySlugs } = extractCitySlugs(locArr, workplaceType === 'REMOTE');
  const citySlug = extractedSlug || (inIndia ? 'india' : (loc ? 'global' : null));

  const hash = crypto.createHash('md5').update(`vc-${applyUrl}`).digest('hex').slice(0, 12);
  const orgStage = item.organization?.stage || null;
  const orgHeadCount = item.organization?.headCount ?? item.organization?.head_count ?? null;

  const job = {
    id: `vc-${hash}`,
    title,
    company,
    category: cls.category,
    subCategory: cls.subCategory,
    jobType: isIntern ? 'INTERNSHIP' : 'FULL_TIME',
    experienceLevel: isIntern || isEntry ? 'FRESHER' : null,
    experienceLabel: isIntern ? 'Internship' : (isEntry ? 'Entry / Early Career' : null),
    roleLevel: isIntern ? 'Intern' : (isEntry ? 'Entry / Junior' : null),
    workplaceType,
    workplacePolicy,
    timing: isIntern ? 'Internship' : 'Full Time',
    location: loc,
    citySlug,
    citySlugs,
    salary: formatGetroSalary(item),
    openings: null,
    skills: skillNames.slice(0, 6),
    platform: 'VC Boards',
    applyUrl,
    shareUrl: `/job/vc-${hash}`,
    postedAt: new Date(createdAt * 1000).toISOString(),
    deadline: null,
    expiresAt: null,
    indiaEligible: indiaEligible ?? (board.isIndian ? true : null),
    inIndia,
    remoteIndiaEligible,
    companyStage: orgStage,
    isPastSeed: Boolean((orgStage && PAST_SEED_STAGES.has(orgStage)) || (orgHeadCount && orgHeadCount >= 2)),
    contentHash: hash
  };

  const { valid, fieldErrors } = validateJob(job);
  if (!valid) {
    console.warn(`[VC Boards][${board.name}] Zod fail for "${title}":`, fieldErrors);
    return null;
  }
  return job;
}

async function fetchGetroBoardPages(board, nowSec) {
  const res = await fetchWithRetry(board.url, { timeoutMs: 20000, retries: 2 });
  if (!res.ok) {
    console.warn(`[VC Boards][${board.name}] HTTP ${res.status} (${res.errorReason})`);
    return { items: [], ok: false };
  }

  const $ = cheerio.load(res.text);
  const ndRaw = $('#__NEXT_DATA__').html();
  if (!ndRaw) {
    console.warn(`[VC Boards][${board.name}] Missing __NEXT_DATA__ script tag`);
    return { items: [], ok: false };
  }

  const parsed = JSON.parse(ndRaw);
  const pageProps = parsed?.props?.pageProps;
  const initialState = pageProps?.initialState;
  const found = initialState?.jobs?.found;

  // Defensive JSON path check: log actual keys instead of silently returning 0
  if (!Array.isArray(found)) {
    console.warn(
      `[VC Boards][${board.name}] Unexpected JSON shape: initialState.jobs.found is ${typeof found}. ` +
      `pageProps keys=${JSON.stringify(Object.keys(pageProps || {}))}, ` +
      `initialState keys=${JSON.stringify(Object.keys(initialState || {}))}`
    );
    return { items: [], ok: false };
  }

  const netId = pageProps?.network?.id || initialState?.network?.current?.id;
  const total = initialState?.jobs?.total ?? found.length;

  // Paginate via Getro v2 search API if board has more than page 1
  if (!netId || total <= found.length) {
    return { items: found, ok: true };
  }

  const allItems = [];
  const baseOrigin = new URL(board.url).origin;
  const filters = board.locationFilter ? { searchable_locations: board.locationFilter } : {};

  for (let page = 0; page < MAX_PAGES; page++) {
    let apiRes;
    try {
      apiRes = await fetch(`https://api.getro.com/api/v2/collections/${netId}/search/jobs`, {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'Origin': baseOrigin,
          'Referer': `${baseOrigin}/`,
          'User-Agent': 'Mozilla/5.0'
        },
        body: JSON.stringify({ hitsPerPage: HITS_PER_PAGE, page, filters, query: '' }),
        signal: AbortSignal.timeout(15000)
      });
    } catch {
      if (page === 0) return { items: found, ok: true };
      break;
    }

    if (!apiRes.ok) {
      if (page === 0) return { items: found, ok: true };
      break;
    }

    const apiData = await apiRes.json();
    const pageJobs = apiData?.results?.jobs;
    if (!Array.isArray(pageJobs) || pageJobs.length === 0) break;

    allItems.push(...pageJobs);

    // Stop early once an entire page is older than INTERN_MAX_AGE_SEC
    const newestOnPage = Math.max(...pageJobs.map(j => j.created_at || 0));
    if (newestOnPage > 0 && (nowSec - newestOnPage) > INTERN_MAX_AGE_SEC) break;
    if (pageJobs.length < HITS_PER_PAGE) break;
  }

  return { items: allItems.length > 0 ? allItems : found, ok: true };
}

export async function scrapeVcBoards() {
  const jobs = [];
  const seen = new Set();
  const distinctCompanies = new Set();
  const nowSec = Math.floor(Date.now() / 1000);
  let boardsOk = 0, boardsFail = 0;

  for (const board of VC_BOARDS) {
    try {
      const { items, ok } = await fetchGetroBoardPages(board, nowSec);
      if (!ok) { boardsFail++; continue; }
      boardsOk++;

      let kept = 0;
      for (const item of items) {
        const applyUrl = (item.url || '').trim();
        if (!applyUrl || seen.has(applyUrl)) continue;

        const job = normalizeGetroJob(item, board, nowSec);
        if (!job) continue;

        seen.add(applyUrl);
        distinctCompanies.add(job.company.toLowerCase());
        jobs.push(job);
        kept++;
      }
      console.log(`[VC Boards][${board.name}] ${items.length} scanned -> ${kept} India-eligible jobs kept`);
    } catch (err) {
      boardsFail++;
      console.warn(`[VC Boards][${board.name}] Failed:`, err.message);
    }
  }

  console.log(`[VC Boards] Done: ${jobs.length} jobs across ${distinctCompanies.size} distinct portfolio companies`);
  const status = boardsFail > 0 && boardsOk === 0 ? 'error' : (boardsFail > 0 ? 'partial' : 'ok');
  return { jobs, status };
}
