export const EMPLOYEE_ROLES = [
  'EMPLOYEE',
  'MANAGER',
  'HR_ADMIN',
  'PAYROLL_ADMIN',
  'DEPT_HRBP'
] as const;

export type EmployeeRole = (typeof EMPLOYEE_ROLES)[number];

export const EMPLOYEE_STATUSES = ['ACTIVE', 'FROZEN', 'TERMINATED'] as const;

export type EmployeeStatus = (typeof EMPLOYEE_STATUSES)[number];

export const ACCESS_ACTIONS = [
  'READ_PROFILE',
  'READ_COMPENSATION',
  'READ_SSN',
  'APPROVE_TIME_OFF',
  'EDIT_JOB_INFO',
  'TERMINATE'
] as const;

export type AccessAction = (typeof ACCESS_ACTIONS)[number];

export const RESOLVED_RELATIONSHIPS = [
  'SELF',
  'DIRECT_MANAGER',
  'DOTTED_LINE_MANAGER',
  'SKIP_LEVEL_MANAGER',
  'DEPT_HRBP',
  'PEER',
  'NONE'
] as const;

export type ResolvedRelationship = (typeof RESOLVED_RELATIONSHIPS)[number];

export const POLICY_EFFECTS = ['ALLOW', 'DENY'] as const;

export type PolicyEffect = (typeof POLICY_EFFECTS)[number];

export const REASON_CODES = [
  'SELF_ACCESS',
  'DIRECT_REPORT_GRANT',
  'DOTTED_LINE_GRANT',
  'SKIP_LEVEL_GRANT',
  'HRBP_DEPARTMENT_SCOPE',
  'ROLE_GRANT',
  'EXPLICIT_DENY_OVERRIDE',
  'SENSITIVE_FIELD_MASKED',
  'NO_MATCHING_POLICY',
  'ACTOR_NOT_FOUND',
  'TARGET_NOT_FOUND'
] as const;

export type ReasonCode = (typeof REASON_CODES)[number];

export const AUDIT_STAGES = [
  'GRAPH_RESOLUTION',
  'CYCLE_DETECTION',
  'RULE_EVALUATION',
  'FIELD_RESOLUTION',
  'FINAL_DECISION'
] as const;

export type AuditStage = (typeof AUDIT_STAGES)[number];

export interface EmployeeNode {
  employeeId: string;
  departmentId: string;
  locationId: string;
  managerId?: string | null;
  dottedLineManagerIds?: string[];
  roles: EmployeeRole[];
  hrbpDepartments?: string[];
  status?: EmployeeStatus;
}

export interface FieldPolicy {
  id: string;
  description?: string;
  effect: PolicyEffect;
  relationship: ResolvedRelationship | '*';
  role?: EmployeeRole | '*';
  action: AccessAction | '*';
  actorStatuses?: EmployeeStatus[];
  precedence?: number;
  allowedFields?: string[];
  maskedFields?: string[];
  reasonCode?: ReasonCode;
}

export interface AccessPolicy {
  policyId: string;
  version: string;
  rules: FieldPolicy[];
  defaultMaskedFields?: string[];
}

export interface AuditEntry {
  step: number;
  stage: AuditStage;
  ruleId?: string;
  effect?: PolicyEffect;
  matched: boolean;
  reason: string;
}

export interface AccessDecision {
  decisionId: string;
  allowed: boolean;
  /** Every relationship the actor holds to the target, closest first; `['NONE']` when there is none. */
  resolvedRelationships: ResolvedRelationship[];
  reasonCode: ReasonCode;
  visibleFields: string[];
  maskedFields: string[];
  auditTrail: AuditEntry[];
}

export interface EvaluateAccessInput {
  orgChart: readonly EmployeeNode[];
  policy: AccessPolicy;
  actorId: string;
  targetId: string;
  action: AccessAction;
  requestedFields?: readonly string[];
}

export interface RedactRecordInput<T extends Record<string, unknown> = Record<string, unknown>> {
  record: T;
  decision: Pick<AccessDecision, 'allowed' | 'visibleFields' | 'maskedFields'>;
  mode?: 'redact' | 'omit';
  redactionPlaceholder?: string;
}
