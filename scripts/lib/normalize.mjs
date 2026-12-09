/**
 * Shared Normalization, Classification & Eligibility Helpers for ATS Scrapers
 * Core rule: extract from real structured/JD sources or return null. Never guess or invent.
 */

import { extractWholeWordSkills } from './text_utils.mjs';
import { classifySoftwareDevJob } from './role_classifier.mjs';
import { classifyProductJob } from './product_classifier.mjs';
import { classifyDesignJob } from './design_classifier.mjs';
import { classifyMlAiJob } from './ml_ai_classifier.mjs';

export const USD_TO_INR_RATE = Number(process.env.USD_TO_INR_RATE) || 86;

/**
 * Shared 4-domain classifier cascade used across all ROON scrapers.
 * Preserves full classifier metadata (roleLevel, roleLevelConfidence, domains, secondaryRoles, stack, roleConfidence).
 */
export function classifyDomainJob(title = '', jdText = '', deptOrSkills = []) {
  const t = String(title || '').trim();
  if (!t) return null;
  if (NON_TARGET_ROLE_BLOCKLIST.test(t.toLowerCase())) return null;

  const isSkillsArr = Array.isArray(deptOrSkills);
  const jd = String(jdText || '');
  const dept = isSkillsArr ? '' : String(deptOrSkills || '');
  const skills = isSkillsArr ? deptOrSkills : [];

  const designCls = classifyDesignJob(t, jd, dept);
  if (designCls) return designCls;

  const mlCls = classifyMlAiJob(t, jd, dept);
  if (mlCls && !mlCls.drop && (mlCls.isPrimaryMl || mlCls.canonicalRole === 'data_scientist')) {
    return { ...mlCls, category: 'ML_AI' };
  }

  const prodCls = classifyProductJob(t, jd, dept);
  if (prodCls && !prodCls.drop) return prodCls;

  const engCls = classifySoftwareDevJob(t, dept, skills);
  if (engCls && !engCls.drop) return engCls;

  return null;
}

const INDIA_COUNTRY_RX = /\bindia\b/i;
const INDIA_CITY_RX = /\b(india|bengaluru|bangalore|mumbai|navi mumbai|delhi|new delhi|gurugram|gurgaon|noida|hyderabad|pune|chennai|kolkata|ahmedabad|jaipur|kochi|chandigarh|indore|coimbatore|vadodara|surat|karnataka|maharashtra|telangana|tamil nadu)\b/i;
const FOREIGN_ONLY_RX = /\b(us only|usa only|u\.s\. only|united states|usa|u\.s\.|canada|uk|united kingdom|europe|european union|eu only|emea|americas|latam|apac excluding india|san francisco|new york|seattle|austin|boston|chicago|london|berlin|toronto|singapore|tokyo|sydney)\b/i;

const NON_TARGET_ROLE_BLOCKLIST = /\b(sales engineer|solutions engineer|solution engineer|support engineer|technical support|customer engineer|customer success|field engineer|pre-sales|presales|account executive|account manager|recruiter|sourcer|talent acquisition|people operations|hr |human resources|legal|counsel|attorney|paralegal|office manager|workplace coordinator|facilities|receptionist|payroll|accounting|accountant|finance manager|tax |audit |compliance)\b/i;

/**
 * Resolve work mode from structured API fields first, then explicit JD text. Never defaults to ONSITE.
 */
export function resolveWorkMode(item = {}, jdText = '') {
  const wt = String(item.workplaceType || '').toLowerCase().trim();
  if (wt === 'remote') {
    return { workplaceType: 'REMOTE', workplacePolicy: 'Remote', source: 'api' };
  }
  if (wt === 'hybrid') {
    return { workplaceType: 'HYBRID', workplacePolicy: 'Hybrid', source: 'api' };
  }
  if (wt === 'onsite' || wt === 'on-site' || wt === 'in_office' || wt === 'in-office') {
    return { workplaceType: 'ONSITE', workplacePolicy: 'In-Office', source: 'api' };
  }

  if (item.isRemote === true) {
    return { workplaceType: 'REMOTE', workplacePolicy: 'Remote', source: 'api' };
  }

  const loc = String(item.location || '');
  if (/\b(remote|work from home|wfh)\b/i.test(loc)) {
    return { workplaceType: 'REMOTE', workplacePolicy: 'Remote', source: 'api' };
  }
  if (/\bhybrid\b/i.test(loc)) {
    return { workplaceType: 'HYBRID', workplacePolicy: 'Hybrid', source: 'api' };
  }

  const head = String(jdText || '').slice(0, 800);
  if (/\b(100%\s*remote|fully\s*remote|remote[- ]first|work\s*from\s*home|remote\s*position|remote\s*role)\b/i.test(head)) {
    return { workplaceType: 'REMOTE', workplacePolicy: 'Remote', source: 'jd_text' };
  }
  if (/\bhybrid\s*(?:work|mode|role|position|model)\b/i.test(head)) {
    return { workplaceType: 'HYBRID', workplacePolicy: 'Hybrid', source: 'jd_text' };
  }
  if (/\b(?:on-?site|in-?office)\s*(?:role|position|only|required)\b/i.test(head)) {
    return { workplaceType: 'ONSITE', workplacePolicy: 'In-Office', source: 'jd_text' };
  }

  return { workplaceType: null, workplacePolicy: null, source: null };
}

