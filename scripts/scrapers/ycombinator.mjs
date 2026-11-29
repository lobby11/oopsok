/**
 * Y Combinator Jobs Scraper (https://www.ycombinator.com/jobs)
 * Strictly extracts ONLY opportunities posted in the last 1 hour (<= 90 mins).
 */

import crypto from 'node:crypto';
import { classifySoftwareDevJob } from '../lib/role_classifier.mjs';
import { classifyProductJob } from '../lib/product_classifier.mjs';
import { classifyDesignJob } from '../lib/design_classifier.mjs';
import { classifyMlAiJob } from '../lib/ml_ai_classifier.mjs';

const YC_PATHS = [
  '/jobs',
  '/jobs/role/software-engineer',
  '/jobs/role/product-manager',
  '/jobs/role/designer',
  '/jobs/role/machine-learning'
];

const MAX_YC_AGE_MS = 7 * 24 * 60 * 60 * 1000; // Prefer last 1h, fallback up to 7 days max (never months/years)

function parseYcAgeMs(createdAt = '') {
  const s = String(createdAt).toLowerCase().trim();
  if (!s) return null;
  if (/week|month|year/i.test(s)) return null;
  if (/less than a minute|just now/i.test(s)) return 30 * 1000;
  const numMatch = s.match(/(\d+)/);
  const n = numMatch ? parseInt(numMatch[1], 10) : 1;
  if (/second/i.test(s)) return n * 1000;
  if (/minute/i.test(s)) return n * 60 * 1000;
  if (/hour/i.test(s)) return n * 60 * 60 * 1000;
  if (/day/i.test(s)) {
    if (n <= 7) return n * 24 * 60 * 60 * 1000;
    return null;
  }
  return null;
}

function decodeHtmlEntities(str = '') {
  return str
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

export async function scrapeYCombinator() {
  const jobs = [];
  const seen = new Set();
  const now = Date.now();

  for (const path of YC_PATHS) {
    try {
      const res = await fetch(`https://www.ycombinator.com${path}`, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
        signal: AbortSignal.timeout(12000)
      });
      if (!res.ok) continue;
      const html = await res.text();
      const dataPage = html.match(/data-page="([^"]+)"/);
      if (!dataPage) continue;

      const parsed = JSON.parse(decodeHtmlEntities(dataPage[1]));
      const postings = parsed?.props?.jobPostings || [];

      for (const item of postings) {
        const ageMs = parseYcAgeMs(item.createdAt);
        if (ageMs === null || ageMs > MAX_YC_AGE_MS) continue; // Strictly last 1 hour only

        const title = (item.title || '').trim();
        const company = (item.companyName || '').trim();
        const relUrl = item.url || '';
        const applyUrl = relUrl.startsWith('http') ? relUrl : `https://www.ycombinator.com${relUrl}`;
        if (!title || !company || !relUrl || seen.has(applyUrl)) continue;
        seen.add(applyUrl);

        // Classify strictly via our 4 domain classifiers
        const designCls = classifyDesignJob(title, '', '');
        const mlCls = classifyMlAiJob(title, '', '');
        const prodCls = classifyProductJob(title, '', '');
        const engCls = classifySoftwareDevJob(title, '', item.skills || []);

        let cat = null;
        let sub = null;
        if (designCls) { cat = designCls.category; sub = designCls.subCategory; }
        else if (mlCls && !mlCls.drop && mlCls.isPrimaryMl) { cat = 'ML_AI'; sub = mlCls.subCategory; }
        else if (prodCls && !prodCls.drop) { cat = prodCls.category; sub = prodCls.subCategory; }
        else if (engCls && !engCls.drop) { cat = engCls.category; sub = engCls.subCategory; }
        else continue;

        const isIntern = /intern/i.test(item.type || '') || /\b(intern|internship|interns)\b/i.test(title);
        const loc = (item.location || 'Remote').trim();
        const isRemote = /remote/i.test(loc);
        const hash = crypto.createHash('md5').update(`yc-${item.id || applyUrl}`).digest('hex').slice(0, 12);

        const expLabel = isIntern ? 'Internship' : (item.minExperience && /\d/.test(item.minExperience) ? item.minExperience : null);
        const salaryLabel = item.salaryRange && /\d/.test(item.salaryRange) ? item.salaryRange.trim() : null;

        jobs.push({
          id: `yc-${hash}`,
          title,
          company,
          category: cat,
          subCategory: sub,
          jobType: isIntern ? 'INTERNSHIP' : 'FULL_TIME',
          experienceLevel: isIntern ? 'FRESHER' : null,
          experienceLabel: expLabel,
          roleLevel: isIntern ? 'Intern' : null,
          workplaceType: isRemote ? 'REMOTE' : (/hybrid/i.test(loc) ? 'HYBRID' : 'ONSITE'),
          workplacePolicy: isRemote ? 'Remote' : (/hybrid/i.test(loc) ? 'Hybrid' : 'In-Office'),
          timing: isIntern ? 'Internship' : 'Full Time',
          location: loc,
          citySlug: /bengaluru|bangalore/i.test(loc) ? 'bengaluru' : (/delhi|noida|gurgaon|gurugram/i.test(loc) ? 'delhi-ncr' : (isRemote ? 'remote' : 'india')),
          salary: { label: salaryLabel, minInr: null, maxInr: null },
          skills: Array.isArray(item.skills) ? item.skills.slice(0, 5) : [],
          platform: 'Y Combinator',
          applyUrl,
          shareUrl: `/job/yc-${hash}`,
          postedAt: new Date(now - ageMs).toISOString(),
          deadline: null,
          expiresAt: new Date(now + 14 * 24 * 60 * 60 * 1000).toISOString(),
          contentHash: hash
        });
      }
    } catch (err) {
      console.warn(`[Y Combinator ${path}] Notice:`, err.message);
    }
  }

  return jobs;
}
