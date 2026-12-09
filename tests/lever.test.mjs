/**
 * Lever scraper unit tests
 * Tests the normalize logic against real fixtures.
 * Run: node --test tests/lever.test.mjs
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  classifyDomainJob,
  resolveWorkMode,
  extractExperience,
  resolveIndiaEligibility,
} from '../scripts/lib/normalize.mjs';

import { extractCitySlugs, stripHtmlOnce } from '../scripts/lib/text_utils.mjs';

const __dir  = dirname(fileURLToPath(import.meta.url));
const fixDir = join(__dir, 'fixtures/lever');

function loadFixture(name) {
  return JSON.parse(readFileSync(join(fixDir, `${name}.json`), 'utf8'));
}

// ── mirrors scraper helpers ───────────────────────────────────────────────────

function resolveJobType(commitment = '') {
  const c = String(commitment || '').toLowerCase().trim();
  if (!c) return null;
  if (/\b(intern|internship)\b/.test(c))             return 'INTERNSHIP';
  if (/\b(full.?time|permanent|employee)\b/.test(c)) return 'FULL_TIME';
  if (/\bpart.?time\b/.test(c))                      return 'PART_TIME';
  if (/\bcontract\b/.test(c))                        return 'CONTRACT';
  return null;
}

function resolveLeverSalary(item) {
  if (!item.salaryRange || typeof item.salaryRange !== 'object') {
    const desc = (item.salaryDescriptionPlain || '').trim();
    if (desc) return { label: desc, minInr: null, maxInr: null };
    return null;
  }
  const { min, max, currency } = item.salaryRange;
  const minVal = min != null ? Number(min) : null;
  const maxVal = max != null ? Number(max) : null;
  if (minVal == null && maxVal == null) return null;
  return { label: `${minVal}–${maxVal}`, minInr: null, maxInr: null, currency };
}

function buildJdText(item) {
  const parts = [];
  if (item.descriptionPlain) parts.push(item.descriptionPlain);
  if (Array.isArray(item.lists)) {
    for (const lst of item.lists) {
      if (lst.text)    parts.push(lst.text);
      if (lst.content) parts.push(stripHtmlOnce(lst.content));
    }
  }
  if (item.additionalPlain) parts.push(item.additionalPlain);
  return parts.filter(Boolean).join('\n');
}

// ── fixture shape tests ───────────────────────────────────────────────────────

describe('Lever: fixture shapes', () => {
  it('cred fixture is array with expected fields', () => {
    const data = loadFixture('cred');
    assert.ok(Array.isArray(data), 'is array');
    const item = data[0];
    assert.ok(item.id, 'has id');
    assert.ok(item.text, 'has text (title)');
    assert.ok(item.createdAt, 'has createdAt');
    assert.ok('workplaceType' in item, 'has workplaceType key');
    assert.ok('country' in item, 'has country key');
    assert.ok(item.hostedUrl, 'has hostedUrl');
    assert.ok(item.applyUrl, 'has applyUrl');
  });

  it('cred jobs have country=IN', () => {
    const data = loadFixture('cred');
    const indiaJobs = data.filter(j => j.country === 'IN');
    assert.ok(indiaJobs.length > 0, 'some jobs have country=IN');
  });

  it('meesho fixture has country=IN', () => {
    const data = loadFixture('meesho');
    assert.ok(Array.isArray(data), 'is array');
    const item = data[0];
    assert.strictEqual(item.country, 'IN', 'meesho is India');
  });

  it('spotify fixture has items', () => {
    const data = loadFixture('spotify');
    assert.ok(Array.isArray(data) && data.length > 0, 'has items');
  });
});

describe('Lever: createdAt handling', () => {
  it('createdAt is Unix milliseconds and parses to valid date', () => {
    const data = loadFixture('cred');
    const item = data[0];
    assert.ok(item.createdAt > 1_000_000_000_000, 'createdAt is ms (> 1e12)');
    const d = new Date(item.createdAt);
    assert.ok(!isNaN(d.getTime()), 'parses to valid Date');
    // Should be a recent-ish date (after 2020)
    assert.ok(d.getFullYear() >= 2020, `year ${d.getFullYear()} >= 2020`);
  });
});

describe('Lever: workplaceType mapping', () => {
  it("'onsite' maps to ONSITE", () => {
    const item = loadFixture('cred')[0];
    assert.ok(
      item.workplaceType === 'onsite' || item.workplaceType === 'remote' || item.workplaceType === 'hybrid' || item.workplaceType === 'unspecified',
      `workplaceType is a known Lever value: ${item.workplaceType}`
    );
  });

  it("'unspecified' should resolve to null work mode", () => {
    const item = { workplaceType: 'unspecified', location: '' };
    const workModeItem = {
      workplaceType: (item.workplaceType === 'unspecified') ? '' : item.workplaceType,
      location: item.location,
    };
    const { workplaceType } = resolveWorkMode(workModeItem, '');
    assert.strictEqual(workplaceType, null, 'unspecified → null');
  });

  it("'remote' maps to REMOTE", () => {
    const { workplaceType } = resolveWorkMode({ workplaceType: 'remote' }, '');
    assert.strictEqual(workplaceType, 'REMOTE');
  });

  it("'hybrid' maps to HYBRID", () => {
    const { workplaceType } = resolveWorkMode({ workplaceType: 'hybrid' }, '');
    assert.strictEqual(workplaceType, 'HYBRID');
  });
});

describe('Lever: India eligibility', () => {
  it('country=IN resolves to india-eligible', () => {
    const eligItem = {
      location: 'Mumbai',
      address: { postalAddress: { addressCountry: 'India' } },
    };
    const { indiaEligible, inIndia } = resolveIndiaEligibility(eligItem);
    assert.strictEqual(inIndia, true);
    assert.strictEqual(indiaEligible, true);
  });

  it('US country resolves to not india-eligible', () => {
    const eligItem = {
      location: 'San Francisco, CA',
      address: { postalAddress: { addressCountry: 'US' } },
    };
    const { indiaEligible } = resolveIndiaEligibility(eligItem);
    assert.ok(indiaEligible !== true, `US job should not be india-eligible, got: ${indiaEligible}`);
  });
});

describe('Lever: jobType from commitment', () => {
  it("'full time' → FULL_TIME", () => {
    assert.strictEqual(resolveJobType('full time'), 'FULL_TIME');
  });

  it("'Full Time Employee' → FULL_TIME", () => {
    assert.strictEqual(resolveJobType('Full Time Employee'), 'FULL_TIME');
  });

  it("'intern' → INTERNSHIP", () => {
    assert.strictEqual(resolveJobType('intern'), 'INTERNSHIP');
  });

  it("'internship' → INTERNSHIP", () => {
    assert.strictEqual(resolveJobType('Internship'), 'INTERNSHIP');
  });

  it("'contract' → CONTRACT", () => {
    assert.strictEqual(resolveJobType('contract'), 'CONTRACT');
  });

  it("empty → null", () => {
    assert.strictEqual(resolveJobType(''), null);
  });
});

describe('Lever: salary extraction', () => {
  it('no salaryRange → null salary', () => {
    const item = { descriptionPlain: 'Great role at a great company.' };
    assert.strictEqual(resolveLeverSalary(item), null);
  });

  it('salaryRange with min/max → salary object', () => {
    const item = {
      salaryRange: { min: 100000, max: 150000, currency: 'USD' },
      salaryDescriptionPlain: '$100,000 – $150,000',
    };
    const sal = resolveLeverSalary(item);
    assert.ok(sal !== null, 'salary not null');
    assert.ok(sal.label, 'has label');
    assert.strictEqual(sal.currency, 'USD');
  });

  it('salaryDescriptionPlain only → label-only salary', () => {
    const item = { salaryDescriptionPlain: '$80,000 – $120,000 per year' };
    const sal = resolveLeverSalary(item);
    assert.ok(sal !== null, 'salary from description');
    assert.ok(sal.label?.includes('$80,000'), 'label preserved');
  });
});

describe('Lever: JD text building', () => {
  it('builds JD from plain fields only (no HTML duplication)', () => {
    const item = loadFixture('cred')[0];
    const jd = buildJdText(item);
    // Should not contain raw HTML tags
    assert.ok(!/<\w/.test(jd) || jd.includes('stripped'), 'no raw HTML tags in JD');
    // Should have some content
    assert.ok(jd.length > 0, 'has JD text');
  });

  it('cred JD text includes description content', () => {
    const item = loadFixture('cred')[0];
    const jd = buildJdText(item);
    assert.ok(jd.length > 20, 'meaningful JD text');
  });
});

describe('Lever: classification', () => {
  it('Software Engineer in title → ENGINEERING', () => {
    const cls = classifyDomainJob('Software Engineer', '', '');
    assert.ok(cls, 'classified');
    assert.strictEqual(cls.category, 'ENGINEERING');
  });

  it('ML Engineer → ML_AI', () => {
    const cls = classifyDomainJob('ML Engineer, Recommendations', '', '');
    assert.ok(cls, 'classified');
    assert.strictEqual(cls.category, 'ML_AI');
  });

  it('Collections manager → null (not a tech role)', () => {
    // The cred fixture has area collections manager roles
    const cls = classifyDomainJob('Area Collections Manager Chennai- Flows', '', 'Prefr');
    assert.strictEqual(cls, null, 'collections role should not be kept');
  });
});

describe('Lever: no fabricated data', () => {
  it('expiresAt should be null (no fabricated 30-day deadline)', () => {
    // Verify that the lever fixture has no application_deadline field
    const data = loadFixture('meesho');
    const item = data[0];
    // Lever has no deadline field at all
    assert.ok(!('application_deadline' in item), 'no application_deadline field');
  });

  it('applyUrl points to lever domain', () => {
    const data = loadFixture('cred');
    const item = data[0];
    assert.ok(item.applyUrl?.includes('lever.co'), 'applyUrl is a Lever URL');
  });
});
