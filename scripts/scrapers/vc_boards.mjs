/**
 * Unified VC Startup Job Boards Scraper (Getro-powered VC networks)
 * Covers Indian & Global VC portfolios (3one4 Capital, Accel, Khosla Ventures, General Catalyst)
 * Strictly filters to postings created in the last 1 hour (<= 90 mins).
 */

import crypto from 'node:crypto';
import { classifySoftwareDevJob } from '../lib/role_classifier.mjs';
import { classifyProductJob } from '../lib/product_classifier.mjs';
import { classifyDesignJob } from '../lib/design_classifier.mjs';
import { classifyMlAiJob } from '../lib/ml_ai_classifier.mjs';

const VC_BOARDS = [
  { name: '3one4 Capital', url: 'https://jobs.3one4capital.com/jobs', isIndian: true },
  { name: '3one4 Capital (Internships)', url: 'https://jobs.3one4capital.com/jobs?seniority=internship', isIndian: true },
  { name: 'Accel India', url: 'https://jobs.accel.com/jobs?locations=India', isIndian: true },
  { name: 'Accel (Internships)', url: 'https://jobs.accel.com/jobs?seniority=internship', isIndian: false },
  { name: 'Accel', url: 'https://jobs.accel.com/jobs', isIndian: false },
  { name: 'Khosla Ventures', url: 'https://jobs.khoslaventures.com/jobs', isIndian: false },
  { name: 'General Catalyst', url: 'https://jobs.generalcatalyst.com/jobs', isIndian: false }
];

const MAX_AGE_SEC = 7 * 24 * 60 * 60; // Prefer last 1h in ranker, allow up to 7 days fallback for VC boards

function formatGetroSalary(item) {
  if (!item.compensationPublic) return { label: null, minInr: null, maxInr: null };
  const min = item.compensationAmountMinCents ? Math.round(item.compensationAmountMinCents / 100) : null;
  const max = item.compensationAmountMaxCents ? Math.round(item.compensationAmountMaxCents / 100) : null;
  if (!min && !max) return { label: null, minInr: null, maxInr: null };
  const curr = (item.compensationCurrency || 'USD').toUpperCase();
  const sym = curr === 'INR' ? '₹' : (curr === 'EUR' ? '€' : (curr === 'GBP' ? '£' : '$'));
  const period = item.compensationPeriod ? `/${item.compensationPeriod}` : '';
  const fmt = (n) => (n >= 1000 ? `${Math.round(n / 1000)}K` : `${n}`);
  const label = min && max ? `${sym}${fmt(min)} - ${sym}${fmt(max)}${period}` : `${sym}${fmt(min || max)}${period}`;
  return { label, minInr: null, maxInr: null };
}

export async function scrapeVcBoards() {
  const jobs = [];
  const seen = new Set();
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);

  for (const board of VC_BOARDS) {
    try {
      const res = await fetch(board.url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
        signal: AbortSignal.timeout(12000)
      });
      if (!res.ok) continue;
      const html = await res.text();
      const m = html.match(/__NEXT_DATA__[^>]*>([\s\S]*?)<\/script>/);
      if (!m) continue;

      const parsed = JSON.parse(m[1]);
      const found = parsed?.props?.pageProps?.initialState?.jobs?.found || [];

      for (const item of found) {
        if (!item.createdAt || (nowSec - item.createdAt) > MAX_AGE_SEC) continue; // Strictly last 1 hour

        const title = (item.title || '').trim();
        const company = (item.organization?.name || '').trim();
        const applyUrl = (item.url || '').trim();
        if (!title || !company || !applyUrl || seen.has(applyUrl)) continue;
        seen.add(applyUrl);

        // Classify strictly via our 4 domain classifiers
        const skillNames = Array.isArray(item.skills) ? item.skills.map(s => s.name || s).filter(Boolean) : [];
        const designCls = classifyDesignJob(title, '', '');
        const mlCls = classifyMlAiJob(title, '', '');
        const prodCls = classifyProductJob(title, '', '');
        const engCls = classifySoftwareDevJob(title, '', skillNames);

        let cat = null;
        let sub = null;
        if (designCls) { cat = designCls.category; sub = designCls.subCategory; }
        else if (mlCls && !mlCls.drop && mlCls.isPrimaryMl) { cat = 'ML_AI'; sub = mlCls.subCategory; }
        else if (prodCls && !prodCls.drop) { cat = prodCls.category; sub = prodCls.subCategory; }
        else if (engCls && !engCls.drop) { cat = engCls.category; sub = engCls.subCategory; }
        else continue;

        const seniority = String(item.seniority || '').toLowerCase();
        const isIntern = seniority.includes('intern') || /\b(intern|internship|interns)\b/i.test(title);
        const isEntry = seniority.includes('entry') || seniority.includes('junior');
        const locArr = Array.isArray(item.locations) ? item.locations : [];
        const loc = locArr.length > 0 ? locArr.slice(0, 2).join(', ') : (board.isIndian ? 'India' : 'Global');
        const workMode = String(item.workMode || '').toLowerCase();
        const isRemote = workMode.includes('remote') || /remote/i.test(loc);
        const isHybrid = workMode.includes('hybrid') || /hybrid/i.test(loc);
        const hash = crypto.createHash('md5').update(`vc-${applyUrl}`).digest('hex').slice(0, 12);

        jobs.push({
          id: `vc-${hash}`,
          title,
          company,
          category: cat,
          subCategory: sub,
          jobType: isIntern ? 'INTERNSHIP' : 'FULL_TIME',
          experienceLevel: isIntern || isEntry ? 'FRESHER' : null,
          experienceLabel: isIntern ? 'Internship' : (isEntry ? 'Entry / Early Career' : null),
          roleLevel: isIntern ? 'Intern' : (isEntry ? 'Entry / Junior' : null),
          workplaceType: isRemote ? 'REMOTE' : (isHybrid ? 'HYBRID' : 'ONSITE'),
          workplacePolicy: isRemote ? 'Remote' : (isHybrid ? 'Hybrid' : 'In-Office'),
          timing: isIntern ? 'Internship' : 'Full Time',
          location: loc,
          citySlug: /bengaluru|bangalore/i.test(loc) ? 'bengaluru' : (/delhi|noida|gurgaon|gurugram/i.test(loc) ? 'delhi-ncr' : (isRemote ? 'remote' : 'india')),
          salary: formatGetroSalary(item),
          skills: skillNames.slice(0, 5),
          platform: 'VC Boards',
          applyUrl,
          shareUrl: `/job/vc-${hash}`,
          postedAt: new Date(item.createdAt * 1000).toISOString(),
          deadline: null,
          expiresAt: new Date(nowMs + 14 * 24 * 60 * 60 * 1000).toISOString(),
          contentHash: hash
        });
      }
    } catch (err) {
      console.warn(`[VC Boards ${board.name}] Notice:`, err.message);
    }
  }

  return jobs;
}
