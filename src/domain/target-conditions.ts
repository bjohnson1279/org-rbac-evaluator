import type { EmployeeNode, PolicyEffect, TargetConditions } from './types.js';

interface ConditionResult {
  /** `unknown` when missing or unusable data leaves the condition undecided. */
  outcome: 'met' | 'unmet' | 'unknown';
  detail: string;
}

export interface TargetMatchResult {
  matched: boolean;
  /** Why the rule was skipped, or which conditions a matched `DENY` rule could not check. */
  detail?: string;
}

/**
 * Checks a rule's conditions on the target; all of them must hold. A condition that can't be
 * checked fails closed: it never lets an `ALLOW` rule match and never stops a `DENY` rule.
 */
export function matchTarget(
  conditions: TargetConditions | undefined,
  target: EmployeeNode,
  effect: PolicyEffect
): TargetMatchResult {
  if (!conditions) {
    return { matched: true };
  }

  const { roles, statuses, locationIds, minLevel, maxLevel } = conditions;
  const results = [
    checkList('roles', roles, target.roles),
    checkList('status', statuses, [target.status ?? 'ACTIVE']),
    checkList('locationId', locationIds, [target.locationId]),
    checkLevel(target.level, 'below minLevel', minLevel, (level, limit) => level >= limit),
    checkLevel(target.level, 'above maxLevel', maxLevel, (level, limit) => level <= limit)
  ].filter((result) => result !== undefined);

  const unmet = results.find((result) => result.outcome === 'unmet');
  if (unmet) {
    return { matched: false, detail: unmet.detail };
  }
  const unknown = results.find((result) => result.outcome === 'unknown');
  return { matched: !unknown || effect === 'DENY', detail: unknown?.detail };
}

function checkList(
  name: string,
  accepted: readonly string[] | undefined,
  actual: readonly string[]
): ConditionResult | undefined {
  if (accepted === undefined) {
    return undefined;
  }
  if (accepted.length === 0) {
    return { outcome: 'unknown', detail: `the rule's list for target ${name} is empty` };
  }
  return {
    outcome: actual.some((value) => accepted.includes(value)) ? 'met' : 'unmet',
    detail: `target ${name} [${actual.join(', ')}] not in [${accepted.join(', ')}]`
  };
}

function checkLevel(
  level: number | undefined,
  failure: string,
  limit: number | undefined,
  isWithin: (level: number, limit: number) => boolean
): ConditionResult | undefined {
  if (limit === undefined) {
    return undefined;
  }
  if (level === undefined || !Number.isFinite(level)) {
    return { outcome: 'unknown', detail: 'target level is unknown' };
  }
  if (!Number.isFinite(limit)) {
    return { outcome: 'unknown', detail: `the rule's level limit '${limit}' is not a number` };
  }
  return {
    outcome: isWithin(level, limit) ? 'met' : 'unmet',
    detail: `target level ${level} is ${failure} ${limit}`
  };
}
