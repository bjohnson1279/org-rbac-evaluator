export const DEFAULT_MAX_EMPLOYEES = 10_000;

const BASE_BODY_BYTES = 1024 * 1024;
const BODY_BYTES_PER_EMPLOYEE = 512;
const LIST_ENTRIES_PER_EMPLOYEE = 10;

export interface RequestLimits {
  /** Most employees accepted in `orgChart`. */
  maxEmployees: number;
  /** Most entries accepted in any single list. */
  maxListEntries: number;
  /** Most entries accepted across every list in the request. */
  maxTotalListEntries: number;
  /** Largest request body in bytes, sized so that `maxEmployees` fits. */
  bodyLimit: number;
}

export function resolveRequestLimits(
  maxEmployees: number = parseMaxEmployees(process.env.MAX_EMPLOYEES)
): RequestLimits {
  if (!Number.isSafeInteger(maxEmployees) || maxEmployees < 1) {
    throw new Error(`Maximum employees must be a positive integer, received '${maxEmployees}'.`);
  }

  // Lowering the employee cap must not shrink the room for policies and field lists.
  const maxListEntries = Math.max(maxEmployees, DEFAULT_MAX_EMPLOYEES);

  return {
    maxEmployees,
    maxListEntries,
    maxTotalListEntries: maxListEntries * LIST_ENTRIES_PER_EMPLOYEE,
    bodyLimit: BASE_BODY_BYTES + maxEmployees * BODY_BYTES_PER_EMPLOYEE
  };
}

function parseMaxEmployees(value: string | undefined): number {
  return value === undefined || value.trim() === '' ? DEFAULT_MAX_EMPLOYEES : Number(value);
}

/**
 * Rejects oversized lists before schema validation. Zod validates every element of a list and keeps
 * an issue for each invalid one, so memory use is only bounded if the number of elements is.
 */
export function assertListLimits(body: unknown, limits: RequestLimits): void {
  const pending: Array<{ value: unknown; path: string }> = [{ value: body, path: '' }];
  let total = 0;

  while (pending.length > 0) {
    const { value, path } = pending.pop()!;
    if (typeof value !== 'object' || value === null) {
      continue;
    }

    if (Array.isArray(value)) {
      if (value.length > limits.maxListEntries) {
        throw listLimitError(path, `Too big: expected at most ${limits.maxListEntries} entries`);
      }
      total += value.length;
      if (total > limits.maxTotalListEntries) {
        throw listLimitError(
          '',
          `Too big: expected at most ${limits.maxTotalListEntries} list entries in the whole request`
        );
      }
    }

    for (const [key, child] of Object.entries(value)) {
      if (typeof child === 'object' && child !== null) {
        pending.push({ value: child, path: `${path}/${key}` });
      }
    }
  }
}

function listLimitError(path: string, message: string): Error {
  const instancePath = path || '/';
  return Object.assign(new Error(`body${instancePath} ${message}`), {
    statusCode: 400,
    validation: [{ instancePath, message }]
  });
}
