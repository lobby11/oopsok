/**
 * Unified Job Schema Validator (Zod)
 * Ensures every emitted job conforms to the ROON canonical schema and logs
 * exact field-level validation failures instead of silently dropping records.
 */

import { z } from 'zod';

export const SalarySchema = z.object({
  label: z.string().nullable(),
  minInr: z.number().nullable(),
  maxInr: z.number().nullable()
});

export const JobSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  company: z.string().min(1).nullable(),
  category: z.enum(['ENGINEERING', 'PRODUCT', 'ML_AI', 'DESIGN', 'DATA']),
  subCategory: z.string().min(1),
  canonicalRole: z.string().optional(),
  jobType: z.enum(['INTERNSHIP', 'FULL_TIME', 'CONTRACT', 'PART_TIME', 'HIRING_CHALLENGE']).nullable(),
  experienceLevel: z.string().nullable(),
  experienceLabel: z.string().nullable(),
  roleLevel: z.string().nullable(),
  workplaceType: z.enum(['REMOTE', 'HYBRID', 'ONSITE']).nullable(),
  workplacePolicy: z.string().nullable(),
  timing: z.string().nullable(),
  location: z.string().min(1).nullable(),
  citySlug: z.string().min(1).nullable(),
  citySlugs: z.array(z.string()).optional(),
  salary: SalarySchema.nullable(),
  skills: z.array(z.string()),
  platform: z.string().min(1),
  applyUrl: z.string().url(),
  shareUrl: z.string().min(1),
  postedAt: z.string().min(1).nullable(),
  startDate: z.string().nullable().optional(),
  deadline: z.string().nullable(),
  expiresAt: z.string().min(1).nullable(),
  contentHash: z.string().min(1).optional(),
  openings: z.number().int().positive().nullable().optional(),
  appliedCount: z.number().int().nonnegative().nullable().optional(),
  eligibility: z.string().nullable().optional(),
  indiaEligible: z.boolean().nullable().optional(),
  inIndia: z.boolean().optional(),
  remoteIndiaEligible: z.boolean().optional(),
  provenance: z.record(z.string(), z.string().nullable()).optional(),
  secondaryCategories: z.array(z.string()).optional(),
  mlTier: z.number().optional(),
  matchedSignals: z.array(z.string()).optional(),
  roleConfidence: z.number().optional(),
  classificationSource: z.string().optional(),
  domains: z.array(z.string()).optional(),
  secondaryRoles: z.array(z.string()).optional(),
  stack: z.array(z.string()).optional(),
  _jdText: z.string().optional()
}).passthrough();

/**
 * Validate a normalized job against JobSchema.
 * @param {object} job
 * @returns {{ valid: boolean, data?: object, fieldErrors?: string[] }}
 */
export function validateJob(job) {
  const parsed = JobSchema.safeParse(job);
  if (parsed.success) {
    return { valid: true, data: parsed.data };
  }
  const fieldErrors = parsed.error.issues.map(
    (issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`
  );
  return { valid: false, fieldErrors };
}
