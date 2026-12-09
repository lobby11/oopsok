/**
 * Remotive & RemoteOK Scraper Node
 * Fetches verified global remote tech opportunities (India-eligible & recent).
 */

import crypto from 'node:crypto';
import { fetchWithRetry } from '../lib/http_client.mjs';
import { validateJob } from '../lib/job_schema.mjs';
import { classifyDomainJob, resolveIndiaEligibility, USD_TO_INR_RATE } from '../lib/normalize.mjs';
import { extractWholeWordSkills, stripHtmlOnce } from '../lib/text_utils.mjs';

const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000; // 14-day freshness window for global remote feeds

export function normalizeRemotiveJob(item, nowMs = Date.now()) {
  const title = (item.title || '').trim();
  const applyUrl = (item.url || '').trim() || (item.id ? `https://remotive.com/remote-jobs/${item.id}` : '');
  if (!title || !applyUrl) return null;

  const pubTs = item.publication_date ? Date.parse(item.publication_date) : NaN;
  if (!isNaN(pubTs) && (nowMs - pubTs) > MAX_AGE_MS) return null;
  const postedAt = !isNaN(pubTs) ? new Date(pubTs).toISOString() : null;

  const loc = (item.candidate_required_location || '').trim() || null;
  const { indiaEligible, remoteIndiaEligible } = resolveIndiaEligibility({
    location: loc || '',
    isRemote: true
  });
  if (indiaEligible !== true) return null;

  const jdText = stripHtmlOnce(item.description || '');
  const cls = classifyDomainJob(title, `${item.category || ''} ${jdText.slice(0, 600)}`, item.tags || []);
  if (!cls) return null;

  const company = (item.company_name || '').trim() || null;
  const isIntern = /\b(intern|internship)\b/i.test(title);
  const hashKey = item.id ? `remotive-${item.id}` : `remotive-${applyUrl}-${postedAt || ''}`;
  const hash = crypto.createHash('md5').update(hashKey).digest('hex').slice(0, 12);

  const salary = item.salary && /\d/.test(item.salary)
    ? { label: String(item.salary).trim(), minInr: null, maxInr: null }
    : null;

  const skills = extractWholeWordSkills(
    Array.isArray(item.tags) ? item.tags : [],
    `${title} ${jdText}`,
    6
  );

  const job = {
    id: `rmt-${item.id || hash}`,
    title,
    company,
    logoUrl: item.company_logo || undefined,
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
    platform: 'Remotive',
    applyUrl,
    shareUrl: `/job/rmt-${item.id || hash}`,
    postedAt,
    postedAtConfidence: postedAt ? 'exact' : 'unknown',
    deadline: null,
    expiresAt: null,
    indiaEligible: true,
    remoteIndiaEligible,
    contentHash: hash
  };

  const { valid, fieldErrors } = validateJob(job);
  if (!valid) {
    console.warn(`[Remotive] Zod fail for "${title}":`, fieldErrors);
    return null;
  }
  return job;
}

export function normalizeRemoteOkJob(item, nowMs = Date.now()) {
  const title = (item.position || '').trim();
  const applyUrl = item.url
    ? (item.url.startsWith('http') ? item.url : `https://remoteok.com${item.url}`)
    : (item.id ? `https://remoteok.com/l/${item.id}` : '');
  if (!title || !applyUrl) return null;

  const pubTs = item.date ? Date.parse(item.date) : NaN;
  if (!isNaN(pubTs) && (nowMs - pubTs) > MAX_AGE_MS) return null;
  const postedAt = !isNaN(pubTs) ? new Date(pubTs).toISOString() : null;

  const loc = (item.location || '').trim() || null;
  const { indiaEligible, remoteIndiaEligible } = resolveIndiaEligibility({
    location: loc || '',
    isRemote: true
  });
  if (indiaEligible !== true) return null;

  const jdText = stripHtmlOnce(item.description || '');
  const cls = classifyDomainJob(title, jdText.slice(0, 600), item.tags || []);
  if (!cls) return null;

  const company = (item.company || '').trim() || null;
  const isIntern = /\b(intern|internship)\b/i.test(title);
  const hashKey = item.id ? `remoteok-${item.id}` : `remoteok-${applyUrl}-${postedAt || ''}`;
  const hash = crypto.createHash('md5').update(hashKey).digest('hex').slice(0, 12);

  let salary = null;
  if (item.salary_min && item.salary_max) {
    salary = {
      label: `$${Math.round(item.salary_min / 1000)}k - $${Math.round(item.salary_max / 1000)}k/yr`,
      minInr: Math.round(item.salary_min * USD_TO_INR_RATE),
      maxInr: Math.round(item.salary_max * USD_TO_INR_RATE)
    };
  }

  const rawTags = Array.isArray(item.tags) ? item.tags.filter(t => !/^(remote|dev|tech)$/i.test(t)) : [];
  const skills = extractWholeWordSkills(rawTags, `${title} ${jdText}`, 6);

  const job = {
    id: `rok-${item.id || hash}`,
    title,
    company,
    logoUrl: item.company_logo || undefined,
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
    platform: 'RemoteOK',
    applyUrl,
    shareUrl: `/job/rok-${item.id || hash}`,
    postedAt,
    postedAtConfidence: postedAt ? 'exact' : 'unknown',
    deadline: null,
    expiresAt: null,
    indiaEligible: true,
    remoteIndiaEligible,
    contentHash: hash
  };

  const { valid, fieldErrors } = validateJob(job);
  if (!valid) {
    console.warn(`[RemoteOK] Zod fail for "${title}":`, fieldErrors);
    return null;
  }
  return job;
}

export async function scrapeRemote() {
  const jobs = [];
  const seenRemotive = new Set();
  const seenRemoteOk = new Set();
  let failed = 0;

  // 1. Remotive API
  try {
    const res = await fetchWithRetry('https://remotive.com/api/remote-jobs?limit=50', { timeoutMs: 15000, retries: 2 });
    if (res.ok) {
      const data = JSON.parse(res.text);
      for (const item of data.jobs || []) {
        const job = normalizeRemotiveJob(item);
        if (!job || seenRemotive.has(job.applyUrl)) continue;
        seenRemotive.add(job.applyUrl);
        jobs.push(job);
      }
    } else {
      failed++;
    }
  } catch (err) {
    failed++;
    console.warn('[Remotive] Scraper notice:', err.message);
  }

  // 2. RemoteOK API
  try {
    const res = await fetchWithRetry('https://remoteok.com/api', { timeoutMs: 15000, retries: 2 });
    if (res.ok) {
      const items = JSON.parse(res.text);
      if (Array.isArray(items)) {
        for (const item of items.slice(1, 50)) {
          const job = normalizeRemoteOkJob(item);
          if (!job || seenRemoteOk.has(job.applyUrl)) continue;
          seenRemoteOk.add(job.applyUrl);
          jobs.push(job);
        }
      }
    } else {
      failed++;
    }
  } catch (err) {
    failed++;
    console.warn('[RemoteOK] Scraper notice:', err.message);
  }

  console.log(`[Remote] Done: ${jobs.length} India-eligible remote jobs kept`);
  return { jobs, status: failed === 2 ? 'error' : (failed > 0 ? 'partial' : 'ok') };
}
