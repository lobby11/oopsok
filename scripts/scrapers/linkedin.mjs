/**
 * Unified LinkedIn Public Guest Jobs Scraper
 * Queries Indian Fresher/Internships, Indian Unicorns (Lenskart, Zomato, Swiggy, PhonePe,
 * Zepto, Flipkart, Physics Wallah, Porter, etc.), and MAANG (Meta, Microsoft, Apple, Amazon)
 * all through one single config-driven scraper.
 */

import crypto from 'node:crypto';
import { classifySoftwareDevJob } from '../lib/role_classifier.mjs';
import { classifyProductJob } from '../lib/product_classifier.mjs';
import { classifyDesignJob } from '../lib/design_classifier.mjs';
import { classifyMlAiJob } from '../lib/ml_ai_classifier.mjs';

const LINKEDIN_QUERIES = [
  // Software Engineering (All key SWE terms — Last 1 hour)
  { keywords: '"software engineer"', location: 'India', expFilter: '', isIntern: false },
  { keywords: '"software developer"', location: 'India', expFilter: '', isIntern: false },
  { keywords: '"backend engineer" OR "backend developer"', location: 'India', expFilter: '', isIntern: false },
  { keywords: '"frontend engineer" OR "frontend developer"', location: 'India', expFilter: '', isIntern: false },
  { keywords: '"full stack" OR "fullstack"', location: 'India', expFilter: '', isIntern: false },
  { keywords: '"devops" OR "sre" OR "cloud engineer"', location: 'India', expFilter: '', isIntern: false },
  { keywords: '"mobile developer" OR "android" OR "ios"', location: 'India', expFilter: '', isIntern: false },
  { keywords: '"qa engineer" OR "test automation"', location: 'India', expFilter: '', isIntern: false },
  { keywords: 'software engineer intern', location: 'India', expFilter: '1,2', isIntern: true },
  // Remote India SWE / AI (explicitly tagged Remote on LinkedIn)
  { keywords: 'software engineer OR ai engineer', location: 'India', expFilter: '', fWt: '2', isIntern: false },
  // ML & AI (Last 1 hour)
  { keywords: '"machine learning engineer" OR "ml engineer"', location: 'India', expFilter: '', isIntern: false },
  { keywords: '"ai engineer" OR "generative ai" OR "llm"', location: 'India', expFilter: '', isIntern: false },
  { keywords: '"data scientist"', location: 'India', expFilter: '', isIntern: false },
  { keywords: '"machine learning intern" OR "ai intern" OR "data science intern"', location: 'India', expFilter: '1,2', isIntern: true },
  // Product Management & UI/UX Design (Last 1 hour)
  { keywords: '"product manager"', location: 'India', expFilter: '', isIntern: false },
  { keywords: '"associate product manager" OR "product analyst"', location: 'India', expFilter: '1,2', isIntern: false },
  { keywords: 'product management intern', location: 'India', expFilter: '1,2', isIntern: true },
  { keywords: '"ui ux designer" OR "product designer"', location: 'India', expFilter: '', isIntern: false },
  // Indian Unicorns & MAANG India (Last 1 hour)
  { keywords: 'Flipkart OR Swiggy OR Zomato OR Zepto OR PhonePe OR Razorpay OR CRED', location: 'India', expFilter: '', isIntern: false },
  { keywords: 'Microsoft OR Meta OR Apple OR Amazon OR Google', location: 'India', expFilter: '', isIntern: false }
];

