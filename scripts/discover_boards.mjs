/**
 * ATS Board Discovery Script (Ashby, Greenhouse, Lever)
 * Extracts candidate slugs from existing job URLs (Simplify/YC/Getro/jobs.json)
 * and curated Indian/global startup slugs, probes live ATS APIs, and appends
 * verified live boards with India-eligible jobs to scripts/data/*.json.
 *
 * Run: node scripts/discover_boards.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchWithRetry } from './lib/http_client.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASHBY_PATH      = path.resolve(__dirname, 'data/ashby_companies.json');
const GREENHOUSE_PATH = path.resolve(__dirname, 'data/greenhouse_boards.json');
const LEVER_PATH      = path.resolve(__dirname, 'data/lever_companies.json');
const JOBS_PATH       = path.resolve(__dirname, '../public/data/jobs.json');

const INDIA_RX = /\b(india|bengaluru|bangalore|mumbai|delhi|new delhi|noida|gurugram|gurgaon|hyderabad|pune|chennai|kolkata|ahmedabad|jaipur|kochi)\b/i;

const SEED_CANDIDATES = [
  'anthropic', 'scaleai', 'brex', 'mercury', 'deel', 'rippling', 'retool',
  'watershed', 'clay', 'loom', 'coda', 'runway', 'character', 'langchain',
  'pinecone', 'weaviate', 'baseten', 'together', 'mistral', 'browserbase',
  'e2b', 'resend', 'trigger', 'cal', 'dub', 'raycast', 'zed',
  'postman', 'browserstack', 'freshworks', 'chargebee', 'clevertap', 'moengage',
  'whatfix', 'darwinbox', 'hasura', 'appsmith', 'sprinto', 'signoz', 'headout',
  'inmobi', 'glance', 'highradius', 'rubrik', 'zenoti', 'zscaler', 'devrev',
  'observeai', 'pocketfm', 'cashfree', 'juspay', 'smallcase', 'setu', 'phonepe'
];

function extractSlugs(text = '', pattern) {
  const slugs = new Set();
  let m;
  while ((m = pattern.exec(text)) !== null) {
    slugs.add(m[1].toLowerCase());
  }
  return slugs;
}

function prettyCompanyName(slug) {
  return slug.split(/[-_]/).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

export async function discoverAshbyBoards() {
  const existing = JSON.parse(fs.readFileSync(ASHBY_PATH, 'utf-8'));
  const knownIds = new Set(existing.map(c => c.companyId.toLowerCase()));
  const candidates = new Set(SEED_CANDIDATES);

  if (fs.existsSync(JOBS_PATH)) {
    const raw = fs.readFileSync(JOBS_PATH, 'utf-8');
    for (const s of extractSlugs(raw, /jobs\.ashbyhq\.com\/([a-z0-9_-]+)/gi)) candidates.add(s);
  }

  const toTest = [...candidates].filter(s => !knownIds.has(s));
  const added = [];

  for (const slug of toTest) {
    const res = await fetchWithRetry(`https://api.ashbyhq.com/posting-api/job-board/${slug}`, { timeoutMs: 8000, retries: 1 });
    if (!res.ok) continue;
    try {
      const d = JSON.parse(res.text);
      if (Array.isArray(d?.jobs) && d.jobs.length > 0) {
        existing.push({ companyId: slug, companyName: prettyCompanyName(slug) });
        knownIds.add(slug);
        added.push({ companyId: slug, openJobs: d.jobs.length });
      }
    } catch (_) {}
  }

  if (added.length > 0) {
    fs.writeFileSync(ASHBY_PATH, JSON.stringify(existing, null, 2) + '\n', 'utf-8');
  }
  console.log(`[Ashby Discovery] Tested ${toTest.length} candidates, added ${added.length} live boards`);
  return added;
}

export async function discoverGreenhouseBoards() {
  const existing = JSON.parse(fs.readFileSync(GREENHOUSE_PATH, 'utf-8'));
  const known = new Set(existing.map(b => b.slug.toLowerCase()));
  const candidates = new Set(SEED_CANDIDATES);

  if (fs.existsSync(JOBS_PATH)) {
    const raw = fs.readFileSync(JOBS_PATH, 'utf-8');
    for (const s of extractSlugs(raw, /boards(?:-api)?\.greenhouse\.io\/(?:v1\/boards\/)?([a-z0-9_-]+)/gi)) candidates.add(s);
  }

  const toTest = [...candidates].filter(s => !known.has(s));
  const added = [];

  for (const slug of toTest) {
    const res = await fetchWithRetry(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=false`, { timeoutMs: 8000, retries: 1 });
    if (!res.ok) continue;
    try {
      const d = JSON.parse(res.text);
      const jobs = d?.jobs || [];
      const indiaCount = jobs.filter(j => INDIA_RX.test(j.location?.name || '')).length;
      if (indiaCount > 0) {
        existing.push({ slug, company: prettyCompanyName(slug), indiaFocused: indiaCount >= jobs.length * 0.4, instance: 'global' });
        known.add(slug);
        added.push({ slug, openJobs: jobs.length, indiaCount });
      }
    } catch (_) {}
  }

  if (added.length > 0) {
    fs.writeFileSync(GREENHOUSE_PATH, JSON.stringify(existing, null, 2) + '\n', 'utf-8');
  }
  console.log(`[Greenhouse Discovery] Tested ${toTest.length} candidates, added ${added.length} live India boards`);
  return added;
}

export async function discoverLeverBoards() {
  const existing = JSON.parse(fs.readFileSync(LEVER_PATH, 'utf-8'));
  const known = new Set(existing.map(c => c.slug.toLowerCase()));
  const candidates = new Set(SEED_CANDIDATES);

  if (fs.existsSync(JOBS_PATH)) {
    const raw = fs.readFileSync(JOBS_PATH, 'utf-8');
    for (const s of extractSlugs(raw, /jobs\.lever\.co\/([a-z0-9_-]+)/gi)) candidates.add(s);
  }

  const toTest = [...candidates].filter(s => !known.has(s));
  const added = [];

  for (const slug of toTest) {
    const res = await fetchWithRetry(`https://api.lever.co/v0/postings/${slug}?mode=json`, { timeoutMs: 8000, retries: 1 });
    if (!res.ok) continue;
    try {
      const d = JSON.parse(res.text);
      if (!Array.isArray(d)) continue;
      const indiaCount = d.filter(j => j.country === 'IN' || INDIA_RX.test(j.categories?.location || '')).length;
      if (indiaCount > 0) {
        existing.push({ slug, company: prettyCompanyName(slug), indiaFocused: indiaCount >= d.length * 0.4, instance: 'global' });
        known.add(slug);
        added.push({ slug, openJobs: d.length, indiaCount });
      }
    } catch (_) {}
  }

  if (added.length > 0) {
    fs.writeFileSync(LEVER_PATH, JSON.stringify(existing, null, 2) + '\n', 'utf-8');
  }
  console.log(`[Lever Discovery] Tested ${toTest.length} candidates, added ${added.length} live India boards`);
  return added;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await discoverAshbyBoards();
  await discoverGreenhouseBoards();
  await discoverLeverBoards();
}
