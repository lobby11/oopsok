/**
 * Lever ATS Scraper — ROON/OOPSOK
 *
 * Core rule: every field is extracted from a real API source or null.
 * Never guess, default, or invent. UI shows "See listing" for null.
 *
 * Key facts confirmed from live API (fixtures in tests/fixtures/lever/):
 *  - workplaceType: lowercase 'onsite'/'hybrid'/'remote'/'unspecified' — 'unspecified' → null
 *  - country: ISO 2-letter 'IN' for India — primary India detection field
 *  - createdAt: Unix milliseconds (÷1000 for Date constructor)
 *  - categories.commitment: free-form ('full time', 'Full Time Employee', 'intern', etc.)
 *  - salaryRange: present on <1% of jobs (Spotify only in our set); absent entirely on most
 *  - applyUrl: direct form; hostedUrl: JD page — store applyUrl
 *  - descriptionPlain + lists[].text+content (plain) + additionalPlain = full JD text
 *  - Do NOT also include HTML description (duplication)
 */

import crypto from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { fetchWithRetry } from '../lib/http_client.mjs';
import { validateJob } from '../lib/job_schema.mjs';
import {
  resolveWorkMode,
  extractExperience,
  classifyDomainJob,
  resolveIndiaEligibility,
  extractSkills,
} from '../lib/normalize.mjs';
import { stripHtmlOnce, extractCitySlugs } from '../lib/text_utils.mjs';

const __dir = dirname(fileURLToPath(import.meta.url));
const COMPANIES_PATH = join(__dir, '../data/lever_companies.json');
const SEEN_PATH      = join(__dir, '../../public/data/lever_seen_ids.json');
const AUDIT_PATH     = join(__dir, '../../public/data/audit.json');
const CONCURRENCY    = 5;

// ─── config ───────────────────────────────────────────────────────────────────

function loadCompanies() {
  return JSON.parse(readFileSync(COMPANIES_PATH, 'utf8'));
}

function seenIds() {
  if (!existsSync(SEEN_PATH)) return {};
  try { return JSON.parse(readFileSync(SEEN_PATH, 'utf8')); } catch { return {}; }
}

function saveSeenIds(map) {
  writeFileSync(SEEN_PATH, JSON.stringify(map, null, 2), 'utf8');
}

function loadAudit() {
  if (!existsSync(AUDIT_PATH)) return {};
  try { return JSON.parse(readFileSync(AUDIT_PATH, 'utf8')); } catch { return {}; }
}

function saveAudit(data) {
  writeFileSync(AUDIT_PATH, JSON.stringify(data, null, 2), 'utf8');
}

// ─── jobType from commitment ──────────────────────────────────────────────────

function resolveJobType(commitment = '') {
  const c = String(commitment || '').toLowerCase().trim();
  if (!c) return null;
  if (/\b(intern|internship)\b/.test(c))                                       return 'INTERNSHIP';
  if (/\b(full.?time|permanent|employee)\b/.test(c))                           return 'FULL_TIME';
  if (/\bpart.?time\b/.test(c))                                                return 'PART_TIME';
  if (/\bcontract\b/.test(c))                                                  return 'CONTRACT';
  return null;
}

// ─── salary from Lever salaryRange ───────────────────────────────────────────

function resolveLeverSalary(item) {
  // salaryRange may be absent entirely (not null) on most postings
  if (!item.salaryRange || typeof item.salaryRange !== 'object') {
    // also check salaryDescriptionPlain as a last resort label-only
    const desc = (item.salaryDescriptionPlain || '').trim();
    if (desc) return { label: desc, minInr: null, maxInr: null };
    return null;
  }

  const { min, max, currency } = item.salaryRange;
  const minVal = min != null ? Number(min) : null;
  const maxVal = max != null ? Number(max) : null;

  if (minVal == null && maxVal == null) {
    const desc = (item.salaryDescriptionPlain || '').trim();
    return desc ? { label: desc, minInr: null, maxInr: null } : null;
  }

  const sym  = currency === 'INR' ? '₹' : (currency === 'EUR' ? '€' : (currency === 'GBP' ? '£' : '$'));
  const fmt  = (n) => (currency === 'INR' ? n.toLocaleString('en-IN') : n.toLocaleString('en-US'));
  const lo   = minVal ?? maxVal;
  const hi   = maxVal ?? minVal;
  const label = lo !== hi ? `${sym}${fmt(lo)} – ${sym}${fmt(hi)}` : `${sym}${fmt(lo)}`;

  let minInr = null, maxInr = null;
  if (currency === 'INR') {
    minInr = minVal;
    maxInr = maxVal;
  }

  return {
    label,
    minInr,
    maxInr,
    ...(currency  ? { currency } : {}),
    ...(minVal != null ? { minValue: minVal } : {}),
    ...(maxVal != null ? { maxValue: maxVal } : {}),
  };
}

