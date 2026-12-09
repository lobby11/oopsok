/**
 * Software Development Role, Level, and Stack Classifier
 *
 * Pipeline:
 * 1. Tokenize & normalize job title (lowercase, strip noise/punctuation, expand abbreviations)
 * 2. Extract `roleLevel` separately & strip level tokens so level never pollutes role matching
 * 3. Apply negative filters & cross-category routing (PM / Program Manager -> PRODUCT; drop Sales/BizDev/Marketing)
 * 4. Match against canonical role -> alias map (ordered most-specific to general)
 * 5. Extract normalized `stack` tags independently (e.g. "React Developer" -> role=Frontend, stack=["React"])
 */

const ABBREVIATION_MAP = [
  [/\bsde\b/g, 'software development engineer'],
  [/\bswe\b/g, 'software engineer'],
  [/\bmts\b/g, 'member of technical staff'],
  [/\bfe\b/g, 'frontend'],
  [/\bbe\b/g, 'backend'],
  [/\bfs\b/g, 'fullstack'],
  [/\bsr\.?\b/g, 'senior'],
  [/\bjr\.?\b/g, 'junior'],
  [/\bappsec\b/g, 'application security'],
  [/\binfosec\b/g, 'information security'],
  [/\bsecops\b/g, 'security operations'],
  [/\bk8s\b/g, 'kubernetes'],
  [/\bml\b/g, 'machine learning'],
  [/\bqa\b/g, 'quality assurance'],
  [/\bsre\b/g, 'site reliability engineer']
];

const LEVEL_PATTERNS = [
  { level: 'Intern', regex: /\b(intern|internship|trainee|apprentice|co-op)\b/gi, stripFromRole: true },
  { level: 'Lead / Manager', regex: /\b(engineering manager|tech lead|technical lead|team lead|fractional cto|cto|vp,? head of engineering|vp of engineering|head of engineering|head of|director)\b/gi, stripFromRole: false },
  { level: 'Principal', regex: /\b(principal|distinguished|fellow|l7|l8)\b/gi, stripFromRole: true },
  { level: 'Staff', regex: /(?<!technical\s)\b(staff|l6)\b/gi, stripFromRole: true },
  { level: 'Senior', regex: /\b(senior|sde\s*3|sde\s*iii|swe\s*3|iii|l5)\b/gi, stripFromRole: true },
  { level: 'Mid', regex: /\b(mid|intermediate|sde\s*2|sde\s*ii|swe\s*2|ii|l4)\b/gi, stripFromRole: true },
  { level: 'Entry / Junior', regex: /\b(junior|entry|associate|fresher|graduate|grad|sde\s*1|sde\s*i|swe\s*1|l3)\b/gi, stripFromRole: true }
];