/**
 * Resolve disclosed compensation from Ashby's structured compensation object.
 * Returns null when undisclosed (never returns placeholder like "Competitive CTC").
 */
export function resolveSalary(comp) {
  if (!comp || typeof comp !== 'object') {
    return { salary: null, source: null };
  }

  let currency = null;
  let minValue = null;
  let maxValue = null;
  let interval = null;

  const components = [];
  if (Array.isArray(comp.compensationTiers)) {
    for (const tier of comp.compensationTiers) {
      if (Array.isArray(tier?.components)) {
        components.push(...tier.components);
      }
    }
  }
  if (components.length === 0 && Array.isArray(comp.summaryComponents)) {
    components.push(...comp.summaryComponents);
  }

  const salaryComp = components.find(c =>
    String(c?.compensationType || '').toLowerCase() === 'salary' &&
    (c?.minValue != null || c?.maxValue != null)
  ) || components.find(c => c?.minValue != null || c?.maxValue != null);

  if (salaryComp) {
    currency = salaryComp.currencyCode || null;
    minValue = salaryComp.minValue != null ? Number(salaryComp.minValue) : null;
    maxValue = salaryComp.maxValue != null ? Number(salaryComp.maxValue) : null;
    interval = salaryComp.interval || null;
  }

  let label = (comp.scrapeableCompensationSalarySummary || comp.compensationTierSummary || '').trim() || null;
  if (!label && (minValue != null || maxValue != null)) {
    const sym = currency === 'INR' ? '₹' : (currency === 'EUR' ? '€' : (currency === 'GBP' ? '£' : '$'));
    const fmt = (n) => (currency === 'INR' ? n.toLocaleString('en-IN') : n.toLocaleString('en-US'));
    const lo = minValue ?? maxValue;
    const hi = maxValue ?? minValue;
    const suffix = /month/i.test(interval || '') ? '/mo' : (/year/i.test(interval || '') ? '/yr' : '');
    label = lo !== hi ? `${sym}${fmt(lo)} - ${sym}${fmt(hi)}${suffix}` : `${sym}${fmt(lo)}${suffix}`;
  }

  if (!label && minValue == null && maxValue == null) {
    return { salary: null, source: null };
  }

  let minInr = null;
  let maxInr = null;
  if (currency === 'INR' || currency === 'USD') {
    const mult = /month/i.test(interval || '') ? 12 : 1;
    const fx = currency === 'USD' ? USD_TO_INR_RATE : 1;
    if (minValue != null) minInr = Math.round(minValue * mult * fx);
    if (maxValue != null) maxInr = Math.round(maxValue * mult * fx);
  }

  return {
    salary: {
      label,
      minInr,
      maxInr,
      ...(currency ? { currency } : {}),
      ...(minValue != null ? { minValue } : {}),
      ...(maxValue != null ? { maxValue } : {}),
      ...(interval ? { interval } : {})
    },
    source: 'api'
  };
}

/**
 * Extract experience from Requirements/Qualifications section (or non-preferred JD lines).
 * Handles ranges (3-5 years) properly using the minimum as the requirement.
 */
