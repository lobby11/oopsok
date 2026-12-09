/**
 * Ashby ATS Scraper
 * - Fetches official Ashby posting API with concurrency=5 & shared fetchWithRetry
 * - Zero invented defaults: unknown = null
 * - Stable identity (ashby-{companyId}-{item.id}), exact closed-job diffing, & audit.json telemetry
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { fetchWithRetry } from '../lib/http_client.mjs';
import { validateJob } from '../lib/job_schema.mjs';
import { stripHtmlOnce, extractCitySlugs } from '../lib/text_utils.mjs';
import {
  resolveWorkMode,
  resolveSalary,
  extractExperience,
  classifyDomainJob,
  resolveIndiaEligibility,
  extractSkills
} from '../lib/normalize.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const COMPANIES_PATH = path.resolve(__dirname, '../data/ashby_companies.json');
const SEEN_IDS_PATH = path.resolve(__dirname, '../../public/data/ashby_seen_ids.json');
const AUDIT_PATH = path.resolve(__dirname, '../../public/data/audit.json');

const CONCURRENCY = 5;

function mapEmploymentType(raw = '', title = '') {
  const s = String(raw || '').trim();
  if (s === 'Intern') return { jobType: 'INTERNSHIP', timing: 'Internship', isIntern: true };
  if (s === 'FullTime') return { jobType: 'FULL_TIME', timing: 'Full Time', isIntern: false };
  if (s === 'PartTime') return { jobType: 'PART_TIME', timing: 'Part Time', isIntern: false };
  if (s === 'Contract' || s === 'Temporary') return { jobType: 'CONTRACT', timing: 'Contract', isIntern: false };

  // Fallback to title only when API employmentType is missing
  if (/\b(intern|internship|interns)\b/i.test(title)) {
    return { jobType: 'INTERNSHIP', timing: 'Internship', isIntern: true };
  }
  return { jobType: null, timing: null, isIntern: false };
}

/**
 * Pure parser for a single Ashby company API payload (used in production & offline tests).
 */
export function parseAshbyCompanyJobs(company, apiData) {
  const jobs = [];
  const openIds = [];
  let validationFailed = 0;

  const rawList = Array.isArray(apiData?.jobs) ? apiData.jobs : [];
  for (const item of rawList) {
    if (!item || !item.id) continue;
    if (item.isListed === false) continue;

    openIds.push(`ash-${company.companyId}-${item.id}`);

    const title = item.title ? String(item.title).trim() : '';
    if (!title) continue;

    const plainText = item.descriptionPlain
      ? String(item.descriptionPlain).trim()
      : stripHtmlOnce(item.descriptionHtml || '');

    const classification = classifyDomainJob(title, plainText, item.department || '');
    if (!classification) continue;

    const { jobType, timing, isIntern } = mapEmploymentType(item.employmentType, title);
    const loc = item.location ? String(item.location).trim() : null;
    const workMode = resolveWorkMode(item, plainText);
    const { salary, source: salarySource } = resolveSalary(item.compensation);
    const expData = extractExperience(title, plainText, isIntern);
    const indiaInfo = resolveIndiaEligibility(item);

    const allLocs = [
      ...(loc ? [loc] : []),
      ...(Array.isArray(item.secondaryLocations) ? item.secondaryLocations.map(s => s?.location).filter(Boolean) : [])
    ];
    const { citySlug, citySlugs } = extractCitySlugs(allLocs, workMode.workplaceType === 'REMOTE');

    const contentHash = crypto
      .createHash('md5')
      .update(`ashby-${company.companyId}-${item.id}`)
      .digest('hex')
      .slice(0, 12);

    const applyUrl = item.applyUrl || item.jobUrl || `https://jobs.ashbyhq.com/${company.companyId}/${item.id}`;
    const postedAt = item.publishedAt ? String(item.publishedAt) : null;
    const jobId = `ash-${company.companyId}-${item.id}`;

    const candidate = {
      id: jobId,
      title,
      company: company.companyName,
      category: classification.category,
      subCategory: classification.subCategory,
      jobType,
      experienceLevel: expData.level,
      experienceLabel: expData.label,
      roleLevel: isIntern ? 'Intern' : (classification.roleLevel || null),
      workplaceType: workMode.workplaceType,
      workplacePolicy: workMode.workplacePolicy,
      timing,
      openings: null,
      location: loc,
      citySlug,
      citySlugs,
      salary,
      skills: extractSkills(title, item.department || ''),
      platform: 'Ashby',
      applyUrl,
      shareUrl: `/job/${jobId}`,
      postedAt,
      deadline: null,
      expiresAt: null,
      contentHash,
      indiaEligible: indiaInfo.indiaEligible,
      inIndia: indiaInfo.inIndia,
      remoteIndiaEligible: indiaInfo.remoteIndiaEligible,
      provenance: {
        workMode: workMode.source,
        salary: salarySource,
        experience: expData.source
      },
      ...(plainText ? { _jdText: plainText.slice(0, 3000) } : {})
    };

    const check = validateJob(candidate);
    if (!check.valid) {
      validationFailed++;
      console.warn(`[Ashby Validation Failed] ${company.companyId}/${item.id} (${title}): ${check.fieldErrors.join('; ')}`);
      continue;
    }

    jobs.push(check.data);
  }

  return { jobs, openIds, validationFailed };
}

function loadCompanies(customPath) {
  const p = customPath || COMPANIES_PATH;
  return JSON.parse(fs.readFileSync(p, 'utf-8'));
}

