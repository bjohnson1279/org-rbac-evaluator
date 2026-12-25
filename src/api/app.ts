import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import fastifySwagger from '@fastify/swagger';
import fastifySwaggerUi from '@fastify/swagger-ui';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider
} from 'fastify-type-provider-zod';
import { evaluateAccess } from '../domain/index.js';
import {
  AccessDecisionSchema,
  EvaluateAccessRequestSchema,
  HealthResponseSchema,
  ProblemDetailsSchema
} from '../schemas/index.js';
import { assertListLimits, resolveRequestLimits } from './limits.js';

export interface BuildAppOptions {
  logger?: boolean;
  enableDocs?: boolean;
  /** Most employees accepted per request. Defaults to `MAX_EMPLOYEES`, or 10,000 when that is unset. */
  maxEmployees?: number;
}

const MAX_REPORTED_VALIDATION_ERRORS = 100;

// Zod reports one issue per invalid array element, so a 1 MB body can yield over a million issues.
// Fastify joins every issue into the error message, so trim the list before it gets there.
const boundedValidatorCompiler: typeof validatorCompiler = (route) => {
  const validate = validatorCompiler(route);
  return (data) => {
    const result = validate(data);
    if (typeof result === 'object' && 'error' in result && Array.isArray(result.error)) {
      return { error: result.error.slice(0, MAX_REPORTED_VALIDATION_ERRORS) as unknown as Error };
    }
    return result;
  };
};

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const enableDocs = options.enableDocs ?? process.env.ENABLE_DOCS !== 'false';
  const limits = resolveRequestLimits(options.maxEmployees);
  const evaluateBodySchema = EvaluateAccessRequestSchema.extend({
    orgChart: EvaluateAccessRequestSchema.shape.orgChart.max(limits.maxEmployees)
  });

  const app = Fastify({
    logger: options.logger ?? false
  });

  app.setValidatorCompiler(boundedValidatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  if (enableDocs) {
    app.register(fastifySwagger, {
      openapi: {
        openapi: '3.1.0',
        info: {
          title: 'org-rbac-evaluator API',
          description:
            'Pure, zero-I/O deterministic HRIS relationship-based access control (ReBAC) and field-level masking engine.',
          version: '2.0.0'
        }
      },
      transform: jsonSchemaTransform
    });

    app.register(fastifySwaggerUi, {
      routePrefix: '/docs'
    });
  }

  app.setErrorHandler((error: FastifyError, request, reply) => {
    const validation = (error as FastifyError & { validation?: Array<{ instancePath?: string; message?: string }> }).validation;
    if (validation) {
      const errors = validation.map((item) => ({
        path: item.instancePath || '/',
        message: item.message || 'Invalid value'
      }));
      return reply
        .code(400)
        .type('application/problem+json')
        .send({
          type: 'https://org-rbac-evaluator.dev/problems/validation-error',
          title: 'Request Validation Failed',
          status: 400,
          detail: error.message,
          instance: request.url,
          errors
        });
    }

    const status = typeof error.statusCode === 'number' && error.statusCode >= 400 ? error.statusCode : 500;
    return reply
      .code(status)
      .type('application/problem+json')
      .send({
        type: 'about:blank',
        title: status >= 500 ? 'Internal Server Error' : 'Request Error',
        status,
        detail: error.message,
        instance: request.url
      });
  });

  app.register(async (instance) => {
    const typedApp = instance.withTypeProvider<ZodTypeProvider>();

    typedApp.get(
      '/health',
      {
        schema: {
          summary: 'Health check',
          tags: ['Health'],
          response: {
            200: HealthResponseSchema
          }
        }
      },
      async () => ({
        status: 'ok' as const,
        service: 'org-rbac-evaluator',
        version: '2.0.0'
      })
    );

    typedApp.post(
      '/v1/access/evaluate',
      {
        bodyLimit: limits.bodyLimit,
        preValidation: async (request) => assertListLimits(request.body, limits),
        schema: {
          summary: 'Evaluate HRIS relationship-based access control and field-level masking',
          tags: ['Access'],
          body: evaluateBodySchema,
          response: {
            200: AccessDecisionSchema,
            400: ProblemDetailsSchema,
            413: ProblemDetailsSchema
          }
        }
      },
      async (request) => {
        return evaluateAccess(request.body);
      }
    );
  });

  return app;
}