function decodeHtmlEntities(str = '') {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

const MAX_AGE_MS = 60 * 60 * 1000; // Strict last 1 hour (includes Just now, 60s, 1m..60m)

export async function scrapeLinkedIn() {
  const jobs = [];
  const seen = new Set();
  const now = Date.now();

  for (const q of LINKEDIN_QUERIES) {
    try {
      const params = new URLSearchParams({
        keywords: q.keywords,
        location: q.location,
        f_TPR: 'r3600',
        sortBy: 'DD',
        start: '0'
      });
      if (q.expFilter) params.set('f_E', q.expFilter);
      if (q.fWt) params.set('f_WT', q.fWt);
      const url = `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?${params.toString()}`;
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
        signal: AbortSignal.timeout(20000)
      });
      if (!res.ok) {
        if (res.status === 429) await new Promise(r => setTimeout(r, 1200));
        continue;
      }
      const html = await res.text();
      await new Promise(r => setTimeout(r, 350));
      if (!html.includes('base-card')) continue;

      const cards = html.split('<li>').slice(1, 26);
      for (const card of cards) {
        const hrefMatch = card.match(/class="base-card__full-link[^"]*"[^>]*href="([^"]+)"/i);
        const titleMatch = card.match(/class="base-search-card__title[^"]*"[^>]*>([\s\S]*?)<\/h3>/i) ||
                           card.match(/class="sr-only"[^>]*>([\s\S]*?)<\/span>/i);
        const compMatch = card.match(/class="base-search-card__subtitle[^"]*"[^>]*>([\s\S]*?)<\/h4>/i);
        const locMatch = card.match(/class="job-search-card__location[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
        const timeMatch = card.match(/<time[^>]*datetime="([^"]+)"[^>]*>([^<]*)<\/time>/i);

        if (!hrefMatch || !titleMatch) continue;
        // Parse exact relative time text (e.g. "45 minutes ago", "1 hour ago", "8 hours ago") because datetime="" only has YYYY-MM-DD
        let postedMs = now;
        if (timeMatch) {
          const rel = (timeMatch[2] || '').toLowerCase().trim();
          const numMatch = rel.match(/(\d+)/);
          const n = numMatch ? parseInt(numMatch[1], 10) : 0;
          if (/just now|second/i.test(rel)) {
            postedMs = now - n * 1000;
          } else if (/minute/i.test(rel)) {
            postedMs = now - n * 60 * 1000;
          } else if (/hour/i.test(rel)) {
            postedMs = now - n * 60 * 60 * 1000;
          } else if (/day|week|month|year/i.test(rel)) {
            continue; // Strictly reject days/weeks/months old
          } else {
            const dMs = new Date(timeMatch[1]).getTime();
            if (!isNaN(dMs)) postedMs = dMs;
          }
          if (now - postedMs > MAX_AGE_MS) continue;
        }
        const postedAt = new Date(postedMs).toISOString();

        const cleanUrl = decodeHtmlEntities(hrefMatch[1]).split('?')[0];
        const title = decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, ''));
        const company = compMatch ? decodeHtmlEntities(compMatch[1].replace(/<[^>]+>/g, '')) : 'Tech Company';
        const loc = locMatch ? decodeHtmlEntities(locMatch[1].replace(/<[^>]+>/g, '')) : 'India';

        if (!title || !cleanUrl || seen.has(cleanUrl)) continue;
        seen.add(cleanUrl);

        const isIntern = q.isIntern || /\b(intern|internship|trainee|apprentice)\b/i.test(title);

        // Classify strictly via our 4 domain classifiers
        const designCls = classifyDesignJob(title, '', '');
        const mlCls = classifyMlAiJob(title, '', '');
        const prodCls = classifyProductJob(title, '', '');
        const engCls = classifySoftwareDevJob(title, '', []);

        let cat = null;
        let sub = null;
        if (designCls) { cat = designCls.category; sub = designCls.subCategory; }
        else if (mlCls && !mlCls.drop && (mlCls.isPrimaryMl || mlCls.role === 'data_scientist')) { cat = 'ML_AI'; sub = mlCls.subCategory; }
        else if (prodCls && !prodCls.drop) { cat = prodCls.category; sub = prodCls.subCategory; }
        else if (engCls && !engCls.drop) { cat = engCls.category; sub = engCls.subCategory; }
        else if (/\b(machine learning|artificial intelligence|deep learning|genai|llm|nlp|computer vision|data scien)/i.test(title)) {
          cat = 'ML_AI';
          sub = 'AI / ML Engineer';
        }
        else continue;

        const isRemote = q.fWt === '2' || /\bremote\b/i.test(loc) || /\bremote\b/i.test(title);
        const isHybrid = !isRemote && /\bhybrid\b/i.test(loc);
        const hash = crypto.createHash('md5').update(`li-${cleanUrl}`).digest('hex').slice(0, 12);

        jobs.push({
          id: `li-${hash}`,
          title,
          company,
          category: cat,
          subCategory: sub,
          jobType: isIntern ? 'INTERNSHIP' : null,
          experienceLevel: isIntern ? 'FRESHER' : null,
          experienceLabel: isIntern ? 'Internship' : null,
          roleLevel: isIntern ? 'Intern' : null,
          workplaceType: isRemote ? 'REMOTE' : (isHybrid ? 'HYBRID' : null),
          workplacePolicy: isRemote ? 'Remote' : (isHybrid ? 'Hybrid' : null),
          timing: isIntern ? 'Internship' : null,
          location: loc,
          citySlug: /bengaluru|bangalore/i.test(loc) ? 'bengaluru' : (/delhi|noida|gurgaon|gurugram/i.test(loc) ? 'delhi-ncr' : (isRemote ? 'remote' : 'india')),
          salary: { label: null, minInr: null, maxInr: null },
          skills: [],
          platform: 'LinkedIn',
          applyUrl: cleanUrl,
          shareUrl: `/job/li-${hash}`,
          postedAt,
          deadline: null,
          expiresAt: new Date(now + 7 * 24 * 60 * 60 * 1000).toISOString(),
          contentHash: hash
        });
      }
    } catch (err) {
      console.warn(`[LinkedIn ${q.keywords}] Notice:`, err.message);
    }
  }

  await enrichLinkedInDetails(jobs);
  return jobs;
}

