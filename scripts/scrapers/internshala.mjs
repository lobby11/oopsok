/**
 * Internshala Tech & Product Internships Scraper (India)
 * Fetches verified Indian internships across Software Dev, ML/AI, Product Management, and UI/UX Design.
 */

import crypto from 'node:crypto';
import { classifySoftwareDevJob } from '../lib/role_classifier.mjs';
import { classifyProductJob } from '../lib/product_classifier.mjs';
import { classifyDesignJob } from '../lib/design_classifier.mjs';
import { classifyMlAiJob } from '../lib/ml_ai_classifier.mjs';

const INTERNSHALA_URLS = [
  { url: 'https://internshala.com/internships/web-development,software-development,backend-development,front-end-development-internship/', defaultCat: 'ENGINEERING', defaultSub: 'Software Developer' },
  { url: 'https://internshala.com/internships/machine-learning,artificial-intelligence-ai-internship/', defaultCat: 'ML_AI', defaultSub: 'ML Engineer' },
  { url: 'https://internshala.com/internships/product-management-internship/', defaultCat: 'PRODUCT', defaultSub: 'Product Manager' },
  { url: 'https://internshala.com/internships/ui-ux-design-internship/', defaultCat: 'DESIGN', defaultSub: 'UI/UX Designer' }
];

export async function scrapeInternshala() {
  const jobs = [];
  const seen = new Set();

  for (const feed of INTERNSHALA_URLS) {
    try {
      const res = await fetch(feed.url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
        signal: AbortSignal.timeout(12000)
      });
      if (!res.ok) continue;
      const html = await res.text();

      const cards = html.split('<div class="container-fluid individual_internship').slice(1, 35);
      for (const card of cards) {
        const hrefMatch = card.match(/href=["'](\/internship\/detail\/[^"']+)["']/i);
        const titleMatch = card.match(/id=["']job_title["'][^>]*>([^<]+)<\/a>/i) || card.match(/class=["']job-title-href["'][^>]*>([^<]+)<\/a>/i);
        const compMatch = card.match(/class=["']company-name["'][^>]*>([\s\S]*?)<\/p>/i);
        const locMatch = card.match(/class=["']row-1-item locations["'][\s\S]*?<span>\s*<a[^>]*>([^<]+)<\/a>/i);
        const stipendMatch = card.match(/class=["']stipend["'][^>]*>([^<]+)<\/span>/i);

        if (!hrefMatch || !titleMatch) continue;
        const pathUrl = hrefMatch[1].trim();
        const applyUrl = `https://internshala.com${pathUrl}`;
        if (seen.has(applyUrl)) continue;
        seen.add(applyUrl);

        let title = titleMatch[1].replace(/\s+/g, ' ').trim();
        if (!/intern/i.test(title)) title = `${title} Intern`;

        // Strict title validation: never blindly trust Internshala's search-page promoted cards
        const designCls = classifyDesignJob(title, '', '');
        const mlCls = classifyMlAiJob(title, '', '');
        const prodCls = classifyProductJob(title, '', '');
        const engCls = classifySoftwareDevJob(title, '', []);

        let cat = null;
        let sub = null;
        if (designCls) {
          cat = designCls.category;
          sub = designCls.subCategory;
        } else if (mlCls && !mlCls.drop && mlCls.isPrimaryMl) {
          cat = 'ML_AI';
          sub = mlCls.subCategory;
        } else if (prodCls && !prodCls.drop) {
          cat = prodCls.category;
          sub = prodCls.subCategory;
        } else if (engCls && !engCls.drop) {
          cat = engCls.category;
          sub = engCls.subCategory;
        } else {
          // Drop non-target promoted cards (e.g. Content Writing Intern, E-Commerce Operations Intern)
          continue;
        }

        const company = compMatch ? compMatch[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : 'Tech Startup';
        const loc = locMatch ? locMatch[1].replace(/\s+/g, ' ').trim() : 'India';
        const rawStipend = stipendMatch ? stipendMatch[1].replace(/\s+/g, ' ').trim() : null;
        const stipendLabel = rawStipend && !/unpaid/i.test(rawStipend) ? rawStipend : (rawStipend || null);

        const isRemote = /work from home|remote/i.test(loc);
        const hash = crypto.createHash('md5').update(`internshala-${pathUrl}`).digest('hex').slice(0, 12);

        jobs.push({
          id: `ish-${hash}`,
          title,
          company,
          category: cat,
          subCategory: sub,
          jobType: 'INTERNSHIP',
          experienceLevel: 'FRESHER',
          experienceLabel: 'Fresher / Intern',
          roleLevel: 'Intern',
          workplaceType: isRemote ? 'REMOTE' : 'ONSITE',
          workplacePolicy: isRemote ? 'Remote' : 'In-Office',
          timing: 'Internship',
          location: isRemote ? 'Work from home' : loc,
          citySlug: isRemote ? 'remote' : (/bengaluru|bangalore/i.test(loc) ? 'bengaluru' : (/delhi|noida|gurgaon|gurugram/i.test(loc) ? 'delhi-ncr' : 'india')),
          salary: { label: stipendLabel, minInr: null, maxInr: null },
          skills: [],
          platform: 'Internshala',
          rankTier: 3,
          applyUrl,
          shareUrl: `/job/ish-${hash}`,
          postedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 25 * 24 * 60 * 60 * 1000).toISOString(),
          contentHash: hash
        });
      }
    } catch (err) {
      console.warn('[Internshala] Notice:', err.message);
    }
  }

  return jobs;
}
