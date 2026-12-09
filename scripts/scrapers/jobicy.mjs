/**
 * Jobicy Scraper Node
 * Engineering-focused remote feed (`tag=dev`) via Jobicy public API v2.
 * Uses shared domain classifiers, real skill extraction from jobDescription,
 * pubDate validation + confidence, 7-day freshness filter, and seen-set dedup.
 */

import crypto from 'node:crypto';
import { fetchWithRetry } from '../lib/http_client.mjs';
import { validateJob } from '../lib/job_schema.mjs';
import { classifyDomainJob, resolveIndiaEligibility, USD_TO_INR_RATE } from '../lib/normalize.mjs';
import { extractWholeWordSkills, stripHtmlOnce } from '../lib/text_utils.mjs';

const JOBICY_URL = 'https://jobicy.com/api/v2/remote-jobs?count=50&tag=dev';
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000; // 14-day freshness window; also checks expiryDate

export function normalizeJobicyJob(item, nowMs = Date.now()) {
  const title = (item.jobTitle || '').trim();
  const applyUrl = (item.url || '').trim();
  if (!title || !applyUrl) return null;

  let postedAt = null;
  let postedAtConfidence = 'unknown';
  if (item.pubDate) {
    const pubTs = Date.parse(item.pubDate);
    if (!isNaN(pubTs)) {
      if ((nowMs - pubTs) > MAX_AGE_MS) return null;
      postedAt = new Date(pubTs).toISOString();
      postedAtConfidence = 'exact';
    }
  }

  let deadline = null;
  if (item.expiryDate) {
    const expTs = Date.parse(item.expiryDate);
    if (!isNaN(expTs)) {
      if (expTs < nowMs) return null; // Drop expired listing
      deadline = new Date(expTs).toISOString();
    }
  }

  const loc = (item.jobGeo || '').trim() || null;
  const { indiaEligible, remoteIndiaEligible } = resolveIndiaEligibility({
    location: loc || '',
    isRemote: true
  });
  if (indiaEligible !== true) return null;

  const jdText = stripHtmlOnce(item.jobDescription || item.jobExcerpt || '');
  const cls = classifyDomainJob(title, jdText.slice(0, 600), []);
  if (!cls) return null;

  const company = (item.companyName || '').trim() || null;
  const isIntern = /\b(intern|internship)\b/i.test(title) || (Array.isArray(item.jobType) && item.jobType.some(t => /intern/i.test(t)));
  const hash = crypto.createHash('md5').update(`jobicy-${item.id || applyUrl}`).digest('hex').slice(0, 12);

  let salary = null;
  if (item.annualSalaryMin && item.annualSalaryMax) {
    salary = {
      label: `$${Math.round(item.annualSalaryMin / 1000)}k - $${Math.round(item.annualSalaryMax / 1000)}k/yr`,
      minInr: Math.round(item.annualSalaryMin * USD_TO_INR_RATE),
      maxInr: Math.round(item.annualSalaryMax * USD_TO_INR_RATE)
    };
  }

  const skills = extractWholeWordSkills([], `${title} ${jdText}`, 6);

  const job = {
    id: `jby-${item.id || hash}`,
    title,
    company,
    logoUrl: item.companyLogo || undefined,
    category: cls.category,
    subCategory: cls.subCategory,
    jobType: isIntern ? 'INTERNSHIP' : 'FULL_TIME',
    experienceLevel: isIntern ? 'FRESHER' : null,
    experienceLabel: isIntern ? 'Internship' : null,
    roleLevel: isIntern ? 'Intern' : null,
    workplaceType: 'REMOTE',
    workplacePolicy: 'Remote',
    timing: isIntern ? 'Internship' : 'Full Time',
    location: loc,
    citySlug: 'remote',
    citySlugs: ['remote'],
    salary,
    openings: null,
    skills,
    platform: 'Jobicy',
    applyUrl,
    shareUrl: `/job/jby-${item.id || hash}`,
    postedAt,
    postedAtConfidence,
    deadline,
    expiresAt: deadline,
    indiaEligible: true,
    remoteIndiaEligible,
    contentHash: hash,
    _jdText: jdText.slice(0, 2500)
  };

  const { valid, fieldErrors } = validateJob(job);
  if (!valid) {
    console.warn(`[Jobicy] Zod fail for "${title}":`, fieldErrors);
    return null;
  }
  return job;
}

export async function scrapeJobicy() {
  const jobs = [];
  const seen = new Set();

  try {
    const res = await fetchWithRetry(JOBICY_URL, { timeoutMs: 20000, retries: 2 });
    if (!res.ok) {
      console.warn(`[Jobicy] HTTP ${res.status} (${res.errorReason})`);
      return { jobs, status: 'error' };
    }
    const data = JSON.parse(res.text);
    for (const item of data.jobs || []) {
      const job = normalizeJobicyJob(item);
      if (!job || seen.has(job.applyUrl)) continue;
      seen.add(job.applyUrl);
      jobs.push(job);
    }
    console.log(`[Jobicy] Done: ${jobs.length} India-eligible remote jobs kept`);
    return { jobs, status: 'ok' };
  } catch (err) {
    console.warn('[Jobicy] Scraper notice:', err.message);
    return { jobs, status: 'error' };
  }
}
