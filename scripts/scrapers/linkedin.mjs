/**
 * LinkedIn Public Guest Jobs Scraper — 3-Stage Architecture
 *
 * Stage 1: Raw Capture (cheerio DOM selection, data-entity-urn ID, zero filtering/classification)
 * Stage 2: Detail Enrichment (JSON-LD JobPosting fast path + cheerio label-keyed criteria fallback)
 * Stage 3: Normalize + Classify (full-JD classification via 4 domain classifiers + zod validation)
 */

import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import { fetchWithRetry, sleep } from '../lib/http_client.mjs';
import { validateJob } from '../lib/job_schema.mjs';
import { extractCitySlugs } from '../lib/text_utils.mjs';
import { classifySoftwareDevJob } from '../lib/role_classifier.mjs';
import { classifyProductJob } from '../lib/product_classifier.mjs';
import { classifyDesignJob } from '../lib/design_classifier.mjs';
import { classifyMlAiJob } from '../lib/ml_ai_classifier.mjs';

const LINKEDIN_QUERIES = [
  // Software Engineering (All key SWE terms — Last 1 hour)
  { keywords: '"software engineer"', location: 'India', expFilter: '', isIntern: false },
  { keywords: '"software developer"', location: 'India', expFilter: '', isIntern: false },
  { keywords: '"backend engineer" OR "backend developer"', location: 'India', expFilter: '', isIntern: false },
  { keywords: '"frontend engineer" OR "frontend developer"', location: 'India', expFilter: '', isIntern: false },
  { keywords: '"full stack" OR "fullstack"', location: 'India', expFilter: '', isIntern: false },
  { keywords: '"devops" OR "sre" OR "cloud engineer"', location: 'India', expFilter: '', isIntern: false },
  { keywords: '"mobile developer" OR "android" OR "ios"', location: 'India', expFilter: '', isIntern: false },
  { keywords: '"qa engineer" OR "test automation"', location: 'India', expFilter: '', isIntern: false },
  { keywords: 'software engineer intern', location: 'India', expFilter: '1,2', isIntern: true },
  // Remote India SWE / AI (explicitly tagged Remote on LinkedIn)
  { keywords: 'software engineer OR ai engineer', location: 'India', expFilter: '', fWt: '2', isIntern: false },
  // ML & AI (Last 1 hour)
  { keywords: '"machine learning engineer" OR "ml engineer"', location: 'India', expFilter: '', isIntern: false },
  { keywords: '"ai engineer" OR "generative ai" OR "llm"', location: 'India', expFilter: '', isIntern: false },
  { keywords: '"data scientist"', location: 'India', expFilter: '', isIntern: false },
  { keywords: '"machine learning intern" OR "ai intern" OR "data science intern"', location: 'India', expFilter: '1,2', isIntern: true },
  // Product Management & UI/UX Design (Last 1 hour)
  { keywords: '"product manager"', location: 'India', expFilter: '', isIntern: false },
  { keywords: '"associate product manager" OR "product analyst"', location: 'India', expFilter: '1,2', isIntern: false },
  { keywords: 'product management intern', location: 'India', expFilter: '1,2', isIntern: true },
  { keywords: '"ui ux designer" OR "product designer"', location: 'India', expFilter: '', isIntern: false },
  // Indian Unicorns & MAANG India (Last 1 hour)
  { keywords: 'Flipkart OR Swiggy OR Zomato OR Zepto OR PhonePe OR Razorpay OR CRED', location: 'India', expFilter: '', isIntern: false },
  { keywords: 'Microsoft OR Meta OR Apple OR Amazon OR Google', location: 'India', expFilter: '', isIntern: false },
  // Universal Fresher & Internship pass (f_E=1,2) catching GET/ASE/SDE-1/Entry roles without "intern" in title (7-day rolling window)
  { keywords: '"software engineer" OR "software developer" OR "graduate engineer trainee" OR "sde-1" OR "sde 1"', location: 'India', expFilter: '1,2', isIntern: false, isFresherQuery: true },
  { keywords: '"backend" OR "frontend" OR "full stack" OR "devops"', location: 'India', expFilter: '1,2', isIntern: false, isFresherQuery: true },
  { keywords: '"machine learning" OR "ai engineer" OR "data scientist" OR "data engineer"', location: 'India', expFilter: '1,2', isIntern: false, isFresherQuery: true },
  { keywords: '"product manager" OR "associate product manager" OR "product analyst"', location: 'India', expFilter: '1,2', isIntern: false, isFresherQuery: true },
  { keywords: '"ui ux designer" OR "product designer"', location: 'India', expFilter: '1,2', isIntern: false, isFresherQuery: true }
];

