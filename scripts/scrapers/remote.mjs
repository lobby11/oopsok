/**
 * Remotive & RemoteOK Scraper Node
 * Fetches verified global remote tech opportunities
 */

import crypto from 'node:crypto';

export async function scrapeRemote() {
  const jobs = [];

  // 1. Remotive API
  try {
    const url = 'https://remotive.com/api/remote-jobs?limit=50';
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(12000) });
    const raw = res.ok ? await res.text() : '';
    if (raw && !raw.startsWith('Request to GET')) {
      const data = JSON.parse(raw);
      const items = data.jobs || [];

      for (const item of items) {
        const title = item.title ? item.title.trim() : '';
        if (!title) continue;

        const classification = classifyJob(title, item.category || '');
        if (!classification) continue;

        const company = item.company_name || 'Remote Tech Company';
        const isIntern = /intern/i.test(title);
        const hash = crypto.createHash('md5').update(`remotive-${company}-${title}`).digest('hex').slice(0, 12);

        let salary = { label: null, minInr: null, maxInr: null };
        if (item.salary) {
          salary = { label: item.salary, minInr: null, maxInr: null };
        }

        jobs.push({
          id: `rmt-${item.id || hash}`,
          title: title,
          company: company,
          logoUrl: item.company_logo || undefined,
          category: classification.category,
          subCategory: classification.subCategory,
          jobType: isIntern ? 'INTERNSHIP' : 'FULL_TIME',
          experienceLevel: isIntern ? 'FRESHER' : null,
          experienceLabel: isIntern ? 'Fresher / Intern' : null,
          workplaceType: 'REMOTE',
          location: item.candidate_required_location || 'Remote, Worldwide',
          citySlug: 'remote',
          salary: salary,
          skills: (item.tags || []).slice(0, 5),
          platform: 'Remotive',
          applyUrl: item.url || `https://remotive.com/remote-jobs/${item.id}`,
          shareUrl: `/job/rmt-${item.id || hash}`,
          postedAt: item.publication_date || new Date().toISOString(),
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
          contentHash: hash,
          descriptionSummary: `Verified remote ${classification.subCategory} opening at ${company}. Direct application link.`
        });
      }
    }
  } catch (err) {
    console.warn('[Remotive] Scraper notice:', err.message);
  }

  // 2. RemoteOK API
  try {
    const url = 'https://remoteok.com/api';
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(12000) });
    const raw = res.ok ? await res.text() : '';
    if (raw && !raw.startsWith('Request to GET')) {
      const items = JSON.parse(raw);
      if (Array.isArray(items)) {
        // First item is legal metadata
        for (const item of items.slice(1, 40)) {
          const title = item.position ? item.position.trim() : '';
          if (!title) continue;

          const classification = classifyJob(title, (item.tags || []).join(' '));
          if (!classification) continue;

          const company = item.company || 'Remote Employer';
          const isIntern = /intern/i.test(title);
          const hash = crypto.createHash('md5').update(`remoteok-${company}-${title}`).digest('hex').slice(0, 12);

          let salary = { label: null, minInr: null, maxInr: null };
          if (item.salary_min && item.salary_max) {
            salary = { label: `$${Math.round(item.salary_min / 1000)}k - $${Math.round(item.salary_max / 1000)}k/yr`, minInr: item.salary_min * 84, maxInr: item.salary_max * 84 };
          }

          const applyUrl = item.url ? (item.url.startsWith('http') ? item.url : `https://remoteok.com${item.url}`) : `https://remoteok.com/l/${item.id}`;

          jobs.push({
            id: `rok-${item.id || hash}`,
            title: title,
            company: company,
            logoUrl: item.company_logo || undefined,
            category: classification.category,
            subCategory: classification.subCategory,
            jobType: isIntern ? 'INTERNSHIP' : 'FULL_TIME',
            experienceLevel: isIntern ? 'FRESHER' : null,
            experienceLabel: isIntern ? 'Fresher / Intern' : null,
            workplaceType: 'REMOTE',
            location: item.location || 'Remote, Worldwide',
            citySlug: 'remote',
            salary: salary,
            skills: (item.tags || []).filter(t => !/remote|dev|tech/i.test(t)).slice(0, 5),
            platform: 'RemoteOK',
            applyUrl: applyUrl,
            shareUrl: `/job/rok-${item.id || hash}`,
            postedAt: item.date || new Date().toISOString(),
            expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
            contentHash: hash,
            descriptionSummary: `Verified remote ${title} opportunity at ${company}. Direct application link.`
          });
        }
      }
    }
  } catch (err) {
    console.warn('[RemoteOK] Scraper notice:', err.message);
  }

  return jobs;
}

function classifyJob(title, extra = '') {
  const combined = `${title} ${extra}`.toLowerCase();

  if (/sales|account executive|receptionist|nurse|teacher|customer support|telemarketer/i.test(title) && !/engineer|developer/i.test(title)) {
    return null;
  }

  if (/developer|engineer|software|frontend|backend|fullstack|devops|cloud|sre|systems|python|react|golang|rust|ios|android/i.test(combined)) {
    let sub = 'Software Engineer';
    if (/frontend|react|vue|ui/i.test(combined)) sub = 'Frontend Developer';
    else if (/backend|go|python|node|systems/i.test(combined)) sub = 'Backend Developer';
    else if (/fullstack/i.test(combined)) sub = 'Full Stack Developer';
    return { category: 'ENGINEERING', subCategory: sub };
  }
  if (/product manager|apm/i.test(combined)) {
    return { category: 'PRODUCT', subCategory: 'Product Manager' };
  }
  if (/data|ai|machine learning|analytics/i.test(combined)) {
    return { category: 'DATA', subCategory: 'Data Scientist' };
  }
  if (/designer|ui\/ux|product designer/i.test(combined)) {
    return { category: 'DESIGN', subCategory: 'Product Designer' };
  }
  return null;
}
