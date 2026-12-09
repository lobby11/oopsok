import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAshbyCompanyJobs } from '../scripts/scrapers/ashby.mjs';
import {
  resolveWorkMode,
  resolveSalary,
  extractExperience,
  classifyDomainJob,
  resolveIndiaEligibility
} from '../scripts/lib/normalize.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIX_DIR = path.join(__dirname, 'fixtures', 'ashby');

test('Real fixtures parse with zero fabricated values and accurate salaries', () => {
  const companies = [
    { companyId: 'openai', companyName: 'OpenAI' },
    { companyId: 'sarvam', companyName: 'Sarvam AI' },
    { companyId: 'linear', companyName: 'Linear' },
    { companyId: 'ramp', companyName: 'Ramp' }
  ];

  for (const c of companies) {
    const raw = JSON.parse(fs.readFileSync(path.join(FIX_DIR, `${c.companyId}.json`), 'utf-8'));
    const { jobs, validationFailed } = parseAshbyCompanyJobs(c, raw);
    assert.equal(validationFailed, 0, `${c.companyId} should have 0 validation failures`);
    assert.ok(jobs.length > 0, `${c.companyId} should emit jobs`);

    for (const j of jobs) {
      assert.equal('appliedCount' in j, false, 'appliedCount must not exist');
      assert.equal(j.openings, null, 'openings must be null');
      assert.notEqual(j.salary?.label, 'Competitive CTC', 'No Competitive CTC placeholder');
      assert.notEqual(j.location, 'Remote, Global', 'No Remote, Global fallback');
    }

    if (c.companyId === 'openai' || c.companyId === 'ramp') {
      assert.ok(jobs.some(j => j.salary && j.salary.label && j.provenance.salary === 'api'), `${c.companyId} should extract real API salary`);
    }
    if (c.companyId === 'sarvam') {
      assert.ok(jobs.every(j => j.salary === null), 'Sarvam undisclosed salary must be null');
      assert.ok(jobs.every(j => j.indiaEligible === true), 'Sarvam India jobs must be indiaEligible=true');
    }
  }
});

test('Work mode resolves Remote, Hybrid, OnSite, and unknown as null', () => {
  assert.equal(resolveWorkMode({ workplaceType: 'Remote' }).workplaceType, 'REMOTE');
  assert.equal(resolveWorkMode({ workplaceType: 'Hybrid', isRemote: true }).workplaceType, 'HYBRID');
  assert.equal(resolveWorkMode({ workplaceType: 'OnSite' }).workplaceType, 'ONSITE');
  assert.equal(resolveWorkMode({ location: 'Bengaluru' }).workplaceType, null);
});

test('EmploymentType sets Intern vs FullTime and skips isListed=false', () => {
  const res = parseAshbyCompanyJobs(
    { companyId: 'test', companyName: 'TestCo' },
    {
      jobs: [
        { id: '1', title: 'Software Engineer', employmentType: 'Intern', isListed: true, workplaceType: 'Remote' },
        { id: '2', title: 'Software Engineer', employmentType: 'FullTime', isListed: true },
        { id: '3', title: 'Hidden Role', employmentType: 'FullTime', isListed: false }
      ]
    }
  );
  assert.equal(res.jobs.length, 2);
  assert.equal(res.jobs[0].jobType, 'INTERNSHIP');
  assert.equal(res.jobs[1].jobType, 'FULL_TIME');
  assert.equal(res.jobs[1].workplaceType, null);
});

test('India eligibility rejects US/EU-only remote and accepts India/Global remote', () => {
  assert.equal(resolveIndiaEligibility({ location: 'Europe', workplaceType: 'Remote', isRemote: true, address: { postalAddress: { addressCountry: 'European Union' } } }).indiaEligible, false);
  assert.equal(resolveIndiaEligibility({ location: 'Remote - US only', workplaceType: 'Remote', isRemote: true }).indiaEligible, false);
  assert.equal(resolveIndiaEligibility({ location: 'Remote, Anywhere', workplaceType: 'Remote', isRemote: true }).indiaEligible, true);
  assert.equal(resolveIndiaEligibility({ location: 'Bengaluru', address: { postalAddress: { addressCountry: 'India' } } }).indiaEligible, true);
  assert.equal(resolveIndiaEligibility({ location: 'San Francisco' }).indiaEligible, false);
  assert.equal(resolveIndiaEligibility({ location: '' }).indiaEligible, null);
});

test('Classification prevents ai-substring leaks, prioritizes ML/Data, and rejects Sales Engineer', () => {
  assert.equal(classifyDomainJob('ML Engineer')?.category, 'ML_AI');
  assert.equal(classifyDomainJob('Data Engineer')?.category, 'ENGINEERING');
  assert.equal(classifyDomainJob('Sales Engineer'), null);
  assert.equal(classifyDomainJob('Solutions Engineer'), null);
  assert.equal(classifyDomainJob('Email Marketing Manager'), null);
  assert.equal(classifyDomainJob('Retail Operations Associate'), null);
  assert.notEqual(classifyDomainJob('Maintain Operations Lead')?.category, 'ML_AI');
});

test('Experience parses 3-5 years range and ignores preferred/company blurb lines', () => {
  const jd = `
    About Us: We have 10 years of experience building cloud infrastructure.
    Requirements:
    - 3-5 years of experience in backend systems.
    - Nice to have: 8+ years of experience with Kubernetes.
  `;
  const exp = extractExperience('Backend Engineer', jd, false);
  assert.equal(exp.label, '3-5 yrs');
  assert.equal(exp.level, 'MID');
  assert.equal(exp.source, 'jd_text');
});

test('contentHash stays identical when title or location is edited on the same item.id', () => {
  const r1 = parseAshbyCompanyJobs({ companyId: 'openai', companyName: 'OpenAI' }, {
    jobs: [{ id: 'abc-123', title: 'Software Engineer', location: 'San Francisco', isListed: true }]
  });
  const r2 = parseAshbyCompanyJobs({ companyId: 'openai', companyName: 'OpenAI' }, {
    jobs: [{ id: 'abc-123', title: 'Senior Software Engineer', location: 'Bengaluru', isListed: true }]
  });
  assert.equal(r1.jobs[0].contentHash, r2.jobs[0].contentHash);
});
