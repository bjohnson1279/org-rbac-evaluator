import type { AuditEntry, EmployeeNode, ResolvedRelationship } from './types.js';

export interface RelationshipResolution {
  relationship: ResolvedRelationship;
  actor?: EmployeeNode;
  target?: EmployeeNode;
  cycleDetected: boolean;
  cyclePath?: string[];
  auditEntries: Omit<AuditEntry, 'step'>[];
}

/**
 * Pure, cycle-safe relationship resolver for HRIS org charts.
 *
 * Deterministic precedence:
 * SELF > DIRECT_MANAGER > DOTTED_LINE_MANAGER > SKIP_LEVEL_MANAGER > DEPT_HRBP > PEER > NONE
 */
export function resolveRelationship(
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
      relationship: 'NONE',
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
      relationship: 'NONE',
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

  // Apply deterministic precedence order
  if (actorId === targetId) {
    auditEntries.push({
      stage: 'GRAPH_RESOLUTION',
      matched: true,
      reason: `Actor '${actorId}' matches target '${targetId}'; resolved relationship to SELF.`
    });
    return {
      relationship: 'SELF',
      actor,
      target,
      cycleDetected,
      cyclePath,
      auditEntries
    };
  }

  if (directManagerId === actorId) {
    auditEntries.push({
      stage: 'GRAPH_RESOLUTION',
      matched: true,
      reason: `Actor '${actorId}' is the direct managerId of '${targetId}'; resolved relationship to DIRECT_MANAGER.`
    });
    return {
      relationship: 'DIRECT_MANAGER',
      actor,
      target,
      cycleDetected,
      cyclePath,
      auditEntries
    };
  }

  if (target.dottedLineManagerIds?.includes(actorId)) {
    auditEntries.push({
      stage: 'GRAPH_RESOLUTION',
      matched: true,
      reason: `Actor '${actorId}' is in dottedLineManagerIds of '${targetId}'; resolved relationship to DOTTED_LINE_MANAGER.`
    });
    return {
      relationship: 'DOTTED_LINE_MANAGER',
      actor,
      target,
      cycleDetected,
      cyclePath,
      auditEntries
    };
  }

  if (skipLevelManagerIds.includes(actorId)) {
    auditEntries.push({
      stage: 'GRAPH_RESOLUTION',
      matched: true,
      reason: `Actor '${actorId}' is an ancestor (depth >= 2) in '${targetId}' management chain; resolved relationship to SKIP_LEVEL_MANAGER.`
    });
    return {
      relationship: 'SKIP_LEVEL_MANAGER',
      actor,
      target,
      cycleDetected,
      cyclePath,
      auditEntries
    };
  }

  if (
    actor.roles.includes('DEPT_HRBP') &&
    Boolean(actor.hrbpDepartments?.includes(target.departmentId))
  ) {
    auditEntries.push({
      stage: 'GRAPH_RESOLUTION',
      matched: true,
      reason: `Actor '${actorId}' has DEPT_HRBP role scoped to target department '${target.departmentId}'; resolved relationship to DEPT_HRBP.`
    });
    return {
      relationship: 'DEPT_HRBP',
      actor,
      target,
      cycleDetected,
      cyclePath,
      auditEntries
    };
  }

  const sharesManager =
    Boolean(actor.managerId) &&
    Boolean(target.managerId) &&
    actor.managerId === target.managerId;
  const sharesDepartment = actor.departmentId === target.departmentId;

  if (sharesManager || sharesDepartment) {
    auditEntries.push({
      stage: 'GRAPH_RESOLUTION',
      matched: true,
      reason: sharesManager
        ? `Actor '${actorId}' and target '${targetId}' share manager '${actor.managerId}'; resolved relationship to PEER.`
        : `Actor '${actorId}' and target '${targetId}' share department '${actor.departmentId}'; resolved relationship to PEER.`
    });
    return {
      relationship: 'PEER',
      actor,
      target,
      cycleDetected,
      cyclePath,
      auditEntries
    };
  }

  auditEntries.push({
    stage: 'GRAPH_RESOLUTION',
    matched: false,
    reason: `No hierarchical, HRBP, or peer relationship between '${actorId}' and '${targetId}'; resolved relationship to NONE.`
  });

  return {
    relationship: 'NONE',
    actor,
    target,
    cycleDetected,
    cyclePath,
    auditEntries
  };
}