function loadPreviousSeenIds(seenPath = SEEN_IDS_PATH) {
  if (!fs.existsSync(seenPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(seenPath, 'utf-8')) || {};
  } catch (_) {
    return {};
  }
}

function saveSeenIds(map, seenPath = SEEN_IDS_PATH) {
  try {
    fs.mkdirSync(path.dirname(seenPath), { recursive: true });
    fs.writeFileSync(seenPath, JSON.stringify(map, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[Ashby] Failed saving seen IDs:', err.message);
  }
}

function writeAudit(audit, auditPath = AUDIT_PATH) {
  try {
    let existing = {};
    if (fs.existsSync(auditPath)) {
      try { existing = JSON.parse(fs.readFileSync(auditPath, 'utf-8')) || {}; } catch (_) {}
    }
    existing.ashby = audit;
    fs.mkdirSync(path.dirname(auditPath), { recursive: true });
    fs.writeFileSync(auditPath, JSON.stringify(existing, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[Ashby] Failed writing audit.json:', err.message);
  }
}

function classifyFetchError(res) {
  if (res.status === 404) return 'http_404';
  if (res.status === 429) return 'rate_limited';
  if (res.errorReason === 'timeout') return 'timeout';
  return 'error';
}

export async function scrapeAshby(options = {}) {
  const companies = options.companies || loadCompanies(options.companiesPath);
  const prevSeenByCompany = loadPreviousSeenIds(options.seenIdsPath || SEEN_IDS_PATH);
  const nextSeenByCompany = { ...prevSeenByCompany };

  const jobs = [];
  const status = {};
  const closedIds = [];
  const companyAudit = {};

  // Concurrency pool of 5
  let cursor = 0;
  async function worker() {
    while (cursor < companies.length) {
      const target = companies[cursor++];
      const url = `https://api.ashbyhq.com/posting-api/job-board/${target.companyId}?includeCompensation=true`;
      const res = await fetchWithRetry(url, {
        timeoutMs: 20000,
        retries: 2,
        retryBaseMs: 1000,
        headers: { Accept: 'application/json' }
      });

      if (!res.ok) {
        status[target.companyId] = classifyFetchError(res);
        companyAudit[target.companyId] = { status: status[target.companyId], total: 0 };
        continue;
      }

      let data;
      try {
        data = JSON.parse(res.text);
      } catch (_) {
        status[target.companyId] = 'error';
        companyAudit[target.companyId] = { status: 'error', total: 0 };
        continue;
      }

      const rawJobs = Array.isArray(data?.jobs) ? data.jobs : [];
      if (rawJobs.length === 0) {
        status[target.companyId] = 'empty';
        companyAudit[target.companyId] = { status: 'empty', total: 0 };
        continue;
      }

      status[target.companyId] = 'ok';
      const parsed = parseAshbyCompanyJobs(target, data);
      jobs.push(...parsed.jobs);

      // Diff open IDs against previous run ONLY when fetch status is 'ok'
      const prevIds = Array.isArray(prevSeenByCompany[target.companyId]) ? prevSeenByCompany[target.companyId] : [];
      const currentSet = new Set(parsed.openIds);
      for (const oldId of prevIds) {
        if (!currentSet.has(oldId)) {
          closedIds.push(oldId);
        }
      }
      nextSeenByCompany[target.companyId] = parsed.openIds;

      const cJobs = parsed.jobs;
      const pctNull = (fn) => cJobs.length ? Number(((cJobs.filter(fn).length / cJobs.length) * 100).toFixed(1)) : 0;
      companyAudit[target.companyId] = {
        status: 'ok',
        raw: rawJobs.length,
        emitted: cJobs.length,
        validationFailed: parsed.validationFailed,
        nullWorkModePct: pctNull(j => !j.workplaceType),
        nullSalaryPct: pctNull(j => !j.salary?.label),
        nullExperiencePct: pctNull(j => !j.experienceLabel),
        missingPublishedAtPct: pctNull(j => !j.postedAt)
      };
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, companies.length) }, () => worker()));

  if (!options.dryRun) {
    saveSeenIds(nextSeenByCompany, options.seenIdsPath || SEEN_IDS_PATH);
  }

  const pctTotal = (fn) => jobs.length ? Number(((jobs.filter(fn).length / jobs.length) * 100).toFixed(1)) : 0;
  const audit = {
    runAt: new Date().toISOString(),
    companiesTotal: companies.length,
    totalEmitted: jobs.length,
    closedDetected: closedIds.length,
    nullRates: {
      workModePct: pctTotal(j => !j.workplaceType),
      salaryPct: pctTotal(j => !j.salary?.label),
      experiencePct: pctTotal(j => !j.experienceLabel),
      missingPublishedAtPct: pctTotal(j => !j.postedAt)
    },
    byCompany: companyAudit
  };

  if (!options.dryRun) {
    writeAudit(audit, options.auditPath || AUDIT_PATH);
  }

  console.log(
    `📊 [Ashby Audit] emitted=${jobs.length}, closed=${closedIds.length}, ` +
    `nullWorkMode=${audit.nullRates.workModePct}%, nullSalary=${audit.nullRates.salaryPct}%, ` +
    `nullExp=${audit.nullRates.experiencePct}%, missingPublishedAt=${audit.nullRates.missingPublishedAtPct}%`
  );

  return { jobs, status, closedIds, audit };
}
