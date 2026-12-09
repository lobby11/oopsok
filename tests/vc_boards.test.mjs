import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeGetroJob, formatGetroSalary } from '../scripts/scrapers/vc_boards.mjs';

const nowSec = 1796050000;
const boardIndian = { name: '3one4 Capital', url: 'https://jobs.3one4capital.com/jobs', isIndian: true };
const boardGlobal = { name: 'General Catalyst (Global)', url: 'https://jobs.generalcatalyst.com/jobs', isIndian: false };

describe('VC Boards (Getro): normalization, age & India filter', () => {
  const baseItem = {
    id: 1001,
    title: 'Backend Engineer',
    url: 'https://example.com/job/1001',
    created_at: nowSec - 3600,
    searchable_locations: ['Bengaluru, Karnataka, India'],
    work_mode: 'hybrid',
    skills: ['Go', 'PostgreSQL'],
    organization: { name: 'WeRize', stage: 'series_c', head_count: 4 }
  };

  it('normalizes Getro snake_case and marks past-seed', () => {
    const job = normalizeGetroJob(baseItem, boardIndian, nowSec);
    assert.ok(job);
    assert.strictEqual(job.citySlug, 'bengaluru');
    assert.strictEqual(job.workplaceType, 'HYBRID');
    assert.strictEqual(job.isPastSeed, true);
    assert.strictEqual(job.expiresAt, null);
  });

  it('drops non-intern postings older than 90m, keeps internships up to 21d', () => {
    const oldGeneral = normalizeGetroJob({ ...baseItem, created_at: nowSec - 8 * 86400 }, boardIndian, nowSec);
    assert.strictEqual(oldGeneral, null);

    const openIntern = normalizeGetroJob({
      ...baseItem,
      title: 'Software Engineering Intern',
      seniority: 'internship',
      created_at: nowSec - 10 * 86400
    }, boardIndian, nowSec);
    assert.ok(openIntern);
    assert.strictEqual(openIntern.jobType, 'INTERNSHIP');
  });

  it('drops US-only onsite postings on global boards', () => {
    const us = normalizeGetroJob({ ...baseItem, searchable_locations: ['San Francisco, CA'], work_mode: 'on_site' }, boardGlobal, nowSec);
    assert.strictEqual(us, null);
  });

  it('formats Getro salary cleanly when public and returns null otherwise', () => {
    assert.strictEqual(formatGetroSalary({ compensationPublic: false }), null);
    const sal = formatGetroSalary({
      compensation_public: true,
      compensation_amount_min_cents: 20000000,
      compensation_amount_max_cents: 30000000,
      compensation_currency: 'INR',
      compensation_period: 'year'
    });
    assert.ok(sal?.label.includes('₹'));
  });
});