const MAX_AGE_MS = 60 * 60 * 1000; // 1 hour for general/senior roles
const MAX_INTERN_FRESHER_AGE_MS = 14 * 24 * 60 * 60 * 1000; // 14 days for internships & entry/fresher roles

function getAllowedAgeMs(item) {
  const isInternOrFresher = Boolean(
    item?.queryMeta?.isInternQuery ||
    item?.queryMeta?.isFresherQuery ||
    item?.queryMeta?.expFilter === '1,2' ||
    /\b(intern|internship|interns|trainee|apprentice|fresher|new grad|graduate engineer|sde-?1|sde\s*i)\b/i.test(item?.title || '')
  );
  return isInternOrFresher ? MAX_INTERN_FRESHER_AGE_MS : MAX_AGE_MS;
}

function cleanText(str = '') {
  return String(str).replace(/\s+/g, ' ').trim();
}

function extractUrnId(rawUrn = '', detailUrl = '') {
  const urnMatch = String(rawUrn).match(/urn:li:jobPosting:(\d+)/i);
  if (urnMatch) return urnMatch[1];
  const urlMatch = String(detailUrl).match(/-(\d+)(?:\/|\?|$)/);
  return urlMatch ? urlMatch[1] : null;
}

function htmlBlockToStructuredText(htmlFragment = '') {
  if (!htmlFragment) return '';
  const $ = cheerio.load(`<div id="__root">${htmlFragment}</div>`);
  $('#__root br').replaceWith('\n');
  $('#__root p, #__root div, #__root li, #__root tr, #__root h1, #__root h2, #__root h3, #__root h4, #__root h5, #__root h6').each((_, el) => {
    $(el).append('\n');
  });
  return $('#__root')
    .text()
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n+/g, '\n')
    .trim();
}

// ============================================================================
// STAGE 1: RAW CAPTURE (Cheerio only, no classification, no schema mapping)
// ============================================================================

