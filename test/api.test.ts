import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/api/app.js';

const validPayload = {
  orgChart: [
    {
      employeeId: 'emp-mgr',
      departmentId: 'engineering',
      locationId: 'us-sf',
      managerId: null,
      roles: ['EMPLOYEE', 'MANAGER']
    },
    {
      employeeId: 'emp-ic',
      departmentId: 'engineering',
      locationId: 'us-sf',
      managerId: 'emp-mgr',
      roles: ['EMPLOYEE']
    }
  ],
  policy: {
    policyId: 'api-test-policy',
    version: '1.0.0',
    defaultMaskedFields: ['ssn', 'baseSalary'],
    rules: [
      {
        id: 'direct-mgr-pto',
        effect: 'ALLOW',
        relationship: 'DIRECT_MANAGER',
        role: 'MANAGER',
        action: 'APPROVE_TIME_OFF',
        allowedFields: ['employeeId', 'ptoBalance'],
        maskedFields: ['ssn']
      }
    ]
  },
  actorId: 'emp-mgr',
  targetId: 'emp-ic',
  action: 'APPROVE_TIME_OFF',
  requestedFields: ['employeeId', 'ptoBalance', 'ssn']
};

describe('API inject() tests', () => {
  const app = buildApp({ logger: false, enableDocs: true });

  afterAll(async () => {
    await app.close();
  });

  it('10a. GET /health returns 200 ok payload', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/health'
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      status: 'ok',
      service: 'org-rbac-evaluator',
      version: '2.0.0'
    });
  });

  it('10b. POST /v1/access/evaluate returns 200 AccessDecision for valid request', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/access/evaluate',
      payload: validPayload
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.allowed).toBe(true);
    expect(body.resolvedRelationships).toEqual(['DIRECT_MANAGER']);
    expect(body.reasonCode).toBe('DIRECT_REPORT_GRANT');
    expect(body.visibleFields).toEqual(['employeeId', 'ptoBalance']);
    expect(body.maskedFields).toContain('ssn');
    expect(body.decisionId).toMatch(/^[a-f0-9]{64}$/);
    expect(Array.isArray(body.auditTrail)).toBe(true);
  });

  it('10c. POST /v1/access/evaluate returns 400 RFC 7807 application/problem+json on validation error', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/access/evaluate',
      payload: {
        actorId: '',
        action: 'INVALID_ACTION'
      }
    });

    expect(res.statusCode).toBe(400);
    expect(res.headers['content-type']).toContain('application/problem+json');
    const body = res.json();
    expect(body.status).toBe(400);
    expect(body.title).toBe('Request Validation Failed');
    expect(body.type).toContain('validation-error');
    expect(Array.isArray(body.errors)).toBe(true);
    expect(body.errors.length).toBeGreaterThan(0);
  });

  it('10c-2. caps reported validation errors for a body full of invalid elements', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/access/evaluate',
      payload: { ...validPayload, requestedFields: Array(5000).fill(1) }
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().errors).toHaveLength(100);
    expect(res.payload.length).toBeLessThan(50_000);
  });

  it('10d. GET /docs/json serves OpenAPI 3.1.0 specification when enableDocs is true', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/docs/json'
    });

    expect(res.statusCode).toBe(200);
    const spec = res.json();
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.info.title).toBe('org-rbac-evaluator API');
    expect(spec.paths['/health']).toBeDefined();
    expect(spec.paths['/v1/access/evaluate']).toBeDefined();
  });

  it('10e. /docs/json is disabled when enableDocs is false', async () => {
    const noDocsApp = buildApp({ logger: false, enableDocs: false });
    try {
      const res = await noDocsApp.inject({
        method: 'GET',
        url: '/docs/json'
      });
      expect(res.statusCode).toBe(404);
    } finally {
      await noDocsApp.close();
    }
  });
});
