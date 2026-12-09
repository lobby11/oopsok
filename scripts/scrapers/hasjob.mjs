/**
 * Hasjob Scraper Node (https://hasjob.co/feed)
 * Fetches verified Indian tech startup listings from Hasjob's Atom XML feed.
 *
 * Verified XML structure:
 *  <entry> contains <title>, <link href="...">, <updated>, <published>, <location>, <content type="html">.
 *  <content> starts with Hasjob's header block `<p><strong><a>Company</a></strong><br/>Location</p>`.
 *  No <author> tag exists; company extraction is marked `companyConfidence: 'heuristic' | 'unknown'`.
 */

import crypto from 'node:crypto';
import { fetchWithRetry } from '../lib/http_client.mjs';
import { validateJob } from '../lib/job_schema.mjs';
import { extractCitySlugs, extractWholeWordSkills, stripHtmlOnce } from '../lib/text_utils.mjs';
import { classifySoftwareDevJob } from '../lib/role_classifier.mjs';
import { classifyProductJob } from '../lib/product_classifier.mjs';
import { classifyDesignJob } from '../lib/design_classifier.mjs';
import { classifyMlAiJob } from '../lib/ml_ai_classifier.mjs';

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7-day freshness filter

function decodeXmlEntities(str = '') {
  return String(str)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#34;/g, (m) => (m === '&#34;' ? '"' : "'"));
}

function classifyWithSharedClassifiers(title = '', jdText = '') {
  const designCls = classifyDesignJob(title, jdText, '');
  if (designCls) return { category: designCls.category, subCategory: designCls.subCategory };

  const mlCls = classifyMlAiJob(title, jdText, '');
  if (mlCls && !mlCls.drop && mlCls.isPrimaryMl) {
    return { category: 'ML_AI', subCategory: mlCls.subCategory };
  }

  const prodCls = classifyProductJob(title, jdText, '');
  if (prodCls && !prodCls.drop) {
    return { category: prodCls.category, subCategory: prodCls.subCategory };
  }

  const engCls = classifySoftwareDevJob(title, jdText, []);
  if (engCls && !engCls.drop) {
    return { category: engCls.category, subCategory: engCls.subCategory };
  }

  return null;
}

