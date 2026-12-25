import { describe, expect, it } from 'vitest';
import {
  evaluateAccess,
  redactRecord,
  resolveRelationships,
  type AccessPolicy,
  type EmployeeNode,
  type FieldPolicy
} from '../src/domain/index.js';

const node = (
  employeeId: string,
  managerId: string | null,
  overrides: Partial<EmployeeNode> = {}
): EmployeeNode => ({
  employeeId,
  managerId,
  departmentId: `dept-${employeeId}`,
  locationId: 'us-sf',
  roles: ['EMPLOYEE'],
  ...overrides
});

const allow = (overrides: Partial<FieldPolicy> = {}): FieldPolicy => ({
  id: 'allow',
  effect: 'ALLOW',
  relationship: 'DIRECT_MANAGER',
  action: 'READ_PROFILE',
  ...overrides
});

const policy = (...rules: FieldPolicy[]): AccessPolicy => ({
  policyId: 'fail-closed',
  version: '1',
  defaultMaskedFields: ['ssn', 'baseSalary'],
  rules
});

const orgChart = [node('mgr', null), node('ic', 'mgr')];

const readProfile = (rule: FieldPolicy, requestedFields?: string[]) =>
  evaluateAccess({
    orgChart,
    policy: policy(rule),
    actorId: 'mgr',
    targetId: 'ic',
    action: 'READ_PROFILE',
    requestedFields
  });

describe('redactRecord returns only visible fields', () => {
  it('hides record fields that the decision never mentions', () => {
    const decision = readProfile(allow({ allowedFields: ['name'] }), ['name']);
    const record = { name: 'Ada', homeAddress: '1 Main St', medicalLeave: true };

    expect(redactRecord({ record, decision })).toEqual({
      name: 'Ada',
      homeAddress: '[REDACTED]',
      medicalLeave: '[REDACTED]'
    });
    expect(redactRecord({ record, decision, mode: 'omit' })).toEqual({ name: 'Ada' });
  });

  it('hides an allowed field that was not requested', () => {
    const decision = readProfile(allow({ allowedFields: ['name', 'email'] }), ['name']);
    const record = { name: 'Ada', email: 'ada@example.com' };

    expect(redactRecord({ record, decision, mode: 'omit' })).toEqual({ name: 'Ada' });
  });

  it('keeps unmasked fields for a "*" grant when no fields were requested', () => {
    const decision = readProfile(allow({ allowedFields: ['*'] }));
    const record = { name: 'Ada', ssn: '123-45-6789' };

    expect(decision.visibleFields).toEqual(['*']);
    expect(redactRecord({ record, decision, mode: 'omit' })).toEqual({ name: 'Ada' });
  });
});

describe('masking covers nested and differently cased fields', () => {
  it('masks a bare field name at any depth, including inside arrays', () => {
    const decision = readProfile(allow({ allowedFields: ['comp', 'dependents'] }));
    const record = {
      comp: { title: 'Engineer', baseSalary: 195000 },
      dependents: [{ name: 'Sam', ssn: '987-65-4321' }]
    };

    expect(redactRecord({ record, decision })).toEqual({
      comp: { title: 'Engineer', baseSalary: '[REDACTED]' },
      dependents: [{ name: 'Sam', ssn: '[REDACTED]' }]
    });
    expect(redactRecord({ record, decision, mode: 'omit' })).toEqual({
      comp: { title: 'Engineer' },
      dependents: [{ name: 'Sam' }]
    });
    expect(record.comp.baseSalary).toBe(195000);
  });

  it('masks a dotted path without hiding its siblings', () => {
    const decision = readProfile(allow({ allowedFields: ['comp'], maskedFields: ['comp.bonus'] }));

    expect(
      redactRecord({ record: { comp: { bonus: 5, grade: 'L5' } }, decision, mode: 'omit' })
    ).toEqual({ comp: { grade: 'L5' } });
  });

  it('masks field names regardless of case', () => {
    const decision = readProfile(allow({ allowedFields: ['*'] }));

    expect(
      redactRecord({ record: { SSN: '123-45-6789', BaseSalary: 1, name: 'Ada' }, decision, mode: 'omit' })
    ).toEqual({ name: 'Ada' });
  });

  it('reports nested and differently cased requests for a masked field as masked', () => {
    const decision = readProfile(allow({ allowedFields: ['*'] }), ['comp.baseSalary', 'SSN', 'name']);

    expect(decision.visibleFields).toEqual(['name']);
    expect(decision.maskedFields).toEqual(expect.arrayContaining(['comp.baseSalary', 'SSN']));
  });

  it('exposes only the granted child of a nested object', () => {
    const decision = readProfile(allow({ allowedFields: ['address.city'] }));
    const record = { address: { city: 'Lehi', street: '1 Main St' } };

    expect(redactRecord({ record, decision, mode: 'omit' })).toEqual({ address: { city: 'Lehi' } });
  });

  it('treats a request below a granted object as visible', () => {
    const decision = readProfile(allow({ allowedFields: ['address'] }), ['address.city']);

    expect(decision.visibleFields).toEqual(['address.city']);
  });

  it('returns every visible path even when a refused request shares its name or parent', () => {
    const decision = readProfile(allow({ allowedFields: ['address.name', 'comp.title'] }), [
      'name',
      'address.name',
      'comp',
      'comp.title'
    ]);
    const record = {
      name: 'Ada',
      address: { name: 'Home', street: '1 Main St' },
      comp: { title: 'Engineer', grade: 'L5' }
    };

    expect(decision.visibleFields).toEqual(['address.name', 'comp.title']);
    expect(redactRecord({ record, decision, mode: 'omit' })).toEqual({
      address: { name: 'Home' },
      comp: { title: 'Engineer' }
    });
  });

  it('hides a field granted and masked at the same precedence', () => {
    const decision = {
      allowed: true,
      fieldRules: {
        grants: [{ field: 'ssn', precedence: 1 }],
        masks: [{ field: 'SSN', precedence: 1 }]
      }
    };

    expect(redactRecord({ record: { ssn: '1' }, decision, mode: 'omit' })).toEqual({});
  });

  it('keeps dates but hides objects whose contents cannot be checked', () => {
    const hireDate = new Date('2020-01-01T00:00:00Z');
    const decision = readProfile(allow({ allowedFields: ['hireDate', 'extra'] }));

    expect(
      redactRecord({ record: { hireDate, extra: new Map([['ssn', '1']]) }, decision })
    ).toEqual({ hireDate, extra: '[REDACTED]' });
  });
});

