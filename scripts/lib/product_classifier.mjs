/**
 * Product-Side Role, Domain, and Seniority Classifier
 *
 * Separates three orthogonal dimensions:
 * 1. Role-Family (`canonicalRole` + `subCategory`): classic_pm, technical_pm, program_manager,
 *    growth_pm, product_marketing, product_ops_analyst, business_strategy
 * 2. Domain Tags (`domains`, multi-label): AI / ML, Platform / API, Data, Growth, Fintech,
 *    Healthtech, Edtech, E-commerce, Enterprise / B2B, Mobile, Security, Infra
 * 3. Seniority (`roleLevel`): Intern, Entry / Associate, Mid, Senior, Group / Lead, Principal, Executive
 *
 * Also supports:
 * - Fuzzy typo normalization ("Prodcut Manager", "Product Mgr", "Prod Manager", "Product Mngr")
 * - JD body disambiguation for ambiguous acronyms like "TPM" (Technical Product vs Technical Program)
 * - Multi-label `secondaryRoles` + `roleConfidence` score (0.0 - 1.0)
 */

const FUZZY_AND_ABBREV_MAP = [
  [/\bprodcut\b/g, 'product'],
  [/\bprod\s+mgr\b/g, 'product manager'],
  [/\bproduct\s+mgr\b/g, 'product manager'],
  [/\bproduct\s+mngr\b/g, 'product manager'],
  [/\bprod\s+manager\b/g, 'product manager'],
  [/\bapm\b/g, 'associate product manager'],
  [/\bspm\b/g, 'senior product manager'],
  [/\bgpm\b/g, 'group product manager'],
  [/\brpm\b/g, 'rotational product manager'],
  [/\bcpo\b/g, 'chief product officer'],
  [/\bpmm\b/g, 'product marketing manager'],
  [/\bproduct\s+ops\b/g, 'product operations']
];

const PRODUCT_SENIORITY_PATTERNS = [
  { level: 'Intern', regex: /\b(intern|internship|trainee|apprentice)\b/gi },
  { level: 'Executive', regex: /\b(chief product officer|vp of product|vp product|vice president.*product|director of product|director,?\s*product)\b/gi },
  { level: 'Principal', regex: /\b(principal|l7|l8)\b/gi },
  { level: 'Group / Lead', regex: /(?:^lead\b|\b(lead product manager|lead pm|group product manager|l6)\b)/gi },
  { level: 'Senior', regex: /\b(senior|sr\.?|pm\s*iii|pm\s*3|iii|l5)\b/gi },
  { level: 'Mid', regex: /\b(pm\s*ii|pm\s*2|ii|l4)\b/gi },
  { level: 'Entry / Associate', regex: /\b(associate|rotational|junior|jr\.?|entry|pm\s*i|pm\s*1|l3)\b/gi }
];

const DOMAIN_MAP = [
  { tag: 'AI / ML', patterns: [/\b(ai|artificial intelligence|machine learning|ml|llm|generative ai|agentic|inference)\b/i] },
  { tag: 'Platform / API', patterns: [/\b(platform|api|connections|developer ecosystem|core experience|foundations|compute)\b/i] },
  { tag: 'Data', patterns: [/\b(data|analytics|intelligence|telemetry)\b/i] },
  { tag: 'Growth', patterns: [/\b(growth|conversion|monetization|freemium|subscriptions|desirability|retention)\b/i] },
  { tag: 'Fintech', patterns: [/\b(fintech|bill pay|procurement|payments|financial|banking|lending)\b/i] },
  { tag: 'Healthtech', patterns: [/\b(healthtech|healthcare|clinical|medical)\b/i] },
  { tag: 'Edtech', patterns: [/\b(edtech|education|learning)\b/i] },
  { tag: 'E-commerce', patterns: [/\b(e-commerce|ecommerce|marketplace|retail|commerce)\b/i] },
  { tag: 'Enterprise / B2B', patterns: [/\b(enterprise|b2b|saas|smb)\b/i] },
  { tag: 'Mobile', patterns: [/\b(mobile|ios|android|apps)\b/i] },
  { tag: 'Security', patterns: [/\b(security|trust|safety|compliance|privacy)\b/i] },
  { tag: 'Infra', patterns: [/\b(infrastructure|infra|cloud|epd)\b/i] }
];

