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

/** Read actions never make a field editable. */
export function isReadAction(action: AccessAction | '*'): boolean {
  return action.startsWith('READ_');
}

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
  /** Seniority as a number, higher being more senior. */
  level?: number;
}

/** Limits a rule to some targets. Every condition that is set must hold. */
export interface TargetConditions {
  /** The target holds at least one of these roles. */
  roles?: EmployeeRole[];
  /** A target without a status counts as `ACTIVE`. */
  statuses?: EmployeeStatus[];
  locationIds?: string[];
  /** Lowest level the rule applies to, inclusive. */
  minLevel?: number;
  /** Highest level the rule applies to, inclusive. */
  maxLevel?: number;
}

export interface FieldPolicy {
  id: string;
  description?: string;
  effect: PolicyEffect;
  relationship: ResolvedRelationship | '*';
  role?: EmployeeRole | '*';
  action: AccessAction | '*';
  actorStatuses?: EmployeeStatus[];
  target?: TargetConditions;
  precedence?: number;
  /** Fields the actor can view. */
  allowedFields?: string[];
  /** Fields the actor can also edit. They must be visible too, and read actions ignore this list. */
  editableFields?: string[];
  /** Hides these fields from grants at the same or lower precedence. */
  maskedFields?: string[];
  /** Limits a `DENY` rule to these fields instead of the whole action. */
  deniedFields?: string[];
  /**
   * Blocks edits to these fields from grants at the same or lower precedence, without hiding them.
   * On a `DENY` rule, also limits the rule to those edits instead of the whole action.
   */
  readOnlyFields?: string[];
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

export interface FieldRule {
  field: string;
  /** Left out for default masks, which outrank every grant. */
  precedence?: number;
}

/** A field is visible when its highest grant outranks its highest mask. */
export interface FieldRules {
  grants: FieldRule[];
  masks: FieldRule[];
}

export interface AccessDecision {
  decisionId: string;
  allowed: boolean;
  /** Every relationship the actor holds to the target, closest first; `['NONE']` when there is none. */
  resolvedRelationships: ResolvedRelationship[];
  reasonCode: ReasonCode;
  visibleFields: string[];
  maskedFields: string[];
  /** The visible fields that the actor can also edit; always empty for read actions. */
  editableFields: string[];
  /** The grants and masks behind `visibleFields` and `maskedFields`; `redactRecord` applies these to nested values. */
  fieldRules: FieldRules;
  /** The same for edits. A field is editable only when both `fieldRules` and `editRules` allow it. */
  editRules: FieldRules;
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
  decision: Pick<AccessDecision, 'allowed' | 'fieldRules'>;
  mode?: 'redact' | 'omit';
  redactionPlaceholder?: string;
}

export interface FindRefusedEditsInput {
  /** The record as it is now, before the changes and before any redaction. */
  record: Record<string, unknown>;
  /** Only the values to change. Nested objects are merged into the record; any other value replaces what is there. */
  changes: Record<string, unknown>;
  decision: Pick<AccessDecision, 'allowed' | 'fieldRules' | 'editRules'>;
}
