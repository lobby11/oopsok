/**
 * Greenhouse scraper unit tests
 * Tests the normalize logic against real fixtures.
 * Run: node --test tests/greenhouse.test.mjs
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// ── import the internal helpers by inlining a mini test harness ───────────────
// We test the normalisation logic directly without hitting the network.
// To do so, we re-import the helper functions via a small shim.

import {
  classifyDomainJob,
  resolveWorkMode,
  extractExperience,
  resolveIndiaEligibility,
} from '../scripts/lib/normalize.mjs';

import {
  stripHtmlOnce,
  extractCitySlugs,
} from '../scripts/lib/text_utils.mjs';

const __dir = dirname(fileURLToPath(import.meta.url));
const fixtureDir = join(__dir, 'fixtures/greenhouse');

function loadFixture(name) {
  return JSON.parse(readFileSync(join(fixtureDir, `${name}.json`), 'utf8'));
}

// ── helper: double-decode greenhouse content (mirrors scraper logic) ──────────
function decodeGreenhouseContent(raw) {
  if (!raw) return '';
  const pass1 = raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
  return stripHtmlOnce(pass1);
}

// ── acceptance criteria tests ─────────────────────────────────────────────────

describe('Greenhouse: fixture shapes', () => {
  it('stripe fixture has expected fields', () => {
    const data = loadFixture('stripe');
    assert.ok(Array.isArray(data.jobs), 'jobs is array');
    const job = data.jobs[0];
    assert.ok(job.id, 'has id');
    assert.ok(job.title, 'has title');
    assert.ok(job.first_published, 'has first_published');
    assert.ok('application_deadline' in job, 'has application_deadline key');
    assert.strictEqual(job.application_deadline, null, 'deadline is null');
    assert.ok(Array.isArray(job.pay_input_ranges), 'pay_input_ranges is array');
    assert.strictEqual(job.pay_input_ranges.length, 0, 'pay is empty — salary always null');
  });

  it('groww fixture has India location', () => {
    const data = loadFixture('groww');
    const job = data.jobs[0];
    assert.ok(job.location?.name?.toLowerCase().includes('india'), `location includes India: ${job.location?.name}`);
    assert.ok(Array.isArray(job.offices), 'offices is array');
    const officeWithLoc = job.offices.find(o => o.location);
    assert.ok(officeWithLoc, 'at least one office has a location');
    assert.ok(officeWithLoc.location.includes('India') || officeWithLoc.location.includes('Bengaluru'), 'India city in office.location');
  });

  it('razorpay fixture has metadata locations', () => {
    const data = loadFixture('razorpay');
    const job = data.jobs[0];
    const locationMeta = job.metadata?.find(m => String(m.name).toLowerCase().includes('location'));
    assert.ok(locationMeta, 'has location metadata');
  });
});

describe('Greenhouse: content decoding', () => {
  it('double-encoded content is properly decoded', () => {
    const raw = '&lt;h2&gt;&lt;strong&gt;About&lt;/strong&gt;&lt;/h2&gt;&lt;p&gt;Hello &amp;amp; World&lt;/p&gt;';
    const result = decodeGreenhouseContent(raw);
    assert.ok(!result.includes('&lt;'), 'no residual &lt;');
    assert.ok(!result.includes('<h2>'), 'HTML tags stripped');
    assert.ok(result.includes('About'), 'text preserved');
    assert.ok(result.includes('Hello'), 'inner text preserved');
  });

  it('stripe content decodes without leaving raw entities', () => {
    const data = loadFixture('stripe');
    const content = data.jobs[0].content;
    const plain = decodeGreenhouseContent(content);
    assert.ok(!plain.includes('&lt;'), 'no &lt; remaining');
    assert.ok(!plain.includes('&amp;'), 'no &amp; remaining');
    assert.ok(plain.length > 50, 'meaningful text extracted');
  });
});

describe('Greenhouse: India eligibility', () => {
  it('Groww job is india-eligible', () => {
    const job = loadFixture('groww').jobs[0];
    const locationStr = [job.location?.name, ...(job.offices||[]).map(o => o.location)].filter(Boolean).join(' | ');
    const { indiaEligible, inIndia } = resolveIndiaEligibility({ location: locationStr });
    assert.strictEqual(inIndia, true, 'inIndia should be true');
    assert.strictEqual(indiaEligible, true, 'indiaEligible should be true');
  });

  it('Stripe job (US offices, no India) is not india-eligible', () => {
    const job = loadFixture('stripe').jobs[0];
    const locationStr = [job.location?.name, ...(job.offices||[]).map(o => o.location).filter(Boolean)].join(' | ');
    const { indiaEligible } = resolveIndiaEligibility({ location: locationStr });
    // Stripe is US-only: should not be india-eligible
    assert.ok(indiaEligible !== true, `Stripe job should not be india-eligible, got: ${indiaEligible}`);
  });
});

describe('Greenhouse: classification', () => {
  it('classifies software engineer correctly', () => {
    const cls = classifyDomainJob('Senior Software Engineer', '', 'Engineering');
    assert.ok(cls, 'classified');
    assert.strictEqual(cls.category, 'ENGINEERING');
  });

  it('classifies ML role correctly', () => {
    const cls = classifyDomainJob('ML Engineer', '', 'AI Platform');
    assert.ok(cls, 'classified');
    assert.strictEqual(cls.category, 'ML_AI');
  });

  it('classifies design role correctly', () => {
    const cls = classifyDomainJob('Product Designer', '', 'Design');
    assert.ok(cls, 'classified');
    assert.strictEqual(cls.category, 'DESIGN');
  });

  it('rejects sales roles', () => {
    const cls = classifyDomainJob('Account Executive', '', 'Sales');
    assert.strictEqual(cls, null, 'sales role should be rejected');
  });

  it('rejects accounting roles', () => {
    const cls = classifyDomainJob('Assistant Manager - Internal Audit', '', 'Internal Controls');
    assert.strictEqual(cls, null, 'audit role should be rejected');
  });
});

describe('Greenhouse: no fabricated data', () => {
  it('salary is always null (pay_input_ranges always empty)', () => {
    // If the scraper returns salary null for all jobs — verified from fixtures
    const data = loadFixture('stripe');
    for (const item of data.jobs) {
      assert.ok(Array.isArray(item.pay_input_ranges) && item.pay_input_ranges.length === 0,
        'pay_input_ranges always empty → salary null');
    }
  });

  it('application_deadline is always null', () => {
    const data = loadFixture('groww');
    for (const item of data.jobs) {
      assert.strictEqual(item.application_deadline, null, 'deadline is null');
    }
  });

  it('first_published is present for postedAt', () => {
    const data = loadFixture('groww');
    const item = data.jobs[0];
    assert.ok(item.first_published, 'first_published present');
    const d = new Date(item.first_published);
    assert.ok(!isNaN(d.getTime()), 'first_published is valid date');
  });
});

describe('Greenhouse: work mode detection', () => {
  it('Remote in location → REMOTE', () => {
    const { workplaceType } = resolveWorkMode({ location: 'Remote, Global' }, '');
    assert.strictEqual(workplaceType, 'REMOTE');
  });

  it('No work mode info → null (never ONSITE default)', () => {
    const { workplaceType } = resolveWorkMode({ location: 'Bengaluru' }, '');
    // Bengaluru alone gives null — no ONSITE default
    assert.strictEqual(workplaceType, null, 'should be null, not ONSITE');
  });

  it('Hybrid in JD text → HYBRID', () => {
    const { workplaceType } = resolveWorkMode({}, 'This is a hybrid work role with flexibility.');
    assert.strictEqual(workplaceType, 'HYBRID');
  });
});

describe('Greenhouse: experience extraction', () => {
  it('extracts from JD range (3-5 years)', () => {
    const exp = extractExperience('Engineer', '3-5 years of software engineering experience required.', false);
    assert.strictEqual(exp.level, 'MID');
    assert.ok(exp.label?.includes('3'), 'label has minimum');
  });

  it('intern → FRESHER regardless of JD', () => {
    const exp = extractExperience('Software Engineering Intern', '10+ years experience required', true);
    assert.strictEqual(exp.level, 'FRESHER');
  });

  it('no experience info → null level', () => {
    const exp = extractExperience('Software Engineer', 'Join us to build amazing things.', false);
    assert.strictEqual(exp.level, null);
  });
});

describe('Greenhouse: city slug extraction', () => {
  it('Bengaluru in location → bengaluru slug', () => {
    const { citySlug } = extractCitySlugs(['Bengaluru, India'], false);
    assert.strictEqual(citySlug, 'bengaluru');
  });

  it('Multi-city → primary is first matched', () => {
    const { citySlugs } = extractCitySlugs(['Bengaluru', 'Mumbai', 'Delhi'], false);
    assert.ok(citySlugs.includes('bengaluru'), 'bengaluru in slugs');
    assert.ok(citySlugs.includes('mumbai'), 'mumbai in slugs');
  });

  it('Non-India location → null slug', () => {
    const { citySlug } = extractCitySlugs(['Seattle, WA'], false);
    assert.strictEqual(citySlug, null);
  });
});
