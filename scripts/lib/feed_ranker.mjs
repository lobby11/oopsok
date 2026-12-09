/**
 * Persistent Seen-Index Ledger & 3-Tier Diversity Feed Ranker
 *
 * 1. Seen-Index (`public/data/seen_index.json`):
 *    Tracks every extracted opportunity across hourly runs by `platform::contentHash`
 *    and `applyUrl` so previously-seen listings are NEVER re-stamped as "new this hour"
 *    or re-promoted on subsequent scrapes. Keeps last-hour + new-hour items merged cleanly.
 *
 * 2. 3-Tier Ranking + Round-Robin Diversity Interleaving:
 *    - Tier 1: Indian Fresher / Internship / Early-Career from verified Company Career Pages,
 *              Google Careers, Unstop, Hasjob, Razorpay, CRED, Meesho.
 *    - Tier 2: Global Early-Career & Verified Company Career Pages (Stripe, Figma, Coinbase,
 *              Notion, Perplexity, Ramp, Spotify, Company ATS, Remote feeds).
 *    - Tier 3 (Strictly Last): Internshala.
 *    Within each tier, newest `firstSeenAt` / `postedAt` come first, interleaved across
 *    companies and sources so consecutive cards never form monotonous same-source blocks.
 */

import fs from 'node:fs';
import path from 'node:path';

const INDIA_LOC_REGEX = /\b(india|bengaluru|bangalore|mumbai|delhi|gurugram|gurgaon|noida|hyderabad|pune|chennai|kolkata|ahmedabad|jaipur|kochi|karnataka|maharashtra|telangana|tamil nadu|uttar pradesh|haryana|gujarat|west bengal|rajasthan|kerala|chandigarh|indore|bhopal|nagpur|coimbatore|vadodara|surat)\b/i;
const INDIAN_COMPANIES = new Set(['razorpay', 'cred', 'meesho', 'groww', 'paytm', 'zeta', 'druva', 'commerceiq', 'sarvam ai', 'flipkart', 'swiggy', 'zomato', 'zepto', 'phonepe', 'lenskart', 'physics wallah', 'cars24', 'porter']);

export function applySeenLedger(jobs, ledgerPath, existingJobsPath, nowMs = Date.now()) {
  let ledger = {};

  if (fs.existsSync(ledgerPath)) {
    try {
      ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf-8')) || {};
    } catch (e) {
      ledger = {};
    }
  } else if (existingJobsPath && fs.existsSync(existingJobsPath)) {
    // Bootstrap ledger from existing snapshot so pre-existing jobs aren't treated as brand new
    try {
      const existing = JSON.parse(fs.readFileSync(existingJobsPath, 'utf-8'));
      for (const oldJob of existing.jobs || []) {
        const key = `${oldJob.platform || 'unknown'}::${oldJob.contentHash || oldJob.id}`;
        ledger[key] = {
          firstSeenAt: oldJob.firstSeenAt || oldJob.postedAt || new Date(nowMs - 2 * 60 * 60 * 1000).toISOString(),
          lastSeenAt: new Date(nowMs).toISOString(),
          postedAt: oldJob.postedAt || new Date(nowMs - 2 * 60 * 60 * 1000).toISOString(),
          applyUrl: oldJob.applyUrl
        };
      }
    } catch (e) {}
  }

  const nowIso = new Date(nowMs).toISOString();
  const ONE_HOUR_MS = 60 * 60 * 1000;
  let newThisHourCount = 0;
  let previouslySeenCount = 0;

  for (const job of jobs) {
    const key = `${job.platform || 'unknown'}::${job.contentHash || job.id}`;
    const prev = ledger[key];

    if (prev) {
      previouslySeenCount++;
      job.firstSeenAt = prev.firstSeenAt;
      // Keep original postedAt if scraper only generated a synthetic current timestamp
      if (prev.postedAt && ['Internshala', 'Google Careers', 'Naukri', 'Company ATS'].includes(job.platform)) {
        job.postedAt = prev.postedAt;
      }
      const ageMs = nowMs - new Date(prev.firstSeenAt).getTime();
      job.isNewThisHour = ageMs >= 0 && ageMs <= ONE_HOUR_MS;
      ledger[key].lastSeenAt = nowIso;
    } else {
      const postedMs = job.postedAt ? new Date(job.postedAt).getTime() : nowMs;
      const isFreshPost = isNaN(postedMs) || (nowMs - postedMs) <= 90 * 60 * 1000;
      if (isFreshPost) newThisHourCount++;
      else previouslySeenCount++;
      job.firstSeenAt = nowIso;
      job.isNewThisHour = isFreshPost;
      ledger[key] = {
        firstSeenAt: nowIso,
        lastSeenAt: nowIso,
        postedAt: job.postedAt || nowIso,
        applyUrl: job.applyUrl
      };
    }
  }

  // Prune ledger entries not seen for > 45 days
  const cutoffMs = nowMs - 45 * 24 * 60 * 60 * 1000;
  for (const [k, v] of Object.entries(ledger)) {
    if (v.lastSeenAt && new Date(v.lastSeenAt).getTime() < cutoffMs) {
      delete ledger[k];
    }
  }

  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2), 'utf-8');

  return { newThisHourCount, previouslySeenCount };
}

