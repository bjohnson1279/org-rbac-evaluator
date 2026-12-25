import { describe, expect, it } from 'vitest';
import {
  evaluateAccess,
  redactRecord,
  type AccessDecision,
  type EmployeeNode,
  type FieldPolicy
} from '../src/domain/index.js';
import { FieldPolicySchema } from '../src/schemas/index.js';

/** The actor is both the target's dotted-line manager and their HRBP. */
const orgChart: EmployeeNode[] = [
  {
    employeeId: 'actor',
    departmentId: 'people',
    locationId: 'us-slc',
    roles: ['EMPLOYEE', 'DEPT_HRBP'],
    hrbpDepartments: ['engineering']
  },
  {
    employeeId: 'ic',
    departmentId: 'engineering',
    locationId: 'us-slc',
    dottedLineManagerIds: ['actor'],
    roles: ['EMPLOYEE']
  }
];

const rule = (id: string, overrides: Partial<FieldPolicy>): FieldPolicy => ({
  id,
  effect: 'ALLOW',
  relationship: '*',
  action: 'READ_PROFILE',
  ...overrides
});

const evaluate = (
  rules: FieldPolicy[],
  options: { requestedFields?: string[]; defaultMaskedFields?: string[] } = {}
): AccessDecision =>
  evaluateAccess({
    orgChart,
    policy: {
      policyId: 'field-precedence',
      version: '1',
      rules,
      defaultMaskedFields: options.defaultMaskedFields
    },
    actorId: 'actor',
    targetId: 'ic',
    action: 'READ_PROFILE',
    requestedFields: options.requestedFields
  });

const keep = (record: Record<string, unknown>, decision: AccessDecision) =>
  redactRecord({ record, decision, mode: 'omit' });

const dottedLine = rule('dotted-line', {
  relationship: 'DOTTED_LINE_MANAGER',
  precedence: 20,
  allowedFields: ['name'],
  maskedFields: ['baseSalary']
});
const hrbp = rule('hrbp', {
  relationship: 'DEPT_HRBP',
  precedence: 30,
  allowedFields: ['baseSalary']
});

describe('grants against masks', () => {
  it.each([undefined, ['name', 'baseSalary']])(
    'shows a field to the HRBP that their dotted-line rule masks (requestedFields: %s)',
    (requestedFields) => {
      const decision = evaluate([dottedLine, hrbp], {
        requestedFields,
        defaultMaskedFields: ['baseSalary']
      });

      expect(decision.visibleFields).toEqual(['baseSalary', 'name']);
      expect(decision.maskedFields).toEqual([]);
      expect(keep({ name: 'Ada', baseSalary: 1 }, decision)).toEqual({ name: 'Ada', baseSalary: 1 });
    }
  );

  it('hides a field when the mask has the higher precedence', () => {
    const decision = evaluate([{ ...dottedLine, precedence: 40 }, hrbp]);

    expect(decision.visibleFields).toEqual(['name']);
    expect(decision.maskedFields).toEqual(['baseSalary']);
  });

  it('lets the mask win a tie', () => {
    const decision = evaluate([{ ...dottedLine, precedence: 30 }, hrbp]);

    expect(decision.visibleFields).toEqual(['name']);
  });

  it('lets a higher "*" grant outrank a rule mask but not a default mask', () => {
    const decision = evaluate(
      [dottedLine, rule('admin', { precedence: 100, allowedFields: ['*'] })],
      { defaultMaskedFields: ['ssn'] }
    );

    expect(keep({ name: 'Ada', baseSalary: 1, ssn: '1' }, decision)).toEqual({
      name: 'Ada',
      baseSalary: 1
    });
    expect(decision.maskedFields).toEqual(['ssn']);
  });

  it('keeps the default mask when the grant naming the field is itself masked', () => {
    const decision = evaluate(
      [
        hrbp,
        rule('mask', { precedence: 50, maskedFields: ['baseSalary'] }),
        rule('admin', { precedence: 100, allowedFields: ['*'] })
      ],
      { defaultMaskedFields: ['baseSalary'] }
    );

    expect(keep({ name: 'Ada', baseSalary: 1 }, decision)).toEqual({ name: 'Ada' });
  });
});

