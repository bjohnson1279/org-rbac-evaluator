import { createHash } from 'node:crypto';
import { collectRefusedEdits, createFieldMatcher, filterFields, highestPrecedence } from './fields.js';
import { resolveRelationships } from './org-graph.js';
import { matchTarget } from './target-conditions.js';
import { isReadAction } from './types.js';
import type {
  AccessDecision,
  AuditEntry,
  EmployeeNode,
  EmployeeStatus,
  EvaluateAccessInput,
  FieldPolicy,
  FieldRule,
  FieldRules,
  FindRefusedEditsInput,
  ReasonCode,
  RedactRecordInput,
  ResolvedRelationship
} from './types.js';

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalize(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`).join(',')}}`;
}

function uniqueSorted(items: Iterable<string>): string[] {
  return [...new Set(items)].sort();
}

function computeDecisionId(input: EvaluateAccessInput): string {
  const sortedOrgChart = [...input.orgChart].sort((a, b) =>
    a.employeeId.localeCompare(b.employeeId)
  );
  const canonicalPayload = canonicalize({
    actorId: input.actorId,
    targetId: input.targetId,
    action: input.action,
    requestedFields: input.requestedFields ? [...input.requestedFields] : [],
    orgChart: sortedOrgChart,
    policy: input.policy
  });
  return createHash('sha256').update(canonicalPayload).digest('hex');
}

function defaultAllowReasonCode(relationship: ResolvedRelationship): ReasonCode {
  switch (relationship) {
    case 'SELF':
      return 'SELF_ACCESS';
    case 'DIRECT_MANAGER':
      return 'DIRECT_REPORT_GRANT';
    case 'DOTTED_LINE_MANAGER':
      return 'DOTTED_LINE_GRANT';
    case 'SKIP_LEVEL_MANAGER':
      return 'SKIP_LEVEL_GRANT';
    case 'DEPT_HRBP':
      return 'HRBP_DEPARTMENT_SCOPE';
    default:
      return 'ROLE_GRANT';
  }
}

/**
 * A `DENY` rule that names `deniedFields` or `readOnlyFields` limits only those fields; any
 * other `DENY` blocks the action.
 */
function isFieldDeny(rule: FieldPolicy): boolean {
  return (
    rule.effect === 'DENY' &&
    ((rule.deniedFields?.length ?? 0) > 0 || (rule.readOnlyFields?.length ?? 0) > 0)
  );
}

function describeFieldDeny(rule: FieldPolicy): string {
  if (!isFieldDeny(rule)) {
    return '';
  }
  return (['deniedFields', 'readOnlyFields'] as const)
    .filter((list) => (rule[list]?.length ?? 0) > 0)
    .map((list) => `, ${list}=[${rule[list]?.join(', ')}]`)
    .join('');
}

/**
 * Turns matched rules into the grants and masks for viewing or editing. Whatever masks a field
 * also blocks edits to it. A default mask is lifted only by an ALLOW rule that names the field
 * for the same right and isn't itself outranked by a rule's mask.
 */
function resolveFieldRules(
  right: 'view' | 'edit',
  matchedRules: readonly FieldPolicy[],
  activeAllows: readonly FieldPolicy[],
  defaultMasked: readonly string[]
): FieldRules {
  const toFieldRules = (rule: FieldPolicy, fields: readonly string[] = []): FieldRule[] =>
    fields.map((field) => ({ field, precedence: rule.precedence ?? 0 }));

  const grants = highestPrecedence(
    activeAllows.flatMap((r) =>
      toFieldRules(r, right === 'view' ? r.allowedFields : r.editableFields)
    )
  );
  const ruleMasks = matchedRules.flatMap((r) => [
    ...toFieldRules(r, r.maskedFields),
    ...toFieldRules(r, r.deniedFields),
    ...(right === 'edit' ? toFieldRules(r, r.readOnlyFields) : [])
  ]);
  const { maskPrecedence } = createFieldMatcher({ grants, masks: ruleMasks });
  const liftedDefaults = new Set(
    grants
      .filter(
        ({ field, precedence = 0 }) => precedence > (maskPrecedence(field) ?? Number.NEGATIVE_INFINITY)
      )
      .map(({ field }) => field)
  );
  const defaultMasks = defaultMasked
    .filter((field) => !liftedDefaults.has(field))
    .map((field) => ({ field }));

  return {
    grants,
    masks: highestPrecedence([...ruleMasks, ...defaultMasks])
  };
}

