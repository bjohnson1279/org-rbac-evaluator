import { describe, expect, it } from 'vitest';
import {
  evaluateAccess,
  type AccessDecision,
  type EmployeeNode,
  type FieldPolicy,
  type TargetConditions
} from '../src/domain/index.js';
import { EmployeeNodeSchema, FieldPolicySchema } from '../src/schemas/index.js';
import { buildApp } from '../src/api/app.js';

const hrbp: EmployeeNode = {
  employeeId: 'hrbp',
  departmentId: 'people',
  locationId: 'us-slc',
  roles: ['EMPLOYEE', 'DEPT_HRBP'],
  hrbpDepartments: ['engineering']
};

const target: EmployeeNode = {
  employeeId: 'target',
  departmentId: 'engineering',
  locationId: 'us-slc',
  roles: ['EMPLOYEE'],
  level: 5
};

const allow = (conditions?: TargetConditions): FieldPolicy => ({
  id: 'hrbp-pay',
  effect: 'ALLOW',
  relationship: 'DEPT_HRBP',
  action: 'READ_COMPENSATION',
  precedence: 10,
  allowedFields: ['baseSalary'],
  target: conditions
});

const deny = (conditions: TargetConditions, overrides: Partial<FieldPolicy> = {}): FieldPolicy => ({
  id: 'deny-pay',
  effect: 'DENY',
  relationship: 'DEPT_HRBP',
  action: 'READ_COMPENSATION',
  precedence: 50,
  target: conditions,
  ...overrides
});

const input = (rules: FieldPolicy[], overrides: Partial<EmployeeNode> = {}) => ({
  orgChart: [hrbp, { ...target, ...overrides }],
  policy: { policyId: 'target-conditions', version: '1', rules },
  actorId: 'hrbp',
  targetId: 'target',
  action: 'READ_COMPENSATION' as const
});

const evaluate = (rules: FieldPolicy[], overrides?: Partial<EmployeeNode>): AccessDecision =>
  evaluateAccess(input(rules, overrides));

describe('HRBP reading pay in their department', () => {
  const vp: Partial<EmployeeNode> = { roles: ['EMPLOYEE', 'MANAGER'], level: 10 };

  it.each([
    ['an ALLOW capped by level', [allow({ maxLevel: 8 })]],
    ['a DENY from a level up', [allow(), deny({ minLevel: 9 })]]
  ])('%s shows an engineer’s pay but not the VP’s', (_name, rules) => {
    expect(evaluate(rules).visibleFields).toEqual(['baseSalary']);
    expect(evaluate(rules, vp).allowed).toBe(false);
    expect(evaluate(rules, vp).visibleFields).toEqual([]);
  });

  it('can hide only the VP’s pay and leave the action allowed', () => {
    const rules = [
      { ...allow(), allowedFields: ['baseSalary', 'payGrade'] },
      deny({ minLevel: 9 }, { deniedFields: ['baseSalary'] })
    ];

    expect(evaluate(rules).visibleFields).toEqual(['baseSalary', 'payGrade']);
    expect(evaluate(rules, vp).visibleFields).toEqual(['payGrade']);
  });
});

