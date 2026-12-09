/**
 * UI/UX & Design Role, Specialization, and Seniority Classifier
 *
 * Separates three orthogonal dimensions:
 * 1. Role-Family (`canonicalRole` + `subCategory`):
 *    - product_design ('Product Designer')
 *    - ui_ux_design ('UI/UX Designer')
 *    - ux_design ('UX Designer' — includes UX Strategist, UX Architect, Information Architect, Service Designer)
 *    - ui_design ('UI Designer' — includes Visual Designer, Interaction Designer IxD, Web/App Designer)
 *    - ux_research ('UX Researcher' — includes User Researcher, UX Research Analyst, Qualitative/Quantitative UXR)
 *    - ux_writing ('UX Writer / Content Designer')
 *    - design_systems_uxe ('Design Systems / UX Engineer' — Design Technologist, UXE, Design Systems Engineer)
 *    - motion_design ('Motion Designer')
 *    - visual_brand_graphic ('Visual / Brand / Graphic')
 * 2. Specialization Tags (`domains` / `stack`, multi-label):
 *    Mobile, Web, Design Systems, Motion, AI / ML, Enterprise / B2B, Growth, Platform
 * 3. Seniority (`roleLevel`):
 *    Intern, Junior / Associate, Mid, Senior, Lead / Staff, Principal, Manager / Director / VP / CDO
 *
 * Ambiguity handling:
 * - "UI/UX Developer" -> Designer (not dev!)
 * - "Product Designer" -> JD check ("Figma, prototyping, user flows" vs "HTML/CSS, React, design systems in code")
 * - "Graphic Designer" vs "UI Designer" -> JD check ("Figma, wireframes, user flows" vs "branding, print, Illustrator, Photoshop")
 */

const DESIGN_FUZZY_AND_ABBREV = [
  [/\bu\.?\s*i\.?\s*\/?\s*u\.?\s*x\.?\b/g, 'ui ux'],
  [/\buiux\b/g, 'ui ux'],
  [/\buser interface\b/g, 'ui'],
  [/\buser experience\b/g, 'ux'],
  [/\bixd\b/g, 'interaction designer'],
  [/\buxr\b/g, 'ux researcher'],
  [/\buxe\b/g, 'ux engineer'],
  [/\bui\s+ux\s+cum\s+product\s+designer\b/g, 'ui ux product designer'],
  [/\bui\s+ux\s+developer\b/g, 'ui ux designer'] // Misused title: almost always means designer
];

const DESIGN_SENIORITY_PATTERNS = [
  { level: 'Intern', regex: /\b(intern|internship|trainee|apprentice)\b/gi },
  { level: 'Executive', regex: /\b(chief design officer|vp of design|vp design|director,?\s*product design|director of design|head of design|head of brand|creative director|art director)\b/gi },
  { level: 'Manager', regex: /\b(design manager|product design manager|ux manager)\b/gi },
  { level: 'Principal', regex: /\b(principal|l7|l8)\b/gi },
  { level: 'Lead / Staff', regex: /\b(lead|staff|l6)\b/gi },
  { level: 'Senior', regex: /\b(senior|sr\.?|designer\s*iii|designer\s*3|iii|l5)\b/gi },
  { level: 'Mid', regex: /\b(designer\s*ii|designer\s*2|ii|l4)\b/gi },
  { level: 'Junior / Associate', regex: /\b(junior|jr\.?|associate|entry|designer\s*i|designer\s*1|l3)\b/gi }
];

const DESIGN_SPECIALIZATIONS = [
  { tag: 'Mobile', patterns: [/\b(mobile|ios|android|app designer|native)\b/i] },
  { tag: 'Web', patterns: [/\b(web designer|web|marketing site)\b/i] },
  { tag: 'Design Systems', patterns: [/\b(design systems?|component library)\b/i] },
  { tag: 'Motion', patterns: [/\b(motion|animation|micro-interactions?)\b/i] },
  { tag: 'AI / ML', patterns: [/\b(ai|llm|generative)\b/i] },
  { tag: 'Enterprise / B2B', patterns: [/\b(enterprise|b2b|saas)\b/i] },
  { tag: 'Growth', patterns: [/\b(growth|conversion)\b/i] },
  { tag: 'Platform', patterns: [/\b(platform|foundations)\b/i] }
];

export function normalizeDesignTitle(rawTitle) {
  if (!rawTitle || typeof rawTitle !== 'string') return '';
  let t = rawTitle.toLowerCase();
  t = t.replace(/\(\s*[fmd]\s*\/\s*[fmd]\s*(?:\/\s*[fmd])?\s*\)/gi, ' ');
  t = t.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();

  for (const [rx, rep] of DESIGN_FUZZY_AND_ABBREV) {
    t = t.replace(rx, rep);
  }
  return t.replace(/\s+/g, ' ').trim();
}