interface RuleMatchResult {
  matched: boolean;
  reason: string;
}

function evaluateRuleMatch(
  rule: FieldPolicy,
  relationships: readonly ResolvedRelationship[],
  actor: EmployeeNode,
  target: EmployeeNode,
  action: EvaluateAccessInput['action']
): RuleMatchResult {
  if (rule.relationship !== '*' && !relationships.includes(rule.relationship)) {
    return {
      matched: false,
      reason: `Skipped rule '${rule.id}': actor relationships [${relationships.join(', ')}] do not include required '${rule.relationship}'.`
    };
  }

  if (rule.role && rule.role !== '*' && !actor.roles.includes(rule.role)) {
    return {
      matched: false,
      reason: `Skipped rule '${rule.id}': actor roles [${actor.roles.join(', ')}] do not include required role '${rule.role}'.`
    };
  }

  if (rule.action !== '*' && rule.action !== action) {
    return {
      matched: false,
      reason: `Skipped rule '${rule.id}': action '${action}' does not match required '${rule.action}'.`
    };
  }

  const actorStatus: EmployeeStatus = actor.status ?? 'ACTIVE';
  if (rule.actorStatuses && rule.actorStatuses.length > 0) {
    if (!rule.actorStatuses.includes(actorStatus)) {
      return {
        matched: false,
        reason: `Skipped rule '${rule.id}': actor status '${actorStatus}' not in [${rule.actorStatuses.join(', ')}].`
      };
    }
  } else if (rule.effect === 'ALLOW' && actorStatus === 'TERMINATED') {
    return {
      matched: false,
      reason: `Skipped rule '${rule.id}': ALLOW rules apply to TERMINATED actors only when actorStatuses includes 'TERMINATED'.`
    };
  }

  const targetMatch = matchTarget(rule.target, target, rule.effect);
  if (!targetMatch.matched) {
    return {
      matched: false,
      reason: `Skipped rule '${rule.id}': ${targetMatch.detail}.`
    };
  }

  return {
    matched: true,
    reason: `Matched ${rule.effect} rule '${rule.id}' (precedence=${rule.precedence ?? 0}) for relationship='${rule.relationship}', action='${action}'${describeFieldDeny(rule)}${targetMatch.detail ? `; applied as a precaution because ${targetMatch.detail}` : ''}.`
  };
}

/**
 * Pure, deterministic HRIS ReBAC and field-level masking evaluator.
 */