describe('each condition', () => {
  it.each<[string, TargetConditions, Partial<EmployeeNode>, boolean]>([
    ['roles: holds one of them', { roles: ['MANAGER', 'HR_ADMIN'] }, { roles: ['EMPLOYEE', 'MANAGER'] }, true],
    ['roles: holds none', { roles: ['MANAGER'] }, {}, false],
    ['statuses: listed', { statuses: ['FROZEN'] }, { status: 'FROZEN' }, true],
    ['statuses: not listed', { statuses: ['ACTIVE'] }, { status: 'TERMINATED' }, false],
    ['statuses: missing counts as ACTIVE', { statuses: ['ACTIVE'] }, {}, true],
    ['locationIds: listed', { locationIds: ['us-ny', 'us-slc'] }, {}, true],
    ['locationIds: not listed', { locationIds: ['us-ny'] }, {}, false],
    ['minLevel: equal', { minLevel: 5 }, {}, true],
    ['minLevel: below', { minLevel: 6 }, {}, false],
    ['maxLevel: equal', { maxLevel: 5 }, {}, true],
    ['maxLevel: above', { maxLevel: 4 }, {}, false],
    ['level 0 is a known level', { maxLevel: 4 }, { level: 0 }, true],
    ['several: all hold', { roles: ['EMPLOYEE'], locationIds: ['us-slc'], minLevel: 5 }, {}, true],
    ['several: one fails', { roles: ['EMPLOYEE'], locationIds: ['us-ny'], minLevel: 5 }, {}, false]
  ])('%s', (_name, conditions, overrides, applies) => {
    expect(evaluate([allow(conditions)], overrides).allowed).toBe(applies);
    expect(evaluate([allow(), deny(conditions)], overrides).allowed).toBe(!applies);
  });

  it('reads the target, not the actor', () => {
    expect(evaluate([allow({ roles: ['DEPT_HRBP'] })]).allowed).toBe(false);
  });

  it('explains a skipped rule in the audit trail', () => {
    const entry = evaluate([allow({ maxLevel: 4 })]).auditTrail.find((e) => e.ruleId === 'hrbp-pay');

    expect(entry).toMatchObject({ matched: false });
    expect(entry?.reason).toContain('target level 5 is above maxLevel 4');
  });
});

describe('conditions that cannot be checked fail closed', () => {
  it.each<[string, TargetConditions, Partial<EmployeeNode>]>([
    ['unknown level, minLevel', { minLevel: 1 }, { level: undefined }],
    ['unknown level, maxLevel', { maxLevel: 99 }, { level: undefined }],
    ['level that is not a number', { minLevel: 1 }, { level: Number.NaN }],
    ['limit that is not a number', { minLevel: Number.NaN }, {}],
    ['empty list', { roles: [] }, {}]
  ])('%s: ALLOW is skipped and DENY applies', (_name, conditions, overrides) => {
    expect(evaluate([allow(conditions)], overrides).allowed).toBe(false);
    expect(evaluate([allow(), deny(conditions)], overrides).allowed).toBe(false);
  });

  it('does not apply a DENY when another condition is known to fail', () => {
    const rules = [allow(), deny({ minLevel: 9, locationIds: ['us-ny'] })];

    expect(evaluate(rules, { level: undefined }).allowed).toBe(true);
  });

  it('says in the audit trail that a DENY applied because the level is unknown', () => {
    const { auditTrail } = evaluate([allow(), deny({ minLevel: 9 })], { level: undefined });

    expect(auditTrail.find((e) => e.ruleId === 'deny-pay')?.reason).toContain(
      'target level is unknown'
    );
  });
});

describe('schemas', () => {
  it.each<[string, unknown, boolean]>([
    [
      'every condition',
      { roles: ['MANAGER'], statuses: ['ACTIVE'], locationIds: ['us-slc'], minLevel: 1, maxLevel: 8 },
      true
    ],
    ['no conditions', {}, false],
    ['an empty list', { roles: [] }, false],
    ['a misspelled condition', { minLevel: 1, location: ['us-slc'] }, false],
    ['minLevel above maxLevel', { minLevel: 9, maxLevel: 8 }, false],
    ['a level that is not an integer', { minLevel: 'L5' }, false]
  ])('rule target with %s', (_name, conditions, valid) => {
    expect(FieldPolicySchema.safeParse({ ...allow(), target: conditions }).success).toBe(valid);
  });

  it('accepts an integer employee level only', () => {
    expect(EmployeeNodeSchema.safeParse(target).success).toBe(true);
    expect(EmployeeNodeSchema.safeParse({ ...target, level: 'VP' }).success).toBe(false);
  });

  it('works through the HTTP API', async () => {
    const app = buildApp({ enableDocs: false });
    try {
      const post = async (level: number) =>
        (
          await app.inject({
            method: 'POST',
            url: '/v1/access/evaluate',
            payload: input([allow({ maxLevel: 8 })], { level })
          })
        ).json();

      expect((await post(5)).allowed).toBe(true);
      expect((await post(10)).allowed).toBe(false);
    } finally {
      await app.close();
    }
  });
});