export function parseLinkedInSearchHtml(html, queryMeta = {}, stats = null, seenUrns = new Set()) {
  const $ = cheerio.load(html || '');
  const cards = $('.base-card');
  const captured = [];

  if (stats) stats.cards_found += cards.length;

  cards.each((_, el) => {
    const $card = $(el);
    const title = cleanText(
      $card.find('.base-search-card__title').first().text() ||
      $card.find('.base-card__full-link .sr-only').first().text()
    );
    const hrefRaw = $card.find('.base-card__full-link').first().attr('href') || '';
    const detailUrl = hrefRaw ? hrefRaw.split('?')[0].trim() : '';
    const company = cleanText($card.find('.base-search-card__subtitle').first().text()) || 'Tech Company';
    const rawLocation = cleanText($card.find('.job-search-card__location').first().text()) || 'India';
    const $time = $card.find('time[datetime]').first();
    const rawTimeText = cleanText($time.text());
    const datetimeAttr = ($time.attr('datetime') || '').trim();
    const rawUrn = $card.attr('data-entity-urn') || $card.find('[data-entity-urn]').first().attr('data-entity-urn') || '';
    const entityUrnId = extractUrnId(rawUrn, detailUrl);
    const isPromoted = $card.find('.job-search-card__promoted-badge').length > 0 ||
      /promoted/i.test($card.find('.base-search-card__metadata').text());

    if (!title) {
      if (stats) stats.card_drop_reasons.no_title = (stats.card_drop_reasons.no_title || 0) + 1;
      return;
    }
    if (!detailUrl) {
      if (stats) stats.card_drop_reasons.no_href = (stats.card_drop_reasons.no_href || 0) + 1;
      return;
    }
    if (!rawTimeText && !datetimeAttr) {
      if (stats) stats.card_drop_reasons.no_time = (stats.card_drop_reasons.no_time || 0) + 1;
      return;
    }
    if (!entityUrnId) {
      if (stats) stats.card_drop_reasons.no_urn = (stats.card_drop_reasons.no_urn || 0) + 1;
      return;
    }

    const dedupeKey = entityUrnId || detailUrl;
    if (seenUrns.has(dedupeKey)) {
      if (stats) stats.card_drop_reasons.duplicate_urn = (stats.card_drop_reasons.duplicate_urn || 0) + 1;
      return;
    }
    seenUrns.add(dedupeKey);

    if (stats) stats.cards_parsed += 1;

    captured.push({
      entityUrnId,
      title,
      company,
      rawLocation,
      rawTimeText,
      datetimeAttr,
      detailUrl,
      isPromoted,
      queryMeta: {
        keywords: queryMeta.keywords || '',
        fWt: queryMeta.fWt || '',
        isInternQuery: Boolean(queryMeta.isIntern),
        isFresherQuery: Boolean(queryMeta.isFresherQuery),
        expFilter: queryMeta.expFilter || ''
      },
      // Populated in Stage 2
      enrichment: null
    });
  });

  return captured;
}

// ============================================================================
// STAGE 2: DETAIL ENRICHMENT (JSON-LD fast path + Cheerio label-keyed DOM)
// ============================================================================

function parseJsonLdJobPosting($) {
  let jobPosting = null;
  $('script[type="application/ld+json"]').each((_, el) => {
    if (jobPosting) return;
    const raw = $(el).html();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      const candidates = Array.isArray(parsed) ? parsed : (parsed['@graph'] || [parsed]);
      for (const node of candidates) {
        if (node && (node['@type'] === 'JobPosting' || (Array.isArray(node['@type']) && node['@type'].includes('JobPosting')))) {
          jobPosting = node;
          break;
        }
      }
    } catch (_) {}
  });
  return jobPosting;
}

function extractBaseSalaryFromJsonLd(baseSalary) {
  if (!baseSalary) return null;
  const val = baseSalary.value || baseSalary;
  const currency = baseSalary.currency || val?.currency || '';
  const sym = /inr/i.test(currency) ? '₹' : (/usd/i.test(currency) ? '$' : (currency ? `${currency} ` : ''));
  const min = val?.minValue ?? val?.value ?? null;
  const max = val?.maxValue ?? null;
  const unit = val?.unitText ? `/${String(val.unitText).toLowerCase()}` : '';
  if (min != null && max != null && min !== max) {
    return { label: `${sym}${Number(min).toLocaleString('en-IN')} - ${sym}${Number(max).toLocaleString('en-IN')}${unit}`, minInr: null, maxInr: null };
  }
  if (min != null) {
    return { label: `${sym}${Number(min).toLocaleString('en-IN')}${unit}`, minInr: null, maxInr: null };
  }
  return null;
}

function normalizeEmploymentType(raw = '') {
  const s = String(raw).toLowerCase();
  if (!s) return { jobType: null, timing: null };
  if (/intern/.test(s)) return { jobType: 'INTERNSHIP', timing: 'Internship' };
  if (/full[_ -]?time/.test(s)) return { jobType: 'FULL_TIME', timing: 'Full Time' };
  if (/part[_ -]?time/.test(s)) return { jobType: 'PART_TIME', timing: 'Part Time' };
  if (/contract|temp/.test(s)) return { jobType: 'CONTRACT', timing: 'Contract' };
  return { jobType: null, timing: null };
}

