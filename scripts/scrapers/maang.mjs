/**
 * Unified MAANG Career Pages Scraper (Amazon + Netflix)
 * Config-driven single file — never creates separate files per company.
 */

import crypto from 'node:crypto';

function classifyMaangRole(title = '') {
  const t = title.toLowerCase();
  if (/product manager|\bapm\b|technical program manager/i.test(t)) return { category: 'PRODUCT', subCategory: 'Product Manager' };
  if (/ux |ui |designer|user experience/i.test(t)) return { category: 'DESIGN', subCategory: 'Product Designer' };
  if (/\b(ai|ml|machine learning|applied scientist|research scientist|nlp|computer vision)\b/i.test(t)) return { category: 'ML_AI', subCategory: 'ML Engineer' };
  if (/software|sde|engineer|developer|devops|sre|security|cloud|systems/i.test(t)) return { category: 'ENGINEERING', subCategory: 'Software Developer' };
  return null;
}

export async function scrapeMaang() {
  const jobs = [];

  // 1. Amazon Jobs (India Early-Career / Interns + Software/ML)
  const amazonUrls = [
    'https://www.amazon.jobs/en/search.json?base_query=software+intern&country=IND&result_limit=25',
    'https://www.amazon.jobs/en/search.json?base_query=software+development+engineer&country=IND&result_limit=25',
    'https://www.amazon.jobs/en/search.json?base_query=machine+learning&country=IND&result_limit=20'
  ];

  for (const url of amazonUrls) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(12000) });
      if (!res.ok) continue;
      const data = await res.json();
      for (const item of data.jobs || []) {
        const title = (item.title || '').trim();
        if (!title) continue;
        const cls = classifyMaangRole(title);
        if (!cls) continue;

        const isIntern = /\b(intern|internship|interns|co-op|student)\b/i.test(title);
        const loc = item.normalized_location || item.location || 'India';
        const applyUrl = item.job_path ? `https://www.amazon.jobs${item.job_path}` : 'https://www.amazon.jobs';
        const hash = crypto.createHash('md5').update(`amazon-${item.id_icims || applyUrl}`).digest('hex').slice(0, 12);

        jobs.push({
          id: `amz-${hash}`,
          title,
          company: 'Amazon',
          category: cls.category,
          subCategory: cls.subCategory,
          jobType: isIntern ? 'INTERNSHIP' : 'FULL_TIME',
          experienceLevel: isIntern ? 'FRESHER' : null,
          experienceLabel: isIntern ? 'Fresher / Intern' : null,
          roleLevel: isIntern ? 'Intern' : 'Standard',
          workplaceType: /remote|virtual/i.test(loc) ? 'REMOTE' : 'ONSITE',
          workplacePolicy: /remote|virtual/i.test(loc) ? 'Remote' : 'In-Office',
          timing: isIntern ? 'Internship' : 'Full Time',
          location: loc,
          citySlug: /bengaluru|bangalore/i.test(loc) ? 'bengaluru' : (/hyderabad/i.test(loc) ? 'hyderabad' : 'india'),
          salary: { label: null, minInr: null, maxInr: null },
          skills: [],
          platform: 'Amazon Jobs',
          applyUrl,
          shareUrl: `/job/amz-${hash}`,
          postedAt: item.posted_date ? new Date(item.posted_date).toISOString() : new Date().toISOString(),
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
          contentHash: hash,
          _jdText: `${item.basic_qualifications || ''} ${item.description_short || ''}`.slice(0, 2500)
        });
      }
    } catch (err) {
      console.warn('[Amazon Jobs] Notice:', err.message);
    }
  }

  // 2. Netflix Careers (Software, ML, Product, Design)
  try {
    const res = await fetch('https://explore.jobs.netflix.net/api/apply/v2/jobs?domain=netflix.com&query=engineer%20OR%20product%20OR%20design&num=40', {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(12000)
    });
    if (res.ok) {
      const data = await res.json();
      for (const item of data.positions || []) {
        const title = (item.name || '').trim();
        if (!title) continue;
        const cls = classifyMaangRole(title);
        if (!cls) continue;

        const isIntern = /intern|new grad|university/i.test(title);
        const loc = item.location || 'Remote / US';
        const applyUrl = item.canonicalPositionUrl || `https://explore.jobs.netflix.net/careers/job/${item.id}`;
        const hash = crypto.createHash('md5').update(`netflix-${item.id || applyUrl}`).digest('hex').slice(0, 12);

        jobs.push({
          id: `nflx-${hash}`,
          title,
          company: 'Netflix',
          category: cls.category,
          subCategory: cls.subCategory,
          jobType: isIntern ? 'INTERNSHIP' : 'FULL_TIME',
          experienceLevel: isIntern ? 'FRESHER' : null,
          experienceLabel: isIntern ? 'Fresher / Intern' : null,
          roleLevel: isIntern ? 'Intern' : 'Standard',
          workplaceType: /remote/i.test(loc) ? 'REMOTE' : (/hybrid/i.test(loc) ? 'HYBRID' : 'ONSITE'),
          workplacePolicy: /remote/i.test(loc) ? 'Remote' : (/hybrid/i.test(loc) ? 'Hybrid' : 'In-Office'),
          timing: isIntern ? 'Internship' : 'Full Time',
          location: loc,
          citySlug: /remote/i.test(loc) ? 'remote' : 'india',
          salary: { label: null, minInr: null, maxInr: null },
          skills: [],
          platform: 'Netflix Careers',
          applyUrl,
          shareUrl: `/job/nflx-${hash}`,
          postedAt: item.t_create ? new Date(item.t_create * 1000).toISOString() : new Date().toISOString(),
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
          contentHash: hash
        });
      }
    }
  } catch (err) {
    console.warn('[Netflix Careers] Notice:', err.message);
  }

  return jobs;
}