// Ordered from most-specific specialization to general software_developer
export const CANONICAL_ROLE_ALIASES = [
  {
    key: 'ai_ml_engineer',
    label: 'AI / ML Engineer',
    aliases: [
      'ai engineer', 'ai software engineer', 'machine learning engineer',
      'agent engine', 'agentic ai', 'agentic products', 'agent verticals',
      'ai agents', 'ai researcher', 'frontier research', 'llm engineer',
      'ai solutions engineer', 'applied ai engineer'
    ]
  },
  {
    key: 'security',
    label: 'Security Engineer',
    aliases: [
      'security engineer', 'application security', 'information security',
      'security operations', 'offensive security', 'threat research',
      'security assurance', 'security incident response', 'sirt',
      'cryptography engineer', 'cybersecurity', 'security'
    ]
  },
  {
    key: 'data_engineer',
    label: 'Data Engineer',
    aliases: [
      'data engineer', 'analytics engineer', 'data platform engineer',
      'etl engineer', 'data infrastructure engineer'
    ]
  },
  {
    key: 'devops_sre',
    label: 'DevOps / SRE',
    aliases: [
      'devops', 'site reliability engineer', 'platform engineer',
      'cloud engineer', 'infrastructure engineer', 'control plane',
      'release engineer', 'build engineer', 'kubernetes engineer'
    ]
  },
  {
    key: 'mobile',
    label: 'Mobile Developer',
    aliases: [
      'mobile developer', 'mobile engineer', 'android developer', 'android engineer',
      'ios developer', 'ios engineer', 'flutter developer', 'react native developer',
      'swift developer', 'kotlin developer', 'ios', 'android'
    ]
  },
  {
    key: 'fullstack',
    label: 'Full Stack',
    aliases: [
      'fullstack', 'full stack', 'full stack developer', 'full stack engineer',
      'fullstack developer', 'fullstack engineer'
    ]
  },
  {
    key: 'frontend',
    label: 'Frontend',
    aliases: [
      'frontend', 'front end', 'ui engineer', 'ui developer',
      'web engineer', 'web developer', 'react developer', 'react engineer',
      'angular developer', 'vue developer', 'wordpress theme'
    ]
  },
  {
    key: 'backend',
    label: 'Backend',
    aliases: [
      'backend', 'back end', 'server engineer', 'api engineer',
      'distributed systems', 'systems engineer', 'sandbox platform',
      'performance enablement', 'java developer', 'golang developer',
      'python developer', 'node developer', 'java angular developer'
    ]
  },
  {
    key: 'qa_sdet',
    label: 'QA / SDET',
    aliases: [
      'quality assurance', 'sdet', 'test automation', 'qa engineer',
      'automation engineer', 'qa tester', 'software test engineer'
    ]
  },
  {
    key: 'embedded_iot',
    label: 'Embedded / IoT',
    aliases: [
      'embedded', 'firmware', 'iot', 'linux field engineer', 'embedded linux'
    ]
  },
  {
    key: 'founding_engineer',
    label: 'Founding Engineer',
    aliases: ['founding engineer', 'founding software engineer']
  },
  {
    key: 'product_engineer',
    label: 'Product Engineer',
    aliases: ['product engineer']
  },
  {
    key: 'software_developer',
    label: 'Software Developer',
    aliases: [
      'software engineer', 'software engineering', 'software developer', 'software development engineer',
      'application developer', 'application development', 'member of technical staff',
      'forward deployed engineer', 'forward deployed engineering', 'field engineering',
      'solutions engineer', 'solutions architect', 'cx platform engineer',
      'engineering manager', 'head of engineering', 'software development',
      'technical lead', 'tech lead', 'fractional cto', 'programmer', 'software craftsperson'
    ]
  }
];

const STACK_ALIAS_MAP = [
  { tag: 'React', patterns: [/\breact(?:\.?js)?\b/i] },
  { tag: 'TypeScript', patterns: [/\btypescript\b/i, /\bts\b/i] },
  { tag: 'JavaScript', patterns: [/\bjavascript\b/i, /\bjs\b/i] },
  { tag: 'Next.js', patterns: [/\bnext\.?js\b/i] },
  { tag: 'Node.js', patterns: [/\bnode\.?js\b/i] },
  { tag: 'Angular', patterns: [/\bangular\b/i] },
  { tag: 'Vue', patterns: [/\bvue(?:\.?js)?\b/i] },
  { tag: 'Python', patterns: [/\bpython\b/i] },
  { tag: 'Go', patterns: [/\bgo\b/i, /\bgolang\b/i] },
  { tag: 'Java', patterns: [/\bjava\b/i] },
  { tag: 'C++', patterns: [/c\+\+/i] },
  { tag: 'Rust', patterns: [/\brust\b/i] },
  { tag: '.NET', patterns: [/\.net\b/i, /\bdotnet\b/i] },
  { tag: 'Kubernetes', patterns: [/\bkubernetes\b/i, /\bk8s\b/i] },
  { tag: 'Docker', patterns: [/\bdocker\b/i] },
  { tag: 'AWS', patterns: [/\baws\b/i] },
  { tag: 'Azure', patterns: [/\bazure\b/i] },
  { tag: 'GCP', patterns: [/\bgcp\b/i, /\bgoogle cloud(?: platform)?\b/i] },
  { tag: 'PostgreSQL', patterns: [/\bpostgres(?:ql)?\b/i] },
  { tag: 'GraphQL', patterns: [/\bgraphql\b/i] },
  { tag: 'Ruby', patterns: [/\bruby\b/i, /\brails\b/i] },
  { tag: 'Android', patterns: [/\bandroid\b/i] },
  { tag: 'iOS', patterns: [/\bios\b/i, /\bswift\b/i] },
  { tag: 'Flutter', patterns: [/\bflutter\b/i] },
  { tag: 'Linux', patterns: [/\blinux\b/i] },
  { tag: 'WordPress', patterns: [/\bwordpress\b/i] },
  { tag: 'AI / LLM', patterns: [/\b(ai agents?|agentic ai|llm|machine learning|generative ai|ai)\b/i] },
  { tag: 'Distributed Systems', patterns: [/\bdistributed systems\b/i, /\bmicroservices\b/i] }
];