function normalizeSeniority(raw = '') {
  const s = String(raw).toLowerCase().trim();
  if (!s || /not applicable/.test(s)) return null;
  if (/intern/.test(s)) return 'Intern';
  if (/entry/.test(s)) return 'Entry / Junior';
  if (/associate/.test(s)) return 'Entry / Associate';
  if (/mid[- ]?senior/.test(s)) return 'Mid-Senior';
  if (/director/.test(s)) return 'Director';
  if (/executive/.test(s)) return 'Executive';
  return null;
}

export function parseLinkedInDetailHtml(html, rawItem = {}) {
  const $ = cheerio.load(html || '');
  const jsonLd = parseJsonLdJobPosting($);

  // 1. Criteria list matched strictly by <h3> label text (never array index)
  const criteriaByLabel = {};
  $('li.description__job-criteria-item').each((_, li) => {
    const label = cleanText($(li).find('h3.description__job-criteria-subheader').text()).toLowerCase();
    const val = cleanText($(li).find('span.description__job-criteria-text').text());
    if (label && val) {
      criteriaByLabel[label] = val;
    }
  });

  // 2. Description HTML -> structured newline-preserving text
  const descHtml = $('.show-more-less-html__markup').first().html() || '';
  const jdText = descHtml
    ? htmlBlockToStructuredText(descHtml)
    : (jsonLd?.description ? htmlBlockToStructuredText(jsonLd.description) : '');

  // 3. Employment type (JSON-LD first, then label-matched criteria, then JD explicit labels)
  const jsonLdEmp = normalizeEmploymentType(Array.isArray(jsonLd?.employmentType) ? jsonLd.employmentType[0] : jsonLd?.employmentType);
  const criteriaEmp = normalizeEmploymentType(criteriaByLabel['employment type'] || '');
  let jobType = jsonLdEmp.jobType || criteriaEmp.jobType || null;
  let timing = jsonLdEmp.timing || criteriaEmp.timing || null;

  // 4. Seniority level from label-matched criteria
  let seniorityLevel = normalizeSeniority(criteriaByLabel['seniority level'] || '');

  if (
    /\bInternship\s*(?:Type|Duration|Program)\s*:/i.test(jdText.slice(0, 800)) ||
    /\bStipend\s*:/i.test(jdText.slice(0, 800)) ||
    jobType === 'INTERNSHIP' ||
    seniorityLevel === 'Intern'
  ) {
    jobType = 'INTERNSHIP';
    timing = 'Internship';
    seniorityLevel = 'Intern';
  }

  // 5. Workplace type (JSON-LD TELECOMMUTE first, then topcard/header, then JD text; never guess In-Office)
  let workplaceType = null;
  let workplacePolicy = null;
  const headerLocText = cleanText($('.topcard__flavor--bullet').first().text());
  const topSectionText = cleanText($('.top-card-layout').first().text());
  const jdHead = jdText.slice(0, 700);

  if (
    String(jsonLd?.jobLocationType || '').toUpperCase() === 'TELECOMMUTE' ||
    /\(Remote\)/i.test(headerLocText) ||
    /\(Remote\)/i.test(topSectionText) ||
    /\bremote\b/i.test(headerLocText) ||
    /Location\s*:\s*Remote\b/i.test(jdHead) ||
    /Internship\s*Type\s*:[^\n]*\bRemote\b/i.test(jdHead) ||
    /\b(100%\s*remote|fully\s*remote|work\s*from\s*home|remote\s*position|remote\s*role|remote\s*job|is\s*remote)\b/i.test(jdHead)
  ) {
    workplaceType = 'REMOTE';
    workplacePolicy = 'Remote';
  } else if (
    /\bhybrid\b/i.test(headerLocText) ||
    /\(Hybrid\)/i.test(topSectionText) ||
    /Location\s*:\s*Hybrid\b/i.test(jdHead) ||
    /\bhybrid\s*(?:work|mode|role|position)\b/i.test(jdHead)
  ) {
    workplaceType = 'HYBRID';
    workplacePolicy = 'Hybrid';
  } else if (
    /\bon-?site\b/i.test(headerLocText) ||
    /Location\s*:\s*(?:On-?site|In-?Office)\b/i.test(jdHead) ||
    /\b(?:on-?site|in-?office)\s*(?:role|position|only|required)\b/i.test(jdHead)
  ) {
    workplaceType = 'ONSITE';
    workplacePolicy = 'In-Office';
  }

  // 6. Salary (JSON-LD baseSalary first, then Cheerio DOM salary badge)
  let salary = extractBaseSalaryFromJsonLd(jsonLd?.baseSalary);
  if (!salary) {
    const salText = cleanText($('.compensation__salary, .salary').first().text());
    if (salText && /[\d₹$]/.test(salText)) {
      salary = { label: salText, minInr: null, maxInr: null };
    }
  }

  // 7. Openings from JD if explicitly stated
  let openings = null;
  const openMatch = jdText.match(/(?:No\.?\s*of\s*Positions?|Number\s*of\s*(?:Positions?|Openings?)|Openings?|Vacancies)\s*[:\-]\s*(\d{1,3})\b/i);
  if (openMatch) {
    const cnt = parseInt(openMatch[1], 10);
    if (cnt >= 1 && cnt <= 200) openings = cnt;
  }

  return {
    source: jsonLd ? 'json_ld+dom' : 'dom',
    jsonLdDatePosted: jsonLd?.datePosted ? String(jsonLd.datePosted) : null,
    jdText,
    jobType,
    timing,
    seniorityLevel,
    workplaceType,
    workplacePolicy,
    salary,
    openings,
    criteriaByLabel
  };
}