const TECHNICAL_PM_DOMAINS = /\b(technical product manager|product manager[\s,-]+technical|platform product manager|api product manager|data product manager|ai\s*\/?\s*ml product manager|ai product manager|infrastructure product manager)\b/i;

export function normalizeProductTitle(rawTitle) {
  if (!rawTitle || typeof rawTitle !== 'string') return '';
  let t = rawTitle.toLowerCase();
  t = t.replace(/\(\s*[fmd]\s*\/\s*[fmd]\s*(?:\/\s*[fmd])?\s*\)/gi, ' ');
  t = t.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();

  for (const [rx, rep] of FUZZY_AND_ABBREV_MAP) {
    t = t.replace(rx, rep);
  }
  return t.replace(/\s+/g, ' ').trim();
}

export function extractProductSeniority(normalizedTitle) {
  let roleLevel = 'Standard';
  let roleLevelConfidence = 'default';
  let foundExplicit = false;
  let stripped = normalizedTitle;

  for (const { level, regex } of PRODUCT_SENIORITY_PATTERNS) {
    const match = stripped.match(regex);
    if (match) {
      if (!foundExplicit) {
        roleLevel = level;
        foundExplicit = true;
        const matchedNumeric = match.every(m => /^l[3-8]$/i.test(m.trim()));
        roleLevelConfidence = matchedNumeric ? 'company_numeric' : 'explicit';
      }
      // Keep "chief product officer" / "director" intact enough if needed, strip prefixes
      stripped = stripped.replace(regex, ' ');
    }
  }

  return {
    roleLevel,
    roleLevelConfidence,
    titleWithoutLevel: stripped.replace(/\s+/g, ' ').trim()
  };
}

