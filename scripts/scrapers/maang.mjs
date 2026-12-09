/**
 * Unified MAANG Career Pages Scraper (Amazon + Netflix)
 * Config-driven single file — keeps both API URLs and two-section structure.
 */

import crypto from 'node:crypto';
import { fetchWithRetry } from '../lib/http_client.mjs';
import { validateJob } from '../lib/job_schema.mjs';
import { classifyDomainJob, resolveIndiaEligibility, extractExperience } from '../lib/normalize.mjs';
import { extractCitySlugs, extractWholeWordSkills, stripHtmlOnce } from '../lib/text_utils.mjs';

const AMAZON_URLS = [
  'https://www.amazon.jobs/en/search.json?base_query=software+intern&country=IND&result_limit=25',
  'https://www.amazon.jobs/en/search.json?base_query=software+development+engineer&country=IND&result_limit=25',
  'https://www.amazon.jobs/en/search.json?base_query=machine+learning&country=IND&result_limit=20'
];

const NETFLIX_URL = 'https://explore.jobs.netflix.net/api/apply/v2/jobs?domain=netflix.com&query=engineer%20OR%20product%20OR%20design&num=40';

export function parseAmazonSeniority(title = '', isIntern = false) {
  if (isIntern) return { roleLevel: 'Intern', experienceLevel: 'FRESHER', experienceLabel: 'Internship' };
  const t = String(title || '');
  if (/\b(principal|distinguished|sr\.?\s*staff|staff)\b/i.test(t)) {
    return { roleLevel: 'Principal', experienceLevel: 'SENIOR', experienceLabel: null };
  }
  if (/\b(senior|sr\.?|sde\s*(?:iii|3)|lead|manager)\b/i.test(t)) {
    return { roleLevel: 'Senior', experienceLevel: 'SENIOR', experienceLabel: null };
  }
  if (/\b(sde\s*(?:ii|2)|engineer\s*(?:ii|2))\b/i.test(t)) {
    return { roleLevel: 'Mid-Level', experienceLevel: 'MID', experienceLabel: null };
  }
  if (/\b(sde\s*(?:i|1)\b|engineer\s*(?:i|1)\b|associate|junior|new grad|graduate)\b/i.test(t)) {
    return { roleLevel: 'Entry / Junior', experienceLevel: 'FRESHER', experienceLabel: null };
  }
  return { roleLevel: null, experienceLevel: null, experienceLabel: null };
}

export function normalizeAmazonJob(item) {
  const title = (item.title || '').trim();
  if (!title) return null;

  const jdText = stripHtmlOnce(`${item.basic_qualifications || ''} ${item.description_short || ''} ${item.description || ''}`);
  // Reorder: classify using full qualification/description text already present in the API response
  const cls = classifyDomainJob(title, jdText, []);
  if (!cls) return null;

  const isIntern = item.is_intern === true || /\b(intern|internship|interns|co-op|student)\b/i.test(title);
  const loc = (item.normalized_location || item.location || '').trim() || null;
  const applyUrl = item.job_path ? `https://www.amazon.jobs${item.job_path}` : 'https://www.amazon.jobs';
  const hash = crypto.createHash('md5').update(`amazon-${item.id_icims || applyUrl}`).digest('hex').slice(0, 12);

  let workplaceType = null;
  let workplacePolicy = null;
  if (loc && /\b(remote|virtual)\b/i.test(loc)) {
    workplaceType = 'REMOTE';
    workplacePolicy = 'Remote';
  } else if (loc && /\bhybrid\b/i.test(loc)) {
    workplaceType = 'HYBRID';
    workplacePolicy = 'Hybrid';
  }

  const seniority = parseAmazonSeniority(title, isIntern);
  const expFromJd = !isIntern ? extractExperience(title, jdText, false) : null;
  const experienceLevel = seniority.experienceLevel || expFromJd?.level || null;
  const experienceLabel = seniority.experienceLabel || expFromJd?.label || null;

  const { citySlug, citySlugs } = extractCitySlugs(loc ? [loc] : [], workplaceType === 'REMOTE');
  const skills = extractWholeWordSkills([], `${title} ${jdText}`, 6);

  let postedAt = null;
  let postedAtConfidence = 'unknown';
  if (item.posted_date) {
    const ts = Date.parse(item.posted_date);
    if (!isNaN(ts)) {
      postedAt = new Date(ts).toISOString();
      postedAtConfidence = 'day';
    }
  }

  const job = {
    id: `amz-${hash}`,
    title,
    company: 'Amazon',
    category: cls.category,
    subCategory: cls.subCategory,
    jobType: isIntern ? 'INTERNSHIP' : 'FULL_TIME',
    experienceLevel,
    experienceLabel,
    roleLevel: seniority.roleLevel,
    workplaceType,
    workplacePolicy,
    timing: isIntern ? 'Internship' : 'Full Time',
    location: loc,
    citySlug: citySlug ?? null,
    citySlugs,
    salary: null,
    openings: null,
    skills,
    platform: 'Amazon Jobs',
    applyUrl,
    shareUrl: `/job/amz-${hash}`,
    postedAt,
    postedAtConfidence,
    deadline: null,
    expiresAt: null,
    indiaEligible: true,
    contentHash: hash,
    _jdText: jdText.slice(0, 2500)
  };

  const { valid, fieldErrors } = validateJob(job);
  if (!valid) {
    console.warn(`[Amazon Jobs] Zod fail for "${title}":`, fieldErrors);
    return null;
  }
  return job;
}

