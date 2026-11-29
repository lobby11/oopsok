/**
 * Hasjob Scraper Node
 * Fetches real, verified Indian tech startup listings from Hasjob (HasGeek) Atom feed
 */

import { execSync } from 'node:child_process';
import crypto from 'node:crypto';

export async function scrapeHasjob() {
  const jobs = [];

  try {
    const url = 'https://hasjob.co/feed';
    const cmd = `curl.exe -k -s -L -H "User-Agent: Mozilla/5.0" "${url}"`;
    const xml = execSync(cmd, { encoding: 'utf-8', maxBuffer: 10 * 1024 * 1024, timeout: 12000 });
    if (!xml || !xml.includes('<feed')) return jobs;

    const entryRegex = /<entry>([\s\S]*?)<\/entry>/g;
    let match;

    while ((match = entryRegex.exec(xml)) !== null) {
      const entryXml = match[1];

      // Extract fields from XML
      const titleMatch = entryXml.match(/<title[^>]*>([\s\S]*?)<\/title>/);
      const linkMatch = entryXml.match(/<link[^>]*href="([^"]+)"/);
      const updatedMatch = entryXml.match(/<updated>([^<]+)<\/updated>/);
      const locMatch = entryXml.match(/<location>([^<]+)<\/location>/);
      const authorMatch = entryXml.match(/<author>[\s\S]*?<name>([^<]+)<\/name>[\s\S]*?<\/author>/);
      const contentMatch = entryXml.match(/<content[^>]*>([\s\S]*?)<\/content>/);

      const rawTitle = titleMatch ? titleMatch[1].trim() : '';
      const applyUrl = linkMatch ? linkMatch[1].trim() : '';
      if (!rawTitle || !applyUrl) continue;

      const rawContent = contentMatch ? contentMatch[1] : '';
      const unescapedHtml = rawContent
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");

      // Extract real company name from Hasjob's header block or "Company: <Name>" in body
      let role = rawTitle.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"');
      let company = null;
      const fullText = unescapedHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

      const headerCompMatch = unescapedHtml.match(/<p[^>]*>\s*<strong>(?:<a[^>]*>)?([^<]+)(?:<\/a>)?<\/strong>/i);
      const headerCandidate = headerCompMatch ? headerCompMatch[1].trim() : '';
      if (headerCandidate && !/^(company|role|location|about):?$/i.test(headerCandidate)) {
        company = headerCandidate;
      } else {
        const bodyCompMatch = unescapedHtml.match(/<p[^>]*>\s*<strong>Company:?<\/strong>\s*([^<\n(]+)/i) ||
                              fullText.match(/\bCompany:\s*([A-Za-z0-9][A-Za-z0-9 .,&'_-]{1,50}?)(?:\s*\(|\s+Location:|\s+Compensation:|$)/i);
        if (bodyCompMatch && bodyCompMatch[1].trim()) {
          company = bodyCompMatch[1].trim();
        } else if (authorMatch && authorMatch[1].trim()) {
          company = authorMatch[1].trim();
        }
      }

      if (rawTitle.includes(' at ')) {
        const parts = rawTitle.split(' at ');
        role = parts[0].trim();
        if (!company) {
          const rest = parts.slice(1).join(' at ');
          company = rest.split(',')[0].trim();
        }
      }
      if (!company || /^(company:?|undisclosed|unknown)$/i.test(company)) continue;

      const loc = locMatch ? locMatch[1].trim() : 'India';
      const isIntern = /\b(intern|internship|interns|trainee|fresher)\b/i.test(role);
      const classification = classifyJob(role);
      if (!classification) continue;

      const hash = crypto.createHash('md5').update(`hasjob-${applyUrl}`).digest('hex').slice(0, 12);

      // Workplace detection from location + body text
      let workplaceType = 'ONSITE';
      if (/remote|work from home|anywhere/i.test(loc) || /\b(fully remote|100% remote)\b/i.test(fullText)) {
        workplaceType = 'REMOTE';
      } else if (/hybrid|\b\d+\s+days?\s+(?:a\s+week|per\s+week)\s+in\b/i.test(`${loc} ${fullText}`)) {
        workplaceType = 'HYBRID';
      }

      // Extract minimum experience only if explicitly stated (e.g. '12+ years ... including 4+ years' -> '4+ yrs exp')
      const expMatches = [...fullText.matchAll(/(\d+)\+?\s*(?:to|-)?\s*\d*\+?\s*years?/gi)]
        .map(m => parseInt(m[1], 10))
        .filter(n => !isNaN(n) && n >= 0 && n <= 30);
      let experienceLevel = isIntern ? 'FRESHER' : null;
      let experienceLabel = isIntern ? 'Fresher / Intern' : null;
      if (expMatches.length > 0) {
        const minExp = Math.min(...expMatches);
        experienceLabel = `${minExp}+ yrs exp`;
        experienceLevel = minExp <= 1 ? 'FRESHER' : (minExp <= 3 ? '1-3_YEARS' : (minExp < 5 ? '3-5_YEARS' : '5+_YEARS'));
      }

      // Extract salary ONLY if explicitly stated (no fake 12-24 LPA fallback)
      let salary = { label: null, minInr: null, maxInr: null };
      const salMatch = fullText.match(/(?:₹|rs\.?|inr)\s*\d[\d,]*(?:\.\d+)?\s*(?:\/?\s*(?:month|mo|annum|year|yr)|lpa|lakhs?|l|k\/mo|k)?(?:\s*(?:-|to)\s*(?:₹|rs\.?|inr)?\s*\d[\d,]*(?:\.\d+)?\s*(?:\/?\s*(?:month|mo|annum|year|yr)|lpa|lakhs?|l|k\/mo|k)?)?/i);
      if (salMatch) {
        salary = { label: salMatch[0].trim(), minInr: null, maxInr: null };
      }

      jobs.push({
        id: `has-${hash}`,
        title: role,
        company: company,
        category: classification.category,
        subCategory: classification.subCategory,
        jobType: isIntern ? 'INTERNSHIP' : 'FULL_TIME',
        experienceLevel: experienceLevel,
        experienceLabel: experienceLabel,
        workplaceType: workplaceType,
        workplacePolicy: workplaceType === 'REMOTE' ? 'Remote' : (workplaceType === 'HYBRID' ? 'Hybrid' : 'In-Office'),
        location: loc,
        citySlug: normalizeCitySlug(loc),
        salary: salary,
        skills: extractSkills(role, fullText),
        platform: 'Hasjob',
        applyUrl: applyUrl,
        shareUrl: `/job/has-${hash}`,
        postedAt: updatedMatch ? updatedMatch[1].trim() : new Date().toISOString(),
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        contentHash: hash
      });
    }
  } catch (err) {
    console.warn('[Hasjob] Scraper notice:', err.message);
  }

  return jobs;
}

function classifyJob(title) {
  const t = title.toLowerCase();
  if (/sales|marketing|recruiter|hr|ops|accountant/i.test(t) && !/engineer|developer|data|product/i.test(t)) {
    return null;
  }
  if (/developer|engineer|software|full stack|frontend|backend|devops|sre|cloud|python|react/i.test(t)) {
    let sub = 'Software Engineer';
    if (/frontend|react|vue|ui/i.test(t)) sub = 'Frontend Developer';
    else if (/backend|python|node|java|golang/i.test(t)) sub = 'Backend Developer';
    else if (/full stack|fullstack/i.test(t)) sub = 'Full Stack Developer';
    return { category: 'ENGINEERING', subCategory: sub };
  }
  if (/product manager|apm|product lead/i.test(t)) {
    return { category: 'PRODUCT', subCategory: 'Product Manager' };
  }
  if (/data|ai|machine learning|analytics/i.test(t)) {
    return { category: 'DATA', subCategory: 'Data Scientist' };
  }
  if (/design|ui\/ux|graphic/i.test(t)) {
    return { category: 'DESIGN', subCategory: 'Product Designer' };
  }
  return { category: 'ENGINEERING', subCategory: 'Software Engineer' };
}

function normalizeCitySlug(loc) {
  const l = loc.toLowerCase();
  if (l.includes('bengaluru') || l.includes('bangalore')) return 'bengaluru';
  if (l.includes('delhi') || l.includes('noida') || l.includes('gurgaon')) return 'delhi-ncr';
  if (l.includes('mumbai') || l.includes('pune')) return 'mumbai-pune';
  if (l.includes('hyderabad')) return 'hyderabad';
  if (l.includes('remote')) return 'remote';
  return 'india';
}

function extractSkills(title, desc) {
  const text = `${title} ${desc}`.toLowerCase();
  const candidates = ['React', 'Node.js', 'Python', 'Go', 'TypeScript', 'Docker', 'AWS', 'PostgreSQL', 'Full Stack', 'DevOps', 'Next.js'];
  const res = [];
  for (const c of candidates) {
    if (text.includes(c.toLowerCase()) && !res.includes(c)) res.push(c);
  }
  return res.slice(0, 5);
}
