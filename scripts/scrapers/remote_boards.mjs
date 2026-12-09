/**
 * Incremental Remote Boards Scraper (We Work Remotely, Himalayas, Working Nomads)
 * - First run for a new website: extracts postings from the last 12 hours.
 * - Subsequent runs: extracts postings from the last 1 hour.
 * - State persisted in public/data/source_windows.json (gitignored) + Supabase sync.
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
import { fetchWithRetry } from '../lib/http_client.mjs';
import { validateJob } from '../lib/job_schema.mjs';
import { classifyDomainJob, resolveIndiaEligibility } from '../lib/normalize.mjs';
import { extractWholeWordSkills } from '../lib/text_utils.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WINDOWS_PATH = path.resolve(__dirname, '../../public/data/source_windows.json');

const FIRST_RUN_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;  // 7 days on first run
const SUBSEQUENT_WINDOW_MS = 24 * 60 * 60 * 1000;    // 24 hours on subsequent runs so India-eligible remote jobs aren't missed

async function loadWindows() {
  if (isSupabaseWriteEnabled()) {
    const remote = await loadSourceWindowsFromSupabase().catch(() => null);
    if (remote && Object.keys(remote).length > 0) return remote;
  }
  if (!fs.existsSync(WINDOWS_PATH)) return {};
  try {
    return JSON.parse(fs.readFileSync(WINDOWS_PATH, 'utf-8')) || {};
  } catch {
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

function getTag(xml, tag) {
  const m = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return m ? decodeXml(m[1]) : '';
}

export async function scrapeRemoteBoards() {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const windows = await loadWindows();
  const jobs = [];
  let failedSources = 0;

  const getWindowMs = (sourceKey) => (windows[sourceKey] ? SUBSEQUENT_WINDOW_MS : FIRST_RUN_WINDOW_MS);

  const markRan = (sourceKey) => {
    if (!windows[sourceKey]) {
      windows[sourceKey] = { firstRunAt: nowIso, lastRunAt: nowIso };
    } else {
      windows[sourceKey].lastRunAt = nowIso;
    }
  };

  // 1. We Work Remotely (RSS — verified <region>, <skills>, <type>, <category> tags exist)
  try {
    const windowMs = getWindowMs('WeWorkRemotely');
    const res = await fetchWithRetry('https://weworkremotely.com/remote-jobs.rss', { timeoutMs: 15000, retries: 2 });
    if (!res.ok) throw new Error(`HTTP ${res.status} (${res.errorReason})`);

    const items = res.text.match(/<item>[\s\S]*?<\/item>/gi) || [];
    let count = 0;

    for (const itemXml of items) {
      const pubStr = getTag(itemXml, 'pubDate');
      const pubMs = pubStr ? new Date(pubStr).getTime() : NaN;
      if (isNaN(pubMs) || (now - pubMs) > windowMs || pubMs > now + 60 * 60 * 1000) continue;

      const expStr = getTag(itemXml, 'expires_at');
      const expMs = expStr ? Date.parse(expStr) : NaN;
      if (!isNaN(expMs) && expMs < now) continue; // Drop expired listing
      const deadline = !isNaN(expMs) ? new Date(expMs).toISOString() : null;

      const rawTitle = getTag(itemXml, 'title');
      const link = getTag(itemXml, 'link');
      const region = getTag(itemXml, 'region') || null;
      const categoryTag = getTag(itemXml, 'category');
      const skillsTag = getTag(itemXml, 'skills');
      const typeTag = getTag(itemXml, 'type');

      if (!rawTitle || !link) continue;

      const { indiaEligible, remoteIndiaEligible } = resolveIndiaEligibility({
        location: region || '',
        isRemote: true
      });
      if (indiaEligible === false) continue;

      const colonIdx = rawTitle.indexOf(':');
      let company = null;
      let title = rawTitle;
      if (colonIdx > 0) {
        company = rawTitle.slice(0, colonIdx).trim();
        title = rawTitle.slice(colonIdx + 1).trim();
      } else {
        console.warn(`[WeWorkRemotely] Missing ":" separator in title "${rawTitle}" — setting company=null`);
      }

      const rawSkills = skillsTag ? skillsTag.split(',').map(s => s.trim()).filter(Boolean) : [];
      const cls = classifyDomainJob(title, categoryTag, rawSkills);
      if (!cls) continue;

      const isIntern = /\b(intern|internship)\b/i.test(title) || /intern/i.test(typeTag);
      const hash = crypto.createHash('md5').update(`wwr-${link}`).digest('hex').slice(0, 12);

      const job = {
        id: `wwr-${hash}`,
        title,
        company,
        category: cls.category,
        subCategory: cls.subCategory,
        jobType: isIntern ? 'INTERNSHIP' : 'FULL_TIME',
        experienceLevel: isIntern ? 'FRESHER' : null,
        experienceLabel: isIntern ? 'Internship' : null,
        roleLevel: isIntern ? 'Intern' : null,
        workplaceType: 'REMOTE',
        workplacePolicy: 'Remote',
        timing: isIntern ? 'Internship' : 'Full Time',
        location: region,
        citySlug: 'remote',
        citySlugs: ['remote'],
        salary: null,
        openings: null,
        skills: extractWholeWordSkills(rawSkills, title, 6),
        platform: 'WeWorkRemotely',
        applyUrl: link,
        shareUrl: `/job/wwr-${hash}`,
        postedAt: new Date(pubMs).toISOString(),
        deadline,
        expiresAt: deadline,
        indiaEligible: indiaEligible ?? null,
        remoteIndiaEligible,
        contentHash: hash
      };

      const { valid } = validateJob(job);
      if (!valid) continue;
      jobs.push(job);
      count++;
    }
    markRan('WeWorkRemotely');
    console.log(`   [WeWorkRemotely] Window=${windowMs / 3600000}h -> ${count} fresh roles`);
  } catch (err) {
    failedSources++;
    console.warn('[WeWorkRemotely] Scraper notice:', err.message);
  }

  // 2. Himalayas (Public JSON API)
  try {
    const windowMs = getWindowMs('Himalayas');
    const res = await fetchWithRetry('https://himalayas.app/jobs/api?limit=50', { timeoutMs: 15000, retries: 2 });
    if (!res.ok) throw new Error(`HTTP ${res.status} (${res.errorReason})`);

    const data = JSON.parse(res.text);
    const items = data.jobs || [];
    let count = 0;

    for (const item of items) {
      const pubMs = typeof item.pubDate === 'number' ? item.pubDate * 1000 : new Date(item.pubDate).getTime();
      if (isNaN(pubMs) || (now - pubMs) > windowMs || pubMs > now + 60 * 60 * 1000) continue;

      const expMs = item.expiryDate ? item.expiryDate * 1000 : NaN;
      if (!isNaN(expMs) && expMs < now) continue; // Drop expired listing
      const deadline = !isNaN(expMs) ? new Date(expMs).toISOString() : null;

      const title = (item.title || '').trim();
      const company = (item.companyName || '').trim() || null;
      const applyUrl = item.applicationLink || item.guid;
      if (!title || !applyUrl) continue;

      const locArr = Array.isArray(item.locationRestrictions) ? item.locationRestrictions.filter(Boolean) : [];
      const locStr = locArr.length > 0 ? locArr.slice(0, 3).join(', ') : null;
      const { indiaEligible, remoteIndiaEligible } = resolveIndiaEligibility({
        location: locStr || '',
        isRemote: true
      });
      if (indiaEligible === false) continue;

      const cls = classifyDomainJob(title, '', item.categories || []);
      if (!cls) continue;

      const isIntern = /\b(intern|internship)\b/i.test(title) || /intern/i.test(item.employmentType || '');
      const hash = crypto.createHash('md5').update(`him-${applyUrl}`).digest('hex').slice(0, 12);

      let salary = null;
      if (item.minSalary && item.maxSalary && item.currency) {
        salary = { label: `${item.currency} ${Math.round(item.minSalary / 1000)}k - ${Math.round(item.maxSalary / 1000)}k`, minInr: null, maxInr: null };
      }

      const job = {
        id: `him-${hash}`,
        title,
        company,
        logoUrl: item.companyLogo || undefined,
        category: cls.category,
        subCategory: cls.subCategory,
        jobType: isIntern ? 'INTERNSHIP' : 'FULL_TIME',
        experienceLevel: isIntern ? 'FRESHER' : null,
        experienceLabel: isIntern ? 'Internship' : (Array.isArray(item.seniority) && item.seniority[0] ? item.seniority[0] : null),
        roleLevel: isIntern ? 'Intern' : null,
        workplaceType: 'REMOTE',
        workplacePolicy: 'Remote',
        timing: isIntern ? 'Internship' : 'Full Time',
        location: locStr,
        citySlug: 'remote',
        citySlugs: ['remote'],
        salary,
        openings: null,
        skills: extractWholeWordSkills(item.categories || [], title, 6),
        platform: 'Himalayas',
        applyUrl,
        shareUrl: `/job/him-${hash}`,
        postedAt: new Date(pubMs).toISOString(),
        deadline,
        expiresAt: deadline,
        indiaEligible: indiaEligible ?? null,
        remoteIndiaEligible,
        contentHash: hash
      };

      const { valid } = validateJob(job);
      if (!valid) continue;
      jobs.push(job);
      count++;
    }
    markRan('Himalayas');
    console.log(`   [Himalayas] Window=${windowMs / 3600000}h -> ${count} fresh roles`);
  } catch (err) {
    failedSources++;
    console.warn('[Himalayas] Scraper notice:', err.message);
  }

  // 3. Working Nomads (Public JSON API)
  try {
    const windowMs = getWindowMs('WorkingNomads');
    const res = await fetchWithRetry('https://www.workingnomads.com/api/exposed_jobs/', { timeoutMs: 15000, retries: 2 });
    if (!res.ok) throw new Error(`HTTP ${res.status} (${res.errorReason})`);

    const items = JSON.parse(res.text);
    let count = 0;

    if (Array.isArray(items)) {
      for (const item of items) {
        const pubMs = item.pub_date ? new Date(item.pub_date).getTime() : NaN;
        if (isNaN(pubMs) || (now - pubMs) > windowMs || pubMs > now + 60 * 60 * 1000) continue;

        const title = (item.title || '').trim();
        const company = (item.company_name || '').trim() || null;
        const applyUrl = item.url;
        if (!title || !applyUrl) continue;

        const loc = (item.location || '').trim() || null;
        const { indiaEligible, remoteIndiaEligible } = resolveIndiaEligibility({
          location: loc || '',
          isRemote: true
        });
        if (indiaEligible === false) continue;

        const rawTags = typeof item.tags === 'string' ? item.tags.split(',').map(s => s.trim()).filter(Boolean) : [];
        const cls = classifyDomainJob(title, item.category_name || '', rawTags);
        if (!cls) continue;

        const isIntern = /\b(intern|internship)\b/i.test(title);
        const hash = crypto.createHash('md5').update(`wn-${applyUrl}`).digest('hex').slice(0, 12);

        const job = {
          id: `wn-${hash}`,
          title,
          company,
          category: cls.category,
          subCategory: cls.subCategory,
          jobType: isIntern ? 'INTERNSHIP' : 'FULL_TIME',
          experienceLevel: isIntern ? 'FRESHER' : null,
          experienceLabel: isIntern ? 'Internship' : null,
          roleLevel: isIntern ? 'Intern' : null,
          workplaceType: 'REMOTE',
          workplacePolicy: 'Remote',
          timing: isIntern ? 'Internship' : 'Full Time',
          location: loc,
          citySlug: 'remote',
          citySlugs: ['remote'],
          salary: null,
          openings: null,
          skills: extractWholeWordSkills(rawTags, title, 6),
          platform: 'WorkingNomads',
          applyUrl,
          shareUrl: `/job/wn-${hash}`,
          postedAt: new Date(pubMs).toISOString(),
          deadline: null,
          expiresAt: null,
          indiaEligible: indiaEligible ?? null,
          remoteIndiaEligible,
          contentHash: hash
        };

        const { valid } = validateJob(job);
        if (!valid) continue;
        jobs.push(job);
        count++;
      }
    }
    markRan('WorkingNomads');
    console.log(`   [WorkingNomads] Window=${windowMs / 3600000}h -> ${count} fresh roles`);
  } catch (err) {
    failedSources++;
    console.warn('[WorkingNomads] Scraper notice:', err.message);
  }

  await saveWindows(windows);
  const status = failedSources === 3 ? 'error' : (failedSources > 0 ? 'partial' : 'ok');
  return { jobs, status };
}
