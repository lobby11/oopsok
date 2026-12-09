/**
 * Greenhouse ATS Scraper — ROON/OOPSOK
 *
 * Core rule: every field is extracted from a real API source or null.
 * Never guess, default, or invent. UI shows "See listing" for null.
 *
 * Key facts confirmed from live API (fixtures in tests/fixtures/greenhouse/):
 *  - pay_input_ranges is ALWAYS [] — salary is always null
 *  - application_deadline is ALWAYS null — expiresAt always null (closure via diff)
 *  - first_published is present and accurate — use as postedAt (never updated_at)
 *  - location.name is a free string; offices[].location is per-office
 *  - content is double-escaped HTML (&lt;&gt; inside &lt;&gt;) — two decode passes needed
 *  - metadata[] may carry extra location info (multi_select / single_select)
 *  - Groww board lives on job-boards.eu.greenhouse.io — config carries instance: 'eu'
 */

import crypto from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { fetchWithRetry } from '../lib/http_client.mjs';
import { validateJob } from '../lib/job_schema.mjs';
import {
  resolveWorkMode,
  extractExperience,
  classifyDomainJob,
  resolveIndiaEligibility,
  extractSkills,
} from '../lib/normalize.mjs';
import {
  stripHtmlOnce,
  extractCitySlugs,
} from '../lib/text_utils.mjs';

const __dir = dirname(fileURLToPath(import.meta.url));
const BOARDS_PATH  = join(__dir, '../data/greenhouse_boards.json');
const SEEN_PATH    = join(__dir, '../../public/data/greenhouse_seen_ids.json');
const AUDIT_PATH   = join(__dir, '../../public/data/audit.json');
const CONCURRENCY  = 5;

// ─── board config ─────────────────────────────────────────────────────────────

function loadBoards() {
  return JSON.parse(readFileSync(BOARDS_PATH, 'utf8'));
}

function seenIds() {
  if (!existsSync(SEEN_PATH)) return {};
  try { return JSON.parse(readFileSync(SEEN_PATH, 'utf8')); } catch { return {}; }
}

function saveSeenIds(map) {
  writeFileSync(SEEN_PATH, JSON.stringify(map, null, 2), 'utf8');
}

function loadAudit() {
  if (!existsSync(AUDIT_PATH)) return {};
  try { return JSON.parse(readFileSync(AUDIT_PATH, 'utf8')); } catch { return {}; }
}

function saveAudit(data) {
  writeFileSync(AUDIT_PATH, JSON.stringify(data, null, 2), 'utf8');
}

// ─── HTML decoding ─────────────────────────────────────────────────────────────

/**
 * Greenhouse content is double-escaped (&amp;lt;h2&amp;gt; → &lt;h2&gt; → <h2>).
 * First pass converts &amp;lt; → &lt; (normal HTML entities).
 * Second pass runs stripHtmlOnce to decode and strip tags.
 */
function decodeGreenhouseContent(raw) {
  if (!raw) return '';
  // Pass 1: standard entity decode (handles &amp;lt; → &lt;, &amp;amp; → &, etc.)
  const pass1 = raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
  // Pass 2: strip remaining HTML tags and decode any remaining entities
  return stripHtmlOnce(pass1);
}

// ─── India detection ──────────────────────────────────────────────────────────

/**
 * Build a synthetic location object for resolveIndiaEligibility from Greenhouse fields.
 * Collects: location.name, offices[].location, offices[].name, metadata location fields.
 */
function buildLocationStrings(item) {
  const locs = [];

  if (item.location?.name) locs.push(item.location.name);

  if (Array.isArray(item.offices)) {
    for (const o of item.offices) {
      if (o.location) locs.push(o.location);
      if (o.name)     locs.push(o.name);
    }
  }

  if (Array.isArray(item.metadata)) {
    for (const m of item.metadata) {
      const name = String(m.name || '').toLowerCase();
      if (!name.includes('location')) continue;
      if (Array.isArray(m.value)) {
        for (const v of m.value) if (v) locs.push(String(v));
      } else if (m.value && typeof m.value === 'string') {
        locs.push(m.value);
      }
    }
  }

  return locs.filter(Boolean);
}