function isEarlyCareer(job) {
  return (
    job.jobType === 'INTERNSHIP' ||
    job.experienceLevel === 'FRESHER' ||
    ['Intern', 'Entry / Junior', 'Entry / Associate', 'Junior / Associate'].includes(job.roleLevel)
  );
}

const FOREIGN_CITY_REGEX = /\b(malaysia|kuala lumpur|singapore|usa|united states|uk|united kingdom|london|san francisco|new york|seattle|austin|boston|chicago|toronto|canada|berlin|germany|dubai|uae|tokyo|japan|sydney|australia|paris|france|amsterdam|netherlands|ireland|dublin|sunnyvale|mountain view|palo alto|menlo park|redmond|europe|emea|latam)\b/i;

function isIndianOpportunity(job) {
  const loc = job.location || '';
  const comp = (job.company || '').toLowerCase();
  if (INDIA_LOC_REGEX.test(loc)) return true;
  if (FOREIGN_CITY_REGEX.test(loc)) return false;
  return INDIAN_COMPANIES.has(comp) || job.platform === 'Hasjob';
}

function isRemoteIndiaEligible(job) {
  if (job.workplaceType !== 'REMOTE') return false;
  const loc = (job.location || '').toLowerCase();
  // Explicitly India or worldwide/global/APAC remote -> eligible for Indians (including US-based global remote)
  if (INDIA_LOC_REGEX.test(loc) || /\b(worldwide|global|anywhere|apac|asia|remote)\b/i.test(loc) && !FOREIGN_CITY_REGEX.test(loc)) {
    return true;
  }
  // If location explicitly names a foreign country/city without mentioning India/Worldwide/Global -> not India-eligible
  if (FOREIGN_CITY_REGEX.test(loc) || /\b(us only|usa only|u\.s\. only|north america|eu only|uk only|canada only|latam only|emea only)\b/i.test(loc)) {
    return /\b(india|worldwide|global|anywhere)\b/i.test(loc);
  }
  return true;
}

const TOP_CAREER_PLATFORMS = new Set([
  'Google Careers',
  'MAANG Careers',
  'Company ATS',
  'Greenhouse',
  'Lever',
  'Ashby',
  'Simplify',
  'Y Combinator',
  'Unstop',
  'Hasjob'
]);

const TOP_COMPANIES = new Set([
  'google', 'meta', 'amazon', 'apple', 'microsoft', 'netflix', 'nvidia',
  'openai', 'anthropic', 'stripe', 'figma', 'notion', 'linear', 'vercel',
  'perplexity', 'databricks', 'airbnb', 'uber', 'atlassian', 'coinbase',
  'razorpay', 'cred', 'meesho', 'flipkart', 'swiggy', 'zomato', 'zepto',
  'phonepe', 'groww', 'sarvam ai'
]);

export function isTopCompanyCareerLastHour(job, nowMs = Date.now()) {
  if (!isIndianOpportunity(job)) return false;
  const comp = (job.company || '').toLowerCase();
  const isPrioritySource =
    TOP_CAREER_PLATFORMS.has(job.platform) ||
    TOP_COMPANIES.has(comp) ||
    job.platform === 'LinkedIn';
  if (!isPrioritySource) return false;

  const postMs = new Date(job.postedAt || job.firstSeenAt || 0).getTime();
  if (isNaN(postMs)) return false;
  const ageMs = nowMs - postMs;
  return ageMs >= 0 && ageMs <= 90 * 60 * 1000;
}

export function isPaidIndiaInternOrFresher(job) {
  const isInternOrFresher = job.jobType === 'INTERNSHIP' || job.experienceLevel === 'FRESHER';
  const isIndiaReachable = job.inIndia === true || job.remoteIndiaEligible === true || isIndianOpportunity(job);
  const isPaid = Boolean(job.salary && job.salary.label && !/^unpaid$/i.test(String(job.salary.label).trim()));
  return isInternOrFresher && isIndiaReachable && isPaid;
}

export function computeRankTier(job, nowMs = Date.now()) {
  if (isPaidIndiaInternOrFresher(job)) return 0;
  if (isTopCompanyCareerLastHour(job, nowMs)) return 1;
  if (job.platform === 'Internshala') return 7;
  if (job.platform === 'Naukri' || job.platform === 'Discovered') return 6;
  if (isIndianOpportunity(job) || job.platform === 'Unstop') return 2;
  if (isRemoteIndiaEligible(job)) return 3;
  if (isEarlyCareer(job)) return 4;
  return 5;
}

/**
 * Interleave jobs round-robin across `platform` (source) AND `company` so two
 * consecutive cards never come from the same source or company when others exist.
 */