export function resolvePostedTime(rawItem, jsonLdDatePosted, now = Date.now()) {
  // 1. JSON-LD datePosted with explicit time component (ISO timestamp)
  if (jsonLdDatePosted && /T\d{2}:\d{2}/.test(jsonLdDatePosted)) {
    const ms = new Date(jsonLdDatePosted).getTime();
    if (!isNaN(ms)) {
      return { postedAt: new Date(ms).toISOString(), ageMs: Math.max(0, now - ms), confidence: 'exact' };
    }
  }

  // 2. Search card datetime attribute if it carries a full timestamp
  const dtAttr = rawItem.datetimeAttr || '';
  if (dtAttr && /T\d{2}:\d{2}/.test(dtAttr)) {
    const ms = new Date(dtAttr).getTime();
    if (!isNaN(ms)) {
      return { postedAt: new Date(ms).toISOString(), ageMs: Math.max(0, now - ms), confidence: 'exact' };
    }
  }

  // 3. Relative text from search card ("Just now", "36 minutes ago", "2 hours ago")
  const rel = (rawItem.rawTimeText || '').toLowerCase().trim();
  if (rel) {
    const numMatch = rel.match(/(\d+)/);
    const n = numMatch ? parseInt(numMatch[1], 10) : 0;
    if (/just now|second/i.test(rel)) {
      const ageMs = n * 1000;
      return { postedAt: new Date(now - ageMs).toISOString(), ageMs, confidence: 'exact' };
    }
    if (/minute/i.test(rel)) {
      const ageMs = n * 60 * 1000;
      return { postedAt: new Date(now - ageMs).toISOString(), ageMs, confidence: 'exact' };
    }
    if (/hour/i.test(rel)) {
      const ageMs = n * 60 * 60 * 1000;
      return { postedAt: new Date(now - ageMs).toISOString(), ageMs, confidence: 'exact' };
    }
    if (/day|week|month|year/i.test(rel)) {
      return { postedAt: dtAttr ? new Date(dtAttr).toISOString() : new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString(), ageMs: Infinity, confidence: 'stale' };
    }
  }

  // 4. Ambiguous / date-only attribute -> mark unknown rather than failing age filter falsely
  if (dtAttr && !isNaN(new Date(dtAttr).getTime())) {
    return { postedAt: new Date(now).toISOString(), ageMs: null, confidence: 'unknown' };
  }
  return { postedAt: new Date(now).toISOString(), ageMs: null, confidence: 'unknown' };
}

