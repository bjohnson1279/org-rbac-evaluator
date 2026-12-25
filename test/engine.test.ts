import { describe, expect, it } from 'vitest';
import {
  evaluateAccess,
  redactRecord,
  type AccessPolicy,
  type EmployeeNode
} from '../src/domain/index.js';

const baseOrgChart: EmployeeNode[] = [
  {
    employeeId: 'emp-vp',
    departmentId: 'engineering',
    locationId: 'us-sf',
    managerId: null,
    roles: ['EMPLOYEE', 'MANAGER'],
    status: 'ACTIVE'
  },
  {
    employeeId: 'emp-mgr',
    departmentId: 'engineering',
    locationId: 'us-sf',
    managerId: 'emp-vp',
    roles: ['EMPLOYEE', 'MANAGER'],
    status: 'ACTIVE'
  },
  {
    employeeId: 'emp-dotted',
    departmentId: 'product',
    locationId: 'us-ny',
    managerId: 'emp-vp',
    roles: ['EMPLOYEE', 'MANAGER'],
    status: 'ACTIVE'
  },
  {
    employeeId: 'emp-ic',
    departmentId: 'engineering',
    locationId: 'us-sf',
    managerId: 'emp-mgr',
    dottedLineManagerIds: ['emp-dotted'],
    roles: ['EMPLOYEE'],
    status: 'ACTIVE'
  },
  {
    employeeId: 'emp-peer',
    departmentId: 'engineering',
    locationId: 'us-sf',
    managerId: 'emp-mgr',
    roles: ['EMPLOYEE'],
    status: 'ACTIVE'
  },
  {
    employeeId: 'emp-hrbp-eng',
    departmentId: 'people',
    locationId: 'us-sf',
    managerId: 'emp-vp',
    roles: ['EMPLOYEE', 'DEPT_HRBP'],
    hrbpDepartments: ['engineering'],
    status: 'ACTIVE'
  },
  {
    employeeId: 'emp-sales',
    departmentId: 'sales',
    locationId: 'us-ny',
    managerId: 'emp-vp',
    roles: ['EMPLOYEE'],
    status: 'ACTIVE'
  },
  {
    employeeId: 'emp-frozen-hr',
    departmentId: 'people',
    locationId: 'us-sf',
    managerId: 'emp-vp',
    roles: ['EMPLOYEE', 'HR_ADMIN', 'DEPT_HRBP'],
    hrbpDepartments: ['engineering', 'sales'],
    status: 'FROZEN'
  }
];