function interleaveBucket(bucketJobs) {
  // Sort newest postedAt first inside the freshness bucket, preferring Indian in-office & early-career
  bucketJobs.sort((a, b) => {
    const postA = new Date(a.postedAt || a.firstSeenAt || 0).getTime();
    const postB = new Date(b.postedAt || b.firstSeenAt || 0).getTime();
    const inOfficeIndiaA = INDIA_LOC_REGEX.test(a.location || '') && a.workplaceType !== 'REMOTE' ? 1 : 0;
    const inOfficeIndiaB = INDIA_LOC_REGEX.test(b.location || '') && b.workplaceType !== 'REMOTE' ? 1 : 0;
    if (Math.abs(postB - postA) < 60 * 60 * 1000 && inOfficeIndiaB !== inOfficeIndiaA) {
      return inOfficeIndiaB - inOfficeIndiaA;
    }
    if (postB !== postA) return postB - postA;
    return (isEarlyCareer(b) ? 1 : 0) - (isEarlyCareer(a) ? 1 : 0);
  });

  const byPlatform = new Map();
  for (const job of bucketJobs) {
    const plat = job.platform || 'Direct';
    if (!byPlatform.has(plat)) byPlatform.set(plat, new Map());
    const compMap = byPlatform.get(plat);
    const comp = (job.company || 'unknown').toLowerCase();
    if (!compMap.has(comp)) compMap.set(comp, []);
    compMap.get(comp).push(job);
  }

  const platformQueues = [];
  for (const compMap of byPlatform.values()) {
    const compQueues = Array.from(compMap.values());
    const interleavedForPlatform = [];
    let cIdx = 0;
    let hasMore = true;
    while (hasMore) {
      hasMore = false;
      for (const q of compQueues) {
        if (cIdx < q.length) {
          interleavedForPlatform.push(q[cIdx]);
          hasMore = true;
        }
      }
      cIdx++;
    }
    platformQueues.push(interleavedForPlatform);
  }

  const result = [];
  let pIdx = 0;
  let active = true;
  while (active) {
    active = false;
    for (const pq of platformQueues) {
      if (pIdx < pq.length) {
        result.push(pq[pIdx]);
        active = true;
      }
    }
    pIdx++;
  }
  return result;
}

function interleaveTierJobs(tierJobs) {
  const nowMs = Date.now();
  // Time-bucketed interleaving so latest-posted opportunities ALWAYS rank ahead of older ones
  const b1h = [];   // <= 2 hours
  const b24h = [];  // <= 24 hours
  const b48h = [];  // <= 48 hours (yesterday)
  const b7d = [];   // <= 7 days
  const b30d = [];  // <= 30 days
  const bOld = [];  // > 30 days

  for (const job of tierJobs) {
    const postMs = new Date(job.postedAt || job.firstSeenAt || 0).getTime();
    const ageMs = isNaN(postMs) ? Infinity : Math.max(0, nowMs - postMs);
    if (ageMs <= 2 * 60 * 60 * 1000) b1h.push(job);
    else if (ageMs <= 24 * 60 * 60 * 1000) b24h.push(job);
    else if (ageMs <= 48 * 60 * 60 * 1000) b48h.push(job);
    else if (ageMs <= 7 * 24 * 60 * 60 * 1000) b7d.push(job);
    else if (ageMs <= 30 * 24 * 60 * 60 * 1000) b30d.push(job);
    else bOld.push(job);
  }

  const b1hCounts = new Map();
  const b1hCapped = [];
  for (const job of b1h) {
    const p = job.platform || 'Direct';
    const c = b1hCounts.get(p) || 0;
    if (c < 8) {
      b1hCounts.set(p, c + 1);
      b1hCapped.push(job);
    } else {
      b24h.push(job);
    }
  }

  return [
    ...interleaveBucket(b1hCapped),
    ...interleaveBucket(b24h),
    ...interleaveBucket(b48h),
    ...interleaveBucket(b7d),
    ...interleaveBucket(b30d),
    ...interleaveBucket(bOld)
  ];
}

export function rankAndInterleaveJobs(jobs) {
  const nowMs = Date.now();
  const buckets = { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] };

  for (const job of jobs) {
    const tier = computeRankTier(job, nowMs);
    job.rankTier = tier;
    (buckets[tier] || buckets[4]).push(job);
  }

  const platformCounts0 = new Map();
  const capped0 = [];
  for (const j of buckets[0]) {
    const p = j.platform || 'Direct';
    const c = platformCounts0.get(p) || 0;
    if (c < 8) {
      platformCounts0.set(p, c + 1);
      capped0.push(j);
    } else {
      buckets[1].push(j);
    }
  }
  const sortedFreshTop = interleaveBucket(capped0);

  return [
    ...sortedFreshTop,
    ...interleaveTierJobs(buckets[1]),
    ...interleaveTierJobs(buckets[2]),
    ...interleaveTierJobs(buckets[3]),
    ...interleaveTierJobs(buckets[4]),
    ...interleaveTierJobs(buckets[5]),
    ...interleaveTierJobs(buckets[6])
  ];
}
