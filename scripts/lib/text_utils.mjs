/**
 * Shared Text, HTML, City, and Whole-Word Skill Utilities for ROON Scrapers.
 */

export function decodeHtmlEntities(str = '') {
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

/**
 * Strip HTML tags once, preserving block/line breaks for downstream regexes and summaries.
 */
export function stripHtmlOnce(html = '') {
  if (!html || typeof html !== 'string') return '';
  return decodeHtmlEntities(
    html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n+/g, '\n')
    .trim();
}

export function slugify(text = '') {
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);
}

const CITY_SLUG_RULES = [
  { slug: 'bengaluru', rx: /\b(bengaluru|bangalore)\b/i },
  { slug: 'delhi-ncr', rx: /\b(delhi|new delhi|noida|greater noida|gurgaon|gurugram|faridabad|ghaziabad|ncr)\b/i },
  { slug: 'mumbai', rx: /\b(mumbai|navi mumbai|thane)\b/i },
  { slug: 'hyderabad', rx: /\b(hyderabad|secunderabad)\b/i },
  { slug: 'pune', rx: /\bpune\b/i },
  { slug: 'chennai', rx: /\bchennai\b/i },
  { slug: 'kolkata', rx: /\bkolkata\b/i },
  { slug: 'ahmedabad', rx: /\b(ahmedabad|gandhinagar)\b/i },
  { slug: 'jaipur', rx: /\bjaipur\b/i },
  { slug: 'kochi', rx: /\b(kochi|cochin|ernakulam)\b/i },
  { slug: 'chandigarh', rx: /\b(chandigarh|mohali|panchkula)\b/i },
  { slug: 'indore', rx: /\bindore\b/i },
  { slug: 'coimbatore', rx: /\bcoimbatore\b/i },
  { slug: 'thiruvananthapuram', rx: /\b(thiruvananthapuram|trivandrum)\b/i },
  { slug: 'bhubaneswar', rx: /\bbhubaneswar\b/i },
  { slug: 'nagpur', rx: /\bnagpur\b/i },
  { slug: 'surat', rx: /\bsurat\b/i },
  { slug: 'vadodara', rx: /\b(vadodara|baroda)\b/i },
  { slug: 'lucknow', rx: /\blucknow\b/i },
  { slug: 'mysuru', rx: /\b(mysuru|mysore)\b/i },
  { slug: 'visakhapatnam', rx: /\b(visakhapatnam|vizag)\b/i },
  { slug: 'remote', rx: /\b(remote|work from home|wfh|anywhere)\b/i }
];

/**
 * Extract all matching city slugs from a multi-city location string/list.
 */
export function extractCitySlugs(locations = [], isRemote = false) {
  const list = Array.isArray(locations) ? locations : [locations];
  const matched = [];
  for (const rawLoc of list) {
    if (!rawLoc) continue;
    for (const rule of CITY_SLUG_RULES) {
      if (rule.rx.test(String(rawLoc)) && !matched.includes(rule.slug)) {
        matched.push(rule.slug);
      }
    }
  }
  if (isRemote && !matched.includes('remote')) {
    matched.push('remote');
  }
  const primary = matched[0] || (list.some(l => /\bindia\b/i.test(String(l || ''))) ? 'india' : null);
  return { citySlug: primary, citySlugs: matched };
}

const KNOWN_SKILLS = [
  { label: 'React', rx: /\breact(?:\.?js)?\b/i },
  { label: 'Next.js', rx: /\bnext\.?js\b/i },
  { label: 'TypeScript', rx: /\btypescript\b/i },
  { label: 'JavaScript', rx: /\bjavascript\b/i },
  { label: 'Node.js', rx: /\bnode\.?js\b/i },
  { label: 'Python', rx: /\bpython\b/i },
  { label: 'Java', rx: /\bjava\b/i },
  { label: 'Go', rx: /(?:\bgolang\b|(?<![a-z0-9])\bGo(?=\s*(?:,|\/|\||developer|engineer|programming|lang|\)|$))|(?<=(?:language|stack|with|using|,|\/)\s*)\bGo\b)/ },
  { label: 'C++', rx: /(?:^|[\s,;/|(])c\+\+(?=$|[\s,;/|)])/i },
  { label: 'C#', rx: /(?:^|[\s,;/|(])c#(?=$|[\s,;/|)])/i },
  { label: 'Rust', rx: /\brust\b/i },
  { label: 'SQL', rx: /\bsql\b/i },
  { label: 'PostgreSQL', rx: /\bpostgres(?:ql)?\b/i },
  { label: 'MongoDB', rx: /\bmongodb\b/i },
  { label: 'AWS', rx: /\baws\b/i },
  { label: 'Docker', rx: /\bdocker\b/i },
  { label: 'Kubernetes', rx: /\bkubernetes\b|\bk8s\b/i },
  { label: 'PyTorch', rx: /\bpytorch\b/i },
  { label: 'TensorFlow', rx: /\btensorflow\b/i },
  { label: 'LLM', rx: /\bllms?\b/i },
  { label: 'RAG', rx: /\brag\b/i },
  { label: 'Figma', rx: /\bfigma\b/i },
  { label: 'Django', rx: /\bdjango\b/i },
  { label: 'FastAPI', rx: /\bfastapi\b/i },
  { label: 'Spring Boot', rx: /\bspring\s*boot\b/i },
  { label: 'Flutter', rx: /\bflutter\b/i },
  { label: 'Kotlin', rx: /\bkotlin\b/i },
  { label: 'Swift', rx: /\bswift\b/i }
];

/**
 * Extract whole-word skills from structured skill items + plain text.
 * Prevents substring leaks like "Django" -> "Go".
 */
export function extractWholeWordSkills(apiSkills = [], text = '', maxSkills = 8) {
  const result = [];
  const seen = new Set();

  if (Array.isArray(apiSkills)) {
    for (const raw of apiSkills) {
      const name = typeof raw === 'string'
        ? raw.trim()
        : (raw?.skill_name || raw?.name || raw?.skill || '').trim();
      if (name && !seen.has(name.toLowerCase())) {
        seen.add(name.toLowerCase());
        result.push(name);
      }
    }
  }

  if (text) {
    for (const s of KNOWN_SKILLS) {
      if (s.rx.test(text) && !seen.has(s.label.toLowerCase())) {
        seen.add(s.label.toLowerCase());
        result.push(s.label);
      }
    }
  }

  return result.slice(0, maxSkills);
}