const basePolicy: AccessPolicy = {
  policyId: 'hris-core-rebac',
  version: '2026.1',
  defaultMaskedFields: ['ssn', 'bankAccount', 'baseSalary'],
  rules: [
    {
      id: 'deny-frozen-or-terminated-actor',
      description: 'Block any action by FROZEN or TERMINATED actors',
      effect: 'DENY',
      relationship: '*',
      role: '*',
      action: '*',
      actorStatuses: ['FROZEN', 'TERMINATED'],
      precedence: 100,
      reasonCode: 'EXPLICIT_DENY_OVERRIDE'
    },
    {
      id: 'self-read-profile',
      effect: 'ALLOW',
      relationship: 'SELF',
      role: 'EMPLOYEE',
      action: 'READ_PROFILE',
      precedence: 10,
      allowedFields: ['employeeId', 'name', 'departmentId', 'locationId', 'ptoBalance', 'email'],
      maskedFields: ['ssn', 'bankAccount'],
      reasonCode: 'SELF_ACCESS'
    },
    {
      id: 'self-deny-job-edit',
      effect: 'DENY',
      relationship: 'SELF',
      role: '*',
      action: 'EDIT_JOB_INFO',
      precedence: 50,
      reasonCode: 'EXPLICIT_DENY_OVERRIDE'
    },
    {
      id: 'self-deny-terminate',
      effect: 'DENY',
      relationship: 'SELF',
      role: '*',
      action: 'TERMINATE',
      precedence: 50,
      reasonCode: 'EXPLICIT_DENY_OVERRIDE'
    },
    {
      id: 'direct-mgr-read-profile',
      effect: 'ALLOW',
      relationship: 'DIRECT_MANAGER',
      role: 'MANAGER',
      action: 'READ_PROFILE',
      precedence: 20,
      allowedFields: ['employeeId', 'name', 'departmentId', 'locationId', 'ptoBalance'],
      maskedFields: ['ssn', 'bankAccount'],
      reasonCode: 'DIRECT_REPORT_GRANT'
    },
    {
      id: 'direct-mgr-approve-pto',
      effect: 'ALLOW',
      relationship: 'DIRECT_MANAGER',
      role: 'MANAGER',
      action: 'APPROVE_TIME_OFF',
      precedence: 20,
      allowedFields: ['employeeId', 'ptoBalance'],
      maskedFields: ['ssn', 'baseSalary', 'bankAccount'],
      reasonCode: 'DIRECT_REPORT_GRANT'
    },
    {
      id: 'direct-mgr-deny-ssn',
      effect: 'DENY',
      relationship: 'DIRECT_MANAGER',
      role: '*',
      action: 'READ_SSN',
      precedence: 40,
      maskedFields: ['ssn'],
      reasonCode: 'EXPLICIT_DENY_OVERRIDE'
    },
    {
      id: 'skip-level-read-profile',
      effect: 'ALLOW',
      relationship: 'SKIP_LEVEL_MANAGER',
      role: 'MANAGER',
      action: 'READ_PROFILE',
      precedence: 15,
      allowedFields: ['employeeId', 'name', 'departmentId', 'locationId'],
      maskedFields: ['ssn', 'baseSalary', 'bankAccount'],
      reasonCode: 'SKIP_LEVEL_GRANT'
    },
    {
      id: 'dotted-line-approve-pto',
      effect: 'ALLOW',
      relationship: 'DOTTED_LINE_MANAGER',
      role: 'MANAGER',
      action: 'APPROVE_TIME_OFF',
      precedence: 20,
      allowedFields: ['employeeId', 'ptoBalance'],
      maskedFields: ['baseSalary', 'ssn', 'bankAccount'],
      reasonCode: 'DOTTED_LINE_GRANT'
    },
    {
      id: 'hrbp-read-compensation',
      effect: 'ALLOW',
      relationship: 'DEPT_HRBP',
      role: 'DEPT_HRBP',
      action: 'READ_COMPENSATION',
      precedence: 30,
      allowedFields: ['employeeId', 'departmentId', 'baseSalary'],
      maskedFields: ['ssn', 'bankAccount'],
      reasonCode: 'HRBP_DEPARTMENT_SCOPE'
    },
    {
      id: 'hr-admin-read-compensation',
      effect: 'ALLOW',
      relationship: '*',
      role: 'HR_ADMIN',
      action: 'READ_COMPENSATION',
      precedence: 25,
      allowedFields: ['employeeId', 'departmentId', 'baseSalary'],
      reasonCode: 'ROLE_GRANT'
    }
  ]
};

