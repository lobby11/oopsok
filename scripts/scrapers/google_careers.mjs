/**
 * Google Careers Early-Career & Internship Scraper
 * Fetches official Google roles with target_level=INTERN_AND_APPRENTICE & EARLY.
 */

import crypto from 'node:crypto';

const QUERIES = [
  'https://www.google.com/about/careers/applications/jobs/results/?q=software%20engineer&target_level=INTERN_AND_APPRENTICE&target_level=EARLY',
  'https://www.google.com/about/careers/applications/jobs/results/?q=machine%20learning%20ai&target_level=INTERN_AND_APPRENTICE&target_level=EARLY',
  'https://www.google.com/about/careers/applications/jobs/results/?q=product%20manager%20ux&target_level=INTERN_AND_APPRENTICE&target_level=EARLY'
];

function classifyGoogleRole(title = '') {
  const t = title.toLowerCase();
  if (/product manager|\bapm\b/i.test(t)) return { category: 'PRODUCT', subCategory: 'Product Manager' };
  if (/ux |ui |designer|user experience|interaction/i.test(t)) return { category: 'DESIGN', subCategory: 'UX Designer' };
  if (/\b(ai|ml|machine learning|research scientist|applied scientist)\b/i.test(t)) return { category: 'ML_AI', subCategory: 'ML Engineer' };
  if (/software|engineer|developer|systems|sre|security|cloud|silicon/i.test(t)) return { category: 'ENGINEERING', subCategory: 'Software Developer' };
  return null;
}

function stripHtml(html = '') {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractGoogleExperience(qualText = '', isIntern = false) {
  if (isIntern) {
    return { experienceLevel: 'FRESHER', experienceLabel: 'Internship', roleLevel: 'Intern' };
  }
  const rangeMatch = qualText.match(/(\d+)\s*(?:-|to|–)\s*(\d+)\s*(?:years?|yrs?)\s+(?:of\s+)?(?:relevant\s+|work\s+|practical\s+)?experience/i);
  if (rangeMatch) {
    const minY = parseInt(rangeMatch[1], 10);
    const maxY = parseInt(rangeMatch[2], 10);
    return {
      experienceLevel: minY >= 5 ? 'SENIOR' : (minY >= 2 ? 'MID' : 'FRESHER'),
      experienceLabel: `${minY}-${maxY} yrs`,
      roleLevel: minY >= 5 ? 'Senior' : (minY >= 2 ? 'Mid-Level' : 'Entry / Junior')
    };
  }
  const minMatch = qualText.match(/(\d+)\s*\+?\s*(?:years?|yrs?)\s+(?:of\s+)?(?:relevant\s+|work\s+|practical\s+)?experience/i);
  if (minMatch) {
    const yrs = parseInt(minMatch[1], 10);
    return {
      experienceLevel: yrs >= 5 ? 'SENIOR' : (yrs >= 2 ? 'MID' : 'FRESHER'),
      experienceLabel: `${yrs}+ yrs`,
      roleLevel: yrs >= 5 ? 'Senior' : (yrs >= 2 ? 'Mid-Level' : 'Entry / Junior')
    };
  }
  return { experienceLevel: 'FRESHER', experienceLabel: null, roleLevel: null };
}

export async function scrapeGoogleCareers() {
  const jobs = [];
  const seen = new Set();

  for (const url of QUERIES) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(20000)
      });
      if (!res.ok) continue;
      const html = await res.text();
      const ds1 = html.match(/AF_initDataCallback\(\{key:\s*'ds:1'[\s\S]*?data:([\s\S]*?),\s*sideChannel:/);
      if (!ds1) continue;

      const parsed = JSON.parse(ds1[1]);
      const list = parsed[0] || [];

      for (const item of list) {
        const jobId = item[0];
        const title = (item[1] || '').trim();
        if (!jobId || !title || seen.has(jobId)) continue;
        seen.add(jobId);

        const cls = classifyGoogleRole(title);
        if (!cls) continue;

        const isIntern = /\b(intern|internship|interns|apprentice|student)\b/i.test(title);
        const qualHtml = Array.isArray(item[4]) ? (item[4][1] || '') : '';
        const aboutHtml = Array.isArray(item[10]) ? (item[10][1] || '') : '';
        const qualText = stripHtml(qualHtml);
        const jdText = `${qualText} ${stripHtml(aboutHtml)}`.trim();
        const expInfo = extractGoogleExperience(qualText, isIntern);

        const locArr = Array.isArray(item[9]) && item[9][0] ? item[9][0] : null;
        const loc = locArr && locArr[0] ? locArr[0] : 'Global';
        const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        const applyUrl = `https://www.google.com/about/careers/applications/jobs/results/${jobId}-${slug}`;
        const hash = crypto.createHash('md5').update(`google-${jobId}`).digest('hex').slice(0, 12);

        const postedSec = Array.isArray(item[12]) && typeof item[12][0] === 'number' ? item[12][0] : null;
        const postedAt = postedSec ? new Date(postedSec * 1000).toISOString() : new Date().toISOString();

        jobs.push({
          id: `goog-${hash}`,
          title,
          company: 'Google',
          category: cls.category,
          subCategory: cls.subCategory,
          jobType: isIntern ? 'INTERNSHIP' : 'FULL_TIME',
          experienceLevel: expInfo.experienceLevel,
          experienceLabel: expInfo.experienceLabel,
          roleLevel: expInfo.roleLevel,
          workplaceType: /remote/i.test(loc) ? 'REMOTE' : 'ONSITE',
          workplacePolicy: /remote/i.test(loc) ? 'Remote' : 'In-Office',
          timing: isIntern ? 'Internship' : 'Full Time',
          location: loc,
          citySlug: /bengaluru|bangalore/i.test(loc) ? 'bengaluru' : (/hyderabad/i.test(loc) ? 'hyderabad' : 'india'),
          salary: { label: null, minInr: null, maxInr: null },
          skills: [],
          platform: 'Google Careers',
          applyUrl,
          shareUrl: `/job/goog-${hash}`,
          postedAt,
          deadline: null,
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
          contentHash: hash,
          _jdText: jdText
        });
      }
    } catch (err) {
      console.warn('[Google Careers] Notice:', err.message);
    }
  }

  return jobs;
}