export function evaluateAccess(input: EvaluateAccessInput): AccessDecision {
  const decisionId = computeDecisionId(input);
  const auditTrail: AuditEntry[] = [];
  const pushAudit = (entry: Omit<AuditEntry, 'step'>): void => {
    auditTrail.push({ step: auditTrail.length + 1, ...entry });
  };

  const resolution = resolveRelationships(input.orgChart, input.actorId, input.targetId);
  for (const entry of resolution.auditEntries) {
    pushAudit(entry);
  }

  const defaultMasked = input.policy.defaultMaskedFields ?? [];
  const requestedFields = input.requestedFields ? [...input.requestedFields] : undefined;

  if (!resolution.actor) {
    const maskedFields = uniqueSorted([...(requestedFields ?? []), ...defaultMasked]);
    pushAudit({
      stage: 'FINAL_DECISION',
      effect: 'DENY',
      matched: false,
      reason: `Access denied: actor '${input.actorId}' does not exist in orgChart.`
    });
    return {
      decisionId,
      allowed: false,
      resolvedRelationships: ['NONE'],
      reasonCode: 'ACTOR_NOT_FOUND',
      visibleFields: [],
      maskedFields,
      editableFields: [],
      fieldRules: { grants: [], masks: [] },
      editRules: { grants: [], masks: [] },
      auditTrail
    };
  }

  if (!resolution.target) {
    const maskedFields = uniqueSorted([...(requestedFields ?? []), ...defaultMasked]);
    pushAudit({
      stage: 'FINAL_DECISION',
      effect: 'DENY',
      matched: false,
      reason: `Access denied: target '${input.targetId}' does not exist in orgChart.`
    });
    return {
      decisionId,
      allowed: false,
      resolvedRelationships: ['NONE'],
      reasonCode: 'TARGET_NOT_FOUND',
      visibleFields: [],
      maskedFields,
      editableFields: [],
      fieldRules: { grants: [], masks: [] },
      editRules: { grants: [], masks: [] },
      auditTrail
    };
  }

  const matchedRules: FieldPolicy[] = [];
  const matchedAllows: FieldPolicy[] = [];
  const matchedDenies: FieldPolicy[] = [];

  for (const rule of input.policy.rules) {
    const match = evaluateRuleMatch(
      rule,
      resolution.relationships,
      resolution.actor,
      resolution.target,
      input.action
    );
    pushAudit({
      stage: 'RULE_EVALUATION',
      ruleId: rule.id,
      effect: rule.effect,
      matched: match.matched,
      reason: match.reason
    });
    if (match.matched) {
      matchedRules.push(rule);
      if (rule.effect === 'ALLOW') {
        matchedAllows.push(rule);
      } else if (!isFieldDeny(rule)) {
        matchedDenies.push(rule);
      }
    }
  }

  const maxAllowPrecedence =
    matchedAllows.length > 0
      ? Math.max(...matchedAllows.map((r) => r.precedence ?? 0))
      : Number.NEGATIVE_INFINITY;
  const maxDenyPrecedence =
    matchedDenies.length > 0
      ? Math.max(...matchedDenies.map((r) => r.precedence ?? 0))
      : Number.NEGATIVE_INFINITY;

  // Explicit DENY always overrides ALLOW at the same or lower precedence.
  if (matchedDenies.length > 0 && maxDenyPrecedence >= maxAllowPrecedence) {
    const topDeny = matchedDenies.reduce((best, curr) =>
      (curr.precedence ?? 0) > (best.precedence ?? 0) ? curr : best
    );
    const maskedFields = uniqueSorted([
      ...(requestedFields ?? []),
      ...defaultMasked,
      ...matchedDenies.flatMap((r) => r.maskedFields ?? [])
    ]);
    const reasonCode: ReasonCode =
      matchedAllows.length > 0
        ? 'EXPLICIT_DENY_OVERRIDE'
        : (topDeny.reasonCode ?? 'EXPLICIT_DENY_OVERRIDE');

    pushAudit({
      stage: 'FINAL_DECISION',
      ruleId: topDeny.id,
      effect: 'DENY',
      matched: true,
      reason:
        matchedAllows.length > 0
          ? `Access denied by explicit DENY rule '${topDeny.id}' (precedence=${topDeny.precedence ?? 0}), overriding ${matchedAllows.length} ALLOW rule(s).`
          : `Access denied by explicit DENY rule '${topDeny.id}'.`
    });

    return {
      decisionId,
      allowed: false,
      resolvedRelationships: resolution.relationships,
      reasonCode,
      visibleFields: [],
      maskedFields,
      editableFields: [],
      fieldRules: { grants: [], masks: [] },
      editRules: { grants: [], masks: [] },
      auditTrail
    };
  }

  if (matchedAllows.length === 0) {
    const maskedFields = uniqueSorted([...(requestedFields ?? []), ...defaultMasked]);
    pushAudit({
      stage: 'FINAL_DECISION',
      effect: 'DENY',
      matched: false,
      reason: `Access denied by default: no matching ALLOW rule for relationships [${resolution.relationships.join(', ')}], action='${input.action}'.`
    });
    return {
      decisionId,
      allowed: false,
      resolvedRelationships: resolution.relationships,
      reasonCode: 'NO_MATCHING_POLICY',
      visibleFields: [],
      maskedFields,
      editableFields: [],
      fieldRules: { grants: [], masks: [] },
      editRules: { grants: [], masks: [] },
      auditTrail
    };
  }

  // Allowed: compute visibleFields and maskedFields deterministically.
  const topAllow = matchedAllows.reduce((best, curr) =>
    (curr.precedence ?? 0) > (best.precedence ?? 0) ? curr : best
  );

  // An outranked DENY still cancels the ALLOW rules at or below its own precedence.
  const activeAllows = matchedAllows.filter((r) => (r.precedence ?? 0) > maxDenyPrecedence);
  const policyRules = resolveFieldRules('view', matchedRules, activeAllows, defaultMasked);
  const { grantPrecedence, isVisible } = createFieldMatcher(policyRules);
  const hasRequest = requestedFields !== undefined && requestedFields.length > 0;

  const visibleFields = uniqueSorted(
    (hasRequest ? requestedFields : policyRules.grants.map((grant) => grant.field)).filter(
      isVisible
    )
  );
  const visible = new Set(visibleFields);
  const refusedFields = hasRequest ? requestedFields.filter((field) => !visible.has(field)) : [];
  const maskedFields = uniqueSorted([
    ...refusedFields,
    ...policyRules.masks
      .map((mask) => mask.field)
      .filter((field) => !isVisible(field))
  ]);

  const editRules: FieldRules = isReadAction(input.action)
    ? { grants: [], masks: [] }
    : resolveFieldRules('edit', matchedRules, activeAllows, defaultMasked);
  const editMatcher = createFieldMatcher(editRules);
  const editableFields = uniqueSorted(
    (hasRequest
      ? requestedFields
      : [...policyRules.grants, ...editRules.grants].map((grant) => grant.field)
    ).filter((field) => isVisible(field) && editMatcher.isVisible(field))
  );

  // Limit the grants to what was requested, keeping higher grants on children of requested objects.
  let grants = policyRules.grants.filter((grant) => isVisible(grant.field));
  if (hasRequest) {
    const requestedGrants = visibleFields.map((field) => ({
      field,
      precedence: grantPrecedence(field)
    }));
    const requested = createFieldMatcher({ grants: requestedGrants, masks: [] });
    grants = highestPrecedence([
      ...requestedGrants,
      ...grants.filter((grant) => requested.isVisible(grant.field))
    ]);
  }

  pushAudit({
    stage: 'FIELD_RESOLUTION',
    ruleId: topAllow.id,
    effect: 'ALLOW',
    matched: true,
    reason: `Resolved ${visibleFields.length} visible field(s) and ${maskedFields.length} masked field(s), ${editableFields.length} of the visible field(s) editable.${
      activeAllows.length < matchedAllows.length
        ? ` Ignored the fields of ${matchedAllows.length - activeAllows.length} ALLOW rule(s) at or below DENY precedence ${maxDenyPrecedence}.`
        : ''
    }`
  });

  let reasonCode: ReasonCode;
  if (refusedFields.length > 0 && visibleFields.length === 0) {
    reasonCode = 'SENSITIVE_FIELD_MASKED';
  } else if (topAllow.reasonCode) {
    reasonCode = topAllow.reasonCode;
  } else {
    reasonCode = defaultAllowReasonCode(
      topAllow.relationship === '*' ? resolution.relationships[0] : topAllow.relationship
    );
  }

  pushAudit({
    stage: 'FINAL_DECISION',
    ruleId: topAllow.id,
    effect: 'ALLOW',
    matched: true,
    reason: `Access granted by rule '${topAllow.id}' with reasonCode='${reasonCode}'.`
  });

  return {
    decisionId,
    allowed: true,
    resolvedRelationships: resolution.relationships,
    reasonCode,
    visibleFields,
    maskedFields,
    editableFields,
    fieldRules: { grants, masks: policyRules.masks },
    editRules,
    auditTrail
  };
}

