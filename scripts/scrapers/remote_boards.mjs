/**
 * Incremental Remote Boards Scraper (We Work Remotely, Himalayas, Working Nomads)
 * - First run for a new website: extracts postings from the last 12 hours.
 * - Subsequent runs: extracts postings from the last 1 hour.
 * - State persisted in public/data/source_windows.json (gitignored).
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  isSupabaseWriteEnabled,
  loadSourceWindowsFromSupabase,
  saveSourceWindowsToSupabase
} from '../lib/supabase.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WINDOWS_PATH = path.resolve(__dirname, '../../public/data/source_windows.json');

const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;
const ONE_HOUR_MS = 1 * 60 * 60 * 1000;

async function loadWindows() {
  if (isSupabaseWriteEnabled()) {
    const remote = await loadSourceWindowsFromSupabase().catch(() => null);
    if (remote && Object.keys(remote).length > 0) return remote;
  }
  if (!fs.existsSync(WINDOWS_PATH)) return {};
  try {
    return JSON.parse(fs.readFileSync(WINDOWS_PATH, 'utf-8')) || {};
  } catch (e) {
    return {};
  }
}

async function saveWindows(windows) {
  fs.mkdirSync(path.dirname(WINDOWS_PATH), { recursive: true });
  fs.writeFileSync(WINDOWS_PATH, JSON.stringify(windows, null, 2), 'utf-8');
  if (isSupabaseWriteEnabled()) {
    await saveSourceWindowsToSupabase(windows);
  }
}

async function fetchUrl(url, timeoutMs = 15000) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; OOPSOK/1.0)' },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.text();
}

function decodeXml(str) {
  if (!str) return '';
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function classifyRemoteRole(title, extra = '') {
  const combined = `${title} ${extra}`.toLowerCase();
  if (/sales|account executive|receptionist|nurse|teacher|customer support|telemarketer|bookkeeper|recruiter/i.test(title) && !/engineer|developer|product|design|ai|ml|data/i.test(title)) {
    return null;
  }
  if (/ai|ml|machine learning|llm|prompt engineer|data scientist|nlp|computer vision/i.test(combined)) {
    return { category: 'ML_AI', subCategory: 'AI / ML Engineer' };
  }
  if (/designer|ui\/ux|ux|product design/i.test(combined)) {
    return { category: 'DESIGN', subCategory: 'Product Designer' };
  }
  if (/product manager|product lead|apm|product owner/i.test(combined)) {
    return { category: 'PRODUCT', subCategory: 'Product Manager' };
  }
  if (/developer|engineer|software|frontend|backend|fullstack|full-stack|devops|cloud|sre|qa|mobile|ios|android|python|react|node|golang|rust/i.test(combined)) {
    return { category: 'ENGINEERING', subCategory: 'Software Engineer' };
  }
  return null;
}

function getTag(xml, tag) {
  const m = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return m ? decodeXml(m[1]) : '';
}

export async function scrapeRemoteBoards() {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const windows = await loadWindows();
  const jobs = [];

  const getWindowMs = (sourceKey) => {
    return windows[sourceKey] ? ONE_HOUR_MS : TWELVE_HOURS_MS;
  };

  const markRan = (sourceKey) => {
    if (!windows[sourceKey]) {
      windows[sourceKey] = { firstRunAt: nowIso, lastRunAt: nowIso };
    } else {
      windows[sourceKey].lastRunAt = nowIso;
    }
  };

  // 1. We Work Remotely (RSS)
  try {
    const windowMs = getWindowMs('WeWorkRemotely');
    const xml = await fetchUrl('https://weworkremotely.com/remote-jobs.rss');
    const items = xml.match(/<item>[\s\S]*?<\/item>/gi) || [];
    let count = 0;

    for (const itemXml of items) {
      const pubStr = getTag(itemXml, 'pubDate');
      const pubMs = pubStr ? new Date(pubStr).getTime() : NaN;
      if (isNaN(pubMs) || (now - pubMs) > windowMs || pubMs > now + 60 * 60 * 1000) continue;

      const rawTitle = getTag(itemXml, 'title');
      const link = getTag(itemXml, 'link');
      const region = getTag(itemXml, 'region') || 'Remote, Worldwide';
      const categoryTag = getTag(itemXml, 'category');
      const skillsTag = getTag(itemXml, 'skills');
      const typeTag = getTag(itemXml, 'type');

      if (!rawTitle || !link) continue;
      // WWR titles are usually "Company: Role Title"
      const colonIdx = rawTitle.indexOf(':');
      const company = colonIdx > 0 ? rawTitle.slice(0, colonIdx).trim() : 'Remote Employer';
      const title = colonIdx > 0 ? rawTitle.slice(colonIdx + 1).trim() : rawTitle;

      const cls = classifyRemoteRole(title, `${categoryTag} ${skillsTag}`);
      if (!cls) continue;

      const isIntern = /\bintern(ship)?\b/i.test(title) || /intern/i.test(typeTag);
      const hash = crypto.createHash('md5').update(`wwr-${company}-${title}`).digest('hex').slice(0, 12);

      jobs.push({
        id: `wwr-${hash}`,
        title,
        company,
        category: cls.category,
        subCategory: cls.subCategory,
        jobType: isIntern ? 'INTERNSHIP' : 'FULL_TIME',
        experienceLevel: isIntern ? 'FRESHER' : null,
        experienceLabel: isIntern ? 'Fresher / Intern' : null,
        workplaceType: 'REMOTE',
        location: region,
        citySlug: 'remote',
        salary: { label: null, minInr: null, maxInr: null },
        skills: skillsTag ? skillsTag.split(',').map(s => s.trim()).filter(Boolean).slice(0, 5) : [],
        platform: 'WeWorkRemotely',
        applyUrl: link,
        shareUrl: `/job/wwr-${hash}`,
        postedAt: new Date(pubMs).toISOString(),
        expiresAt: new Date(pubMs + 30 * 24 * 60 * 60 * 1000).toISOString(),
        contentHash: hash
      });
      count++;
    }
    markRan('WeWorkRemotely');
    console.log(`   [WeWorkRemotely] Window=${windowMs / 3600000}h -> ${count} fresh roles`);
  } catch (err) {
    console.warn('[WeWorkRemotely] Scraper notice:', err.message);
  }

  // 2. Himalayas (Public JSON API)
  try {
    const windowMs = getWindowMs('Himalayas');
    const raw = await fetchUrl('https://himalayas.app/jobs/api?limit=50');
    const data = JSON.parse(raw);
    const items = data.jobs || [];
    let count = 0;

    for (const item of items) {
      const pubMs = typeof item.pubDate === 'number' ? item.pubDate * 1000 : new Date(item.pubDate).getTime();
      if (isNaN(pubMs) || (now - pubMs) > windowMs || pubMs > now + 60 * 60 * 1000) continue;

      const title = (item.title || '').trim();
      const company = (item.companyName || '').trim();
      const applyUrl = item.applicationLink || item.guid;
      if (!title || !company || !applyUrl) continue;

      const cls = classifyRemoteRole(title, (item.categories || []).join(' '));
      if (!cls) continue;

      const isIntern = /\bintern(ship)?\b/i.test(title) || /intern/i.test(item.employmentType || '');
      const hash = crypto.createHash('md5').update(`him-${company}-${title}`).digest('hex').slice(0, 12);

      let salary = { label: null, minInr: null, maxInr: null };
      if (item.minSalary && item.maxSalary && item.currency) {
        salary = { label: `${item.currency} ${Math.round(item.minSalary / 1000)}k - ${Math.round(item.maxSalary / 1000)}k`, minInr: null, maxInr: null };
      }

      const locList = Array.isArray(item.locationRestrictions) && item.locationRestrictions.length > 0
        ? item.locationRestrictions.slice(0, 3).join(', ')
        : 'Remote, Worldwide';

      jobs.push({
        id: `him-${hash}`,
        title,
        company,
        logoUrl: item.companyLogo || undefined,
        category: cls.category,
        subCategory: cls.subCategory,
        jobType: isIntern ? 'INTERNSHIP' : 'FULL_TIME',
        experienceLevel: isIntern ? 'FRESHER' : null,
        experienceLabel: isIntern ? 'Fresher / Intern' : (Array.isArray(item.seniority) && item.seniority[0] ? item.seniority[0] : null),
        workplaceType: 'REMOTE',
        location: locList,
        citySlug: 'remote',
        salary,
        skills: (item.categories || []).slice(0, 5),
        platform: 'Himalayas',
        applyUrl,
        shareUrl: `/job/him-${hash}`,
        postedAt: new Date(pubMs).toISOString(),
        expiresAt: item.expiryDate ? new Date(item.expiryDate * 1000).toISOString() : new Date(pubMs + 30 * 24 * 60 * 60 * 1000).toISOString(),
        contentHash: hash
      });
      count++;
    }
    markRan('Himalayas');
    console.log(`   [Himalayas] Window=${windowMs / 3600000}h -> ${count} fresh roles`);
  } catch (err) {
    console.warn('[Himalayas] Scraper notice:', err.message);
  }

  // 3. Working Nomads (Public JSON API)
  try {
    const windowMs = getWindowMs('WorkingNomads');
    const raw = await fetchUrl('https://www.workingnomads.com/api/exposed_jobs/');
    const items = JSON.parse(raw);
    let count = 0;

    if (Array.isArray(items)) {
      for (const item of items) {
        const pubMs = item.pub_date ? new Date(item.pub_date).getTime() : NaN;
        if (isNaN(pubMs) || (now - pubMs) > windowMs || pubMs > now + 60 * 60 * 1000) continue;

        const title = (item.title || '').trim();
        const company = (item.company_name || '').trim();
        const applyUrl = item.url;
        if (!title || !company || !applyUrl) continue;

        const cls = classifyRemoteRole(title, `${item.category_name || ''} ${item.tags || ''}`);
        if (!cls) continue;

        const isIntern = /\bintern(ship)?\b/i.test(title);
        const hash = crypto.createHash('md5').update(`wn-${company}-${title}`).digest('hex').slice(0, 12);
        const skills = typeof item.tags === 'string' ? item.tags.split(',').map(s => s.trim()).filter(Boolean).slice(0, 5) : [];

        jobs.push({
          id: `wn-${hash}`,
          title,
          company,
          category: cls.category,
          subCategory: cls.subCategory,
          jobType: isIntern ? 'INTERNSHIP' : 'FULL_TIME',
          experienceLevel: isIntern ? 'FRESHER' : null,
          experienceLabel: isIntern ? 'Fresher / Intern' : null,
          workplaceType: 'REMOTE',
          location: item.location || 'Remote, Worldwide',
          citySlug: 'remote',
          salary: { label: null, minInr: null, maxInr: null },
          skills,
          platform: 'WorkingNomads',
          applyUrl,
          shareUrl: `/job/wn-${hash}`,
          postedAt: new Date(pubMs).toISOString(),
          expiresAt: new Date(pubMs + 30 * 24 * 60 * 60 * 1000).toISOString(),
          contentHash: hash
        });
        count++;
      }
    }
    markRan('WorkingNomads');
    console.log(`   [WorkingNomads] Window=${windowMs / 3600000}h -> ${count} fresh roles`);
  } catch (err) {
    console.warn('[WorkingNomads] Scraper notice:', err.message);
  }

  await saveWindows(windows);
  return jobs;
}