async function enrichRawItems(rawItems, stats, now = Date.now()) {
  const BATCH_SIZE = 3;
  const toEnrich = rawItems.filter((item) => {
    const t = resolvePostedTime(item, null, now);
    const maxAllowed = getAllowedAgeMs(item);
    return (t.confidence !== 'stale' || maxAllowed > MAX_AGE_MS) && (t.ageMs === null || t.ageMs <= maxAllowed);
  });
  for (let i = 0; i < toEnrich.length; i += BATCH_SIZE) {
    const batch = toEnrich.slice(i, i + BATCH_SIZE);
    await Promise.allSettled(
      batch.map(async (item) => {
        if (!item.entityUrnId) {
          stats.enrichment_failed += 1;
          stats.enrichment_fail_reasons.no_urn = (stats.enrichment_fail_reasons.no_urn || 0) + 1;
          return;
        }
        const res = await fetchWithRetry(
          `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${item.entityUrnId}`,
          { timeoutMs: 6500, retries: 1, retryBaseMs: 1200 }
        );
        if (!res.ok) {
          stats.enrichment_failed += 1;
          const reason = res.errorReason || 'unknown_http';
          stats.enrichment_fail_reasons[reason] = (stats.enrichment_fail_reasons[reason] || 0) + 1;
          return;
        }
        try {
          item.enrichment = parseLinkedInDetailHtml(res.text, item);
          stats.enrichment_success += 1;
        } catch (_) {
          stats.enrichment_failed += 1;
          stats.enrichment_fail_reasons.parse_error = (stats.enrichment_fail_reasons.parse_error || 0) + 1;
        }
      })
    );
    if (i + BATCH_SIZE < toEnrich.length) {
      await sleep(350);
    }
  }
}

/**
 * Backfill / re-enrich existing job objects (called by scripts/ingest.mjs).
 */
export async function enrichLinkedInDetails(jobs) {
  const BATCH_SIZE = 2;
  for (let i = 0; i < jobs.length; i += BATCH_SIZE) {
    const batch = jobs.slice(i, i + BATCH_SIZE);
    await Promise.allSettled(
      batch.map(async (job) => {
        const urnId = extractUrnId(job.entityUrnId || '', job.applyUrl || '');
        if (!urnId) return;
        const res = await fetchWithRetry(
          `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${urnId}`,
          { timeoutMs: 7000, retries: 2, retryBaseMs: 1500 }
        );
        if (!res.ok) return;
        const parsed = parseLinkedInDetailHtml(res.text, { rawLocation: job.location, queryMeta: {} });
        if (parsed.jdText) job._jdText = parsed.jdText;
        if (parsed.jobType) job.jobType = parsed.jobType;
        if (parsed.timing) job.timing = parsed.timing;
        if (parsed.seniorityLevel && (!job.roleLevel || job.roleLevel === 'Standard')) {
          job.roleLevel = parsed.seniorityLevel;
          if (parsed.seniorityLevel === 'Intern') {
            job.experienceLevel = 'FRESHER';
            job.experienceLabel = 'Internship';
          }
        }
        if (parsed.workplaceType && job.workplaceType !== 'REMOTE') {
          job.workplaceType = parsed.workplaceType;
          job.workplacePolicy = parsed.workplacePolicy;
        }
        if (parsed.salary && (!job.salary || !job.salary.label)) {
          job.salary = parsed.salary;
        }
        if (parsed.openings) {
          job.openings = parsed.openings;
        }
      })
    );
    if (i + BATCH_SIZE < jobs.length) {
      await sleep(550);
    }
  }
}

// ============================================================================
// STAGE 3: NORMALIZE + CLASSIFY (runs once, on full JD + title + skills)
// ============================================================================