export function extractProductDomains(rawTitle, dept = '', jdText = '') {
  const combined = `${rawTitle || ''} ${dept || ''}`;
  const domains = new Set();

  for (const { tag, patterns } of DOMAIN_MAP) {
    if (patterns.some(rx => rx.test(combined))) {
      domains.add(tag);
    }
  }

  // Fallback from JD when title had zero domain tags: prefer "About the team/role" section or scan up to 3500 chars
  if (domains.size === 0 && jdText) {
    const secMatch = jdText.match(/(?:about the (?:team|role)|what you(?:'|’)ll do|the role|your impact)\s*[:\n]+([\s\S]{30,2500})/i);
    const jdSlice = secMatch ? secMatch[1] : jdText.slice(0, 3500);
    for (const { tag, patterns } of DOMAIN_MAP) {
      if (patterns.some(rx => rx.test(jdSlice))) {
        domains.add(tag);
      }
    }
  }

  return Array.from(domains);
}

/**
 * Disambiguate ambiguous "TPM" (Technical Product Manager vs Technical Program Manager)
 * using JD body text keywords + title context.
 */
function disambiguateTPM(rawTitle, jdText = '') {
  const titleLower = (rawTitle || '').toLowerCase();
  const jdLower = (jdText || '').toLowerCase();

  if (/technical product manager/i.test(titleLower)) {
    return { role: 'technical_pm', label: 'Technical PM', confidence: 0.96, source: 'title' };
  }
  if (/technical program manager/i.test(titleLower)) {
    return { role: 'program_manager', label: 'Program Manager', confidence: 0.96, source: 'title' };
  }

  // Bare "TPM" acronym: score JD signals
  const pmSignals = (jdLower.match(/\b(roadmap|backlog|product vision|user stories|prd|prds|product strategy|customer discovery|api design|system architecture tradeoffs)\b/g) || []).length;
  const progSignals = (jdLower.match(/\b(gantt|dependencies|cross-team coordination|cross-functional coordination|stakeholder sync|milestones|delivery schedule|program management|epd|compute)\b/g) || []).length;

  if (pmSignals > progSignals && pmSignals > 0) {
    return { role: 'technical_pm', label: 'Technical PM', confidence: 0.85, source: 'title+jd' };
  }
  if (progSignals > pmSignals && progSignals > 0) {
    return { role: 'program_manager', label: 'Program Manager', confidence: 0.85, source: 'title+jd' };
  }

  // If title is "Member of Technical Staff (TPM, Compute/Inference)", default to program_manager with lower confidence flag
  if (/\b(compute|epd|infrastructure)\b/i.test(titleLower)) {
    return { role: 'program_manager', label: 'Program Manager', confidence: 0.65, source: 'title-context' };
  }

  return { role: 'program_manager', label: 'Program Manager', confidence: 0.55, source: 'ambiguous-tpm' };
}

/**
 * Classify a Product-side, Design-adjacent, or ambiguous Product-keyword job.
 * Returns:
 * - { drop: true } for non-target roles (Support Specialist, BizDev)
 * - { category: 'DESIGN', ... } for Product Designer / UX Researcher
 * - { category: 'PRODUCT', canonicalRole, subCategory, roleLevel, domains, stack, secondaryRoles, roleConfidence, classificationSource }
 * - null if not a product-related role
 */
export function classifyProductJob(rawTitle, jdText = '', dept = '') {
  const normalized = normalizeProductTitle(rawTitle);
  const rawLower = (rawTitle || '').toLowerCase();

  // 1. Drop non-target leaks containing "Product"
  if (/\b(product support|customer support|business development|account executive|sales|recruiter)\b/i.test(normalized)) {
    return { drop: true };
  }

  // 2. Keep pure software/data/security engineers in ENGINEERING; route "Product Engineer" explicitly as hybrid
  if (/\b(software engineer|security engineer|data engineer|solutions engineer|forward deployed)\b/i.test(normalized) && !/\b(product manager|program manager|product owner|tpm|product engineer)\b/i.test(normalized)) {
    return null;
  }

  if (/\bproduct engineer\b/i.test(normalized) && !/\b(product manager|program manager|product owner|tpm)\b/i.test(normalized)) {
    const { roleLevel, roleLevelConfidence } = extractProductSeniority(normalized);
    const domains = extractProductDomains(rawTitle, dept, jdText);
    return {
      category: 'ENGINEERING',
      canonicalRole: 'product_engineer',
      subCategory: 'Product Engineer',
      roleLevel,
      roleLevelConfidence,
      domains,
      stack: domains,
      secondaryRoles: ['classic_pm'],
      roleConfidence: 0.94,
      classificationSource: 'title'
    };
  }

  // 3. Route Design-adjacent roles cleanly to DESIGN
  if (/\b(product designer|product design|ux designer|ui ux|user experience|ux researcher|design systems)\b/i.test(normalized)) {
    const { roleLevel } = extractProductSeniority(normalized);
    return {
      category: 'DESIGN',
      canonicalRole: /\bresearcher\b/i.test(normalized) ? 'ux_researcher' : 'product_designer',
      subCategory: /\bresearcher\b/i.test(normalized) ? 'UX Researcher' : 'Product Designer',
      roleLevel,
      domains: extractProductDomains(rawTitle, dept, jdText),
      roleConfidence: 0.95,
      classificationSource: 'title'
    };
  }

  const { roleLevel, roleLevelConfidence, titleWithoutLevel } = extractProductSeniority(normalized);
  const domains = extractProductDomains(rawTitle, dept, jdText);
  const secondaryRoles = [];

  // 4. Ambiguous TPM / Technical Program / Technical PM
  if (/\b(tpm|technical program manager|technical product manager)\b/i.test(normalized) || TECHNICAL_PM_DOMAINS.test(normalized)) {
    if (TECHNICAL_PM_DOMAINS.test(normalized)) {
      return {
        category: 'PRODUCT',
        canonicalRole: 'technical_pm',
        subCategory: 'Technical PM',
        roleLevel,
        domains,
        stack: domains,
        secondaryRoles: ['classic_pm'],
        roleConfidence: 0.95,
        classificationSource: 'title'
      };
    }
    const tpm = disambiguateTPM(rawTitle, jdText);
    return {
      category: 'PRODUCT',
      canonicalRole: tpm.role,
      subCategory: tpm.label,
      roleLevel,
      domains,
      stack: domains,
      secondaryRoles: tpm.role === 'technical_pm' ? ['program_manager'] : ['technical_pm'],
      roleConfidence: tpm.confidence,
      classificationSource: tpm.source
    };
  }

  // 5. Program Manager (non-technical or domain-prefixed)
  if (/\bprogram manager\b/i.test(normalized)) {
    const hasPmOverlap = /\b(roadmap|backlog|product)\b/i.test(jdText);
    if (hasPmOverlap) secondaryRoles.push('classic_pm');
    return {
      category: 'PRODUCT',
      canonicalRole: 'program_manager',
      subCategory: 'Program Manager',
      roleLevel,
      domains,
      stack: domains,
      secondaryRoles,
      roleConfidence: 0.90,
      classificationSource: jdText ? 'title+jd' : 'title'
    };
  }

  // 6. Growth PM
  if (/\b(growth product manager|product manager.*growth|conversion|monetization|freemium)\b/i.test(normalized)) {
    secondaryRoles.push('classic_pm');
    return {
      category: 'PRODUCT',
      canonicalRole: 'growth_pm',
      subCategory: 'Growth PM',
      roleLevel,
      domains: domains.includes('Growth') ? domains : ['Growth', ...domains],
      stack: domains,
      secondaryRoles,
      roleConfidence: 0.94,
      classificationSource: 'title'
    };
  }

  // 7. Product Marketing Manager (PMM)
  if (/\bproduct marketing\b/i.test(normalized)) {
    return {
      category: 'PRODUCT',
      canonicalRole: 'product_marketing',
      subCategory: 'Product Marketing',
      roleLevel,
      domains,
      stack: domains,
      secondaryRoles: [],
      roleConfidence: 0.95,
      classificationSource: 'title'
    };
  }

  // 8. Product Operations / Product Analyst
  if (/\b(product operations|product analyst)\b/i.test(normalized)) {
    if (/\bproduct operations\b/i.test(normalized)) secondaryRoles.push('classic_pm');
    return {
      category: 'PRODUCT',
      canonicalRole: 'product_ops_analyst',
      subCategory: /\banalyst\b/i.test(normalized) ? 'Product Analyst' : 'Product Ops',
      roleLevel,
      domains,
      stack: domains,
      secondaryRoles,
      roleConfidence: 0.93,
      classificationSource: 'title'
    };
  }

  // 9. Business / Strategy (BA, Product Strategy, Product Consultant, Innovation Manager)
  if (/\b(business analyst|product strategy|product consultant|innovation manager)\b/i.test(normalized)) {
    return {
      category: 'PRODUCT',
      canonicalRole: 'business_strategy',
      subCategory: /\bbusiness analyst\b/i.test(normalized) ? 'Business Analyst' : 'Product Strategy',
      roleLevel,
      domains,
      stack: domains,
      secondaryRoles: [],
      roleConfidence: /\bproduct\b/i.test(normalized) ? 0.92 : 0.78,
      classificationSource: 'title'
    };
  }

  // 10. Founding PM & Classic Product Management (PM, APM, SPM, GPM, RPM, Principal/Director/VP/CPO, Product Owner)
  if (/\bfounding (?:pm|product manager)\b/i.test(normalized)) {
    return {
      category: 'PRODUCT',
      canonicalRole: 'founding_pm',
      subCategory: 'Founding PM',
      roleLevel,
      roleLevelConfidence,
      domains,
      stack: domains,
      secondaryRoles: ['classic_pm'],
      roleConfidence: 0.95,
      classificationSource: 'title'
    };
  }

  if (
    /\b(product manager|product owner|chief product officer|product management)\b/i.test(normalized) ||
    /\b(director|vp)\b/i.test(normalized) && /\bproduct\b/i.test(normalized)
  ) {
    // Check if domains indicate a technical PM specialization (e.g. AI / Platform / Infra / API)
    const isTechDomain = domains.some(d => ['AI / ML', 'Platform / API', 'Infra', 'Data'].includes(d));
    if (isTechDomain) {
      secondaryRoles.push('technical_pm');
    }
    return {
      category: 'PRODUCT',
      canonicalRole: isTechDomain ? 'technical_pm' : 'classic_pm',
      subCategory: /\bproduct owner\b/i.test(normalized) ? 'Product Owner' : (isTechDomain ? 'Technical PM' : 'Product Manager'),
      roleLevel,
      roleLevelConfidence,
      domains,
      stack: domains,
      secondaryRoles,
      roleConfidence: 0.95,
      classificationSource: 'title'
    };
  }

  return null;
}