describe('ALLOW rule without allowedFields', () => {
  it.each([undefined, []])('grants the action but no fields (allowedFields: %s)', (allowedFields) => {
    const decision = readProfile(allow({ allowedFields }), ['name', 'medicalLeave']);

    expect(decision.allowed).toBe(true);
    expect(decision.visibleFields).toEqual([]);
    expect(decision.maskedFields).toEqual(expect.arrayContaining(['name', 'medicalLeave']));
  });
});

describe('managerId cycles do not grant manager relationships', () => {
  const relationships = (chart: EmployeeNode[], actorId: string, targetId: string) =>
    resolveRelationships(chart, actorId, targetId).relationships;

  it('rejects skip-level and direct links that are part of the cycle', () => {
    const chart = [node('ceo', 'ic'), node('mgr', 'ceo'), node('ic', 'mgr')];

    expect(relationships(chart, 'ic', 'mgr')).toEqual(['NONE']);
    expect(relationships(chart, 'mgr', 'ic')).toEqual(['NONE']);
  });

  it('keeps links below the cycle and rejects managers reached through it', () => {
    const chart = [node('a', 'b'), node('b', 'a'), node('mgr', 'a'), node('ic', 'mgr')];

    expect(relationships(chart, 'mgr', 'ic')).toEqual(['DIRECT_MANAGER']);
    expect(relationships(chart, 'a', 'ic')).toEqual(['SKIP_LEVEL_MANAGER']);
    expect(relationships(chart, 'b', 'ic')).toEqual(['NONE']);
  });
});

describe('terminated actors', () => {
  const evaluateAs = (status: EmployeeNode['status'], ...rules: FieldPolicy[]) =>
    evaluateAccess({
      orgChart: [node('mgr', null, { status }), node('ic', 'mgr')],
      policy: policy(...rules),
      actorId: 'mgr',
      targetId: 'ic',
      action: 'READ_PROFILE'
    });

  it.each([undefined, []])('do not match an ALLOW rule with actorStatuses: %s', (actorStatuses) => {
    const decision = evaluateAs('TERMINATED', allow({ actorStatuses }));

    expect(decision.allowed).toBe(false);
    expect(decision.reasonCode).toBe('NO_MATCHING_POLICY');
  });

  it('match an ALLOW rule that names TERMINATED', () => {
    expect(evaluateAs('TERMINATED', allow({ actorStatuses: ['TERMINATED'] })).allowed).toBe(true);
  });

  it('still match a DENY rule without actorStatuses', () => {
    const decision = evaluateAs(
      'TERMINATED',
      allow({ actorStatuses: ['TERMINATED'] }),
      allow({ id: 'deny', effect: 'DENY' })
    );

    expect(decision.allowed).toBe(false);
    expect(decision.reasonCode).toBe('EXPLICIT_DENY_OVERRIDE');
  });
});