describe('org-rbac-evaluator domain engine', () => {
  it('1. Self-access vs. sensitive fields: allows READ_PROFILE on self with sensitive fields masked, denies EDIT_JOB_INFO and TERMINATE', () => {
    const readDecision = evaluateAccess({
      orgChart: baseOrgChart,
      policy: basePolicy,
      actorId: 'emp-ic',
      targetId: 'emp-ic',
      action: 'READ_PROFILE',
      requestedFields: ['employeeId', 'name', 'ptoBalance', 'ssn', 'bankAccount']
    });

    expect(readDecision.allowed).toBe(true);
    expect(readDecision.resolvedRelationships).toEqual(['SELF']);
    expect(readDecision.reasonCode).toBe('SELF_ACCESS');
    expect(readDecision.visibleFields).toEqual(['employeeId', 'name', 'ptoBalance']);
    expect(readDecision.maskedFields).toContain('ssn');
    expect(readDecision.maskedFields).toContain('bankAccount');

    const editDecision = evaluateAccess({
      orgChart: baseOrgChart,
      policy: basePolicy,
      actorId: 'emp-ic',
      targetId: 'emp-ic',
      action: 'EDIT_JOB_INFO'
    });
    expect(editDecision.allowed).toBe(false);
    expect(editDecision.resolvedRelationships).toEqual(['SELF']);
    expect(editDecision.reasonCode).toBe('EXPLICIT_DENY_OVERRIDE');

    const terminateDecision = evaluateAccess({
      orgChart: baseOrgChart,
      policy: basePolicy,
      actorId: 'emp-ic',
      targetId: 'emp-ic',
      action: 'TERMINATE'
    });
    expect(terminateDecision.allowed).toBe(false);
    expect(terminateDecision.resolvedRelationships).toEqual(['SELF']);
    expect(terminateDecision.reasonCode).toBe('EXPLICIT_DENY_OVERRIDE');
  });

  it('2. Direct manager vs. skip-level manager: direct manager can APPROVE_TIME_OFF and read ptoBalance, blocked from READ_SSN; skip-level gets configured read scope only', () => {
    const directPto = evaluateAccess({
      orgChart: baseOrgChart,
      policy: basePolicy,
      actorId: 'emp-mgr',
      targetId: 'emp-ic',
      action: 'APPROVE_TIME_OFF',
      requestedFields: ['employeeId', 'ptoBalance', 'ssn']
    });
    expect(directPto.allowed).toBe(true);
    expect(directPto.resolvedRelationships).toEqual(['DIRECT_MANAGER']);
    expect(directPto.reasonCode).toBe('DIRECT_REPORT_GRANT');
    expect(directPto.visibleFields).toEqual(['employeeId', 'ptoBalance']);
    expect(directPto.maskedFields).toContain('ssn');

    const directSsn = evaluateAccess({
      orgChart: baseOrgChart,
      policy: basePolicy,
      actorId: 'emp-mgr',
      targetId: 'emp-ic',
      action: 'READ_SSN',
      requestedFields: ['ssn']
    });
    expect(directSsn.allowed).toBe(false);
    expect(directSsn.resolvedRelationships).toEqual(['DIRECT_MANAGER']);
    expect(directSsn.reasonCode).toBe('EXPLICIT_DENY_OVERRIDE');

    const skipRead = evaluateAccess({
      orgChart: baseOrgChart,
      policy: basePolicy,
      actorId: 'emp-vp',
      targetId: 'emp-ic',
      action: 'READ_PROFILE',
      requestedFields: ['employeeId', 'name', 'departmentId', 'baseSalary']
    });
    expect(skipRead.allowed).toBe(true);
    expect(skipRead.resolvedRelationships).toEqual(['SKIP_LEVEL_MANAGER']);
    expect(skipRead.reasonCode).toBe('SKIP_LEVEL_GRANT');
    expect(skipRead.visibleFields).toEqual(['departmentId', 'employeeId', 'name']);
    expect(skipRead.maskedFields).toContain('baseSalary');

    const skipApprove = evaluateAccess({
      orgChart: baseOrgChart,
      policy: basePolicy,
      actorId: 'emp-vp',
      targetId: 'emp-ic',
      action: 'APPROVE_TIME_OFF'
    });
    expect(skipApprove.allowed).toBe(false);
    expect(skipApprove.resolvedRelationships).toEqual(['SKIP_LEVEL_MANAGER']);
    expect(skipApprove.reasonCode).toBe('NO_MATCHING_POLICY');
  });

  it('3. Dotted-line manager: gets scoped APPROVE_TIME_OFF without READ_COMPENSATION', () => {
    const approveDecision = evaluateAccess({
      orgChart: baseOrgChart,
      policy: basePolicy,
      actorId: 'emp-dotted',
      targetId: 'emp-ic',
      action: 'APPROVE_TIME_OFF',
      requestedFields: ['employeeId', 'ptoBalance', 'baseSalary']
    });
    expect(approveDecision.allowed).toBe(true);
    expect(approveDecision.resolvedRelationships).toEqual(['DOTTED_LINE_MANAGER']);
    expect(approveDecision.reasonCode).toBe('DOTTED_LINE_GRANT');
    expect(approveDecision.visibleFields).toEqual(['employeeId', 'ptoBalance']);
    expect(approveDecision.maskedFields).toContain('baseSalary');

    const compDecision = evaluateAccess({
      orgChart: baseOrgChart,
      policy: basePolicy,
      actorId: 'emp-dotted',
      targetId: 'emp-ic',
      action: 'READ_COMPENSATION'
    });
    expect(compDecision.allowed).toBe(false);
    expect(compDecision.resolvedRelationships).toEqual(['DOTTED_LINE_MANAGER']);
    expect(compDecision.reasonCode).toBe('NO_MATCHING_POLICY');
  });

  it('4. Department HRBP scoping: HRBP for engineering can read engineering compensation, denied for sales', () => {
    const engComp = evaluateAccess({
      orgChart: baseOrgChart,
      policy: basePolicy,
      actorId: 'emp-hrbp-eng',
      targetId: 'emp-ic',
      action: 'READ_COMPENSATION',
      requestedFields: ['employeeId', 'departmentId', 'baseSalary', 'ssn']
    });
    expect(engComp.allowed).toBe(true);
    expect(engComp.resolvedRelationships).toEqual(['DEPT_HRBP']);
    expect(engComp.reasonCode).toBe('HRBP_DEPARTMENT_SCOPE');
    expect(engComp.visibleFields).toEqual(['baseSalary', 'departmentId', 'employeeId']);
    expect(engComp.maskedFields).toContain('ssn');

    const salesComp = evaluateAccess({
      orgChart: baseOrgChart,
      policy: basePolicy,
      actorId: 'emp-hrbp-eng',
      targetId: 'emp-sales',
      action: 'READ_COMPENSATION',
      requestedFields: ['employeeId', 'baseSalary']
    });
    expect(salesComp.allowed).toBe(false);
    expect(salesComp.resolvedRelationships).toEqual(['PEER']);
    expect(salesComp.reasonCode).toBe('NO_MATCHING_POLICY');
  });

  it('5. Explicit DENY override: explicit deny rule beats broader ALLOW rule for frozen actor', () => {
    const decision = evaluateAccess({
      orgChart: baseOrgChart,
      policy: basePolicy,
      actorId: 'emp-frozen-hr',
      targetId: 'emp-ic',
      action: 'READ_COMPENSATION',
      requestedFields: ['employeeId', 'baseSalary']
    });

    expect(decision.allowed).toBe(false);
    expect(decision.resolvedRelationships).toEqual(['DEPT_HRBP']);
    expect(decision.reasonCode).toBe('EXPLICIT_DENY_OVERRIDE');
    expect(decision.visibleFields).toEqual([]);
    expect(decision.maskedFields).toContain('baseSalary');
    expect(
      decision.auditTrail.some(
        (entry) =>
          entry.stage === 'RULE_EVALUATION' &&
          entry.ruleId === 'deny-frozen-or-terminated-actor' &&
          entry.matched
      )
    ).toBe(true);
  });

  it('6. Cycle protection: circular managerId graph (A -> B -> A) resolves safely without stack overflow and emits a clear audit entry', () => {
    const cyclicOrgChart: EmployeeNode[] = [
      {
        employeeId: 'emp-A',
        departmentId: 'eng',
        locationId: 'us-sf',
        managerId: 'emp-B',
        roles: ['EMPLOYEE', 'MANAGER']
      },
      {
        employeeId: 'emp-B',
        departmentId: 'eng',
        locationId: 'us-sf',
        managerId: 'emp-A',
        roles: ['EMPLOYEE', 'MANAGER']
      },
      {
        employeeId: 'emp-C',
        departmentId: 'finance',
        locationId: 'us-ny',
        managerId: null,
        roles: ['EMPLOYEE']
      }
    ];

    const decision = evaluateAccess({
      orgChart: cyclicOrgChart,
      policy: basePolicy,
      actorId: 'emp-C',
      targetId: 'emp-A',
      action: 'READ_PROFILE'
    });

    expect(decision.allowed).toBe(false);
    expect(decision.resolvedRelationships).toEqual(['NONE']);
    const cycleEntry = decision.auditTrail.find((e) => e.stage === 'CYCLE_DETECTION');
    expect(cycleEntry).toBeDefined();
    expect(cycleEntry?.matched).toBe(true);
    expect(cycleEntry?.reason).toContain('emp-A -> emp-B -> emp-A');
  });

  it('7. Field masking (redactRecord): masked fields (ssn, baseSalary) never leak into returned object', () => {
    const decision = evaluateAccess({
      orgChart: baseOrgChart,
      policy: basePolicy,
      actorId: 'emp-mgr',
      targetId: 'emp-ic',
      action: 'READ_PROFILE',
      requestedFields: ['employeeId', 'name', 'ptoBalance', 'ssn', 'baseSalary']
    });

    const rawRecord = {
      employeeId: 'emp-ic',
      name: 'Ada Lovelace',
      ptoBalance: 18,
      ssn: '123-45-6789',
      baseSalary: 195000,
      bankAccount: 'ACCT-9999'
    };

    const redacted = redactRecord({ record: rawRecord, decision });
    expect(redacted.employeeId).toBe('emp-ic');
    expect(redacted.name).toBe('Ada Lovelace');
    expect(redacted.ptoBalance).toBe(18);
    expect(redacted.ssn).toBe('[REDACTED]');
    expect(redacted.baseSalary).toBe('[REDACTED]');
    expect(redacted.bankAccount).toBe('[REDACTED]');
    // Original record is untouched
    expect(rawRecord.ssn).toBe('123-45-6789');

    const omitted = redactRecord({ record: rawRecord, decision, mode: 'omit' });
    expect(omitted).toEqual({
      employeeId: 'emp-ic',
      name: 'Ada Lovelace',
      ptoBalance: 18
    });
    expect('ssn' in omitted).toBe(false);
    expect('baseSalary' in omitted).toBe(false);
    expect('bankAccount' in omitted).toBe(false);

    // When denied, nothing leaks
    const deniedDecision = evaluateAccess({
      orgChart: baseOrgChart,
      policy: basePolicy,
      actorId: 'emp-peer',
      targetId: 'emp-ic',
      action: 'READ_COMPENSATION'
    });
    expect(redactRecord({ record: rawRecord, decision: deniedDecision, mode: 'omit' })).toEqual({});
  });

  it('8. Idempotency: identical inputs produce identical decisionId and auditTrail', () => {
    const request = {
      orgChart: baseOrgChart,
      policy: basePolicy,
      actorId: 'emp-hrbp-eng',
      targetId: 'emp-ic',
      action: 'READ_COMPENSATION' as const,
      requestedFields: ['employeeId', 'baseSalary', 'ssn']
    };

    const first = evaluateAccess(request);
    const second = evaluateAccess({
      ...request,
      orgChart: [...baseOrgChart].reverse()
    });

    expect(first.decisionId).toHaveLength(64);
    expect(first.decisionId).toBe(second.decisionId);
    expect(first.auditTrail).toEqual(second.auditTrail);

    const different = evaluateAccess({
      ...request,
      action: 'READ_PROFILE'
    });
    expect(different.decisionId).not.toBe(first.decisionId);
  });
});