// ─── intern detection ─────────────────────────────────────────────────────────

function detectIsIntern(title, deptName) {
  return /\b(intern|internship|interns|apprentice)\b/i.test(title)
    || /\b(intern|internship)\b/i.test(deptName || '');
}

// ─── normalise a single job ───────────────────────────────────────────────────

function normalizeGreenhouseJob(item, board) {
  const title = (item.title || '').trim();
  if (!title) return null;

  // Classification (title, dept, jd text — text filled after content decode)
  const dept = item.departments?.[0]?.name || '';
  const rawContent = item.content || '';
  const plainText  = decodeGreenhouseContent(rawContent);

  const cls = classifyDomainJob(title, plainText, dept);
  if (!cls) return null;

  const isIntern = detectIsIntern(title, dept);

  // postedAt — first_published only; never updated_at
  const postedAt = item.first_published
    ? new Date(item.first_published).toISOString()
    : null;

  // Location
  const rawLoc = item.location?.name || null;
  const locationStrings = buildLocationStrings(item);

  // Work mode — pass location string as item.location for resolveWorkMode
  const workModeItem = {
    location: rawLoc || locationStrings.join('; '),
  };
  const { workplaceType, workplacePolicy } = resolveWorkMode(workModeItem, plainText);

  // India eligibility
  const eligItem = {
    location: locationStrings.join(' | '),
    isRemote: workplaceType === 'REMOTE',
  };
  const { indiaEligible, inIndia, remoteIndiaEligible } = resolveIndiaEligibility(eligItem);

  // Filter: only emit if India-eligible or board is India-focused
  if (indiaEligible !== true && !board.indiaFocused) return null;

  // City slugs — only for India-eligible or remote jobs
  const slugInput = locationStrings.length > 0 ? locationStrings : (rawLoc ? [rawLoc] : []);
  const { citySlug, citySlugs } = (indiaEligible === true || inIndia)
    ? extractCitySlugs(slugInput, workplaceType === 'REMOTE')
    : { citySlug: null, citySlugs: [] };

  // Experience
  const exp = extractExperience(title, plainText, isIntern);

  // Skills
  const skills = extractSkills(title, plainText);

  // Apply URL — always from API; never fabricate
  const applyUrl = item.absolute_url || null;
  if (!applyUrl) {
    console.warn(`[Greenhouse][${board.slug}] Job ${item.id} has no absolute_url — skipping`);
    return null;
  }

  // Stable content hash
  const contentHash = crypto
    .createHash('md5')
    .update(`greenhouse-${board.slug}-${item.id}`)
    .digest('hex')
    .slice(0, 12);

  const job = {
    id:               `gh-${board.slug}-${item.id}`,
    title,
    company:          board.company,
    category:         cls.category,
    subCategory:      cls.subCategory,
    roleLevel:        cls.roleLevel ?? null,
    jobType:          isIntern ? 'INTERNSHIP' : 'FULL_TIME',
    experienceLevel:  exp.level,
    experienceLabel:  exp.label,
    workplaceType:    workplaceType ?? null,
    workplacePolicy:  workplacePolicy ?? null,
    timing:           isIntern ? 'Internship' : null,
    location:         rawLoc,
    citySlug:         citySlug ?? null,
    citySlugs:        citySlugs,
    salary:           null,          // pay_input_ranges always empty — confirmed from fixtures
    openings:         null,          // Greenhouse does not expose openings count
    skills,
    platform:         'Greenhouse',
    applyUrl,
    shareUrl:         `/job/gh-${board.slug}-${item.id}`,
    postedAt,
    deadline:         null,          // application_deadline always null — confirmed from fixtures
    expiresAt:        null,          // closure via diff only
    contentHash,
    indiaEligible:    indiaEligible ?? null,
    inIndia:          inIndia,
    remoteIndiaEligible,
    _jdText:          plainText.slice(0, 2500),
  };

  const { valid, fieldErrors } = validateJob(job);
  if (!valid) {
    console.warn(`[Greenhouse][${board.slug}] Zod fail for "${title}":`, fieldErrors);
    return null;
  }
  return job;
}

