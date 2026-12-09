import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseHasjobFeed } from '../scripts/scrapers/hasjob.mjs';

const nowMs = Date.parse('2026-12-01T00:00:00Z');

describe('Hasjob Atom parser', () => {
  it('filters out non-tech spam (like PG hostel ads) via shared classifiers', () => {
    const xml = `<feed>
      <entry>
        <title>Oxford Girls Hostel – Affordable Girls PG in Pune</title>
        <link href="https://hasjob.co/oxford/1"/>
        <published>2026-11-30T15:33:21Z</published>
        <location>Pune</location>
        <content type="html">&lt;p&gt;&lt;strong&gt;&lt;a href="https://x.com"&gt;oxfordhostel&lt;/a&gt;&lt;/strong&gt;&lt;br/&gt;Pune&lt;/p&gt;</content>
      </entry>
      <entry>
        <title>Senior Backend Engineer (Python, Django)</title>
        <link href="https://hasjob.co/acme/2"/>
        <published>2026-11-30T15:00:00Z</published>
        <location>Bengaluru</location>
        <content type="html">&lt;p&gt;&lt;strong&gt;&lt;a href="https://acme.in"&gt;Acme Labs&lt;/a&gt;&lt;/strong&gt;&lt;br/&gt;Bengaluru&lt;/p&gt;&lt;p&gt;3+ years of experience. ₹18-24 LPA.&lt;/p&gt;</content>
      </entry>
    </feed>`;

    const jobs = parseHasjobFeed(xml, nowMs);
    assert.strictEqual(jobs.length, 1);
    assert.strictEqual(jobs[0].company, 'Acme Labs');
    assert.strictEqual(jobs[0].companyConfidence, 'heuristic');
    assert.strictEqual(jobs[0].citySlug, 'bengaluru');
    assert.strictEqual(jobs[0].workplaceType, null);
    assert.ok(jobs[0].salary?.label.includes('18-24 LPA'));
    assert.ok(jobs[0].skills.includes('Python'));
    assert.ok(!jobs[0].skills.includes('Go')); // Django must not match Go
  });

  it('drops entries older than 7 days', () => {
    const xml = `<feed>
      <entry>
        <title>Frontend Engineer</title>
        <link href="https://hasjob.co/old/1"/>
        <published>2026-11-01T00:00:00Z</published>
        <location>Pune</location>
        <content type="html">&lt;p&gt;React role&lt;/p&gt;</content>
      </entry>
    </feed>`;
    assert.strictEqual(parseHasjobFeed(xml, nowMs).length, 0);
  });

  it('tags ML/AI roles as ML_AI instead of DATA and marks missing company as null/unknown', () => {
    const xml = `<feed>
      <entry>
        <title>Machine Learning Engineer</title>
        <link href="https://hasjob.co/anon/3"/>
        <published>2026-11-30T12:00:00Z</published>
        <location>Remote</location>
        <content type="html">&lt;p&gt;PyTorch and LLM role.&lt;/p&gt;</content>
      </entry>
    </feed>`;
    const jobs = parseHasjobFeed(xml, nowMs);
    assert.strictEqual(jobs.length, 1);
    assert.strictEqual(jobs[0].category, 'ML_AI');
    assert.strictEqual(jobs[0].company, null);
    assert.strictEqual(jobs[0].companyConfidence, 'unknown');
    assert.strictEqual(jobs[0].workplaceType, 'REMOTE');
  });
});
