/**
 * Unstop Jobs, Internships & Corporate Hiring Challenges Scraper
 * - Browses all open opportunities (no keyword blind spots) with sort=latest & per_page=100
 * - Persists known IDs for incremental runs (stop after 2 consecutive known-only pages)
 * - Runs a daily full sweep to catch edits and closures
 * - Emits only facts Unstop explicitly states (unknown = null; zero invented defaults)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchWithRetry, sleep } from '../lib/http_client.mjs';
import { validateJob } from '../lib/job_schema.mjs';
import { stripHtmlOnce, extractCitySlugs, extractWholeWordSkills } from '../lib/text_utils.mjs';
import { classifySoftwareDevJob } from '../lib/role_classifier.mjs';
import { classifyProductJob } from '../lib/product_classifier.mjs';
import { classifyDesignJob } from '../lib/design_classifier.mjs';
import { classifyMlAiJob } from '../lib/ml_ai_classifier.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const UNSTOP_CONFIG = {
  types: ['jobs', 'internships', 'hiring-challenges'],
  perPage: 100,
  sort: 'latest',
  maxPagesSafety: 100,
  dailyFullSweepMs: 24 * 60 * 60 * 1000,
  concurrency: 2,
  delayMs: 250,
  timeoutMs: 20000,
  seenIdsPath: path.resolve(__dirname, '../../public/data/unstop_seen_ids.json')
};

const NON_SOFTWARE_ENG_RX = /\b(civil|mechanical|electrical|electronics|ece|eee|chemical|automobile|automotive|aerospace|metallurgy|mining|textile|structural|mechatronics|instrumentation|production engineer|industrial engineer|manufacturing engineer|piping|hvac|cad|solidworks|service engineer|field engineer|npd engineer|surveyor|map evaluator|trainer|tutor|faculty|instructor|video editor)\b/i;

function parseDateMs(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const ms = new Date(raw).getTime();
  return isNaN(ms) ? null : ms;
}

export function isOpenUnstopItem(item, now = Date.now()) {
  if (!item || !item.id) return { open: false, reason: 'missing_id' };
  if (item.status && item.status !== 'LIVE') return { open: false, reason: 'status_not_live' };
  if (item.regn_open === false || item.regn_open === 0) return { open: false, reason: 'regn_closed' };
  if (item.regnRequirements?.reg_status === 'ENDED') return { open: false, reason: 'reg_ended' };

  const deadlineRaw = item.end_date || item.regnRequirements?.end_regn_dt || null;
  const deadlineMs = parseDateMs(deadlineRaw);
  if (deadlineMs !== null && deadlineMs < now) {
    return { open: false, reason: 'past_deadline' };
  }
  return { open: true, reason: null };
}

export function classifyUnstopItem(item, jdText = '') {
  const title = (item.title || '').trim();
  if (!title) return { match: null, reason: 'no_title' };

  const apiSkills = extractWholeWordSkills(item.required_skills, '');
  const skillsStr = apiSkills.join(' ');

  // Reject non-software engineering branches unless title explicitly has software/ML/product/design
  if (
    NON_SOFTWARE_ENG_RX.test(title) &&
    !/\b(software|developer|frontend|backend|fullstack|full-stack|ml|machine learning|ai|data scientist|product manager|ui\/ux|ux|product designer)\b/i.test(title)
  ) {
    return { match: null, reason: 'non_software_engineering' };
  }

  // Title decides first (pass empty skills/JD first so title takes precedence)
  const tryClassify = (t, jd, sk) => {
    const designCls = classifyDesignJob(t, jd, '');
    if (designCls) return { category: designCls.category, subCategory: designCls.subCategory, roleLevel: designCls.roleLevel };

    const mlCls = classifyMlAiJob(t, jd, '');
    if (mlCls && !mlCls.drop && (mlCls.isPrimaryMl || mlCls.role === 'data_scientist')) {
      return { category: 'ML_AI', subCategory: mlCls.subCategory, roleLevel: mlCls.roleLevel };
    }
    if (mlCls && mlCls.drop) return { drop: true };

    const prodCls = classifyProductJob(t, jd, '');
    if (prodCls && prodCls.drop) return { drop: true };
    if (prodCls) return { category: prodCls.category, subCategory: prodCls.subCategory, roleLevel: prodCls.roleLevel };

    const engCls = classifySoftwareDevJob(t, jd, sk);
    if (engCls && engCls.drop) return { drop: true };
    if (engCls) return { category: engCls.category, subCategory: engCls.subCategory, roleLevel: engCls.roleLevel };

    return null;
  };

  let res = tryClassify(title, '', []);
  if (res?.drop) return { match: null, reason: 'domain_excluded' };

  // Skills only break ties when title alone was ambiguous (do not match random JD body buzzwords)
  if (!res && apiSkills.length > 0) {
    res = tryClassify(`${title} ${skillsStr}`.trim(), '', apiSkills);
    if (res?.drop) return { match: null, reason: 'domain_excluded' };
  }

  if (!res) return { match: null, reason: 'non_target_domain' };
  return { match: res, reason: null };
}

export function parseUnstopWorkMode(jobDetail) {
  const rawType = String(jobDetail?.type || '').toLowerCase().trim();
  if (rawType === 'wfh' || rawType === 'remote') {
    return { workplaceType: 'REMOTE', workplacePolicy: 'Remote' };
  }
  if (rawType === 'hybrid') {
    return { workplaceType: 'HYBRID', workplacePolicy: 'Hybrid' };
  }
  if (rawType === 'in_office') {
    return { workplaceType: 'ONSITE', workplacePolicy: 'In-Office' };
  }
  if (rawType === 'on_field') {
    return { workplaceType: 'ONSITE', workplacePolicy: 'On-Field' };
  }
  return { workplaceType: null, workplacePolicy: null };
}

export function parseUnstopLocations(item) {
  const out = [];
  const seen = new Set();
  const pushLoc = (val) => {
    const s = String(val || '').trim();
    if (s && !seen.has(s.toLowerCase())) {
      seen.add(s.toLowerCase());
      out.push(s);
    }
  };

  if (Array.isArray(item.locations) && item.locations.length > 0) {
    for (const locObj of item.locations) {
      if (typeof locObj === 'string') {
        pushLoc(locObj);
      } else if (locObj && typeof locObj === 'object') {
        const label = locObj.city || locObj.state || locObj.country || '';
        pushLoc(label);
      }
    }
  }
  if (out.length === 0 && Array.isArray(item.jobDetail?.locations)) {
    for (const s of item.jobDetail.locations) pushLoc(s);
  }
  return out;
}

export function parseUnstopSalary(jobDetail) {
  if (!jobDetail) return { label: null, minInr: null, maxInr: null };

  if (String(jobDetail.paid_unpaid || '').toLowerCase() === 'unpaid') {
    return { label: 'Unpaid', minInr: 0, maxInr: 0 };
  }
  if (jobDetail.show_salary === 0 || jobDetail.show_salary === false || jobDetail.not_disclosed === true) {
    return { label: null, minInr: null, maxInr: null };
  }

  const minRaw = jobDetail.min_salary != null ? Number(jobDetail.min_salary) : null;
  const maxRaw = jobDetail.max_salary != null ? Number(jobDetail.max_salary) : null;
  const minVal = minRaw !== null && !isNaN(minRaw) && minRaw > 0 ? minRaw : null;
  const maxVal = maxRaw !== null && !isNaN(maxRaw) && maxRaw > 0 ? maxRaw : null;
  if (minVal === null && maxVal === null) {
    return { label: null, minInr: null, maxInr: null };
  }

  const currRaw = String(jobDetail.currency || 'INR').toLowerCase();
  const isInr = !currRaw || /rupee|inr|₹/.test(currRaw);
  const sym = isInr ? '₹' : (/usd|dollar|\$/.test(currRaw) ? '$' : (/eur|euro|€/.test(currRaw) ? '€' : `${jobDetail.currency} `));

  const payIn = String(jobDetail.pay_in || '').toLowerCase();
  const isMonthly = payIn === 'monthly' || payIn === 'month';
  const periodSuffix = isMonthly ? '/mo' : (payIn === 'annually' || payIn === 'yearly' || payIn === 'year' ? '/yr' : '');

  const fmt = (n) => (isInr ? n.toLocaleString('en-IN') : n.toLocaleString('en-US'));
  const lo = minVal ?? maxVal;
  const hi = maxVal ?? minVal;
  const label = lo !== hi ? `${sym}${fmt(lo)} - ${sym}${fmt(hi)}${periodSuffix}` : `${sym}${fmt(lo)}${periodSuffix}`;

  const mult = isMonthly ? 12 : 1;
  return {
    label,
    minInr: isInr ? lo * mult : null,
    maxInr: isInr ? hi * mult : null
  };
}

export function parseUnstopExperience(item, jdText = '') {
  const jd = item.jobDetail || {};
  const hasMin = jd.min_experience !== null && jd.min_experience !== undefined && jd.min_experience !== '';
  const hasMax = jd.max_experience !== null && jd.max_experience !== undefined && jd.max_experience !== '';

  if (hasMin || hasMax) {
    const min = hasMin ? Number(jd.min_experience) : null;
    const max = hasMax ? Number(jd.max_experience) : null;
    if ((min !== null && !isNaN(min)) || (max !== null && !isNaN(max))) {
      let label = null;
      if (min !== null && max !== null) {
        label = min === max ? `${min} yrs` : `${min}-${max} yrs`;
      } else if (min !== null) {
        label = `${min}+ yrs`;
      } else if (max !== null) {
        label = max === 0 ? '0 yrs' : `0-${max} yrs`;
      }
      const ref = min ?? 0;
      const level = ref === 0 && (max === 0 || max === null) ? 'FRESHER' : (ref >= 5 ? 'SENIOR' : (ref >= 2 ? 'MID' : 'FRESHER'));
      return { experienceLevel: level, experienceLabel: label };
    }
  }

  // Fallback to explicit regnRequirements.eligibility.experience
  const eligRaw = item.regnRequirements?.eligibility;
  if (eligRaw && typeof eligRaw === 'string') {
    try {
      const parsed = JSON.parse(eligRaw);
      if (Array.isArray(parsed.experience) && parsed.experience.length > 0 && !parsed.experience.includes('all')) {
        const nums = parsed.experience.map(s => parseInt(String(s), 10)).filter(n => !isNaN(n));
        if (nums.length > 0) {
          const lo = Math.min(...nums);
          const hi = Math.max(...nums);
          return {
            experienceLevel: lo >= 5 ? 'SENIOR' : (lo >= 2 ? 'MID' : 'FRESHER'),
            experienceLabel: lo === hi ? `${lo}+ yrs` : `${lo}-${hi} yrs`
          };
        }
      }
    } catch (_) {}
  }

  // Fallback to explicit JD text only (never title words)
  if (jdText) {
    const rangeM = jdText.match(/(?:Experience|Exp\.?)\s*[:\-\n]\s*(\d{1,2})\s*(?:-|to|–)\s*(\d{1,2})\s*(?:years?|yrs?)/i)
      || jdText.match(/(\d{1,2})\s*(?:-|to|–)\s*(\d{1,2})\s*(?:years?|yrs?)\s+(?:of\s+)?experience/i);
    if (rangeM) {
      const lo = parseInt(rangeM[1], 10);
      return {
        experienceLevel: lo >= 5 ? 'SENIOR' : (lo >= 2 ? 'MID' : 'FRESHER'),
        experienceLabel: `${rangeM[1]}-${rangeM[2]} yrs`
      };
    }
    const minM = jdText.match(/(?:Experience|Exp\.?)\s*[:\-\n]\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?)/i)
      || jdText.match(/(\d{1,2})\s*\+?\s*(?:years?|yrs?)\s+(?:of\s+)?experience/i);
    if (minM) {
      const lo = parseInt(minM[1], 10);
      return {
        experienceLevel: lo >= 5 ? 'SENIOR' : (lo >= 2 ? 'MID' : 'FRESHER'),
        experienceLabel: `${minM[1]}+ yrs`
      };
    }
  }

  return { experienceLevel: null, experienceLabel: null };
}

export function parseUnstopEligibility(item) {
  const raw = item.regnRequirements?.eligibility;
  if (!raw || typeof raw !== 'string') return null;
  try {
    const obj = JSON.parse(raw);
    const parts = [];
    if (Array.isArray(obj.sector) && obj.sector.length > 0) {
      const mapSector = { students: 'Students', fresher: 'Freshers', corporates: 'Professionals' };
      const secs = obj.sector.map(s => mapSector[String(s).toLowerCase()] || s).filter(Boolean);
      if (secs.length > 0) parts.push(secs.join(', '));
    }
    const years = [
      ...(Array.isArray(obj.fresherPassoutYearsSelected) ? obj.fresherPassoutYearsSelected : []),
      ...(Array.isArray(obj.studentPassoutYearsSelected) ? obj.studentPassoutYearsSelected : [])
    ].filter(y => y && y !== 'all');
    if (years.length > 0) {
      parts.push(`${[...new Set(years)].sort().join('/')} batch`);
    }
    return parts.length > 0 ? parts.join(' · ') : null;
  } catch (_) {
    return null;
  }
}

export function formatIstDeadline(deadlineRaw, now = Date.now()) {
  if (!deadlineRaw) return { deadline: null, deadlineText: null };
  const ms = parseDateMs(deadlineRaw);
  if (ms === null) return { deadline: null, deadlineText: null };

  const d = new Date(ms);
  const istFmt = (dt, opts) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', ...opts }).format(dt);
  const targetYmd = istFmt(d, { year: 'numeric', month: '2-digit', day: '2-digit' });
  const todayYmd = istFmt(new Date(now), { year: 'numeric', month: '2-digit', day: '2-digit' });
  const tomorrowYmd = istFmt(new Date(now + 24 * 60 * 60 * 1000), { year: 'numeric', month: '2-digit', day: '2-digit' });

  const timeStr = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  const dateDay = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' }).format(d);
  const dayName = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short' }).format(d);

  let deadlineText;
  if (targetYmd === todayYmd) {
    deadlineText = `${dateDay} · closes today (${timeStr} IST)`;
  } else if (targetYmd === tomorrowYmd) {
    deadlineText = `Tomorrow · ${dayName} ${dateDay}, ${timeStr} IST`;
  } else {
    const diffDays = Math.round((new Date(`${targetYmd}T00:00:00+05:30`).getTime() - new Date(`${todayYmd}T00:00:00+05:30`).getTime()) / (24 * 60 * 60 * 1000));
    deadlineText = diffDays > 1
      ? `In ${diffDays} days · ${dayName} ${dateDay}, ${timeStr} IST`
      : `${dayName} ${dateDay}, ${timeStr} IST`;
  }

  return { deadline: d.toISOString(), deadlineText };
}

function resolveUnstopApplyUrl(item) {
  if (item.seo_url && /^https?:\/\//i.test(item.seo_url)) {
    return item.seo_url.trim();
  }
  if (item.public_url) {
    const pu = item.public_url.trim();
    return /^https?:\/\//i.test(pu) ? pu : `https://unstop.com/${pu.replace(/^\/+/, '')}`;
  }
  return null;
}

export function mapUnstopItemToJob(item, oppType, now = Date.now()) {
  const applyUrl = resolveUnstopApplyUrl(item);
  if (!applyUrl) return { job: null, rejectReason: 'no_url' };

  const title = stripHtmlOnce(item.title || '');
  const jdText = stripHtmlOnce(item.details || '');
  const clsResult = classifyUnstopItem({ ...item, title }, jdText);
  if (!clsResult.match) {
    return { job: null, rejectReason: clsResult.reason };
  }

  const companyRaw = item.organisation?.name || (typeof item.organisation === 'string' ? item.organisation : '');
  const company = companyRaw ? stripHtmlOnce(companyRaw) : null;

  const isIntern = oppType === 'internships' || /\b(intern|internship|interns)\b/i.test(title);
  const rawTiming = String(item.jobDetail?.timing || '').toLowerCase();
  let timing = null;
  if (oppType === 'hiring-challenges') timing = 'Hiring Challenge';
  else if (isIntern) timing = 'Internship';
  else if (rawTiming === 'full_time') timing = 'Full Time';
  else if (rawTiming === 'part_time') timing = 'Part Time';
  else if (rawTiming === 'contract') timing = 'Contract';

  const jobType = oppType === 'hiring-challenges'
    ? 'HIRING_CHALLENGE'
    : (isIntern ? 'INTERNSHIP' : (timing === 'Part Time' ? 'PART_TIME' : (timing === 'Contract' ? 'CONTRACT' : (timing === 'Full Time' ? 'FULL_TIME' : null))));

  const { workplaceType, workplacePolicy } = parseUnstopWorkMode(item.jobDetail);
  const locList = parseUnstopLocations(item);
  const location = locList.length > 0 ? locList.join(', ') : null;
  const { citySlug, citySlugs } = extractCitySlugs(locList, workplaceType === 'REMOTE');

  const salary = parseUnstopSalary(item.jobDetail);
  const { experienceLevel, experienceLabel } = parseUnstopExperience(item, jdText);
  const eligibility = parseUnstopEligibility(item);

  const approvedMs = parseDateMs(item.approved_date);
  const postedAt = approvedMs !== null ? new Date(approvedMs).toISOString() : null;
  const startMs = parseDateMs(item.start_date);
  const startDate = startMs !== null ? new Date(startMs).toISOString() : null;

  const deadlineRaw = item.end_date || item.regnRequirements?.end_regn_dt || null;
  const { deadline, deadlineText } = formatIstDeadline(deadlineRaw, now);
  const expiresAt = deadline;

  const skills = extractWholeWordSkills(item.required_skills, `${title} ${jdText.slice(0, 1500)}`);
  const openingsRaw = item.jobDetail?.openings ?? item.openings ?? null;
  const openings = typeof openingsRaw === 'number' && openingsRaw > 0 ? openingsRaw : null;
  const appliedCount = typeof item.registerCount === 'number' ? item.registerCount : null;

  const candidate = {
    id: `unstop-${item.id}`,
    title,
    company,
    logoUrl: item.logoUrl2 || item.thumb || undefined,
    category: clsResult.match.category,
    subCategory: clsResult.match.subCategory,
    jobType,
    experienceLevel,
    experienceLabel,
    roleLevel: isIntern ? 'Intern' : (clsResult.match.roleLevel && clsResult.match.roleLevel !== 'Standard' ? clsResult.match.roleLevel : null),
    workplaceType,
    workplacePolicy,
    timing,
    openings,
    appliedCount,
    eligibility,
    location,
    citySlug,
    citySlugs,
    salary,
    skills,
    platform: 'Unstop',
    applyUrl,
    shareUrl: `/job/unstop-${item.id}`,
    postedAt,
    startDate,
    deadline,
    deadlineText,
    expiresAt,
    ...(jdText ? { _jdText: jdText.slice(0, 4000) } : {})
  };

  const check = validateJob(candidate);
  if (!check.valid) {
    console.warn(`[Unstop Validation Failed] id=${item.id} (${title}): ${check.fieldErrors.join('; ')}`);
    return { job: null, rejectReason: 'validation_failed' };
  }

  return { job: check.data, rejectReason: null };
}

async function fetchUnstopPage(oppType, page, cfg) {
  const url = `https://unstop.com/api/public/opportunity/search-result?opportunity=${oppType}&per_page=${cfg.perPage}&page=${page}&sort=${cfg.sort}`;
  const res = await fetchWithRetry(url, {
    timeoutMs: cfg.timeoutMs,
    retries: 2,
    retryBaseMs: 1200,
    headers: { Accept: 'application/json' }
  });
  if (!res.ok) {
    return { ok: false, status: res.status, errorReason: res.errorReason, items: [], lastPage: 0, total: 0 };
  }
  try {
    const parsed = JSON.parse(res.text);
    const data = parsed?.data || {};
    return {
      ok: true,
      status: res.status,
      errorReason: null,
      items: Array.isArray(data.data) ? data.data : [],
      lastPage: Number(data.last_page || 1),
      total: Number(data.total || 0)
    };
  } catch (err) {
    return { ok: false, status: res.status, errorReason: 'json_parse_error', items: [], lastPage: 0, total: 0 };
  }
}

function loadSeenState(seenPath) {
  if (!fs.existsSync(seenPath)) return { knownIds: new Set(), lastFullSweepAt: null };
  try {
    const raw = JSON.parse(fs.readFileSync(seenPath, 'utf-8'));
    return {
      knownIds: new Set(Array.isArray(raw.knownIds) ? raw.knownIds.map(String) : []),
      lastFullSweepAt: raw.lastFullSweepAt || null
    };
  } catch (err) {
    console.warn('[Unstop] Failed reading seen IDs file:', err.message);
    return { knownIds: new Set(), lastFullSweepAt: null };
  }
}

function saveSeenState(seenPath, knownIds, lastFullSweepAt) {
  try {
    fs.mkdirSync(path.dirname(seenPath), { recursive: true });
    fs.writeFileSync(
      seenPath,
      JSON.stringify({ lastFullSweepAt, knownIds: Array.from(knownIds) }, null, 2),
      'utf-8'
    );
  } catch (err) {
    console.warn('[Unstop] Failed saving seen IDs file:', err.message);
  }
}

export async function scrapeUnstop(options = {}) {
  const cfg = { ...UNSTOP_CONFIG, ...options };
  const now = options.now ?? Date.now();
  const seenState = loadSeenState(cfg.seenIdsPath);

  const lastSweepMs = parseDateMs(seenState.lastFullSweepAt);
  const isFullSweep = Boolean(
    options.fullSweep ||
    seenState.knownIds.size === 0 ||
    lastSweepMs === null ||
    (now - lastSweepMs) >= cfg.dailyFullSweepMs
  );

  const jobs = [];
  const seenInRun = new Set();
  let failedRequests = 0;
  let totalRequests = 0;

  const stats = {
    mode: isFullSweep ? 'full_sweep' : 'incremental',
    totalReportedByType: {},
    pagesFetchedByType: {},
    fetched: 0,
    kept: 0,
    rejectedByReason: {},
    sampleKept: [],
    sampleRejected: []
  };

  for (const oppType of cfg.types) {
    totalRequests++;
    const firstPage = await fetchUnstopPage(oppType, 1, cfg);
    if (!firstPage.ok) {
      failedRequests++;
      console.warn(`[Unstop ${oppType} p1] status=${firstPage.status} error=${firstPage.errorReason}`);
      continue;
    }

    stats.totalReportedByType[oppType] = firstPage.total;
    const maxPages = Math.min(firstPage.lastPage || 1, cfg.maxPagesSafety);
    if ((firstPage.lastPage || 0) > cfg.maxPagesSafety) {
      console.warn(`[Unstop ${oppType}] Hit safety page cap (${cfg.maxPagesSafety} of ${firstPage.lastPage} pages)`);
    }

    let consecutiveKnownPages = 0;
    let pagesFetched = 0;

    const processItems = (pageNum, status, items) => {
      pagesFetched++;
      let pageKept = 0;
      let pageNewIds = 0;
      const pageRej = {};

      for (const item of items) {
        const idStr = String(item.id || '');
        if (!idStr || seenInRun.has(idStr)) continue;
        seenInRun.add(idStr);
        stats.fetched++;

        if (!seenState.knownIds.has(idStr)) pageNewIds++;
        seenState.knownIds.add(idStr);

        const openCheck = isOpenUnstopItem(item, now);
        if (!openCheck.open) {
          pageRej[openCheck.reason] = (pageRej[openCheck.reason] || 0) + 1;
          stats.rejectedByReason[openCheck.reason] = (stats.rejectedByReason[openCheck.reason] || 0) + 1;
          if (stats.sampleRejected.length < 40) {
            stats.sampleRejected.push({ title: item.title, reason: openCheck.reason, url: resolveUnstopApplyUrl(item) });
          }
          continue;
        }

        const { job, rejectReason } = mapUnstopItemToJob(item, oppType, now);
        if (!job) {
          pageRej[rejectReason] = (pageRej[rejectReason] || 0) + 1;
          stats.rejectedByReason[rejectReason] = (stats.rejectedByReason[rejectReason] || 0) + 1;
          if (stats.sampleRejected.length < 40) {
            stats.sampleRejected.push({ title: item.title, reason: rejectReason, url: resolveUnstopApplyUrl(item) });
          }
          continue;
        }

        jobs.push(job);
        pageKept++;
        stats.kept++;
        if (stats.sampleKept.length < 40) {
          stats.sampleKept.push({ title: job.title, company: job.company, category: job.category, url: job.applyUrl });
        }
      }

      console.log(`[Unstop ${oppType} p${pageNum}] status=${status} items=${items.length} kept=${pageKept} rejected=${JSON.stringify(pageRej)}`);
      return pageNewIds === 0;
    };

    const p1AllKnown = processItems(1, firstPage.status, firstPage.items);
    if (p1AllKnown) consecutiveKnownPages++;
    else consecutiveKnownPages = 0;

    // Paginate in batches of cfg.concurrency
    let nextPage = 2;
    while (nextPage <= maxPages) {
      if (!isFullSweep && consecutiveKnownPages >= 2) {
        console.log(`[Unstop ${oppType}] Incremental stop after 2 consecutive known-only pages at page ${nextPage - 1}`);
        break;
      }

      const batchPages = [];
      for (let k = 0; k < cfg.concurrency && nextPage <= maxPages; k++) {
        batchPages.push(nextPage++);
      }

      await sleep(cfg.delayMs);
      const batchRes = await Promise.all(
        batchPages.map(async (p) => {
          totalRequests++;
          return { page: p, res: await fetchUnstopPage(oppType, p, cfg) };
        })
      );

      let shouldBreak = false;
      for (const { page, res } of batchRes) {
        if (!res.ok) {
          failedRequests++;
          console.warn(`[Unstop ${oppType} p${page}] status=${res.status} error=${res.errorReason}`);
          continue;
        }
        if (res.items.length === 0) {
          shouldBreak = true;
          break;
        }
        const allKnown = processItems(page, res.status, res.items);
        if (allKnown) consecutiveKnownPages++;
        else consecutiveKnownPages = 0;
        if (!isFullSweep && consecutiveKnownPages >= 2) {
          console.log(`[Unstop ${oppType}] Incremental stop after 2 consecutive known-only pages at page ${page}`);
          shouldBreak = true;
          break;
        }
      }
      if (shouldBreak) break;
    }

    stats.pagesFetchedByType[oppType] = pagesFetched;
  }

  const status = failedRequests === 0 ? 'ok' : (jobs.length > 0 ? 'partial' : 'failed');
  if (status !== 'failed') {
    saveSeenState(
      cfg.seenIdsPath,
      seenState.knownIds,
      isFullSweep ? new Date(now).toISOString() : seenState.lastFullSweepAt
    );
  }

  return { status, jobs, stats };
}
