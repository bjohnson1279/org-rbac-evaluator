import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/api/app.js';
import {
  evaluateAccess,
  findRefusedEdits,
  type AccessAction,
  type AccessDecision,
  type EmployeeNode,
  type FieldPolicy
} from '../src/domain/index.js';
import { FieldPolicySchema } from '../src/schemas/index.js';

/** The actor is both the target's direct manager and their HRBP. */
const orgChart: EmployeeNode[] = [
  {
    employeeId: 'actor',
    departmentId: 'people',
    locationId: 'us-slc',
    roles: ['EMPLOYEE', 'MANAGER', 'DEPT_HRBP'],
    hrbpDepartments: ['engineering']
  },
  {
    employeeId: 'ic',
    departmentId: 'engineering',
    locationId: 'us-slc',
    managerId: 'actor',
    roles: ['EMPLOYEE'],
    level: 9
  }
];

const rule = (id: string, overrides: Partial<FieldPolicy>): FieldPolicy => ({
  id,
  effect: 'ALLOW',
  relationship: '*',
  action: 'EDIT_JOB_INFO',
  ...overrides
});

interface Options {
  action?: AccessAction;
  requestedFields?: string[];
  defaultMaskedFields?: string[];
}

const requestFor = (rules: FieldPolicy[], options: Options = {}) => ({
  orgChart,
  policy: {
    policyId: 'edit-rights',
    version: '1',
    rules,
    defaultMaskedFields: options.defaultMaskedFields
  },
  actorId: 'actor',
  targetId: 'ic',
  action: options.action ?? 'EDIT_JOB_INFO',
  requestedFields: options.requestedFields
});

const evaluate = (rules: FieldPolicy[], options?: Options): AccessDecision =>
  evaluateAccess(requestFor(rules, options));

const manager = rule('manager', {
  relationship: 'DIRECT_MANAGER',
  precedence: 20,
  allowedFields: ['name', 'title', 'baseSalary'],
  editableFields: ['title']
});

describe('editableFields', () => {
  it('separates the fields an actor can edit from those they can only view', () => {
    const decision = evaluate([manager]);

    expect(decision.visibleFields).toEqual(['baseSalary', 'name', 'title']);
    expect(decision.editableFields).toEqual(['title']);
  });

  it('grants no edits when a rule only lists allowedFields', () => {
    const decision = evaluate([rule('view', { allowedFields: ['*'] })]);

    expect(decision.visibleFields).toEqual(['*']);
    expect(decision.editableFields).toEqual([]);
  });

  it('lists only requested fields', () => {
    const decision = evaluate([{ ...manager, editableFields: ['title', 'baseSalary'] }], {
      requestedFields: ['name', 'title']
    });

    expect(decision.editableFields).toEqual(['title']);
  });

  it('does not make a field editable that the actor cannot see', () => {
    const decision = evaluate([{ ...manager, editableFields: ['title', 'bonus'] }]);

    expect(decision.editableFields).toEqual(['title']);
  });

  it('limits a "*" edit grant to visible fields', () => {
    const decision = evaluate([{ ...manager, editableFields: ['*'] }]);

    expect(decision.editableFields).toEqual(['baseSalary', 'name', 'title']);
  });

  it('combines a view grant and an edit grant from different rules', () => {
    const decision = evaluate([
      rule('view', { relationship: 'DEPT_HRBP', allowedFields: ['costCenter'] }),
      rule('edit', { relationship: 'DIRECT_MANAGER', editableFields: ['costCenter'] })
    ]);

    expect(decision.editableFields).toEqual(['costCenter']);
  });

  it.each<AccessAction>(['READ_PROFILE', 'READ_COMPENSATION', 'READ_SSN'])(
    'never returns editable fields for %s',
    (action) => {
      const decision = evaluate([{ ...manager, action: '*' }], { action });

      expect(decision.visibleFields).toContain('title');
      expect(decision.editableFields).toEqual([]);
      expect(decision.editRules).toEqual({ grants: [], masks: [] });
    }
  );

  it('returns no editable fields when the action is denied', () => {
    const decision = evaluate([manager, rule('deny', { effect: 'DENY', precedence: 50 })]);

    expect(decision.allowed).toBe(false);
    expect(decision.editableFields).toEqual([]);
  });

  it('cancels edit grants at or below an outranked whole-action DENY', () => {
    const decision = evaluate([
      manager,
      rule('deny', { effect: 'DENY', precedence: 20 }),
      rule('high', { precedence: 30, allowedFields: ['title', 'name'], editableFields: ['name'] })
    ]);

    expect(decision.editableFields).toEqual(['name']);
  });
});

describe('edit grants against masks', () => {
  const high = rule('high', { precedence: 30, allowedFields: ['baseSalary'] });

  it('keeps a field read-only when only the view grant outranks its mask', () => {
    const decision = evaluate([
      { ...manager, editableFields: ['baseSalary'], maskedFields: ['baseSalary'] },
      high
    ]);

    expect(decision.visibleFields).toContain('baseSalary');
    expect(decision.editableFields).toEqual([]);
  });

  it.each([
    ['only allowedFields names it', [], []],
    ['editableFields has only "*"', ['*'], []],
    ['editableFields names it too', ['baseSalary'], ['baseSalary']]
  ])('default-masked field when %s', (_case, editableFields, expected) => {
    const decision = evaluate([{ ...high, editableFields }], {
      defaultMaskedFields: ['baseSalary']
    });

    expect(decision.visibleFields).toEqual(['baseSalary']);
    expect(decision.editableFields).toEqual(expected);
  });
});

