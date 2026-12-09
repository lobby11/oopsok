import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseYcDataPage, parseYcRelativeAge, normalizeYcJob } from '../scripts/scrapers/ycombinator.mjs';

describe('YC: [data-page] parsing & relative age', () => {
  it('parses Inertia data-page attribute cleanly via cheerio', () => {
    const html = '<div id="app" data-page="{&quot;component&quot;:&quot;WaasShowJobsPage&quot;,&quot;props&quot;:{&quot;jobPostings&quot;:[{&quot;id&quot;:1}]}}"></div>';
    const parsed = parseYcDataPage(html);
    assert.ok(parsed);
    assert.strictEqual(parsed.component, 'WaasShowJobsPage');
    assert.strictEqual(parsed.props.jobPostings.length, 1);
  });

  it('parses coarse and relative timestamps with confidence', () => {
    const rel = parseYcRelativeAge('2 days');
    assert.strictEqual(rel.confidence, 'relative');
    assert.ok(rel.ageMs > 0);

    const coarse = parseYcRelativeAge('about 2 months');
    assert.strictEqual(coarse.confidence, 'coarse');
    assert.ok(coarse.ageMs > 0);

    const unk = parseYcRelativeAge('');
    assert.strictEqual(unk.confidence, 'unknown');
    assert.strictEqual(unk.ageMs, null);
  });
});

describe('YC: India eligibility, work mode, and deferred JD classification', () => {
  const baseItem = {
    id: 125754,
    title: 'Software Engineer',
    url: '/companies/signoz/jobs/125754-software-engineer',
    location: 'Bengaluru, India',
    type: 'Full-time',
    skills: ['Go', 'TypeScript'],
    createdAt: '2 days',
    companyName: 'SigNoz'
  };

  it('drops US-only onsite roles even for India-focused companies', () => {
    const us = normalizeYcJob({ ...baseItem, location: 'San Francisco, CA, US' }, 'Build backend systems.', { name: 'SigNoz', indiaFocused: true });
    assert.strictEqual(us, null);
  });

  it('keeps India roles and extracts citySlug for Indian cities', () => {
    const ind = normalizeYcJob({ ...baseItem, location: 'Pune, India' }, '3+ years of backend Go experience.', { name: 'SigNoz', indiaFocused: true });
    assert.ok(ind);
    assert.strictEqual(ind.citySlug, 'pune');
    assert.strictEqual(ind.workplaceType, null);
    assert.strictEqual(ind.expiresAt, null);
    assert.ok(ind.skills.includes('Go'));
  });

  it('keeps global remote roles and rejects US-only remote', () => {
    const globalRem = normalizeYcJob({ ...baseItem, location: 'Remote (Global)' }, 'Full stack role.', null);
    assert.ok(globalRem);
    assert.strictEqual(globalRem.workplaceType, 'REMOTE');
    assert.strictEqual(globalRem.citySlug, 'remote');

    const usRem = normalizeYcJob({ ...baseItem, location: 'Remote (US only)' }, 'Full stack role.', null);
    assert.strictEqual(usRem, null);
  });

  it('uses full JD for classification and experience extraction', () => {
    const ml = normalizeYcJob(
      { ...baseItem, title: 'Machine Learning Engineer' },
      'Minimum 2-4 years of experience training LLM and PyTorch models.',
      { name: 'SigNoz', indiaFocused: true }
    );
    assert.ok(ml);
    assert.strictEqual(ml.category, 'ML_AI');
    assert.strictEqual(ml.experienceLevel, 'MID');
    assert.ok(ml.skills.includes('PyTorch'));
  });
});