// ─── JD plain text ───────────────────────────────────────────────────────────

function buildJdText(item) {
  const parts = [];
  if (item.descriptionPlain) parts.push(item.descriptionPlain);
  if (Array.isArray(item.lists)) {
    for (const lst of item.lists) {
      if (lst.text)    parts.push(lst.text);
      if (lst.content) parts.push(stripHtmlOnce(lst.content));
    }
  }
  if (item.additionalPlain) parts.push(item.additionalPlain);
  return parts.filter(Boolean).join('\n');
}

// ─── normalise a single job ───────────────────────────────────────────────────

function normalizeLeverJob(item, company) {
  const title = (item.text || '').trim();
  if (!title) return null;

  const jdText = buildJdText(item);

  // Classification
  const dept = item.categories?.department || item.categories?.team || '';
  const cls  = classifyDomainJob(title, jdText, dept);
  if (!cls) return null;

  // jobType from commitment (authoritative); title regex is fallback inside cls
  const commitmentType = resolveJobType(item.categories?.commitment);
  const isIntern = commitmentType === 'INTERNSHIP'
    || /\b(intern|internship)\b/i.test(title);
  const jobType = commitmentType ?? (isIntern ? 'INTERNSHIP' : 'FULL_TIME');

  // postedAt — createdAt is Unix milliseconds
  const postedAt = item.createdAt
    ? new Date(item.createdAt).toISOString()
    : null;

  // Work mode — Lever provides workplaceType as lowercase string
  const wtRaw = String(item.workplaceType || '').toLowerCase().trim();
  // 'unspecified' or missing → null (never default to ONSITE)
  const workModeItem = {
    workplaceType: (wtRaw === 'unspecified' || !wtRaw) ? '' : wtRaw,
    location: item.categories?.location || '',
  };
  const { workplaceType, workplacePolicy } = resolveWorkMode(workModeItem, jdText);

  // India eligibility — primary: country === 'IN'; secondary: location strings
  const locationStr = [
    item.categories?.location,
    ...(item.categories?.allLocations || []),
  ].filter(Boolean).join(' | ');

  const eligItem = {
    location: locationStr,
    // country is a top-level field on lever items
    address: item.country === 'IN'
      ? { postalAddress: { addressCountry: 'India' } }
      : item.country
        ? { postalAddress: { addressCountry: item.country } }
        : undefined,
    isRemote: workplaceType === 'REMOTE',
  };
  const { indiaEligible, inIndia, remoteIndiaEligible } = resolveIndiaEligibility(eligItem);

  // Filter: only emit if India-eligible or company is India-focused
  if (indiaEligible !== true && !company.indiaFocused) return null;

  // Location display string
  const rawLoc = item.categories?.location
    || (item.categories?.allLocations?.[0])
    || null;

  // City slugs
  const slugInput = [
    item.categories?.location,
    ...(item.categories?.allLocations || []),
  ].filter(Boolean);
  const { citySlug, citySlugs } = (indiaEligible === true || inIndia)
    ? extractCitySlugs(slugInput, workplaceType === 'REMOTE')
    : { citySlug: null, citySlugs: [] };

  // Salary — absent on most postings; never output placeholder
  const salary = resolveLeverSalary(item);

  // Experience
  const exp = extractExperience(title, jdText, isIntern);

  // Skills
  const skills = extractSkills(title, jdText);

  // Apply URL — prefer applyUrl (direct form); hostedUrl as fallback
  const applyUrl = item.applyUrl || item.hostedUrl || null;
  if (!applyUrl) {
    console.warn(`[Lever][${company.slug}] Job ${item.id} has no applyUrl — skipping`);
    return null;
  }

  // Stable content hash
  const contentHash = crypto
    .createHash('md5')
    .update(`lever-${company.slug}-${item.id}`)
    .digest('hex')
    .slice(0, 12);

  const job = {
    id:               `lev-${company.slug}-${item.id}`,
    title,
    company:          company.company,
    category:         cls.category,
    subCategory:      cls.subCategory,
    roleLevel:        cls.roleLevel ?? null,
    jobType,
    experienceLevel:  exp.level,
    experienceLabel:  exp.label,
    workplaceType:    workplaceType ?? null,
    workplacePolicy:  workplacePolicy ?? null,
    timing:           isIntern ? 'Internship' : null,
    location:         rawLoc,
    citySlug:         citySlug ?? null,
    citySlugs,
    salary:           salary ?? null,
    openings:         null,          // Lever does not expose openings count
    skills,
    platform:         'Lever',
    applyUrl,
    shareUrl:         `/job/lev-${company.slug}-${item.id}`,
    postedAt,
    deadline:         null,          // Lever has no structured deadline field
    expiresAt:        null,          // closure via diff only
    contentHash,
    indiaEligible:    indiaEligible ?? null,
    inIndia,
    remoteIndiaEligible,
    _jdText:          jdText.slice(0, 2500),
  };

  const { valid, fieldErrors } = validateJob(job);
  if (!valid) {
    console.warn(`[Lever][${company.slug}] Zod fail for "${title}":`, fieldErrors);
    return null;
  }
  return job;
}

