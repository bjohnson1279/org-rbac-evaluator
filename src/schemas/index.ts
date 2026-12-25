import { z } from 'zod';
import {
  ACCESS_ACTIONS,
  AUDIT_STAGES,
  EMPLOYEE_ROLES,
  EMPLOYEE_STATUSES,
  POLICY_EFFECTS,
  REASON_CODES,
  RESOLVED_RELATIONSHIPS,
  isReadAction
} from '../domain/index.js';

export const EmployeeRoleSchema = z.enum(EMPLOYEE_ROLES);
export const EmployeeStatusSchema = z.enum(EMPLOYEE_STATUSES);
export const AccessActionSchema = z.enum(ACCESS_ACTIONS);
export const ResolvedRelationshipSchema = z.enum(RESOLVED_RELATIONSHIPS);
export const PolicyEffectSchema = z.enum(POLICY_EFFECTS);
export const ReasonCodeSchema = z.enum(REASON_CODES);
export const AuditStageSchema = z.enum(AUDIT_STAGES);

export const EmployeeNodeSchema = z
  .object({
    employeeId: z.string().min(1),
    departmentId: z.string().min(1),
    locationId: z.string().min(1),
    managerId: z.string().min(1).nullable().optional(),
    dottedLineManagerIds: z.array(z.string().min(1)).optional(),
    roles: z.array(EmployeeRoleSchema).min(1),
    hrbpDepartments: z.array(z.string().min(1)).optional(),
    status: EmployeeStatusSchema.optional(),
    level: z.number().int().optional()
  })
  .strict();

export const TargetConditionsSchema = z
  .object({
    roles: z.array(EmployeeRoleSchema).min(1).optional(),
    statuses: z.array(EmployeeStatusSchema).min(1).optional(),
    locationIds: z.array(z.string().min(1)).min(1).optional(),
    minLevel: z.number().int().optional(),
    maxLevel: z.number().int().optional()
  })
  .strict()
  .refine((target) => Object.values(target).some((condition) => condition !== undefined), {
    message: 'target needs at least one condition; leave it out to match every target'
  })
  .refine(
    ({ minLevel, maxLevel }) =>
      minLevel === undefined || maxLevel === undefined || minLevel <= maxLevel,
    { path: ['minLevel'], message: 'minLevel must not be above maxLevel' }
  );

export const FieldPolicySchema = z
  .object({
    id: z.string().min(1),
    description: z.string().optional(),
    effect: PolicyEffectSchema,
    relationship: z.union([ResolvedRelationshipSchema, z.literal('*')]),
    role: z.union([EmployeeRoleSchema, z.literal('*')]).optional(),
    action: z.union([AccessActionSchema, z.literal('*')]),
    actorStatuses: z.array(EmployeeStatusSchema).optional(),
    target: TargetConditionsSchema.optional(),
    precedence: z.number().int().optional(),
    allowedFields: z.array(z.string().min(1)).optional(),
    maskedFields: z.array(z.string().min(1)).optional(),
    deniedFields: z.array(z.string().min(1)).min(1).optional(),
    editableFields: z.array(z.string().min(1)).optional(),
    readOnlyFields: z.array(z.string().min(1)).min(1).optional(),
    reasonCode: ReasonCodeSchema.optional()
  })
  .strict()
  .refine((rule) => rule.effect === 'DENY' || rule.deniedFields === undefined, {
    path: ['deniedFields'],
    message: 'deniedFields is only valid on DENY rules; use maskedFields on ALLOW rules'
  })
  .refine((rule) => rule.effect === 'ALLOW' || rule.editableFields === undefined, {
    path: ['editableFields'],
    message: 'editableFields is only valid on ALLOW rules; use readOnlyFields on DENY rules'
  })
  .refine(
    (rule) =>
      !isReadAction(rule.action) ||
      (rule.editableFields === undefined && rule.readOnlyFields === undefined),
    {
      path: ['action'],
      message: 'editableFields and readOnlyFields have no effect on read actions'
    }
  );

export const AccessPolicySchema = z
  .object({
    policyId: z.string().min(1),
    version: z.string().min(1),
    rules: z.array(FieldPolicySchema),
    defaultMaskedFields: z.array(z.string().min(1)).optional()
  })
  .strict();

export const EvaluateAccessRequestSchema = z
  .object({
    orgChart: z.array(EmployeeNodeSchema).min(1),
    policy: AccessPolicySchema,
    actorId: z.string().min(1),
    targetId: z.string().min(1),
    action: AccessActionSchema,
    requestedFields: z.array(z.string().min(1)).optional()
  })
  .strict();

export const AuditEntrySchema = z
  .object({
    step: z.number().int().positive(),
    stage: AuditStageSchema,
    ruleId: z.string().optional(),
    effect: PolicyEffectSchema.optional(),
    matched: z.boolean(),
    reason: z.string()
  })
  .strict();

export const FieldRuleSchema = z
  .object({
    field: z.string(),
    precedence: z.number().int().optional()
  })
  .strict();

export const FieldRulesSchema = z
  .object({
    grants: z.array(FieldRuleSchema),
    masks: z.array(FieldRuleSchema)
  })
  .strict();

export const AccessDecisionSchema = z
  .object({
    decisionId: z.string().length(64),
    allowed: z.boolean(),
    resolvedRelationships: z.array(ResolvedRelationshipSchema).min(1),
    reasonCode: ReasonCodeSchema,
    visibleFields: z.array(z.string()),
    maskedFields: z.array(z.string()),
    editableFields: z.array(z.string()),
    fieldRules: FieldRulesSchema,
    editRules: FieldRulesSchema,
    auditTrail: z.array(AuditEntrySchema)
  })
  .strict();

export const HealthResponseSchema = z
  .object({
    status: z.literal('ok'),
    service: z.string(),
    version: z.string()
  })
  .strict();

export const ProblemDetailsSchema = z
  .object({
    type: z.string(),
    title: z.string(),
    status: z.number().int(),
    detail: z.string(),
    instance: z.string().optional(),
    errors: z
      .array(
        z.object({
          path: z.string(),
          message: z.string()
        })
      )
      .optional()
  })
  .strict();

export type EvaluateAccessRequestDto = z.infer<typeof EvaluateAccessRequestSchema>;
export type AccessDecisionDto = z.infer<typeof AccessDecisionSchema>;
export type ProblemDetailsDto = z.infer<typeof ProblemDetailsSchema>;
