import { describe, expect, it } from 'vitest';
import {
  evaluateAccess,
  resolveRelationships,
  type AccessPolicy,
  type EmployeeNode,
  type FieldPolicy
} from '../src/domain/index.js';

const node = (employeeId: string, overrides: Partial<EmployeeNode> = {}): EmployeeNode => ({
  employeeId,
  managerId: null,
  departmentId: `dept-${employeeId}`,
  locationId: 'us-sf',
  roles: ['EMPLOYEE'],
  ...overrides
});

const hrbp = (overrides: Partial<EmployeeNode> = {}): EmployeeNode =>
  node('hrbp', { roles: ['EMPLOYEE', 'DEPT_HRBP'], hrbpDepartments: ['eng'], ...overrides });

const target = (overrides: Partial<EmployeeNode> = {}): EmployeeNode =>
  node('ic', { departmentId: 'eng', ...overrides });

const rule = (
  id: string,
  relationship: FieldPolicy['relationship'],
  overrides: Partial<FieldPolicy> = {}
): FieldPolicy => ({ id, relationship, effect: 'ALLOW', action: 'READ_PROFILE', ...overrides });

const policy = (...rules: FieldPolicy[]): AccessPolicy => ({
  policyId: 'multiple-relationships',
  version: '1',
  defaultMaskedFields: ['baseSalary'],
  rules
});

const relationships = (chart: EmployeeNode[], actorId = 'hrbp') =>
  resolveRelationships(chart, actorId, 'ic').relationships;

describe('resolveRelationships', () => {
  it('returns every management and HRBP relationship, closest first', () => {
    expect(relationships([hrbp(), target({ dottedLineManagerIds: ['hrbp'] })])).toEqual([
      'DOTTED_LINE_MANAGER',
      'DEPT_HRBP'
    ]);
    expect(
      relationships([hrbp(), target({ managerId: 'hrbp', dottedLineManagerIds: ['hrbp'] })])
    ).toEqual(['DIRECT_MANAGER', 'DOTTED_LINE_MANAGER', 'DEPT_HRBP']);
    expect(
      relationships([
        hrbp(),
        node('mgr', { managerId: 'hrbp' }),
        target({ managerId: 'mgr', dottedLineManagerIds: ['hrbp'] })
      ])
    ).toEqual(['DOTTED_LINE_MANAGER', 'SKIP_LEVEL_MANAGER', 'DEPT_HRBP']);
  });

  it('returns only SELF for an actor viewing themselves', () => {
    const self = target({
      roles: ['DEPT_HRBP'],
      hrbpDepartments: ['eng'],
      dottedLineManagerIds: ['ic']
    });

    expect(relationships([self], 'ic')).toEqual(['SELF']);
  });

  it('returns PEER only when no closer relationship exists', () => {
    expect(relationships([hrbp({ departmentId: 'eng' }), target()])).toEqual(['DEPT_HRBP']);
    expect(relationships([node('hrbp', { departmentId: 'eng' }), target()])).toEqual(['PEER']);
  });

  it('returns NONE alone when nothing connects them', () => {
    expect(relationships([node('hrbp'), target()])).toEqual(['NONE']);
  });

  it('records one audit entry per relationship', () => {
    const { auditEntries } = resolveRelationships(
      [hrbp(), target({ dottedLineManagerIds: ['hrbp'] })],
      'hrbp',
      'ic'
    );

    expect(auditEntries.map((entry) => entry.reason)).toEqual([
      expect.stringContaining('DOTTED_LINE_MANAGER'),
      expect.stringContaining('DEPT_HRBP')
    ]);
  });

  it('keeps relationships that do not depend on a managerId cycle', () => {
    const chart = [
      hrbp({ managerId: 'ic' }),
      target({ managerId: 'hrbp', dottedLineManagerIds: ['hrbp'] })
    ];

    expect(relationships(chart)).toEqual(['DOTTED_LINE_MANAGER', 'DEPT_HRBP']);
  });
});

describe('rules for an actor with several relationships', () => {
  const orgChart = [hrbp(), target({ dottedLineManagerIds: ['hrbp'] })];
  const evaluate = (rules: FieldPolicy[], requestedFields?: string[]) =>
    evaluateAccess({
      orgChart,
      policy: policy(...rules),
      actorId: 'hrbp',
      targetId: 'ic',
      action: 'READ_PROFILE',
      requestedFields
    });

  const hrbpAllow = rule('hrbp-allow', 'DEPT_HRBP', { allowedFields: ['baseSalary'] });
  const dottedAllow = rule('dotted-allow', 'DOTTED_LINE_MANAGER', { allowedFields: ['name'] });

  it('keeps HRBP access for a dotted-line manager and reports the relationship that granted it', () => {
    const decision = evaluate([hrbpAllow], ['baseSalary']);

    expect(decision.allowed).toBe(true);
    expect(decision.resolvedRelationships).toEqual(['DOTTED_LINE_MANAGER', 'DEPT_HRBP']);
    expect(decision.reasonCode).toBe('HRBP_DEPARTMENT_SCOPE');
    expect(decision.visibleFields).toEqual(['baseSalary']);
  });

  it('combines the fields granted through each relationship', () => {
    expect(evaluate([hrbpAllow, dottedAllow]).visibleFields).toEqual(['baseSalary', 'name']);
  });

  it('lets a mask from one relationship hide a field granted through another', () => {
    const decision = evaluate([hrbpAllow, { ...dottedAllow, maskedFields: ['baseSalary'] }]);

    expect(decision.visibleFields).toEqual(['name']);
    expect(decision.maskedFields).toEqual(['baseSalary']);
  });

  it('applies an HRBP DENY to a dotted-line manager', () => {
    const decision = evaluate([
      dottedAllow,
      rule('hrbp-deny', 'DEPT_HRBP', { effect: 'DENY', precedence: 99 })
    ]);

    expect(decision.allowed).toBe(false);
    expect(decision.reasonCode).toBe('EXPLICIT_DENY_OVERRIDE');
  });

  it('uses the closest relationship for the default reason code of a "*" rule', () => {
    expect(evaluate([rule('any', '*')]).reasonCode).toBe('DOTTED_LINE_GRANT');
  });

  it('does not apply PEER or NONE rules', () => {
    const decision = evaluate([rule('peer', 'PEER'), rule('none', 'NONE')]);

    expect(decision.allowed).toBe(false);
    expect(decision.reasonCode).toBe('NO_MATCHING_POLICY');
  });
});
