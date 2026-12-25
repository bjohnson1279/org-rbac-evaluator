import awsLambdaFastify from '@fastify/aws-lambda';
import { buildApp } from './api/app.js';

type LambdaHandler = ReturnType<typeof awsLambdaFastify>;

let cachedHandler: LambdaHandler | undefined;

function getHandler(): LambdaHandler {
  if (!cachedHandler) {
    const app = buildApp({
      logger: false,
      enableDocs: false
    });
    cachedHandler = awsLambdaFastify(app);
  }
  return cachedHandler;
}

export const handler: LambdaHandler = (...args) => {
  return getHandler()(...args);
};
