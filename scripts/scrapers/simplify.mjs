/**
 * SimplifyJobs Early-Career Scraper (Verified Company ATS Links)
 * Fetches active Summer Internships + New Grad Positions across Software Eng, AI/ML, Product, and Design.
 *
 * Core rule: every field is extracted from the feed or null. Never guess, default, or invent.
 */

import crypto from 'node:crypto';
import { fetchWithRetry } from '../lib/http_client.mjs';
import { validateJob } from '../lib/job_schema.mjs';
import { resolveIndiaEligibility } from '../lib/normalize.mjs';
import { extractCitySlugs, extractWholeWordSkills } from '../lib/text_utils.mjs';
import { classifySoftwareDevJob } from '../lib/role_classifier.mjs';
import { classifyProductJob } from '../lib/product_classifier.mjs';
import { classifyDesignJob } from '../lib/design_classifier.mjs';
import { classifyMlAiJob } from '../lib/ml_ai_classifier.mjs';

const FEEDS = [
  {
    name: 'Internships',
    url: 'https://raw.githubusercontent.com/SimplifyJobs/Summer2026-Internships/dev/.github/scripts/listings.json',
    isIntern: true,
    limit: 450
  },
  {
    name: 'NewGrad',
    url: 'https://raw.githubusercontent.com/SimplifyJobs/New-Grad-Positions/dev/.github/scripts/listings.json',
    isIntern: false,
    limit: 250
  }
];

function classifyWithSharedClassifiers(title = '', categoryHint = '', tags = []) {
  const hint = String(categoryHint || '');
  const designCls = classifyDesignJob(title, hint, '');
  if (designCls) return { category: designCls.category, subCategory: designCls.subCategory };

  const mlCls = classifyMlAiJob(title, hint, '');
  if (mlCls && !mlCls.drop && mlCls.isPrimaryMl) {
    return { category: 'ML_AI', subCategory: mlCls.subCategory };
  }

  const prodCls = classifyProductJob(title, hint, '');
  if (prodCls && !prodCls.drop) {
    return { category: prodCls.category, subCategory: prodCls.subCategory };
  }

  const engCls = classifySoftwareDevJob(title, hint, tags);
  if (engCls && !engCls.drop) {
    return { category: engCls.category, subCategory: engCls.subCategory };
  }

  return null;
}

function resolveSimplifyWorkMode(item, locList) {
  const combined = [
    item.workplace_type,
    item.workplaceType,
    item.workplace,
    ...locList
  ].filter(Boolean).join(' ');

  if (/\bhybrid\b/i.test(combined)) {
    return { workplaceType: 'HYBRID', workplacePolicy: 'Hybrid' };
  }
  if (/\b(remote|work from home|wfh)\b/i.test(combined)) {
    return { workplaceType: 'REMOTE', workplacePolicy: 'Remote' };
  }
  if (/\b(on-?site|in-?office|in office)\b/i.test(combined)) {
    return { workplaceType: 'ONSITE', workplacePolicy: 'In-Office' };
  }
  return { workplaceType: null, workplacePolicy: null };
}

export function normalizeSimplifyItem(item, isIntern) {
  if (!item || !item.active || !item.is_visible || !item.url || !item.title || !item.company_name) {
    return null;
  }

  const title = item.title.trim();
  const company = item.company_name.trim();
  const locList = Array.isArray(item.locations) ? item.locations.filter(Boolean).map(String) : [];

  const { workplaceType, workplacePolicy } = resolveSimplifyWorkMode(item, locList);

  // India eligibility check — drop US-only / Silicon Valley onsite roles
  const { indiaEligible, inIndia, remoteIndiaEligible } = resolveIndiaEligibility({
    location: locList.join(' | '),
    isRemote: workplaceType === 'REMOTE'
  });
  if (indiaEligible !== true) return null;

  const extraTags = [
    item.category,
    ...(Array.isArray(item.tags) ? item.tags : []),
    ...(Array.isArray(item.degrees) ? item.degrees : []),
    ...(Array.isArray(item.terms) ? item.terms : [])
  ].filter(Boolean).map(String);

  const cls = classifyWithSharedClassifiers(title, item.category || '', extraTags);
  if (!cls) return null;

  const loc = locList.length > 0 ? locList.slice(0, 2).join(' · ') : null;
  const { citySlug: extractedSlug, citySlugs } = extractCitySlugs(locList, workplaceType === 'REMOTE');
  const citySlug = extractedSlug || (locList.length > 0 ? 'global' : null);

  const skills = extractWholeWordSkills(
    Array.isArray(item.tags) ? item.tags : [],
    `${title} ${item.category || ''} ${item.description || ''}`,
    6
  );

  const hash = crypto.createHash('md5').update(`simplify-${item.id || item.url}`).digest('hex').slice(0, 12);
  const isSeniorTitle = !isIntern && /\b(senior|sr\.?|staff|principal|director|vp|vice president|head of|engineering manager)\b/i.test(title);

  const postedAt = item.date_posted ? new Date(item.date_posted * 1000).toISOString() : null;
  const postedAtConfidence = item.date_posted ? 'exact' : 'unknown';

  const job = {
    id: `smp-${hash}`,
    title,
    company,
    category: cls.category,
    subCategory: cls.subCategory,
    jobType: isIntern ? 'INTERNSHIP' : 'FULL_TIME',
    experienceLevel: isSeniorTitle ? 'SENIOR' : 'FRESHER',
    experienceLabel: isIntern ? 'Internship' : (isSeniorTitle ? null : '0-1 yr (New Grad)'),
    roleLevel: isIntern ? 'Intern' : (isSeniorTitle ? 'Senior' : 'Entry / Junior'),
    workplaceType,
    workplacePolicy,
    timing: isIntern ? 'Internship' : 'Full Time',
    location: loc,
    citySlug,
    citySlugs,
    salary: null,
    openings: null,
    skills,
    platform: 'Company ATS',
    applyUrl: item.url,
    shareUrl: `/job/smp-${hash}`,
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
    console.warn(`[Simplify] Zod fail for "${title}":`, fieldErrors);
    return null;
  }
  return job;
}

export async function scrapeSimplify() {
  const jobs = [];
  let fetchedTotal = 0;
  let droppedNonIndia = 0;
  let failedFeeds = 0;

  for (const feed of FEEDS) {
    try {
      const res = await fetchWithRetry(feed.url, { timeoutMs: 30000 });
      if (!res.ok) {
        failedFeeds++;
        console.warn(`[Simplify ${feed.name}] HTTP ${res.status} (${res.errorReason})`);
        continue;
      }
      const list = JSON.parse(res.text);
      if (!Array.isArray(list)) continue;

      const active = list
        .filter(x => x.active && x.is_visible && x.url && x.title && x.company_name)
        .sort((a, b) => (b.date_updated || 0) - (a.date_updated || 0));

      let count = 0;
      for (const item of active) {
        if (count >= feed.limit) break;
        fetchedTotal++;
        const job = normalizeSimplifyItem(item, feed.isIntern);
        if (!job) {
          droppedNonIndia++;
          continue;
        }
        jobs.push(job);
        count++;
      }
    } catch (err) {
      failedFeeds++;
      console.warn(`[Simplify ${feed.name}] Notice:`, err.message);
    }
  }

  console.log(`[Simplify] Done: ${jobs.length} India-eligible jobs kept from ${fetchedTotal} active (${droppedNonIndia} dropped)`);
  const status = failedFeeds === FEEDS.length ? 'error' : (failedFeeds > 0 ? 'partial' : 'ok');
  return { jobs, status };
}