/**
 * Normalize a job title by stripping boilerplate/punctuation and expanding abbreviations.
 */
export function normalizeTitle(rawTitle) {
  if (!rawTitle || typeof rawTitle !== 'string') return '';

  let t = rawTitle.toLowerCase();
  // Strip gender markers like (f/m/d), (m/f/d), numeric ID prefixes like "1198 - "
  t = t.replace(/\(\s*[fmd]\s*\/\s*[fmd]\s*(?:\/\s*[fmd])?\s*\)/gi, ' ');
  t = t.replace(/^\d{3,6}\s*-\s*/, ' ');
  // Preserve c++ / .net before stripping punctuation
  t = t.replace(/c\+\+/g, ' cpp ').replace(/\.net/g, ' dotnet ');
  // Replace punctuation with spaces
  t = t.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();

  for (const [pattern, replacement] of ABBREVIATION_MAP) {
    t = t.replace(pattern, replacement);
  }
  return t.replace(/\s+/g, ' ').trim();
}

/**
 * Extract level as a separate field and return the title with level tokens removed.
 */
export function extractRoleLevel(normalizedTitle) {
  let roleLevel = 'Standard';
  let roleLevelConfidence = 'default';
  let stripped = normalizedTitle;

  for (const { level, regex, stripFromRole } of LEVEL_PATTERNS) {
    const match = stripped.match(regex);
    if (match) {
      if (roleLevel === 'Standard') {
        roleLevel = level;
        const matchedNumeric = match.every(m => /^l[3-8]$/i.test(m.trim()));
        roleLevelConfidence = matchedNumeric ? 'company_numeric' : 'explicit';
      }
      if (stripFromRole) {
        stripped = stripped.replace(regex, ' ');
      }
    }
  }

  return {
    roleLevel,
    roleLevelConfidence,
    titleWithoutLevel: stripped.replace(/\s+/g, ' ').trim()
  };
}

/**
 * Extract normalized stack tags independently from title, dept, and existing tags.
 */
export function extractStackTags(rawTitle, dept = '', existingTags = []) {
  const combined = `${rawTitle || ''} ${dept || ''} ${(existingTags || []).join(' ')}`;
  const matched = new Set();

  for (const { tag, patterns } of STACK_ALIAS_MAP) {
    if (patterns.some(rx => rx.test(combined))) {
      matched.add(tag);
    }
  }

  return Array.from(matched);
}

/**
 * Classify a job title + context into canonical Software Development role, level, and stack.
 * Returns null if the role should be dropped (e.g., Sales / BizDev / Developer Marketing),
 * or { category, canonicalRole, subCategory, roleLevel, stack }.
 */