export function normalizeNetflixJob(item) {
  const title = (item.name || '').trim();
  if (!title) return null;

  const jdText = stripHtmlOnce(`${item.job_description || ''} ${item.department || ''} ${item.business_unit || ''}`);
  const cls = classifyDomainJob(title, jdText, []);
  if (!cls) return null;

  const loc = (item.location || (Array.isArray(item.locations) ? item.locations[0] : '') || '').trim() || null;
  const wlo = String(item.work_location_option || '').toLowerCase().trim();

  let workplaceType = null;
  let workplacePolicy = null;
  if (wlo === 'remote' || (loc && /\bremote\b/i.test(loc))) {
    workplaceType = 'REMOTE';
    workplacePolicy = 'Remote';
  } else if (wlo === 'hybrid' || (loc && /\bhybrid\b/i.test(loc))) {
    workplaceType = 'HYBRID';
    workplacePolicy = 'Hybrid';
  } else if (wlo === 'onsite') {
    workplaceType = 'ONSITE';
    workplacePolicy = 'In-Office';
  }

  // Drop non-India / US / Europe-only postings so Netflix isn't mislabeled 'india'
  const { indiaEligible, inIndia, remoteIndiaEligible } = resolveIndiaEligibility({
    location: loc || '',
    isRemote: workplaceType === 'REMOTE'
  });
  if (indiaEligible !== true) return null;

  const isIntern = /\b(intern|internship|new grad|university)\b/i.test(title);
  const applyUrl = item.canonicalPositionUrl || `https://explore.jobs.netflix.net/careers/job/${item.id}`;
  const hash = crypto.createHash('md5').update(`netflix-${item.id || applyUrl}`).digest('hex').slice(0, 12);

  const { citySlug: extractedSlug, citySlugs } = extractCitySlugs(loc ? [loc] : [], workplaceType === 'REMOTE');
  const citySlug = extractedSlug || (inIndia ? 'india' : (loc ? 'global' : null));
  const skills = extractWholeWordSkills([], `${title} ${jdText}`, 6);

  // t_create is midnight UTC day-bucket timestamp in Netflix's Eightfold API
  const postedAt = item.t_create ? new Date(item.t_create * 1000).toISOString() : null;
  const postedAtConfidence = item.t_create ? 'day' : 'unknown';

  const job = {
    id: `nflx-${hash}`,
    title,
    company: 'Netflix',
    category: cls.category,
    subCategory: cls.subCategory,
    jobType: isIntern ? 'INTERNSHIP' : 'FULL_TIME',
    experienceLevel: isIntern ? 'FRESHER' : null,
    experienceLabel: isIntern ? 'Internship' : null,
    roleLevel: isIntern ? 'Intern' : null,
    workplaceType,
    workplacePolicy,
    timing: isIntern ? 'Internship' : 'Full Time',
    location: loc,
    citySlug,
    citySlugs,
    salary: null,
    openings: null,
    skills,
    platform: 'Netflix Careers',
    applyUrl,
    shareUrl: `/job/nflx-${hash}`,
    postedAt,
    postedAtConfidence,
    deadline: null,
    expiresAt: null,
    indiaEligible: true,
    inIndia,
    remoteIndiaEligible,
    contentHash: hash
  };

  const { valid, fieldErrors } = validateJob(job);
  if (!valid) {
    console.warn(`[Netflix Careers] Zod fail for "${title}":`, fieldErrors);
    return null;
  }
  return job;
}

export async function scrapeMaang() {
  const jobs = [];
  const seen = new Set();
  let failedSections = 0;

  // 1. Amazon Jobs
  for (const url of AMAZON_URLS) {
    try {
      const res = await fetchWithRetry(url, { timeoutMs: 12000, retries: 2 });
      if (!res.ok) { failedSections++; continue; }
      const data = JSON.parse(res.text);
      for (const item of data.jobs || []) {
        const job = normalizeAmazonJob(item);
        if (!job || seen.has(job.applyUrl)) continue;
        seen.add(job.applyUrl);
        jobs.push(job);
      }
    } catch (err) {
      failedSections++;
      console.warn('[Amazon Jobs] Notice:', err.message);
    }
  }

  // 2. Netflix Careers
  try {
    const res = await fetchWithRetry(NETFLIX_URL, { timeoutMs: 12000, retries: 2 });
    if (res.ok) {
      const data = JSON.parse(res.text);
      for (const item of data.positions || []) {
        const job = normalizeNetflixJob(item);
        if (!job || seen.has(job.applyUrl)) continue;
        seen.add(job.applyUrl);
        jobs.push(job);
      }
    } else {
      failedSections++;
    }
  } catch (err) {
    failedSections++;
    console.warn('[Netflix Careers] Notice:', err.message);
  }

  console.log(`[MAANG] Done: ${jobs.length} India-eligible jobs kept`);
  return { jobs, status: failedSections > 0 && jobs.length === 0 ? 'error' : (failedSections > 0 ? 'partial' : 'ok') };
}
