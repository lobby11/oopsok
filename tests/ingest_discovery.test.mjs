import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isValidListingUrl,
  cleanExperienceString,
  normalizeCompanyForDedupe,
  mergeDuplicateJob
} from '../scripts/ingest.mjs';
import { isPlausibleJobUrl, normalizeDiscoveryCandidate, scrapeDiscovery } from '../scripts/scrapers/discovery.mjs';
import { computeRankTier } from '../scripts/lib/feed_ranker.mjs';

describe('ingest.mjs helpers', () => {
  it('validates platform-specific URLs cleanly', () => {
    assert.strictEqual(isValidListingUrl({ applyUrl: 'https://www.linkedin.com/jobs/view/123456' }), true);
    assert.strictEqual(isValidListingUrl({ applyUrl: 'https://www.ycombinator.com/companies/signoz/jobs/abc-dev' }), true);
    assert.strictEqual(isValidListingUrl({ applyUrl: 'https://www.amazon.jobs/en/jobs/12345' }), true);
    assert.strictEqual(isValidListingUrl({ applyUrl: 'https://www.amazon.jobs/' }), false);
    assert.strictEqual(isValidListingUrl({ applyUrl: 'https://www.naukri.com/job-listings-sde-123' }), true);
    assert.strictEqual(isValidListingUrl({ applyUrl: 'https://www.naukri.com/jobs' }), false);
  });

  it('normalizes hyphenated and comma-separated experience strings', () => {
    assert.strictEqual(cleanExperienceString('3-5 yrs'), '3-5 yrs');
    assert.strictEqual(cleanExperienceString('0 to 1 years'), 'Fresher / 0-1 yr');
    assert.strictEqual(cleanExperienceString('3+ yrs'), '3+ yrs');
    assert.strictEqual(cleanExperienceString('2, 4 years'), '2-4 yrs');
    assert.strictEqual(cleanExperienceString('Internship'), 'Internship');
  });

  it('strips extended company suffixes and merges incomplete duplicate fields', () => {
    assert.strictEqual(normalizeCompanyForDedupe('Acme Holdings Corp. Ltd.'), 'acme');
    assert.strictEqual(normalizeCompanyForDedupe('Beta Group LLP'), 'beta');

    const existing = { location: 'Bengaluru', salary: { label: null, minInr: null, maxInr: null }, workplaceType: null, experienceLabel: null, skills: [] };
    const incoming = { location: 'Remote', salary: { label: '₹20L', minInr: 2000000, maxInr: 2000000 }, workplaceType: 'REMOTE', workplacePolicy: 'Remote', experienceLabel: '2-4 yrs', skills: ['Python'] };
    mergeDuplicateJob(existing, incoming);
    assert.strictEqual(existing.location, 'Bengaluru · Remote');
    assert.strictEqual(existing.salary.label, '₹20L');
    assert.strictEqual(existing.workplaceType, 'REMOTE');
    assert.strictEqual(existing.experienceLabel, '2-4 yrs');
    assert.deepStrictEqual(existing.skills, ['Python']);
  });
});

describe('discovery.mjs', () => {
  it('validates plausible job URLs and normalizes discovered candidates with lower tier', async () => {
    assert.strictEqual(isPlausibleJobUrl('https://boards.greenhouse.io/razorpay/jobs/123456'), true);
    assert.strictEqual(isPlausibleJobUrl('https://boards.greenhouse.io/razorpay'), false);

    const job = normalizeDiscoveryCandidate(
      {
        title: 'Senior Backend Engineer - Greenhouse',
        link: 'https://boards.greenhouse.io/razorpay/jobs/987654',
        snippet: 'Bengaluru, India. Hybrid role with Python and Go.'
      },
      '3+ years of Python and Go backend engineering experience in Bengaluru, India.'
    );
    assert.ok(job);
    assert.strictEqual(job.platform, 'Discovered');
    assert.strictEqual(job.category, 'ENGINEERING');
    assert.strictEqual(computeRankTier(job), 6);

    const paidIndiaIntern = {
      jobType: 'INTERNSHIP',
      experienceLevel: 'FRESHER',
      inIndia: true,
      salary: { label: '₹30,000/mo', minInr: 360000, maxInr: 360000 },
      platform: 'Unstop'
    };
    assert.strictEqual(computeRankTier(paidIndiaIntern), 0);

    const unpaidIntern = { ...paidIndiaIntern, salary: { label: 'Unpaid', minInr: 0, maxInr: 0 } };
    assert.notStrictEqual(computeRankTier(unpaidIntern), 0);

    // Without API keys, scrapeDiscovery skips cleanly
    const res = await scrapeDiscovery();
    assert.strictEqual(res.status, 'skipped');
    assert.deepStrictEqual(res.jobs, []);
  });
});
