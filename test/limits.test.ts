import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp, type BuildAppOptions } from '../src/api/app.js';

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const employees = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    employeeId: uuid(i),
    departmentId: uuid(i % 50),
    locationId: uuid(i % 10),
    managerId: i === 0 ? null : uuid(Math.floor((i - 1) / 8)),
    dottedLineManagerIds: [uuid(0)],
    roles: ['EMPLOYEE', 'MANAGER'],
    status: 'ACTIVE'
  }));

const request = (overrides: Record<string, unknown> = {}) => ({
  orgChart: employees(2),
  policy: { policyId: 'p', version: '1', rules: [] },
  actorId: uuid(0),
  targetId: uuid(1),
  action: 'READ_PROFILE',
  ...overrides
});

async function evaluate(payload: object, options: BuildAppOptions = {}) {
  const app = buildApp({ enableDocs: false, ...options });
  try {
    return await app.inject({ method: 'POST', url: '/v1/access/evaluate', payload });
  } finally {
    await app.close();
  }
}

describe('request limits', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('accepts 10,000 realistic employees by default and rejects one more', async () => {
    expect((await evaluate(request({ orgChart: employees(10_000) }))).statusCode).toBe(200);

    const res = await evaluate(request({ orgChart: employees(10_001) }));
    expect(res.statusCode).toBe(400);
    expect(res.json().errors).toEqual([
      { path: '/orgChart', message: 'Too big: expected at most 10000 entries' }
    ]);
  });

  it('accepts more employees when the cap is raised', async () => {
    const payload = request({ orgChart: employees(20_000) });
    expect((await evaluate(payload, { maxEmployees: 20_000 })).statusCode).toBe(200);
  });

  it('reads the cap from MAX_EMPLOYEES', async () => {
    vi.stubEnv('MAX_EMPLOYEES', '2');
    expect((await evaluate(request())).statusCode).toBe(200);

    const res = await evaluate(request({ orgChart: employees(3) }));
    expect(res.statusCode).toBe(400);
    expect(res.json().errors[0].path).toBe('/orgChart');
  });

  it('keeps room for field lists when the employee cap is lowered', async () => {
    const payload = request({ requestedFields: Array.from({ length: 500 }, (_, i) => `f${i}`) });
    expect((await evaluate(payload, { maxEmployees: 2 })).statusCode).toBe(200);
  });

  it('rejects oversized nested lists', async () => {
    const [first, second] = employees(2);
    const orgChart = [first, { ...second, dottedLineManagerIds: Array(10_001).fill(1) }];
    const res = await evaluate(request({ orgChart }));
    expect(res.statusCode).toBe(400);
    expect(res.json().errors).toEqual([
      {
        path: '/orgChart/1/dottedLineManagerIds',
        message: 'Too big: expected at most 10000 entries'
      }
    ]);
  });

  it('rejects many lists that are only oversized together', async () => {
    const orgChart = employees(200).map((node) => ({ ...node, roles: Array(1_000).fill(1) }));
    const res = await evaluate(request({ orgChart }));
    expect(res.statusCode).toBe(400);
    expect(res.json().errors).toHaveLength(1);
    expect(res.json().errors[0].message).toContain('100000 list entries');
  });

  it('returns 413 problem details when the body is over the byte limit', async () => {
    const res = await evaluate(request({ actorId: 'x'.repeat(7_000_000) }));
    expect(res.statusCode).toBe(413);
    expect(res.headers['content-type']).toContain('application/problem+json');
  });

  it.each(['0', '-1', '1.5', 'lots'])('refuses to start with MAX_EMPLOYEES=%s', (value) => {
    vi.stubEnv('MAX_EMPLOYEES', value);
    expect(() => buildApp({ enableDocs: false })).toThrow('positive integer');
  });
});