// ─── fetch one company ────────────────────────────────────────────────────────

async function fetchCompany(company) {
  const host = company.instance === 'eu' ? 'api.eu.lever.co' : 'api.lever.co';
  const url  = `https://${host}/v0/postings/${company.slug}?mode=json`;

  const res = await fetchWithRetry(url, {
    headers: { 'User-Agent': 'ROON-JobBot/1.0 (+https://roon.jobs)' },
    timeoutMs: 25000,
  });
  if (!res.ok) {
    throw new Error(`${res.errorReason || `http_${res.status}`} from ${url}`);
  }
  const data = JSON.parse(res.text);
  if (!Array.isArray(data)) {
    throw new Error(`Unexpected response from ${url} — expected array`);
  }
  return data;
}

// ─── pool helper ──────────────────────────────────────────────────────────────

async function poolMap(items, fn, concurrency) {
  const results = [];
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await fn(items[i], i);
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, worker);
  await Promise.all(workers);
  return results;
}

// ─── main export ──────────────────────────────────────────────────────────────

export async function scrapeLever() {
  const companies  = loadCompanies();
  const prevSeen   = seenIds();
  const audit      = loadAudit();

  const allJobs      = [];
  const allClosedIds = [];
  const perCompanyAudit = {};
  let totalFetched = 0, totalKept = 0, totalDropped = 0;
  let companyOk = 0, companyFail = 0;

  async function processCompany(company) {
    const start = Date.now();
    let rawItems;
    try {
      rawItems = await fetchCompany(company);
    } catch (err) {
      console.warn(`[Lever] Company ${company.slug} failed:`, err.message);
      companyFail++;
      perCompanyAudit[company.slug] = { status: 'error', error: err.message };
      return;
    }

    const openIds = new Set();
    const jobs    = [];
    let dropped   = 0;

    for (const item of rawItems) {
      totalFetched++;
      const job = normalizeLeverJob(item, company);
      if (!job) { dropped++; continue; }
      openIds.add(item.id.toString());
      jobs.push(job);
    }

    // Closed IDs
    const prevCompanyIds = new Set(prevSeen[company.slug] || []);
    for (const prevId of prevCompanyIds) {
      if (!openIds.has(prevId)) {
        allClosedIds.push(`lev-${company.slug}-${prevId}`);
      }
    }
    prevSeen[company.slug] = [...openIds];

    totalKept    += jobs.length;
    totalDropped += dropped;
    companyOk++;

    const elapsed = Date.now() - start;
    perCompanyAudit[company.slug] = {
      status:   'ok',
      fetched:  rawItems.length,
      kept:     jobs.length,
      dropped,
      closedIds: allClosedIds.filter(id => id.startsWith(`lev-${company.slug}-`)).length,
      elapsedMs: elapsed,
      indiaFocused: company.indiaFocused,
    };

    console.log(`[Lever] ${company.slug}: ${rawItems.length} fetched → ${jobs.length} kept, ${dropped} dropped (${elapsed}ms)`);
    allJobs.push(...jobs);
  }

  await poolMap(companies, processCompany, CONCURRENCY);

  saveSeenIds(prevSeen);

  audit.lever = {
    runAt:          new Date().toISOString(),
    totalFetched,
    totalKept,
    totalDropped,
    companies:      companyOk,
    companiesFailed: companyFail,
    closedIds:      allClosedIds.length,
    companies_detail: perCompanyAudit,
  };
  saveAudit(audit);

  const status = companyFail > 0 && companyOk === 0 ? 'error'
    : companyFail > 0 ? 'partial' : 'ok';

  console.log(`[Lever] Done: ${totalKept} jobs kept from ${companies.length} companies (${allClosedIds.length} closed)`);
  return { jobs: allJobs, status, closedIds: allClosedIds, audit: audit.lever };
}