export function extractExperience(title = '', jdText = '', isIntern = false) {
  if (isIntern) {
    return { level: 'FRESHER', label: 'Internship', source: 'api', sectionMatched: true };
  }

  const text = String(jdText || '');
  if (text) {
    // Isolate Requirements / Qualifications / What you'll need section if present
    const secMatch = text.match(/(?:^|\n)\s*(?:Requirements|Qualifications|Minimum Qualifications|Basic Qualifications|What you(?:'|’)ll need|Who you are|What we(?:'|’)re looking for)\s*[:\n]+([\s\S]{20,2500}?)(?=\n\s*(?:Preferred Qualifications|Nice to have|Bonus|Benefits|Perks|About Us|Compensation|Equal Opportunity)\b|$)/i);
    const sectionMatched = Boolean(secMatch);
    const scope = secMatch ? secMatch[1] : text;

    // Strip sentences containing "preferred", "nice to have", "bonus", "plus"
    const cleanSentences = scope
      .split(/(?<=[.\n])\s+/)
      .filter(line => !/\b(preferred|nice to have|bonus|plus|desirable)\b/i.test(line))
      .join('\n');

    const rangeMatch = cleanSentences.match(/(\d{1,2})\s*(?:-|to|–|—)\s*(\d{1,2})\s*(?:\+?\s*)?(?:years?|yrs?)\b/i);
    if (rangeMatch) {
      const minY = parseInt(rangeMatch[1], 10);
      const maxY = parseInt(rangeMatch[2], 10);
      if (minY <= 20 && maxY <= 25 && minY <= maxY) {
        return {
          level: minY >= 5 ? 'SENIOR' : (minY >= 2 ? 'MID' : 'FRESHER'),
          label: `${minY}-${maxY} yrs`,
          source: 'jd_text',
          sectionMatched
        };
      }
    }

    const minMatch = cleanSentences.match(/(?:at\s+least|minimum(?:\s+of)?|min\.?)?\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?)\s+(?:of\s+)?(?:[\w\s]{0,25}?)(?:experience|in\s+software|in\s+product|in\s+engineering|in\s+design|in\s+data|in\s+ml)/i)
      || cleanSentences.match(/(?:Experience|Exp\.?)\s*[:\-]\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?)/i);
    if (minMatch) {
      const yrs = parseInt(minMatch[1], 10);
      if (yrs <= 20) {
        return {
          level: yrs >= 5 ? 'SENIOR' : (yrs >= 2 ? 'MID' : 'FRESHER'),
          label: `${yrs}+ yrs`,
          source: 'jd_text',
          sectionMatched
        };
      }
    }
  }

  // Lower-confidence title fallback
  const t = String(title || '').toLowerCase();
  if (/\b(staff|principal|distinguished|fellow|director|vp|head of)\b/.test(t)) {
    return { level: 'SENIOR', label: null, source: 'title', sectionMatched: false };
  }
  if (/\b(senior|sr\.?|lead)\b/.test(t)) {
    return { level: 'SENIOR', label: null, source: 'title', sectionMatched: false };
  }
  if (/\b(junior|jr\.?|entry|associate|new grad)\b/.test(t)) {
    return { level: 'FRESHER', label: null, source: 'title', sectionMatched: false };
  }

  return { level: null, label: null, source: null, sectionMatched: false };
}

/**
 * Determine India eligibility from primary location, addressCountry, and secondaryLocations.
 */
export function resolveIndiaEligibility(item = {}) {
  const locations = [];
  if (item.location) locations.push(String(item.location));
  const country = item.address?.postalAddress?.addressCountry || '';
  if (country) locations.push(String(country));
  if (Array.isArray(item.secondaryLocations)) {
    for (const sec of item.secondaryLocations) {
      if (sec?.location) locations.push(String(sec.location));
      if (sec?.address?.postalAddress?.addressCountry) {
        locations.push(String(sec.address.postalAddress.addressCountry));
      }
    }
  }

  const combined = locations.join(' | ');
  const inIndia = INDIA_COUNTRY_RX.test(country) || INDIA_CITY_RX.test(combined);
  const { workplaceType } = resolveWorkMode(item, '');
  const isRemote = workplaceType === 'REMOTE' || item.isRemote === true;

  if (inIndia) {
    return { inIndia: true, remoteIndiaEligible: isRemote, indiaEligible: true };
  }

  if (!combined.trim() && !isRemote) {
    return { inIndia: false, remoteIndiaEligible: false, indiaEligible: null };
  }

  if (isRemote) {
    const hasGlobal = /\b(anywhere|worldwide|global)\b/i.test(combined);
    const hasExclusion = /\b(except|excluding|other than|not in)\b/i.test(combined);
    const hasForeignRestriction = FOREIGN_ONLY_RX.test(combined) && !hasExclusion;
    if ((hasGlobal || hasExclusion) && !hasForeignRestriction) {
      return { inIndia: false, remoteIndiaEligible: true, indiaEligible: true };
    }
    if (hasForeignRestriction) {
      return { inIndia: false, remoteIndiaEligible: false, indiaEligible: false };
    }
    return { inIndia: false, remoteIndiaEligible: false, indiaEligible: null };
  }

  return {
    inIndia: false,
    remoteIndiaEligible: false,
    indiaEligible: FOREIGN_ONLY_RX.test(combined) ? false : null
  };
}

export function extractSkills(title = '', extra = '') {
  return extractWholeWordSkills([], `${title} ${extra}`, 6);
}
