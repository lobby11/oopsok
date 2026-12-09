import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSimplifyItem } from '../scripts/scrapers/simplify.mjs';

const baseItem = {
  id: 'test-123',
  active: true,
  is_visible: true,
  title: 'Software Engineer Intern - React & Python',
  company_name: 'Razorpay',
  category: 'Software Engineering',
  locations: ['Bengaluru, India'],
  url: 'https://example.com/jobs/123',
  degrees: ["Bachelor's"],
  terms: ['Summer 2026'],
  date_posted: 1775478019
};

describe('Simplify: postedAt and confidence', () => {
  it('missing date_posted yields postedAt=null and postedAtConfidence=unknown', () => {
    const item = { ...baseItem, date_posted: undefined };
    const job = normalizeSimplifyItem(item, true);
    assert.ok(job);
    assert.strictEqual(job.postedAt, null);
    assert.strictEqual(job.postedAtConfidence, 'unknown');
    assert.strictEqual(job.expiresAt, null);
  });

  it('present date_posted yields ISO date and postedAtConfidence=exact', () => {
    const job = normalizeSimplifyItem(baseItem, true);
    assert.ok(job.postedAt);
    assert.strictEqual(job.postedAtConfidence, 'exact');
  });
});

describe('Simplify: India eligibility & citySlug', () => {
  it('Indian city derives proper citySlug (e.g. bengaluru, kochi)', () => {
    const blr = normalizeSimplifyItem(baseItem, true);
    assert.strictEqual(blr.citySlug, 'bengaluru');
    assert.strictEqual(blr.indiaEligible, true);

    const kochi = normalizeSimplifyItem({ ...baseItem, locations: ['Kochi, India'] }, true);
    assert.strictEqual(kochi.citySlug, 'kochi');
  });

  it('US-only onsite job is dropped (not tagged india)', () => {
    const us = normalizeSimplifyItem({ ...baseItem, locations: ['San Francisco, CA'] }, true);
    assert.strictEqual(us, null);
  });

  it('Global remote job is kept with remote citySlug', () => {
    const rem = normalizeSimplifyItem({ ...baseItem, locations: ['Remote, Global'] }, false);
    assert.ok(rem);
    assert.strictEqual(rem.workplaceType, 'REMOTE');
    assert.strictEqual(rem.citySlug, 'remote');
  });
});

describe('Simplify: work mode & skills & classifiers', () => {
  it('detects HYBRID from locations', () => {
    const hyb = normalizeSimplifyItem({ ...baseItem, locations: ['Hyderabad, India (Hybrid)'] }, false);
    assert.ok(hyb);
    assert.strictEqual(hyb.workplaceType, 'HYBRID');
    assert.strictEqual(hyb.citySlug, 'hyderabad');
  });

  it('unknown work mode stays null (not forced ONSITE)', () => {
    const unk = normalizeSimplifyItem(baseItem, true);
    assert.strictEqual(unk.workplaceType, null);
    assert.strictEqual(unk.workplacePolicy, null);
  });

  it('extracts whole-word skills from title/category', () => {
    const job = normalizeSimplifyItem(baseItem, true);
    assert.ok(job.skills.includes('React'));
    assert.ok(job.skills.includes('Python'));
  });

  it('classifies ML, Product, and Design via shared classifiers', () => {
    const ml = normalizeSimplifyItem({ ...baseItem, title: 'Machine Learning Engineer', category: 'AI/ML/Data' }, false);
    assert.strictEqual(ml.category, 'ML_AI');

    const pm = normalizeSimplifyItem({ ...baseItem, title: 'Associate Product Manager', category: 'Product Management' }, false);
    assert.strictEqual(pm.category, 'PRODUCT');

    const des = normalizeSimplifyItem({ ...baseItem, title: 'Product Designer', category: 'UI/UX' }, false);
    assert.strictEqual(des.category, 'DESIGN');
  });
});
