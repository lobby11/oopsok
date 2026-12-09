import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { classifySoftwareDevJob, extractStackTags } from '../scripts/lib/role_classifier.mjs';
import { classifyProductJob } from '../scripts/lib/product_classifier.mjs';
import { classifyDesignJob, normalizeDesignTitle } from '../scripts/lib/design_classifier.mjs';
import { resolveSalary, resolveIndiaEligibility, extractExperience, classifyDomainJob } from '../scripts/lib/normalize.mjs';
import { extractWholeWordSkills } from '../scripts/lib/text_utils.mjs';

describe('classifySoftwareDevJob', () => {
  it('routes ai_ml_engineer to ML_AI instead of ENGINEERING', () => {
    const cls = classifySoftwareDevJob('AI Engineer');
    assert.strictEqual(cls.category, 'ML_AI');
    assert.strictEqual(cls.canonicalRole, 'ai_ml_engineer');
  });

  it('recognizes Data Engineer, Founding Engineer, and Product Engineer canonical roles', () => {
    const de = classifySoftwareDevJob('Senior Data Platform Engineer');
    assert.strictEqual(de.category, 'ENGINEERING');
    assert.strictEqual(de.canonicalRole, 'data_engineer');
    assert.strictEqual(de.roleLevel, 'Senior');
    assert.strictEqual(de.roleLevelConfidence, 'explicit');

    const fe = classifySoftwareDevJob('Founding Engineer');
    assert.strictEqual(fe.category, 'ENGINEERING');
    assert.strictEqual(fe.canonicalRole, 'founding_engineer');

    const pe = classifySoftwareDevJob('Product Engineer');
    assert.strictEqual(pe.category, 'ENGINEERING');
    assert.strictEqual(pe.canonicalRole, 'product_engineer');
  });

  it('expands backend stack fallback (.NET, Ruby, C++, Kubernetes, AWS, GCP) and detects GCP', () => {
    const gcpTags = extractStackTags('Cloud Engineer (GCP, Google Cloud Platform)');
    assert.ok(gcpTags.includes('GCP'));

    const cpp = classifySoftwareDevJob('C++ Developer');
    assert.strictEqual(cpp.canonicalRole, 'backend');

    const ruby = classifySoftwareDevJob('Ruby Developer');
    assert.strictEqual(ruby.canonicalRole, 'backend');
  });

  it('flags bare L3-L8 numeric levels as company_numeric confidence', () => {
    const l5 = classifySoftwareDevJob('Software Engineer L5');
    assert.strictEqual(l5.roleLevel, 'Senior');
    assert.strictEqual(l5.roleLevelConfidence, 'company_numeric');

    const sr = classifySoftwareDevJob('Senior Software Engineer');
    assert.strictEqual(sr.roleLevel, 'Senior');
    assert.strictEqual(sr.roleLevelConfidence, 'explicit');
  });
});

describe('classifyProductJob', () => {
  it('does not false-positive Group/Lead on Lead Generation or Enterprise Group', () => {
    const lg = classifyProductJob('Product Manager, Lead Generation');
    assert.strictEqual(lg.roleLevel, 'Standard');

    const eg = classifyProductJob('Product Manager, Enterprise Group');
    assert.strictEqual(eg.roleLevel, 'Standard');

    const lead = classifyProductJob('Lead Product Manager');
    assert.strictEqual(lead.roleLevel, 'Group / Lead');
    assert.strictEqual(lead.roleLevelConfidence, 'explicit');
  });

  it('routes Product Engineer as hybrid ENGINEERING with classic_pm secondaryRole, and Founding PM to founding_pm', () => {
    const pe = classifyProductJob('Product Engineer');
    assert.strictEqual(pe.category, 'ENGINEERING');
    assert.strictEqual(pe.canonicalRole, 'product_engineer');
    assert.ok(pe.secondaryRoles.includes('classic_pm'));

    const fpm = classifyProductJob('Founding Product Manager');
    assert.strictEqual(fpm.category, 'PRODUCT');
    assert.strictEqual(fpm.canonicalRole, 'founding_pm');
  });

  it('extracts JD domains beyond 1200 chars / About the team section and flags L-level confidence', () => {
    const longIntro = 'Welcome to our company. '.repeat(70); // > 1600 chars
    const jd = `${longIntro}\nAbout the team:\nYou will own core Fintech payments and lending products.`;
    const pm = classifyProductJob('Product Manager L6', jd);
    assert.strictEqual(pm.roleLevel, 'Group / Lead');
    assert.strictEqual(pm.roleLevelConfidence, 'company_numeric');
    assert.ok(pm.domains.includes('Fintech'));
  });
});

describe('classifyDesignJob', () => {
  it('does not compound interaction designer into interaction designer interaction designer', () => {
    const norm = normalizeDesignTitle('Senior Interaction Designer');
    assert.ok(!norm.includes('interaction designer interaction designer'));
  });

  it('disambiguates CDO (Data vs Design) and ignores Adobe XD in tool lists', () => {
    const dataCdo = classifyDesignJob('CDO', 'Lead data governance, data warehouse, and analytics.');
    assert.strictEqual(dataCdo, null);

    const designCdo = classifyDesignJob('CDO', 'Lead Figma, UX, and product design systems.');
    assert.ok(designCdo);
    assert.strictEqual(designCdo.category, 'DESIGN');

    const normXd = normalizeDesignTitle('UI Designer (Figma, Sketch, XD)');
    assert.ok(!normXd.includes('experience designer'));
  });

  it('blocks Frontend/Software Developer on Design Systems, levels Design Manager as Manager, and routes Design Lead & Creative Director', () => {
    assert.strictEqual(classifyDesignJob('Senior Frontend Developer - Design Systems'), null);

    const dm = classifyDesignJob('Design Manager');
    assert.strictEqual(dm.roleLevel, 'Manager');

    const dl = classifyDesignJob('Design Lead');
    assert.ok(dl);
    assert.strictEqual(dl.subCategory, 'Design Lead');

    const cd = classifyDesignJob('Creative Director');
    assert.ok(cd);
    assert.strictEqual(cd.canonicalRole, 'visual_brand_graphic');
  });
});

describe('normalize.mjs & text_utils.mjs', () => {
  it('converts USD salary to INR via USD_TO_INR_RATE and flags sectionMatched in extractExperience', () => {
    const sal = resolveSalary({
      compensationTiers: [{ components: [{ compensationType: 'Salary', currencyCode: 'USD', minValue: 100000, maxValue: 150000, interval: 'Per Year' }] }]
    });
    assert.ok(sal.salary.minInr > 8000000);

    const expFallback = extractExperience('Engineer', 'We want someone with 3+ years of experience.', false);
    assert.strictEqual(expFallback.sectionMatched, false);
  });

  it('handles exclusion phrasing in resolveIndiaEligibility and prevents "ready to go" -> Go skill', () => {
    const excl = resolveIndiaEligibility({ location: 'Remote, open anywhere except US/UK/EU', isRemote: true });
    assert.strictEqual(excl.indiaEligible, true);

    const skills = extractWholeWordSkills([], 'We are ready to go above and beyond with Python.', 6);
    assert.ok(skills.includes('Python'));
    assert.ok(!skills.includes('Go'));

    const goSkills = extractWholeWordSkills([], 'Tech stack: Go, Python, Kubernetes', 6);
    assert.ok(goSkills.includes('Go'));

    assert.ok(classifyDomainJob('Senior Product Manager')?.roleLevel === 'Senior');
  });
});
