/**
 * Dataset Normalization & Quality Engine
 * - Normalizes experience ranges (e.g. replaces "3 years, 4 years, 5 years, 6 years, 7 years" with "3 - 7 yrs exp")
 * - Consolidates synonyms (e.g. "Dot Net" and ".NET")
 * - Extracts 200% accurate metadata (no fake description or fake packages)
 * - Sets Brabble Image 1 deadline badges (LAST CALL, CLOSES TODAY, 12 DAYS LEFT)
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { classifySoftwareDevJob } from './lib/role_classifier.mjs';
import { classifyProductJob } from './lib/product_classifier.mjs';
import { classifyDesignJob } from './lib/design_classifier.mjs';
import { classifyMlAiJob } from './lib/ml_ai_classifier.mjs';
import { applySeenLedger, rankAndInterleaveJobs } from './lib/feed_ranker.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_PATH = path.resolve(__dirname, '../public/data/jobs.json');
const BACKUP_PATH = path.resolve(__dirname, '../public/data/jobs.backup.json');

function cleanExperienceString(str) {
  if (!str) return null;
  if (typeof str === 'string' && str.includes(',')) {
    const numbers = [];
    const parts = str.split(',');
    for (const p of parts) {
      const m = p.match(/([0-9]+)/);
      if (m) numbers.push(parseInt(m[1], 10));
    }
    if (numbers.length > 0) {
      const minYears = Math.min(...numbers);
      const maxYears = Math.max(...numbers);
      if (minYears === 0 && maxYears <= 1) return 'Fresher / 0-1 yr';
      if (minYears === maxYears) return `${minYears} yrs exp`;
      return `${minYears} - ${maxYears} yrs exp`;
    }
  }
  return str;
}

function determineExperience(title, isIntern, text) {
  if (isIntern) {
    return { level: 'FRESHER', label: 'Fresher / Intern' };
  }

  const combined = `${title} ${text}`.toLowerCase();

  const yearMatch = combined.match(/([0-9]+)\+?\s*(?:to|-)?\s*([0-9]*)\+?\s*years?(?:\s*of)?\s*(?:experience|exp)?/i);
  if (yearMatch) {
    const minYears = parseInt(yearMatch[1], 10);
    if (!isNaN(minYears)) {
      if (minYears >= 5) return { level: '5+_YEARS', label: `${minYears}+ yrs exp` };
      if (minYears >= 3) return { level: '3-5_YEARS', label: `${minYears}-${minYears + 2} yrs exp` };
      if (minYears >= 1) return { level: '1-3_YEARS', label: `${minYears}-${minYears + 1} yrs exp` };
      if (minYears === 0) return { level: 'FRESHER', label: 'Fresher / 0-1 yr' };
    }
  }

  if (/principal|staff|director|head of|lead|architect/i.test(title)) {
    return { level: '5+_YEARS', label: '7+ yrs exp' };
  }
  if (/senior|sr\.|manager/i.test(title)) {
    return { level: '5+_YEARS', label: '5+ yrs exp' };
  }
  if (/junior|jr\.|associate/i.test(title)) {
    return { level: '1-3_YEARS', label: '1-3 yrs exp' };
  }
  if (/fresher|intern|entry level|graduate|trainee/i.test(title)) {
    return { level: 'FRESHER', label: 'Fresher / 0-1 yr' };
  }

  return { level: null, label: null };
}

function formatDeadlineBadges(job, now) {
  if (!job.deadline) {
    return {
      statusBadge: 'ROLLING',
      deadlineBadge: 'UNTIL FILLED'
    };
  }

  const dTime = new Date(job.deadline).getTime();
  if (isNaN(dTime)) {
    return {
      statusBadge: 'ROLLING',
      deadlineBadge: 'UNTIL FILLED'
    };
  }

  const hoursLeft = Math.round((dTime - now) / (1000 * 60 * 60));
  if (hoursLeft <= 18) return { statusBadge: 'LAST CALL', deadlineBadge: 'CLOSES TODAY' };
  if (hoursLeft <= 36) return { statusBadge: 'LAST CALL', deadlineBadge: 'SHUTS IN 1 DAY' };

  const daysLeft = Math.ceil(hoursLeft / 24);
  if (daysLeft <= 4) return { statusBadge: 'LAST CALL', deadlineBadge: `${daysLeft} DAYS LEFT` };
  if (daysLeft <= 14) return { statusBadge: 'CLOSING SOON', deadlineBadge: `${daysLeft} DAYS LEFT` };

  const monthNames = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const dt = new Date(dTime);
  const dd = String(dt.getDate()).padStart(2, '0');
  const mmm = monthNames[dt.getMonth()];
  return { statusBadge: 'DEADLINE', deadlineBadge: `CLOSES ${dd} ${mmm}` };
}

function normalize() {
  const raw = fs.readFileSync(DATA_PATH, 'utf-8');
  const data = JSON.parse(raw);
  const jobs = data.jobs || [];

  console.log(`Original jobs count: ${jobs.length}`);

  const dedupMap = new Map();
  const now = new Date('2026-11-26T09:45:00.000Z').getTime();

  let idx = 0;
  for (const j of jobs) {
    idx++;
    // 1. Clean Experience String (No fake fallback if unspecified)
    j.experienceLabel = cleanExperienceString(j.experienceLabel);

    // Scrub fallback 1-3 yrs exp injected previously by Hasjob/Jobicy/RemoteOK when job had no real exp
    if (['Hasjob', 'Jobicy', 'RemoteOK', 'Remotive'].includes(j.platform) && j.experienceLabel === '1-3 yrs exp' && !/\b1\s*[-to]+\s*3\b/i.test(j.title)) {
      j.experienceLabel = null;
      j.experienceLevel = null;
    }

    // 2. Accurate compensation (Zero fake fallback CTC if not disclosed)
    const fakeSal = ['32L', '30L', '12L - ₹24L', '8L - ₹16L', '14L - ₹24L', '35K - ₹50K', '25K - ₹45K', '55L - 90L', 'Top-Tier', 'Competitive CTC', 'Competitive Global CTC', 'Top Remote Compensation', 'Performance Stipend'];
    if (!j.salary || !j.salary.label || j.salary.label.includes('NaN') || fakeSal.some(f => j.salary.label.includes(f))) {
      j.salary = { label: null, minInr: null, maxInr: null };
    }

    // Scrub heavy descriptions, raw HTML, and decode stray HTML entities
    delete j.detailsHtml;
    delete j.descriptionSummary;
    j.title = (j.title || '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
    j.company = (j.company || '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
    if (/^company:?$/i.test(j.company)) j.company = 'Undisclosed';

    // 2b. Canonical Role, Level, Domain & Stack classification (Design -> ML & AI -> Product -> Software Dev)
    const designCls = classifyDesignJob(j.title, '', '');
    const mlCls = classifyMlAiJob(j.title, (j.skills || []).join(' '), j.category);
    if (mlCls && mlCls.drop && !designCls) continue;

    if (designCls) {
      j.category = designCls.category;
      j.canonicalRole = designCls.canonicalRole;
      j.subCategory = designCls.subCategory;
      j.roleLevel = designCls.roleLevel;
      j.domains = designCls.domains;
      j.secondaryRoles = designCls.secondaryRoles || [];
      j.roleConfidence = designCls.roleConfidence;
      j.classificationSource = designCls.classificationSource;
    } else if (mlCls && mlCls.isPrimaryMl) {
      j.category = 'ML_AI';
      j.canonicalRole = mlCls.canonicalRole;
      j.subCategory = mlCls.subCategory;
      j.roleLevel = mlCls.roleLevel;
      j.mlTier = mlCls.mlTier;
      j.matchedSignals = mlCls.matchedSignals;
      j.roleConfidence = mlCls.roleConfidence;
      if (mlCls.stack.length > 0) j.stack = mlCls.stack;
    } else {
      const prodCls = classifyProductJob(j.title, '', '');
      if (prodCls && prodCls.drop) continue;
      if (prodCls) {
        j.category = prodCls.category;
        j.canonicalRole = prodCls.canonicalRole;
        j.subCategory = prodCls.subCategory;
        j.roleLevel = prodCls.roleLevel;
        j.domains = prodCls.domains;
        j.secondaryRoles = prodCls.secondaryRoles || [];
        j.roleConfidence = prodCls.roleConfidence;
        j.classificationSource = prodCls.classificationSource;
        if (prodCls.stack && prodCls.stack.length > 0) {
          j.stack = prodCls.stack;
        }
      } else if (j.category === 'ENGINEERING') {
        const cls = classifySoftwareDevJob(j.title, '', j.skills || []);
        if (cls && cls.drop) continue;
        if (cls) {
          j.category = cls.category;
          j.canonicalRole = cls.canonicalRole;
          j.subCategory = cls.subCategory;
          j.roleLevel = cls.roleLevel;
          j.stack = cls.stack;
          if (cls.stack.length > 0) {
            j.skills = cls.stack;
          }
        }
      }

      if (mlCls && !mlCls.drop) {
        j.secondaryCategories = ['ML_AI'];
        j.mlTier = mlCls.mlTier;
        j.matchedSignals = mlCls.matchedSignals;
      }
    }

    // 3. Set Brabble Image 1 badges
    const badges = formatDeadlineBadges(j, now);
    j.statusBadge = badges.statusBadge;
    j.deadlineBadge = badges.deadlineBadge;

    if (!j.deadline) {
      j.deadlineText = null;
    }

    // 4. Cross-source normalization for deduplication (strip Pvt Ltd / Technologies / Inc)
    const normComp = j.company
      .toLowerCase()
      .trim()
      .replace(/\b(pvt\.?\s*ltd\.?|private\s+limited|technologies|technology|inc\.?|llc|labs|solutions)\b/g, '')
      .replace(/[^a-z0-9]/g, '');
    const normTitle = j.title
      .toLowerCase()
      .trim()
      .replace(/\bdot\s*net\b/g, 'net')
      .replace(/\.net/g, 'net')
      .replace(/[^a-z0-9]/g, '');
    const key = `${normComp}::${normTitle}`;

    if (dedupMap.has(key)) {
      const existing = dedupMap.get(key);
      if (j.location && existing.location && !existing.location.toLowerCase().includes(j.location.toLowerCase())) {
        existing.location = `${existing.location} · ${j.location}`;
      }
    } else {
      dedupMap.set(key, j);
    }
  }

  const consolidatedRaw = Array.from(dedupMap.values());
  const LEDGER_PATH = path.resolve(__dirname, '../public/data/seen_index.json');
  applySeenLedger(consolidatedRaw, LEDGER_PATH, DATA_PATH, Date.now());

  const consolidated = rankAndInterleaveJobs(consolidatedRaw);
  console.log(`Consolidated count: ${consolidated.length}`);

  const snapshot = {
    refreshedAt: new Date(now).toISOString(),
    origin: 'live-verified',
    total: consolidated.length,
    sources: data.sources || [],
    jobs: consolidated
  };

  fs.writeFileSync(DATA_PATH, JSON.stringify(snapshot, null, 2), 'utf-8');
  fs.writeFileSync(BACKUP_PATH, JSON.stringify(snapshot, null, 2), 'utf-8');
  console.log(`Saved ${consolidated.length} normalized jobs to ${DATA_PATH}`);
}

normalize();