export function normalizeAndClassifyLinkedIn(rawItems, stats = null, now = Date.now()) {
  const jobs = [];

  for (const item of rawItems) {
    const enr = item.enrichment || {};
    const jdText = enr.jdText || '';
    const title = item.title;
    const loc = item.rawLocation || 'India';

    // 1. Age gate (1h for general/senior; 14d rolling window for intern/fresher)
    const timeInfo = resolvePostedTime(item, enr.jsonLdDatePosted, now);
    const maxAllowed = getAllowedAgeMs(item);
    if ((timeInfo.confidence === 'stale' && maxAllowed <= MAX_AGE_MS) || (timeInfo.ageMs !== null && timeInfo.ageMs > maxAllowed)) {
      if (stats) {
        stats.classification_dropped += 1;
        stats.classification_drop_reasons.older_than_window = (stats.classification_drop_reasons.older_than_window || 0) + 1;
      }
      continue;
    }

    // 2. Classify ONCE using full JD text + title + skills
    const designCls = classifyDesignJob(title, jdText, '');
    const mlCls = classifyMlAiJob(title, jdText, '');
    const prodCls = classifyProductJob(title, jdText, '');
    const engCls = classifySoftwareDevJob(title, jdText, []);

    let cat = null;
    let sub = null;
    let clsRoleLevel = null;
    let skills = [];

    if (designCls) {
      cat = designCls.category;
      sub = designCls.subCategory;
      clsRoleLevel = designCls.roleLevel;
    } else if (mlCls && !mlCls.drop && (mlCls.isPrimaryMl || mlCls.role === 'data_scientist')) {
      cat = 'ML_AI';
      sub = mlCls.subCategory;
      clsRoleLevel = mlCls.roleLevel;
      if (Array.isArray(mlCls.stack)) skills = mlCls.stack;
    } else if (prodCls && !prodCls.drop) {
      cat = prodCls.category;
      sub = prodCls.subCategory;
      clsRoleLevel = prodCls.roleLevel;
      if (Array.isArray(prodCls.stack)) skills = prodCls.stack;
    } else if (engCls && !engCls.drop) {
      cat = engCls.category;
      sub = engCls.subCategory;
      clsRoleLevel = engCls.roleLevel;
      if (Array.isArray(engCls.stack)) skills = engCls.stack;
    } else {
      if (stats) {
        stats.classification_dropped += 1;
        const dropKey = (mlCls?.drop || prodCls?.drop || engCls?.drop) ? 'domain_excluded' : 'no_domain_match';
        stats.classification_drop_reasons[dropKey] = (stats.classification_drop_reasons[dropKey] || 0) + 1;
      }
      continue;
    }

    const isIntern = Boolean(
      item.queryMeta?.isInternQuery ||
      enr.jobType === 'INTERNSHIP' ||
      enr.seniorityLevel === 'Intern' ||
      /\b(intern|internship|trainee|apprentice)\b/i.test(title)
    );

    // Workplace type: query fWt=2 or card/detail remote/hybrid/onsite (never guess In-Office)
    let workplaceType = enr.workplaceType || null;
    let workplacePolicy = enr.workplacePolicy || null;
    if (!workplaceType) {
      if (item.queryMeta?.fWt === '2' || /\bremote\b/i.test(loc) || /\bremote\b/i.test(title)) {
        workplaceType = 'REMOTE';
        workplacePolicy = 'Remote';
      } else if (/\bhybrid\b/i.test(loc)) {
        workplaceType = 'HYBRID';
        workplacePolicy = 'Hybrid';
      }
    }

    const hash = crypto.createHash('md5').update(`li-${item.detailUrl}`).digest('hex').slice(0, 12);
    const resolvedRoleLevel = isIntern
      ? 'Intern'
      : (enr.seniorityLevel || (clsRoleLevel && clsRoleLevel !== 'Standard' ? clsRoleLevel : null));

    const candidate = {
      id: `li-${hash}`,
      title,
      company: item.company,
      category: cat,
      subCategory: sub,
      jobType: isIntern ? 'INTERNSHIP' : (enr.jobType || null),
      experienceLevel: isIntern ? 'FRESHER' : null,
      experienceLabel: isIntern ? 'Internship' : null,
      roleLevel: resolvedRoleLevel,
      workplaceType,
      workplacePolicy,
      timing: isIntern ? 'Internship' : (enr.timing || null),
      openings: enr.openings || null,
      location: loc,
      citySlug: extractCitySlugs(loc ? [loc] : [], workplaceType === 'REMOTE').citySlug ?? (workplaceType === 'REMOTE' ? 'remote' : 'india'),
      salary: enr.salary || { label: null, minInr: null, maxInr: null },
      skills,
      platform: 'LinkedIn',
      applyUrl: item.detailUrl,
      shareUrl: `/job/li-${hash}`,
      postedAt: timeInfo.postedAt,
      deadline: null,
      expiresAt: new Date(now + 7 * 24 * 60 * 60 * 1000).toISOString(),
      contentHash: hash,
      ...(jdText ? { _jdText: jdText } : {})
    };

    const validation = validateJob(candidate);
    if (!validation.valid) {
      if (stats) stats.validation_failed += 1;
      console.warn(`[LinkedIn Validation Failed] ${candidate.title} (${candidate.company}):`, validation.fieldErrors.join('; '));
      continue;
    }

    if (stats) stats.final_jobs_emitted += 1;
    jobs.push(validation.data);
  }

  return jobs;
}