export function classifySoftwareDevJob(rawTitle, dept = '', existingTags = []) {
  const normalized = normalizeTitle(rawTitle);
  const rawLower = (rawTitle || '').toLowerCase();

  // 1. Drop non-technical roles that previously leaked into ENGINEERING
  if (
    /\b(business development|developer marketing|developer outreach|developer advocacy|strategic technical advisor|account executive|recruiter|sourcer|sales|telecaller|bpo|legal|facilities|payroll|office manager|content writer|risk analyst|founder s office|clinical trials|finops|course instructor)\b/i.test(normalized) &&
    !/\b(software engineer|software developer|frontend|backend|fullstack|devops|security engineer)\b/i.test(normalized)
  ) {
    return { drop: true };
  }

  // 2. Reclassify PM / Program Manager & Product Designer leaks
  if (/\b(product designer|ui ux designer|ux designer)\b/i.test(normalized)) {
    return {
      category: 'DESIGN',
      canonicalRole: 'product_designer',
      subCategory: 'Product Designer',
      roleLevel: extractRoleLevel(normalized).roleLevel,
      stack: extractStackTags(rawTitle, dept, existingTags)
    };
  }
  if (/\b(product manager|program manager|apm|product owner)\b/i.test(normalized)) {
    return {
      category: 'PRODUCT',
      canonicalRole: 'product_manager',
      subCategory: /\b(associate|apm)\b/i.test(normalized) ? 'Associate Product Manager' : 'Product Manager',
      roleLevel: extractRoleLevel(normalized).roleLevel,
      stack: extractStackTags(rawTitle, dept, existingTags)
    };
  }

  // 3. Extract level separately BEFORE role matching
  const { roleLevel, roleLevelConfidence, titleWithoutLevel } = extractRoleLevel(normalized);
  const stack = extractStackTags(rawTitle, dept, existingTags);
  const searchSurface = `${titleWithoutLevel} ${normalizeTitle(dept)}`;

  // 4. Match against canonical Software Development role alias map
  for (const roleDef of CANONICAL_ROLE_ALIASES) {
    for (const alias of roleDef.aliases) {
      const rx = new RegExp(`\\b${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      if (rx.test(titleWithoutLevel) || rx.test(searchSurface)) {
        if (roleDef.key === 'ai_ml_engineer') {
          return {
            category: 'ML_AI',
            canonicalRole: roleDef.key,
            subCategory: roleDef.label,
            roleLevel,
            roleLevelConfidence,
            stack
          };
        }
        // Guard: "java angular developer" is fullstack if both backend+frontend stack exist
        if (roleDef.key === 'backend' && stack.includes('Angular') && stack.includes('Java')) {
          return {
            category: 'ENGINEERING',
            canonicalRole: 'fullstack',
            subCategory: 'Full Stack',
            roleLevel,
            roleLevelConfidence,
            stack
          };
        }
        return {
          category: 'ENGINEERING',
          canonicalRole: roleDef.key,
          subCategory: roleDef.label,
          roleLevel,
          roleLevelConfidence,
          stack
        };
      }
    }
  }

  // 5. Fallback for explicit stack-named developer titles (e.g., "Golang Engineer", "React Engineer")
  if (/\b(developer|engineer|programmer)\b/i.test(rawLower)) {
    let fallbackRole = { key: 'software_developer', label: 'Software Developer' };
    if (stack.some(s => ['React', 'Angular', 'Vue', 'Next.js'].includes(s)) && stack.some(s => ['Java', 'Python', 'Go', 'Node.js', '.NET'].includes(s))) {
      fallbackRole = { key: 'fullstack', label: 'Full Stack' };
    } else if (stack.some(s => ['React', 'Angular', 'Vue', 'Next.js'].includes(s))) {
      fallbackRole = { key: 'frontend', label: 'Frontend' };
    } else if (stack.some(s => ['Java', 'Go', 'Python', 'Rust', 'PostgreSQL', 'Distributed Systems', '.NET', 'Ruby', 'C++', 'Kubernetes', 'Docker', 'AWS', 'Azure', 'GCP'].includes(s))) {
      fallbackRole = { key: 'backend', label: 'Backend' };
    }
    return {
      category: 'ENGINEERING',
      canonicalRole: fallbackRole.key,
      subCategory: fallbackRole.label,
      roleLevel,
      roleLevelConfidence,
      stack
    };
  }

  return null;
}