export function extractDesignSeniority(normalizedTitle) {
  let roleLevel = 'Standard';
  let foundExplicit = false;

  for (const { level, regex } of DESIGN_SENIORITY_PATTERNS) {
    if (regex.test(normalizedTitle)) {
      if (!foundExplicit) {
        roleLevel = level;
        foundExplicit = true;
      }
    }
  }
  return roleLevel;
}

export function extractDesignSpecializations(rawTitle, jdText = '') {
  const specs = new Set();
  for (const { tag, patterns } of DESIGN_SPECIALIZATIONS) {
    if (patterns.some(rx => rx.test(rawTitle || ''))) {
      specs.add(tag);
    }
  }
  if (specs.size === 0 && jdText) {
    const snippet = jdText.slice(0, 1000);
    for (const { tag, patterns } of DESIGN_SPECIALIZATIONS) {
      if (patterns.some(rx => rx.test(snippet))) {
        specs.add(tag);
      }
    }
  }
  return Array.from(specs);
}

/**
 * Classify a Design / UI / UX / Research / Writing role.
 * Returns null if not a design-family role (e.g., pure Software Engineer working on Design Systems).
 */
export function classifyDesignJob(rawTitle, jdText = '', dept = '') {
  const normalized = normalizeDesignTitle(rawTitle);
  const rawLower = (rawTitle || '').toLowerCase();
  const jdLower = (jdText || '').toLowerCase();

  // Do not steal Engineering Managers or pure Software/Frontend/Backend/Fullstack engineers/developers
  if (
    /\bengineering manager\b/i.test(normalized) ||
    (/\b(software|frontend|front-end|backend|back-end|fullstack|full-stack)\s+(engineer|developer)\b/i.test(normalized) &&
      !/\b(ux engineer|design engineer|design systems engineer)\b/i.test(normalized))
  ) {
    return null;
  }

  // Disambiguate "CDO" (Chief Design Officer vs Chief Data Officer / Chief Digital Officer)
  if (/\bcdo\b/i.test(normalized)) {
    const designCdoSignals = (jdLower.match(/\b(figma|design systems?|ux|ui|product design|brand design|user experience|creative)\b/g) || []).length;
    const otherCdoSignals = (jdLower.match(/\b(data governance|data strategy|analytics|data warehouse|digital transformation|marketing)\b/g) || []).length;
    if (otherCdoSignals > designCdoSignals || (designCdoSignals === 0 && !/\bdesign\b/i.test(normalized))) {
      return null;
    }
  }

  // Must match a design/UX/UI/research/art-direction signal
  if (!/\b(designer|design|ux|ui|ixd|cdo|information architect|ux researcher|user researcher|content designer|ux writer|creative director|art director|head of brand)\b/i.test(normalized)) {
    return null;
  }

  const roleLevel = extractDesignSeniority(normalized);
  const specializations = extractDesignSpecializations(rawTitle, jdText);

  // 1. Design Systems / UX Engineer / Design Technologist (Bridge roles)
  if (/\b(design systems engineer|design engineer|ux engineer|design technologist|design systems designer|design systems)\b/i.test(normalized) && !/\bproduct designer\b/i.test(normalized)) {
    return {
      category: 'DESIGN',
      canonicalRole: 'design_systems_uxe',
      subCategory: 'Design Systems / UXE',
      roleLevel,
      domains: specializations.includes('Design Systems') ? specializations : ['Design Systems', ...specializations],
      secondaryRoles: ['ui_design'],
      roleConfidence: 0.94,
      classificationSource: 'title'
    };
  }

  // 2. UX Research
  if (/\b(ux researcher|user researcher|ux research analyst|qualitative.*researcher|quantitative.*researcher)\b/i.test(normalized)) {
    return {
      category: 'DESIGN',
      canonicalRole: 'ux_research',
      subCategory: 'UX Researcher',
      roleLevel,
      domains: specializations,
      secondaryRoles: [],
      roleConfidence: 0.96,
      classificationSource: 'title'
    };
  }

  // 3. UX Writing / Content Design
  if (/\b(ux writer|content designer|ux content)\b/i.test(normalized)) {
    return {
      category: 'DESIGN',
      canonicalRole: 'ux_writing',
      subCategory: 'UX Writer / Content',
      roleLevel,
      domains: specializations,
      secondaryRoles: ['ux_design'],
      roleConfidence: 0.95,
      classificationSource: 'title'
    };
  }

  // 4. Motion Designer
  if (/\bmotion designer\b/i.test(normalized)) {
    return {
      category: 'DESIGN',
      canonicalRole: 'motion_design',
      subCategory: 'Motion Designer',
      roleLevel,
      domains: specializations.includes('Motion') ? specializations : ['Motion', ...specializations],
      secondaryRoles: ['ui_design'],
      roleConfidence: 0.95,
      classificationSource: 'title'
    };
  }

  // 5. Combined UI/UX Designer (including misused "UI/UX Developer" & "UI/UX cum Product Designer")
  if (/\bui ux\b/i.test(normalized)) {
    const secondary = /\bproduct designer\b/i.test(normalized) ? ['product_design'] : ['ui_design', 'ux_design'];
    return {
      category: 'DESIGN',
      canonicalRole: 'ui_ux_design',
      subCategory: 'UI/UX Designer',
      roleLevel,
      domains: specializations,
      secondaryRoles: secondary,
      roleConfidence: 0.94,
      classificationSource: 'title'
    };
  }

  // 6. Product Designer (check JD for UX Engineer code-prototyping leaning vs pure design)
  if (/\b(product designer|product design)\b/i.test(normalized)) {
    const codeSignals = (jdLower.match(/\b(html|css|react|typescript|javascript|design systems in code|production code|front-?end)\b/g) || []).length;
    const figmaSignals = (jdLower.match(/\b(figma|prototyping|user flows|wireframes|sketch|user research)\b/g) || []).length;
    const secondaryRoles = codeSignals >= 2 ? ['design_systems_uxe'] : [];
    return {
      category: 'DESIGN',
      canonicalRole: 'product_design',
      subCategory: 'Product Designer',
      roleLevel,
      domains: specializations,
      secondaryRoles,
      roleConfidence: 0.95,
      classificationSource: jdText ? 'title+jd' : 'title'
    };
  }

  // 7. Graphic Designer vs UI Designer ambiguity (via JD keywords)
  if (/\bgraphic designer\b/i.test(normalized)) {
    const uiSignals = (jdLower.match(/\b(figma|wireframes|user flows|ui design|prototyping|mobile app|web app)\b/g) || []).length;
    const graphicSignals = (jdLower.match(/\b(branding|print|illustrator|photoshop|packaging|brochure|typography)\b/g) || []).length;
    if (uiSignals > graphicSignals && uiSignals > 0) {
      return {
        category: 'DESIGN',
        canonicalRole: 'ui_design',
        subCategory: 'UI Designer',
        roleLevel,
        domains: specializations,
        secondaryRoles: ['visual_brand_graphic'],
        roleConfidence: 0.84,
        classificationSource: 'title+jd'
      };
    }
    return {
      category: 'DESIGN',
      canonicalRole: 'visual_brand_graphic',
      subCategory: 'Visual / Brand / Graphic',
      roleLevel,
      domains: specializations,
      secondaryRoles: [],
      roleConfidence: 0.88,
      classificationSource: jdText ? 'title+jd' : 'title'
    };
  }

  // 8. Visual / Brand / Production / Art Director / Creative Director
  if (/\b(brand designer|production designer|creative director|art director|head of brand)\b/i.test(normalized)) {
    return {
      category: 'DESIGN',
      canonicalRole: 'visual_brand_graphic',
      subCategory: 'Visual / Brand / Graphic',
      roleLevel,
      domains: specializations,
      secondaryRoles: [],
      roleConfidence: 0.93,
      classificationSource: 'title'
    };
  }

  // 9. UI Designer / Visual Designer / Interaction Designer / Web / App Designer
  if (/\b(ui designer|visual designer|interaction designer|web designer|app designer)\b/i.test(normalized)) {
    return {
      category: 'DESIGN',
      canonicalRole: 'ui_design',
      subCategory: 'UI Designer',
      roleLevel,
      domains: specializations,
      secondaryRoles: /\binteraction\b/i.test(normalized) ? ['ux_design'] : [],
      roleConfidence: 0.93,
      classificationSource: 'title'
    };
  }

  // 10. UX Designer / UX Strategist / UX Architect / Information Architect / Service Designer / Experience Designer
  if (/\b(ux designer|ux strategist|ux architect|information architect|service designer|experience designer|learning experience designer)\b/i.test(normalized)) {
    return {
      category: 'DESIGN',
      canonicalRole: 'ux_design',
      subCategory: 'UX Designer',
      roleLevel,
      domains: specializations,
      secondaryRoles: [],
      roleConfidence: 0.92,
      classificationSource: 'title'
    };
  }

  // Fallback for generic "Digital Designer", "Design Lead", "Design Manager", or Executive "CDO"
  if (/\b(digital designer|design lead|design manager|cdo)\b/i.test(normalized)) {
    return {
      category: 'DESIGN',
      canonicalRole: /\bcdo\b/i.test(normalized) ? 'product_design' : 'ui_ux_design',
      subCategory: /\bdesign lead\b/i.test(normalized) ? 'Design Lead' : (/\bdesign manager\b/i.test(normalized) ? 'Design Manager' : 'UI/UX Designer'),
      roleLevel,
      domains: specializations,
      secondaryRoles: [],
      roleConfidence: 0.80,
      classificationSource: 'title'
    };
  }

  return null;
}