export async function enrichLinkedInDetails(jobs) {
  const BATCH_SIZE = 2;
  for (let i = 0; i < jobs.length; i += BATCH_SIZE) {
    const batch = jobs.slice(i, i + BATCH_SIZE);
    await Promise.allSettled(
      batch.map(async (job) => {
        const idMatch = job.applyUrl.match(/-(\d+)(?:\/|$)/);
        if (!idMatch) return;
        try {
          let res = await fetch(`https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${idMatch[1]}`, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
            signal: AbortSignal.timeout(7000)
          });
          if (res.status === 429) {
            await new Promise(r => setTimeout(r, 1800));
            res = await fetch(`https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${idMatch[1]}`, {
              headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
              signal: AbortSignal.timeout(7000)
            });
          }
          if (!res.ok) return;
          const html = await res.text();
          const criteriaMatches = [...html.matchAll(/class="[^"]*description__job-criteria-text[^"]*"[^>]*>([\s\S]*?)<\/span>/gi)]
            .map(m => decodeHtmlEntities(m[1].replace(/<[^>]+>/g, '')));
          if (!job.roleLevel && criteriaMatches[0] && !/not applicable/i.test(criteriaMatches[0])) {
            job.roleLevel = criteriaMatches[0];
          }
          const salMatch = html.match(/class="[^"]*(?:compensation__salary|salary)[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
          if (salMatch) {
            const salText = decodeHtmlEntities(salMatch[1].replace(/<[^>]+>/g, ''));
            if (salText && /[\d₹$]/.test(salText)) {
              job.salary = { label: salText, minInr: null, maxInr: null };
            }
          }
          const headerLocMatch = html.match(/class="[^"]*topcard__flavor--bullet[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
          if (headerLocMatch) {
            const headerLoc = decodeHtmlEntities(headerLocMatch[1].replace(/<[^>]+>/g, ''));
            if (/remote/i.test(headerLoc)) {
              job.workplaceType = 'REMOTE';
              job.workplacePolicy = 'Remote';
            } else if (/hybrid/i.test(headerLoc)) {
              job.workplaceType = 'HYBRID';
              job.workplacePolicy = 'Hybrid';
            }
          }
          const descMatch = html.match(/class="[^"]*show-more-less-html__markup[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
          if (descMatch) {
            const rawBlock = descMatch[1]
              .replace(/<br\s*\/?>/gi, '\n')
              .replace(/<\/(?:p|div|li|h\d|tr)>/gi, '\n')
              .replace(/<[^>]+>/g, ' ')
              .replace(/&amp;/g, '&')
              .replace(/&#39;/g, "'")
              .replace(/&quot;/g, '"')
              .replace(/[ \t]+/g, ' ')
              .replace(/\n+/g, '\n')
              .trim();
            job._jdText = rawBlock;
            const empTypeMatch = html.match(/Employment\s*type[\s\S]{0,180}?<span[^>]*>\s*([^<]+?)\s*<\/span>/i);
            const empTypeText = empTypeMatch ? empTypeMatch[1].trim() : '';
            if (/\bInternship\s*(?:Type|Duration|Program)\s*:/i.test(rawBlock.slice(0, 800)) || /\bStipend\s*:/i.test(rawBlock.slice(0, 800)) || /\binternship\b/i.test(empTypeText)) {
              job.jobType = 'INTERNSHIP';
              job.timing = 'Internship';
              job.experienceLevel = 'FRESHER';
              job.experienceLabel = 'Internship';
              job.roleLevel = 'Intern';
            } else if (!job.timing && empTypeText) {
              if (/full[- ]?time/i.test(empTypeText)) { job.jobType = 'FULL_TIME'; job.timing = 'Full Time'; }
              else if (/contract/i.test(empTypeText)) { job.jobType = 'CONTRACT'; job.timing = 'Contract'; }
              else if (/part[- ]?time/i.test(empTypeText)) { job.jobType = 'PART_TIME'; job.timing = 'Part Time'; }
            }
            const openMatch = rawBlock.match(/(?:No\.?\s*of\s*Positions?|Number\s*of\s*(?:Positions?|Openings?)|Openings?|Vacancies)\s*[:\-]\s*(\d{1,3})\b/i);
            if (openMatch) {
              const cnt = parseInt(openMatch[1], 10);
              if (cnt >= 1 && cnt <= 200) job.openings = cnt;
            }
            if (job.workplaceType !== 'REMOTE' && (
              /Location\s*:\s*Remote\b/i.test(rawBlock.slice(0, 600)) ||
              /Internship\s*Type\s*:[^\n]*\bRemote\b/i.test(rawBlock.slice(0, 600)) ||
              /\(Remote\)/i.test(html.slice(0, 3500)) ||
              /\b(100%\s*remote|fully\s*remote|work\s*from\s*home|remote\s*position|remote\s*role|remote\s*job|is\s*remote)\b/i.test(rawBlock.slice(0, 700))
            )) {
              job.workplaceType = 'REMOTE';
              job.workplacePolicy = 'Remote';
            } else if (job.workplaceType !== 'REMOTE' && job.workplaceType !== 'HYBRID' && (
              /Location\s*:\s*Hybrid\b/i.test(rawBlock.slice(0, 600)) ||
              /\bhybrid\s*(?:work|mode|role|position)\b/i.test(rawBlock.slice(0, 700))
            )) {
              job.workplaceType = 'HYBRID';
              job.workplacePolicy = 'Hybrid';
            } else if (!job.workplaceType && (
              /Location\s*:\s*(?:On-?site|In-?Office)\b/i.test(rawBlock.slice(0, 600)) ||
              /\b(?:on-?site|in-?office)\s*(?:role|position|only|required)\b/i.test(rawBlock.slice(0, 700))
            )) {
              job.workplaceType = 'ONSITE';
              job.workplacePolicy = 'In-Office';
            }
          }
        } catch (e) {}
      })
    );
    if (i + BATCH_SIZE < jobs.length) {
      await new Promise(r => setTimeout(r, 600));
    }
  }
}
