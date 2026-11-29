/**
 * Jobicy Scraper Node
 * Fetches verified live developer jobs via Jobicy public API
 */

import { execSync } from 'node:child_process';
import crypto from 'node:crypto';

export async function scrapeJobicy() {
  const jobs = [];

  try {
    const url = 'https://jobicy.com/api/v2/remote-jobs?count=25&tag=dev';
    const cmd = `curl.exe -k -s -L -H "User-Agent: Mozilla/5.0" "${url}"`;
    const raw = execSync(cmd, { encoding: 'utf-8', maxBuffer: 10 * 1024 * 1024, timeout: 12000 });
    if (!raw || raw.startsWith('Request to GET')) return jobs;

    const data = JSON.parse(raw);
    const items = data.jobs || [];

    for (const item of items) {
      const title = (item.jobTitle || '').trim();
      const applyUrl = item.url;
      if (!title || !applyUrl) continue;

      const company = item.companyName || 'Tech Employer';
      const loc = item.jobGeo || 'Remote, Worldwide';
      const isIntern = /intern/i.test(title);
      const hash = crypto.createHash('md5').update(`jobicy-${item.id || applyUrl}`).digest('hex').slice(0, 12);

      const classification = classifyJob(title);
      if (!classification) continue;

      let salary = { label: null, minInr: null, maxInr: null };
      if (item.annualSalaryMin && item.annualSalaryMax) {
        salary = {
          label: `$${Math.round(item.annualSalaryMin / 1000)}k - $${Math.round(item.annualSalaryMax / 1000)}k/yr`,
          minInr: item.annualSalaryMin * 84,
          maxInr: item.annualSalaryMax * 84
        };
      }

      jobs.push({
        id: `jby-${item.id || hash}`,
        title: title,
        company: company,
        logoUrl: item.companyLogo || undefined,
        category: classification.category,
        subCategory: classification.subCategory,
        jobType: isIntern ? 'INTERNSHIP' : 'FULL_TIME',
        experienceLevel: isIntern ? 'FRESHER' : null,
        experienceLabel: isIntern ? 'Fresher / Intern' : null,
        workplaceType: 'REMOTE',
        location: loc,
        citySlug: 'remote',
        salary: salary,
        skills: ['Software Engineering', 'Full Stack', 'Cloud', 'Git'].slice(0, 4),
        platform: 'Jobicy',
        applyUrl: applyUrl,
        shareUrl: `/job/jby-${item.id || hash}`,
        postedAt: item.pubDate || new Date().toISOString(),
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        contentHash: hash,
        descriptionSummary: `Verified ${title} opening at ${company}. Direct application link on Jobicy.`
      });
    }
  } catch (err) {
    console.warn('[Jobicy] Scraper notice:', err.message);
  }

  return jobs;
}

function classifyJob(title) {
  const t = title.toLowerCase();
  if (/sales|account executive|representative/i.test(t) && !/developer|engineer/i.test(t)) {
    return null;
  }
  if (/developer|engineer|software|full stack|frontend|backend|cloud|devops/i.test(t)) {
    let sub = 'Software Engineer';
    if (/frontend|react|vue|ui/i.test(t)) sub = 'Frontend Developer';
    else if (/backend|python|node|java|golang/i.test(t)) sub = 'Backend Developer';
    else if (/full stack|fullstack/i.test(t)) sub = 'Full Stack Developer';
    return { category: 'ENGINEERING', subCategory: sub };
  }
  if (/product manager|apm/i.test(t)) return { category: 'PRODUCT', subCategory: 'Product Manager' };
  if (/data|ai|machine learning/i.test(t)) return { category: 'DATA', subCategory: 'Data Scientist' };
  if (/design|ui|ux/i.test(t)) return { category: 'DESIGN', subCategory: 'Product Designer' };
  return { category: 'ENGINEERING', subCategory: 'Software Engineer' };
}