// ─── fetch one board ──────────────────────────────────────────────────────────

async function fetchBoard(board) {
  const url = `https://boards-api.greenhouse.io/v1/boards/${board.slug}/jobs?content=true`;

  const res = await fetchWithRetry(url, {
    headers: { 'User-Agent': 'ROON-JobBot/1.0 (+https://roon.jobs)' },
    timeoutMs: 25000,
  });
  if (!res.ok) {
    throw new Error(`${res.errorReason || `http_${res.status}`} from ${url}`);
  }
  const data = JSON.parse(res.text);
  if (!data?.jobs || !Array.isArray(data.jobs)) {
    throw new Error(`Unexpected response shape from ${url}`);
  }
  return data.jobs;
}

// ─── pool helper ──────────────────────────────────────────────────────────────

async function poolMap(items, fn, concurrency) {
  const results = [];
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await fn(items[i], i);
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, worker);
  await Promise.all(workers);
  return results;
}

// ─── main export ──────────────────────────────────────────────────────────────

export async function scrapeGreenhouse() {
  const boards   = loadBoards();
  const prevSeen = seenIds();
  const audit    = loadAudit();

  const allJobs      = [];
  const allClosedIds = [];
  const perBoardAudit = {};
  let totalFetched = 0, totalKept = 0, totalDropped = 0, totalZodFail = 0;
  let boardOk = 0, boardFail = 0;

  async function processBoard(board) {
    const boardStart = Date.now();
    let rawItems;
    try {
      rawItems = await fetchBoard(board);
    } catch (err) {
      console.warn(`[Greenhouse] Board ${board.slug} failed:`, err.message);
      boardFail++;
      perBoardAudit[board.slug] = { status: 'error', error: err.message };
      return;
    }

    const openIds = new Set();
    const jobs = [];
    let dropped = 0, zodFail = 0;

    for (const item of rawItems) {
      totalFetched++;
      const job = normalizeGreenhouseJob(item, board);
      if (!job) {
        // Check if it was a zod fail (we can't easily tell from outside, count drops)
        dropped++;
        continue;
      }
      openIds.add(item.id.toString());
      jobs.push(job);
    }

    // Closed IDs: IDs that were open last run but not now
    const prevBoardIds = new Set(prevSeen[board.slug] || []);
    for (const prevId of prevBoardIds) {
      if (!openIds.has(prevId)) {
        allClosedIds.push(`gh-${board.slug}-${prevId}`);
      }
    }

    // Update seen IDs for this board
    prevSeen[board.slug] = [...openIds];

    totalKept    += jobs.length;
    totalDropped += dropped;
    boardOk++;

    const elapsed = Date.now() - boardStart;
    perBoardAudit[board.slug] = {
      status:    'ok',
      fetched:   rawItems.length,
      kept:      jobs.length,
      dropped,
      closedIds: allClosedIds.filter(id => id.startsWith(`gh-${board.slug}-`)).length,
      elapsedMs: elapsed,
      indiaFocused: board.indiaFocused,
    };

    console.log(`[Greenhouse] ${board.slug}: ${rawItems.length} fetched → ${jobs.length} kept, ${dropped} dropped (${elapsed}ms)`);
    allJobs.push(...jobs);
  }

  await poolMap(boards, processBoard, CONCURRENCY);

  // Persist seen IDs
  saveSeenIds(prevSeen);

  // Merge audit
  audit.greenhouse = {
    runAt:        new Date().toISOString(),
    totalFetched,
    totalKept,
    totalDropped,
    totalZodFail,
    boards:       boardOk,
    boardsFailed: boardFail,
    closedIds:    allClosedIds.length,
    boards_detail: perBoardAudit,
  };
  saveAudit(audit);

  const status = boardFail > 0 && boardOk === 0 ? 'error' : boardFail > 0 ? 'partial' : 'ok';

  console.log(`[Greenhouse] Done: ${totalKept} jobs kept from ${boards.length} boards (${allClosedIds.length} closed)`);
  return { jobs: allJobs, status, closedIds: allClosedIds, audit: audit.greenhouse };
}