/**
 * Pure helper returning a copy of `record` that keeps only values the decision's
 * `fieldRules` make visible at each depth. Every other value is replaced with
 * `"[REDACTED]"` (default) or omitted when `mode: 'omit'`.
 * When `decision.allowed` is false, all fields are masked or omitted.
 */
export function redactRecord<T extends Record<string, unknown>>(
  input: RedactRecordInput<T>
): Record<string, unknown> {
  const { record, decision, mode = 'redact', redactionPlaceholder = '[REDACTED]' } = input;

  return filterFields(
    record,
    decision.allowed ? decision.fieldRules : { grants: [], masks: [] },
    mode === 'redact' ? redactionPlaceholder : undefined
  );
}

/**
 * Pure helper returning the paths in `changes` that the decision doesn't let the actor edit,
 * sorted. Save the changes only when the list is empty. Replacing or clearing an object or list
 * is refused when it holds anything the actor can't edit. When `decision.allowed` is false,
 * every change is refused.
 */
export function findRefusedEdits(input: FindRefusedEditsInput): string[] {
  const { record, changes, decision } = input;
  const none: FieldRules = { grants: [], masks: [] };
  const view = createFieldMatcher(decision.allowed ? decision.fieldRules : none);
  const edit = createFieldMatcher(decision.allowed ? decision.editRules : none);

  return uniqueSorted(
    collectRefusedEdits(changes, record, (path) => view.isVisible(path) && edit.isVisible(path))
  );
}