export function parseHasjobFeed(xml = '', nowMs = Date.now()) {
  if (!xml || !xml.includes('<feed')) return [];
  const jobs = [];
  const entryRegex = /<entry>([\s\S]*?)<\/entry>/g;
  let match;

  while ((match = entryRegex.exec(xml)) !== null) {
    const entryXml = match[1];

    const titleMatch     = entryXml.match(/<title[^>]*>([\s\S]*?)<\/title>/);
    const linkMatch      = entryXml.match(/<link[^>]*href="([^"]+)"/);
    const publishedMatch = entryXml.match(/<published>([^<]+)<\/published>/);
    const updatedMatch   = entryXml.match(/<updated>([^<]+)<\/updated>/);
    const locMatch       = entryXml.match(/<location>([^<]+)<\/location>/);
    const contentMatch   = entryXml.match(/<content[^>]*>([\s\S]*?)<\/content>/);

    const rawTitle = titleMatch ? decodeXmlEntities(titleMatch[1].trim()) : '';
    const applyUrl = linkMatch ? linkMatch[1].trim() : '';
    if (!rawTitle || !applyUrl) continue;

    // Freshness filter
    const postedRaw = (publishedMatch?.[1] || updatedMatch?.[1] || '').trim();
    const postedTs = postedRaw ? Date.parse(postedRaw) : NaN;
    if (!isNaN(postedTs) && (nowMs - postedTs) > MAX_AGE_MS) continue;
    const postedAt = !isNaN(postedTs) ? new Date(postedTs).toISOString() : null;

    const unescapedHtml = decodeXmlEntities(contentMatch ? contentMatch[1] : '');
    const fullText = stripHtmlOnce(unescapedHtml);

    // Single structural heuristic: Hasjob's header block `<p><strong><a>Name</a></strong>`
    let company = null;
    let companyConfidence = 'unknown';
    const headerCompMatch = unescapedHtml.match(/<p[^>]*>\s*<strong>\s*(?:<a[^>]*>)?([^<]+)(?:<\/a>)?\s*<\/strong>/i);
    const headerCandidate = headerCompMatch ? headerCompMatch[1].trim() : '';
    if (headerCandidate && !/^(company|role|location|about|undisclosed|unknown):?$/i.test(headerCandidate)) {
      company = headerCandidate;
      companyConfidence = 'heuristic';
    }

    // Classify strictly via the 4 shared classifiers on title (never catch-all non-tech spam)
    const classification = classifyWithSharedClassifiers(rawTitle, '');
    if (!classification) continue;

    const loc = locMatch ? decodeXmlEntities(locMatch[1].trim()) : null;
    const isIntern = /\b(intern|internship|interns)\b/i.test(rawTitle);

    // Work mode: only set when explicitly stated, else null (never force ONSITE)
    let workplaceType = null;
    let workplacePolicy = null;
    const modeHaystack = `${loc || ''} ${fullText.slice(0, 800)}`;
    if (/\b(remote|work from home|wfh|anywhere)\b/i.test(modeHaystack)) {
      workplaceType = 'REMOTE';
      workplacePolicy = 'Remote';
    } else if (/\bhybrid\b|\b\d+\s+days?\s+(?:a\s+week|per\s+week)\s+in\b/i.test(modeHaystack)) {
      workplaceType = 'HYBRID';
      workplacePolicy = 'Hybrid';
    } else if (/\b(on-?site|in-?office)\b/i.test(modeHaystack)) {
      workplaceType = 'ONSITE';
      workplacePolicy = 'In-Office';
    }

    // Fail-closed experience extraction
    let experienceLevel = isIntern ? 'FRESHER' : null;
    let experienceLabel = isIntern ? 'Internship' : null;
    const expMatches = [...fullText.matchAll(/\b(\d{1,2})\s*\+?\s*(?:to|-|–)?\s*\d*\s*\+?\s*(?:years?|yrs?)\s+(?:of\s+)?(?:experience|exp)\b/gi)]
      .map(m => parseInt(m[1], 10))
      .filter(n => !isNaN(n) && n >= 0 && n <= 25);
    if (!isIntern && expMatches.length > 0) {
      const minExp = Math.min(...expMatches);
      experienceLabel = `${minExp}+ yrs exp`;
      experienceLevel = minExp <= 1 ? 'FRESHER' : (minExp < 5 ? 'MID' : 'SENIOR');
    }

    // Fail-closed salary extraction
    let salary = null;
    const salMatch = fullText.match(/(?:₹|rs\.?|inr)\s*\d[\d,]*(?:\.\d+)?\s*(?:\/?\s*(?:month|mo|annum|year|yr)|lpa|lakhs?|l|k\/mo|k)?(?:\s*(?:-|to|–)\s*(?:₹|rs\.?|inr)?\s*\d[\d,]*(?:\.\d+)?\s*(?:\/?\s*(?:month|mo|annum|year|yr)|lpa|lakhs?|l|k\/mo|k))?/i);
    if (salMatch) {
      salary = { label: salMatch[0].trim(), minInr: null, maxInr: null };
    }

    const { citySlug, citySlugs } = extractCitySlugs(loc ? [loc] : [], workplaceType === 'REMOTE');
    const skills = extractWholeWordSkills([], `${rawTitle} ${fullText}`, 6);
    const hash = crypto.createHash('md5').update(`hasjob-${applyUrl}`).digest('hex').slice(0, 12);

    const job = {
      id: `has-${hash}`,
      title: rawTitle,
      company,
      companyConfidence,
      category: classification.category,
      subCategory: classification.subCategory,
      jobType: isIntern ? 'INTERNSHIP' : 'FULL_TIME',
      experienceLevel,
      experienceLabel,
      roleLevel: isIntern ? 'Intern' : null,
      workplaceType,
      workplacePolicy,
      timing: isIntern ? 'Internship' : 'Full Time',
      location: loc,
      citySlug: citySlug ?? null,
      citySlugs,
      salary,
      openings: null,
      skills,
      platform: 'Hasjob',
      applyUrl,
      shareUrl: `/job/has-${hash}`,
      postedAt,
      deadline: null,
      expiresAt: null,
      indiaEligible: true,
      contentHash: hash
    };

    const { valid, fieldErrors } = validateJob(job);
    if (!valid) {
      console.warn(`[Hasjob] Zod fail for "${rawTitle}":`, fieldErrors);
      continue;
    }
    jobs.push(job);
  }

  return jobs;
}

export async function scrapeHasjob() {
  try {
    const res = await fetchWithRetry('https://hasjob.co/feed', { timeoutMs: 20000, retries: 2 });
    if (!res.ok) {
      console.warn(`[Hasjob] HTTP ${res.status} (${res.errorReason})`);
      return { jobs: [], status: 'error' };
    }
    const jobs = parseHasjobFeed(res.text);
    console.log(`[Hasjob] Done: ${jobs.length} tech jobs parsed from Atom feed`);
    return { jobs, status: 'ok' };
  } catch (err) {
    console.warn('[Hasjob] Scraper notice:', err.message);
    return { jobs: [], status: 'error' };
  }
}