describe('readOnlyFields', () => {
  const editor = { ...manager, editableFields: ['title', 'baseSalary'] };

  it('on an ALLOW rule, blocks edits but not viewing', () => {
    const decision = evaluate([{ ...editor, readOnlyFields: ['baseSalary'] }]);

    expect(decision.visibleFields).toContain('baseSalary');
    expect(decision.maskedFields).toEqual([]);
    expect(decision.editableFields).toEqual(['title']);
  });

  it('gives way to an edit grant with a higher precedence', () => {
    const decision = evaluate([
      { ...editor, readOnlyFields: ['baseSalary'] },
      rule('high', { precedence: 30, editableFields: ['baseSalary'] })
    ]);

    expect(decision.editableFields).toEqual(['baseSalary', 'title']);
  });

  it('limits a DENY rule to editing the named fields', () => {
    const decision = evaluate([
      editor,
      rule('no-executive-pay-edits', {
        effect: 'DENY',
        precedence: 50,
        target: { minLevel: 9 },
        readOnlyFields: ['baseSalary']
      })
    ]);

    expect(decision.allowed).toBe(true);
    expect(decision.visibleFields).toContain('baseSalary');
    expect(decision.editableFields).toEqual(['title']);
    expect(decision.auditTrail.find((e) => e.ruleId === 'no-executive-pay-edits')?.reason).toContain(
      'readOnlyFields=[baseSalary]'
    );
  });
});

describe('findRefusedEdits', () => {
  const record = {
    name: 'Ada',
    title: 'SE',
    baseSalary: 1,
    comp: { bonus: 1, grade: 'L5' },
    address: { city: 'Lehi', zip: '84043' },
    dependents: [{ name: 'Sam', ssn: '2' }],
    phones: [{ kind: 'home', number: '1' }]
  };
  const decision = evaluate(
    [
      rule('editor', {
        allowedFields: ['*'],
        editableFields: ['title', 'comp', 'address', 'dependents', 'phones', 'extra'],
        readOnlyFields: ['comp.grade']
      })
    ],
    { defaultMaskedFields: ['ssn'] }
  );
  const refused = (changes: Record<string, unknown>, by: AccessDecision = decision) =>
    findRefusedEdits({ record, changes, decision: by });

  it('accepts changes to editable fields, including new and nested ones', () => {
    expect(
      refused({ title: 'Staff', comp: { bonus: 2 }, address: null, phones: [], extra: { a: 1 } })
    ).toEqual([]);
  });

  it('returns the paths the actor cannot edit', () => {
    expect(refused({ title: 'Staff', name: 'Eve', comp: { bonus: 2, grade: 'L9' } })).toEqual([
      'comp.grade',
      'name'
    ]);
  });

  it('finds masked fields inside new objects and arrays', () => {
    expect(refused({ extra: { ssn: '1' }, phones: [{ SSN: '1' }] })).toEqual([
      'extra.ssn',
      'phones.SSN'
    ]);
  });

  it.each([
    ['null', { comp: null }, ['comp']],
    ['a scalar', { comp: 1 }, ['comp']],
    ['an empty object', { comp: {} }, ['comp']],
    ['an array', { dependents: [{ name: 'Sam' }] }, ['dependents']]
  ])('refuses to replace an object holding a protected field with %s', (_case, changes, paths) => {
    expect(refused(changes)).toEqual(paths);
  });

  it('refuses values and keys whose reach cannot be checked', () => {
    expect(refused({ extra: new Map([['ssn', '1']]), 'comp.bonus': 2 })).toEqual([
      'comp.bonus',
      'extra'
    ]);
    expect(refused({ extra: new Date(0) })).toEqual([]);
  });

  it('refuses everything under a denied or read decision', () => {
    expect(refused({ title: 'Staff' }, evaluate([]))).toEqual(['title']);
    expect(
      refused({ title: 'Staff' }, evaluate([{ ...manager, action: '*' }], { action: 'READ_PROFILE' }))
    ).toEqual(['title']);
  });

  it('refuses fields outside requestedFields', () => {
    const limited = evaluate([{ ...manager, editableFields: ['title', 'name'] }], {
      requestedFields: ['title']
    });

    expect(refused({ title: 'Staff', name: 'Eve' }, limited)).toEqual(['name']);
  });
});

describe('schema', () => {
  const isValid = (overrides: Partial<FieldPolicy>) =>
    FieldPolicySchema.safeParse(rule('r', overrides)).success;

  it('accepts edit lists on rules that can cover an edit', () => {
    expect(isValid({ editableFields: ['title'], readOnlyFields: ['name'] })).toBe(true);
    expect(isValid({ action: '*', editableFields: ['title'] })).toBe(true);
    expect(isValid({ effect: 'DENY', readOnlyFields: ['name'] })).toBe(true);
  });

  it('rejects edit lists that could have no effect', () => {
    expect(isValid({ effect: 'DENY', editableFields: ['title'] })).toBe(false);
    expect(isValid({ action: 'READ_PROFILE', editableFields: ['title'] })).toBe(false);
    expect(isValid({ action: 'READ_PROFILE', readOnlyFields: ['title'] })).toBe(false);
    expect(isValid({ effect: 'DENY', readOnlyFields: [] })).toBe(false);
  });
});

describe('HTTP API', () => {
  const app = buildApp({ logger: false, enableDocs: false });
  afterAll(() => app.close());

  it('returns editableFields and editRules', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/access/evaluate',
      payload: requestFor([{ ...manager, readOnlyFields: ['name'] }])
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().editableFields).toEqual(['title']);
    expect(res.json().editRules).toEqual({
      grants: [{ field: 'title', precedence: 20 }],
      masks: [{ field: 'name', precedence: 20 }]
    });
  });
});
