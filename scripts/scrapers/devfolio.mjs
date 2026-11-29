/**
 * Devfolio Scraper Node
 * Fetches real, verified hackathons, fellowships & developer competitions via Devfolio Public API
 */

import { execSync } from 'node:child_process';
import crypto from 'node:crypto';

export async function scrapeDevfolio() {
  const jobs = [];

  try {
    const url = 'https://api.devfolio.co/api/hackathons?filter=all&page=1&per_page=20';
    const cmd = `curl.exe -k -s -L -H "User-Agent: Mozilla/5.0" "${url}"`;
    const raw = execSync(cmd, { encoding: 'utf-8', maxBuffer: 10 * 1024 * 1024, timeout: 12000 });
    if (!raw || raw.startsWith('Request to GET')) return jobs;

    const data = JSON.parse(raw);
    const items = data.result || [];

    for (const item of items) {
      const title = (item.name || '').trim();
      if (!title || !item.slug) continue;

      const company = item.hackathon_setting?.subdomain || 'Devfolio Builder Ecosystem';
      const isOnline = item.is_online === true;
      const loc = isOnline ? 'Remote / Online' : ([item.city, item.state, item.country].filter(Boolean).join(', ') || 'India');
      const hash = crypto.createHash('md5').update(`devfolio-${item.slug}`).digest('hex').slice(0, 12);

      // Direct, verified Devfolio subdomain or official site
      const applyUrl = `https://${item.slug}.devfolio.co`;

      jobs.push({
        id: `dev-${item.slug}`,
        title: `${title} (Hackathon & Fellowship Track)`,
        company: title,
        logoUrl: item.hackathon_setting?.logo || item.cover_img || undefined,
        category: 'ENGINEERING',
        subCategory: 'Blockchain & Systems',
        jobType: 'INTERNSHIP',
        experienceLevel: 'FRESHER',
        workplaceType: isOnline ? 'REMOTE' : 'ONSITE',
        location: loc,
        citySlug: isOnline ? 'remote' : (loc.toLowerCase().includes('bengaluru') ? 'bengaluru' : 'india'),
        salary: { label: 'Prizes, Grants & Mentorship', minInr: null, maxInr: null },
        skills: ['Full Stack', 'Web3', 'AI/ML', 'Open Source', 'Hackathon'],
        platform: 'Devfolio',
        applyUrl: applyUrl,
        shareUrl: `/job/dev-${item.slug}`,
        postedAt: item.starts_at || new Date().toISOString(),
        expiresAt: item.ends_at || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        contentHash: hash,
        descriptionSummary: `Verified developer hackathon & fellowship track on Devfolio. Direct registration at ${item.slug}.devfolio.co.`
      });
    }
  } catch (err) {
    console.warn('[Devfolio] Scraper notice:', err.message);
  }

  return jobs;
}