export async function scrapeLinkedIn() {
  const now = Date.now();
  const seenUrns = new Set();
  const rawItems = [];
  const stats = {
    cards_found: 0,
    cards_parsed: 0,
    card_drop_reasons: {},
    enrichment_success: 0,
    enrichment_failed: 0,
    enrichment_fail_reasons: {},
    classification_dropped: 0,
    classification_drop_reasons: {},
    validation_failed: 0,
    final_jobs_emitted: 0
  };

  // Stage 1: Raw capture across all queries
  for (const q of LINKEDIN_QUERIES) {
    const isInternOrFresherQuery = Boolean(q.isIntern || q.isFresherQuery || q.expFilter === '1,2');
    const params = new URLSearchParams({
      keywords: q.keywords,
      location: q.location,
      f_TPR: isInternOrFresherQuery ? 'r604800' : 'r3600',
      sortBy: 'DD',
      start: '0'
    });
    if (q.expFilter) params.set('f_E', q.expFilter);
    if (q.fWt) params.set('f_WT', q.fWt);

    const url = `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?${params.toString()}`;
    const res = await fetchWithRetry(url, { timeoutMs: 20000, retries: 2, retryBaseMs: 1200 });
    if (!res.ok) {
      console.warn(`[LinkedIn Stage 1] Query "${q.keywords}" failed (${res.errorReason})`);
      continue;
    }
    const parsed = parseLinkedInSearchHtml(res.text, q, stats, seenUrns);
    rawItems.push(...parsed);
    await sleep(350);
  }

  // Stage 2: Detail enrichment (only for <= 1h / unknown-time candidates to avoid 429 on stale cards)
  await enrichRawItems(rawItems, stats, now);

  // Stage 3: Normalize + classify + validate
  const jobs = normalizeAndClassifyLinkedIn(rawItems, stats, now);

  console.log(
    `📊 [LinkedIn Pipeline] cards_found=${stats.cards_found}, cards_parsed=${stats.cards_parsed} (drops=${JSON.stringify(stats.card_drop_reasons)}), ` +
    `enrichment_success=${stats.enrichment_success}, enrichment_failed=${stats.enrichment_failed} (${JSON.stringify(stats.enrichment_fail_reasons)}), ` +
    `classification_dropped=${stats.classification_dropped} (${JSON.stringify(stats.classification_drop_reasons)}), ` +
    `validation_failed=${stats.validation_failed}, final_jobs_emitted=${stats.final_jobs_emitted}`
  );

  return jobs;
}
