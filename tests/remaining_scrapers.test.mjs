import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAmazonJob, normalizeNetflixJob, parseAmazonSeniority } from '../scripts/scrapers/maang.mjs';
import { normalizeRemotiveJob, normalizeRemoteOkJob } from '../scripts/scrapers/remote.mjs';
import { normalizeJobicyJob } from '../scripts/scrapers/jobicy.mjs';

const nowMs = Date.parse('2026-12-01T00:00:00Z');

describe('MAANG: Amazon + Netflix', () => {
  it('parses Amazon SDE I/II/III/Senior/Principal seniority and missing posted_date=null', () => {
    assert.strictEqual(parseAmazonSeniority('Software Development Engineer II').roleLevel, 'Mid-Level');
    assert.strictEqual(parseAmazonSeniority('SDE I').roleLevel, 'Entry / Junior');
    assert.strictEqual(parseAmazonSeniority('Principal Engineer').roleLevel, 'Principal');

    const job = normalizeAmazonJob({
      id_icims: '123',
      title: 'Software Development Engineer II',
      normalized_location: 'Bengaluru, Karnataka, IND',
      job_path: '/en/jobs/123',
      basic_qualifications: '3+ years of Python and AWS experience.'
    });
    assert.ok(job);
    assert.strictEqual(job.postedAt, null);
    assert.strictEqual(job.postedAtConfidence, 'unknown');
    assert.strictEqual(job.citySlug, 'bengaluru');
    assert.ok(job.skills.includes('Python'));
  });

  it('drops non-India Netflix roles (Poland/US) instead of defaulting citySlug=india', () => {
    const poland = normalizeNetflixJob({
      id: 99,
      name: 'Software Engineer',
      location: 'Poland - Remote',
      work_location_option: 'remote',
      t_create: 1795996800
    });
    assert.strictEqual(poland, null);

    const globalRem = normalizeNetflixJob({
      id: 100,
      name: 'Senior Backend Engineer',
      location: 'Remote, Worldwide',
      work_location_option: 'remote',
      t_create: 1795996800
    });
    assert.ok(globalRem);
    assert.strictEqual(globalRem.citySlug, 'remote');
    assert.strictEqual(globalRem.postedAtConfidence, 'day');
  });
});

describe('Remote: Remotive + RemoteOK', () => {
  it('filters out EU/US-only remote roles and old postings', () => {
    const eu = normalizeRemotiveJob({
      id: 1,
      title: 'Frontend Engineer',
      company_name: 'Acme',
      candidate_required_location: 'Europe, EMEA',
      publication_date: '2026-11-30T10:00:00Z',
      url: 'https://remotive.com/1'
    }, nowMs);
    assert.strictEqual(eu, null);

    const old = normalizeRemoteOkJob({
      id: 2,
      position: 'Backend Engineer',
      company: 'Acme',
      location: 'Worldwide',
      date: '2026-11-01T10:00:00Z',
      url: 'https://remoteok.com/2'
    }, nowMs);
    assert.strictEqual(old, null);

    const ok = normalizeRemoteOkJob({
      id: 3,
      position: 'Machine Learning Engineer',
      company: 'Acme',
      location: 'Worldwide',
      date: '2026-11-30T10:00:00Z',
      salary_min: 100000,
      salary_max: 140000,
      tags: ['python', 'pytorch'],
      url: 'https://remoteok.com/3'
    }, nowMs);
    assert.ok(ok);
    assert.strictEqual(ok.category, 'ML_AI');
    assert.ok(ok.salary.minInr > 0);
  });
});

describe('Jobicy', () => {
  it('rejects non-tech spam, extracts real skills, and validates pubDate', () => {
    const spam = normalizeJobicyJob({
      id: 10,
      jobTitle: 'Compliance EDD & High Risk Client Team Lead',
      companyName: 'FinCo',
      jobGeo: 'Anywhere',
      pubDate: '2026-11-30T10:00:00Z',
      url: 'https://jobicy.com/10'
    }, nowMs);
    assert.strictEqual(spam, null);

    const dev = normalizeJobicyJob({
      id: 11,
      jobTitle: 'Senior React & TypeScript Engineer',
      companyName: 'DevCo',
      jobGeo: 'Worldwide',
      pubDate: 'not-a-date',
      jobDescription: '<p>Build apps with React, TypeScript, and PostgreSQL.</p>',
      url: 'https://jobicy.com/11'
    }, nowMs);
    assert.ok(dev);
    assert.strictEqual(dev.postedAt, null);
    assert.strictEqual(dev.postedAtConfidence, 'unknown');
    assert.ok(dev.skills.includes('React'));
    assert.ok(!dev.skills.includes('Git')); // no fake hardcoded skills
  });
});