describe('nested fields', () => {
  const record = { ssn: '1', dependents: [{ name: 'Sam', ssn: '2' }] };

  it('lifts a mask only where the higher grant reaches', () => {
    const decision = evaluate([
      rule('low', { precedence: 20, allowedFields: ['dependents'], maskedFields: ['ssn'] }),
      rule('high', { precedence: 30, allowedFields: ['ssn'] })
    ]);

    expect(keep(record, decision)).toEqual({ ssn: '1', dependents: [{ name: 'Sam' }] });
  });

  it('shows masked children of an object granted at a higher precedence', () => {
    const decision = evaluate([
      dottedLine,
      rule('high', { precedence: 30, allowedFields: ['comp'] })
    ]);

    expect(keep({ comp: { baseSalary: { amount: 1 } }, baseSalary: 2 }, decision)).toEqual({
      comp: { baseSalary: { amount: 1 } }
    });
  });

  it.each([undefined, ['name', 'comp.baseSalary']])(
    'does not reveal the parent of a granted child that is masked (requestedFields: %s)',
    (requestedFields) => {
      const decision = evaluate(
        [{ ...dottedLine, allowedFields: ['name', 'comp.baseSalary'] }],
        { requestedFields }
      );

      expect(keep({ name: 'Ada', comp: [{ baseSalary: 1 }] }, decision)).toEqual({ name: 'Ada' });
    }
  );

  it('applies a higher child grant when only its parent was requested', () => {
    const decision = evaluate(
      [
        rule('low', { precedence: 10, allowedFields: ['comp'], maskedFields: ['bonus', 'grade'] }),
        rule('high', { precedence: 20, allowedFields: ['comp.bonus', 'name'] })
      ],
      { requestedFields: ['comp'] }
    );

    expect(decision.visibleFields).toEqual(['comp']);
    expect(keep({ name: 'Ada', comp: { bonus: 1, grade: 'L5', title: 'SE' } }, decision)).toEqual({
      comp: { bonus: 1, title: 'SE' }
    });
  });
});

describe('whole-action DENY that a higher ALLOW outranks', () => {
  it('still cancels the fields of ALLOW rules at or below its precedence', () => {
    const decision = evaluate([
      rule('low', { precedence: 5, allowedFields: ['baseSalary'] }),
      rule('tied', { precedence: 10, allowedFields: ['bonus'] }),
      rule('deny', { effect: 'DENY', precedence: 10 }),
      rule('high', { precedence: 20, allowedFields: ['name'] })
    ]);

    expect(decision.allowed).toBe(true);
    expect(decision.visibleFields).toEqual(['name']);
    expect(keep({ name: 'Ada', baseSalary: 1, bonus: 2 }, decision)).toEqual({ name: 'Ada' });
  });
});

describe('DENY with deniedFields', () => {
  const denySalary = rule('deny-salary', {
    effect: 'DENY',
    precedence: 50,
    deniedFields: ['baseSalary']
  });

  it('hides only the named fields and leaves the action allowed', () => {
    const decision = evaluate([hrbp, dottedLine, denySalary]);

    expect(decision.allowed).toBe(true);
    expect(decision.visibleFields).toEqual(['name']);
    expect(decision.maskedFields).toEqual(['baseSalary']);
  });

  it('gives way to a grant with a higher precedence', () => {
    const decision = evaluate([{ ...hrbp, precedence: 60 }, denySalary]);

    expect(decision.visibleFields).toEqual(['baseSalary']);
  });

  it('does not grant the action by itself', () => {
    const decision = evaluate([denySalary]);

    expect(decision.allowed).toBe(false);
    expect(decision.reasonCode).toBe('NO_MATCHING_POLICY');
  });

  it('denies the whole action when the list is empty', () => {
    expect(evaluate([hrbp, { ...denySalary, deniedFields: [] }]).allowed).toBe(false);
  });

  it('is accepted by the schema only on DENY rules and only with fields', () => {
    expect(FieldPolicySchema.safeParse(denySalary).success).toBe(true);
    expect(FieldPolicySchema.safeParse({ ...denySalary, deniedFields: [] }).success).toBe(false);
    expect(FieldPolicySchema.safeParse({ ...denySalary, effect: 'ALLOW' }).success).toBe(false);
  });
});
