/**
 * SimplifyJobs Early-Career Scraper (Verified Company ATS Links)
 * Fetches active Summer Internships + New Grad Positions across Software Eng, AI/ML, Product, and Design.
 */

import { execSync } from 'node:child_process';
import crypto from 'node:crypto';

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

function mapSimplifyCategory(cat = '', title = '') {
  const c = cat.toLowerCase();
  const t = title.toLowerCase();
  if (/product manager|product management|\bpm\b|\bapm\b/i.test(t) || c.includes('product')) {
    return { category: 'PRODUCT', subCategory: 'Product Manager' };
  }
  if (/ui\/ux|ux |ui |product designer|design/i.test(t) && !/system design/i.test(t)) {
    return { category: 'DESIGN', subCategory: 'Product Designer' };
  }
  if (/\b(ai|ml|machine learning|deep learning|nlp|computer vision|data scientist|applied scientist)\b/i.test(t) || c.includes('ai/ml')) {
    return { category: 'ML_AI', subCategory: 'ML Engineer' };
  }
  if (c.includes('software') || /software|engineer|developer|frontend|backend|fullstack|devops|sre|security|mobile|ios|android/i.test(t)) {
    return { category: 'ENGINEERING', subCategory: 'Software Developer' };
  }
  return null;
}

export async function scrapeSimplify() {
  const jobs = [];

  for (const feed of FEEDS) {
    try {
      const cmd = `curl.exe -k -s -L -H "User-Agent: Mozilla/5.0" "${feed.url}"`;
      const raw = execSync(cmd, { encoding: 'utf-8', maxBuffer: 30 * 1024 * 1024, timeout: 30000 });
      if (!raw || !raw.trim().startsWith('[')) continue;
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) continue;

      const active = list
        .filter(x => x.active && x.is_visible && x.url && x.title && x.company_name)
        .sort((a, b) => (b.date_updated || 0) - (a.date_updated || 0));

      let count = 0;
      for (const item of active) {
        if (count >= feed.limit) break;

        const cls = mapSimplifyCategory(item.category, item.title);
        if (!cls) continue;

        const locList = Array.isArray(item.locations) ? item.locations : [];
        const loc = locList.length > 0 ? locList.slice(0, 2).join(' · ') : 'Global / Remote';
        const isRemote = /remote/i.test(loc);
        const hash = crypto.createHash('md5').update(`simplify-${item.id || item.url}`).digest('hex').slice(0, 12);

        const isSeniorTitle = !feed.isIntern && /\b(senior|sr\.?|staff|principal|director|vp|vice president|head of|engineering manager)\b/i.test(item.title);
        jobs.push({
          id: `smp-${hash}`,
          title: item.title.trim(),
          company: item.company_name.trim(),
          category: cls.category,
          subCategory: cls.subCategory,
          jobType: feed.isIntern ? 'INTERNSHIP' : 'FULL_TIME',
          experienceLevel: isSeniorTitle ? 'SENIOR' : 'FRESHER',
          experienceLabel: feed.isIntern ? 'Internship' : (isSeniorTitle ? null : '0-1 yr (New Grad)'),
          roleLevel: feed.isIntern ? 'Intern' : (isSeniorTitle ? 'Senior' : 'Entry / Junior'),
          workplaceType: isRemote ? 'REMOTE' : 'ONSITE',
          workplacePolicy: isRemote ? 'Remote' : 'In-Office',
          timing: feed.isIntern ? 'Internship' : 'Full Time',
          location: loc,
          citySlug: isRemote ? 'remote' : 'india',
          salary: { label: null, minInr: null, maxInr: null },
          skills: [],
          platform: 'Company ATS',
          applyUrl: item.url,
          shareUrl: `/job/smp-${hash}`,
          postedAt: item.date_posted ? new Date(item.date_posted * 1000).toISOString() : new Date().toISOString(),
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
          contentHash: hash
        });
        count++;
      }
    } catch (err) {
      console.warn(`[Simplify ${feed.name}] Notice:`, err.message);
    }
  }

  return jobs;
}
