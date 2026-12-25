import type { AuditEntry, EmployeeNode, ResolvedRelationship } from './types.js';

export interface RelationshipResolution {
  /** Every relationship the actor holds, closest first. Never empty: `['NONE']` when there is none. */
  relationships: [ResolvedRelationship, ...ResolvedRelationship[]];
  actor?: EmployeeNode;
  target?: EmployeeNode;
  cycleDetected: boolean;
  cyclePath?: string[];
  auditEntries: Omit<AuditEntry, 'step'>[];
}

/**
 * Pure, cycle-safe relationship resolver for HRIS org charts.
 *
 * Returns every relationship that holds, in this order:
 * DIRECT_MANAGER, DOTTED_LINE_MANAGER, SKIP_LEVEL_MANAGER, DEPT_HRBP.
 *
 * SELF is always returned alone, so no one gains manager or HRBP rights over their own record.
 * PEER and NONE are fallbacks for when nothing above applies, so a PEER rule never reaches
 * a manager or HRBP who happens to share the target's department.
 */
export function resolveRelationships(
  orgChart: readonly EmployeeNode[],
  actorId: string,
  targetId: string
): RelationshipResolution {
  const nodeMap = new Map<string, EmployeeNode>();
  for (const node of orgChart) {
    nodeMap.set(node.employeeId, node);
  }

  const actor = nodeMap.get(actorId);
  const target = nodeMap.get(targetId);
  const auditEntries: Omit<AuditEntry, 'step'>[] = [];

  if (!actor) {
    auditEntries.push({
      stage: 'GRAPH_RESOLUTION',
      matched: false,
      reason: `Actor '${actorId}' not found in orgChart; resolved relationship to NONE.`
    });
    return {
      relationships: ['NONE'],
      actor: undefined,
      target,
      cycleDetected: false,
      auditEntries
    };
  }

  if (!target) {
    auditEntries.push({
      stage: 'GRAPH_RESOLUTION',
      matched: false,
      reason: `Target '${targetId}' not found in orgChart; resolved relationship to NONE.`
    });
    return {
      relationships: ['NONE'],
      actor,
      target: undefined,
      cycleDetected: false,
      auditEntries
    };
  }

  // Always traverse target's managerId chain with cycle detection so malformed graphs
  // never infinite-loop and always emit a clear audit entry.
  const visited = new Set<string>([target.employeeId]);
  const path: string[] = [target.employeeId];
  let cycleDetected = false;
  let cyclePath: string[] | undefined;
  // Managers reached through a cycle are untrusted: any link in the loop may be the wrong one.
  let trustedManagers: string[] | undefined;

  let current: EmployeeNode | undefined = target;

  while (current?.managerId) {
    const nextManagerId = current.managerId;

    if (visited.has(nextManagerId)) {
      cycleDetected = true;
      cyclePath = [...path, nextManagerId];
      trustedManagers = path.slice(1, path.indexOf(nextManagerId) + 1);
      auditEntries.push({
        stage: 'CYCLE_DETECTION',
        matched: true,
        reason: `Cycle detected in managerId chain: ${cyclePath.join(' -> ')}. Traversal halted safely; managers reached through the cycle are ignored.`
      });
      break;
    }

    visited.add(nextManagerId);
    path.push(nextManagerId);
    current = nodeMap.get(nextManagerId);
  }

  const [directManagerId, ...skipLevelManagerIds] = trustedManagers ?? path.slice(1);

  const resolved: ResolvedRelationship[] = [];
  const addRelationship = (relationship: ResolvedRelationship, explanation: string): void => {
    resolved.push(relationship);
    auditEntries.push({
      stage: 'GRAPH_RESOLUTION',
      matched: relationship !== 'NONE',
      reason: `${explanation}; resolved relationship to ${relationship}.`
    });
  };

  if (actorId === targetId) {
    addRelationship('SELF', `Actor '${actorId}' matches target '${targetId}'`);
  } else {
    if (directManagerId === actorId) {
      addRelationship(
        'DIRECT_MANAGER',
        `Actor '${actorId}' is the direct managerId of '${targetId}'`
      );
    }
    if (target.dottedLineManagerIds?.includes(actorId)) {
      addRelationship(
        'DOTTED_LINE_MANAGER',
        `Actor '${actorId}' is in dottedLineManagerIds of '${targetId}'`
      );
    }
    if (skipLevelManagerIds.includes(actorId)) {
      addRelationship(
        'SKIP_LEVEL_MANAGER',
        `Actor '${actorId}' is an ancestor (depth >= 2) in '${targetId}' management chain`
      );
    }
    if (
      actor.roles.includes('DEPT_HRBP') &&
      actor.hrbpDepartments?.includes(target.departmentId)
    ) {
      addRelationship(
        'DEPT_HRBP',
        `Actor '${actorId}' has DEPT_HRBP role scoped to target department '${target.departmentId}'`
      );
    }
  }

  if (resolved.length === 0) {
    if (actor.managerId && actor.managerId === target.managerId) {
      addRelationship(
        'PEER',
        `Actor '${actorId}' and target '${targetId}' share manager '${actor.managerId}'`
      );
    } else if (actor.departmentId === target.departmentId) {
      addRelationship(
        'PEER',
        `Actor '${actorId}' and target '${targetId}' share department '${actor.departmentId}'`
      );
    } else {
      addRelationship(
        'NONE',
        `No hierarchical, HRBP, or peer relationship between '${actorId}' and '${targetId}'`
      );
    }
  }

  const [closest = 'NONE', ...others] = resolved;
  return {
    relationships: [closest, ...others],
    actor,
    target,
    cycleDetected,
    cyclePath,
    auditEntries
  };
}
