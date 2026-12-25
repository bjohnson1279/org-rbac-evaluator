import type { FieldRule, FieldRules } from './types.js';

const WILDCARD = '*';

/** Keeps one entry per field, at its highest precedence. A missing precedence outranks every number. */
export function highestPrecedence(
  rules: Iterable<FieldRule>,
  keyOf: (field: string) => string = (field) => field
): FieldRule[] {
  const highest = new Map<string, FieldRule>();
  for (const rule of rules) {
    const key = keyOf(rule.field);
    const current = highest.get(key);
    if (!current || rankOf(rule) > rankOf(current)) {
      highest.set(key, rule);
    }
  }
  return [...highest.values()].sort((a, b) => (a.field < b.field ? -1 : a.field > b.field ? 1 : 0));
}

function rankOf(rule: FieldRule): number {
  return rule.precedence ?? Number.POSITIVE_INFINITY;
}

export interface FieldMatcher {
  /**
   * Highest precedence of the grants covering `path`, or undefined when nothing grants it.
   * Grants are case-sensitive and start at the top of the record: `address` grants
   * `address.city`, and `address.city` grants only that child.
   */
  grantPrecedence(path: string): number | undefined;
  /**
   * Highest precedence of the masks covering `path`, or undefined when nothing masks it.
   * Masks ignore case and apply at any depth, so `ssn` covers `SSN` and `dependents.ssn`,
   * and `comp.bonus` covers everything below it.
   */
  maskPrecedence(path: string): number | undefined;
  /** True when a grant covers `path` and outranks every mask on it; a mask wins a tie. */
  isVisible(path: string): boolean;
}

/** Indexes the rules so that a lookup depends on the depth of the path, not on the number of rules. */
export function createFieldMatcher({ grants, masks }: FieldRules): FieldMatcher {
  const grantRanks = new Map(highestPrecedence(grants).map((rule) => [rule.field, rankOf(rule)]));
  const maskRanks = new Map(
    highestPrecedence(masks, (field) => field.toLowerCase()).map((rule) => [
      rule.field.toLowerCase(),
      rankOf(rule)
    ])
  );
  const maskDepths = new Set([...maskRanks.keys()].map((mask) => mask.split('.').length));

  const grantPrecedence = (path: string): number | undefined => {
    let highest = max(grantRanks.get(WILDCARD), grantRanks.get(path));
    for (let dot = path.indexOf('.'); dot !== -1; dot = path.indexOf('.', dot + 1)) {
      highest = max(highest, grantRanks.get(path.slice(0, dot)));
    }
    return highest;
  };

  const maskPrecedence = (path: string): number | undefined => {
    const segments = path.toLowerCase().split('.');
    let highest = maskRanks.get(WILDCARD);
    for (const depth of maskDepths) {
      for (let start = 0; start + depth <= segments.length; start += 1) {
        highest = max(highest, maskRanks.get(segments.slice(start, start + depth).join('.')));
      }
    }
    return highest;
  };

  return {
    grantPrecedence,
    maskPrecedence,
    isVisible(path) {
      const granted = grantPrecedence(path);
      return granted !== undefined && granted > (maskPrecedence(path) ?? Number.NEGATIVE_INFINITY);
    }
  };
}

function max(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined || b === undefined) {
    return a ?? b;
  }
  return Math.max(a, b);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

interface FieldFilter {
  isVisible(path: string): boolean;
  hasGrantBelow(path: string): boolean;
  /** Replaces hidden values; when undefined, hidden values are left out. */
  placeholder?: string;
}

/**
 * Copies `record`, keeping only values that the rules make visible. Hidden values become
 * `placeholder`, or are left out when it is undefined.
 */
export function filterFields(
  record: Record<string, unknown>,
  rules: FieldRules,
  placeholder?: string
): Record<string, unknown> {
  const { isVisible } = createFieldMatcher(rules);
  return filterObject(
    record,
    {
      isVisible,
      hasGrantBelow: (path) => rules.grants.some((grant) => grant.field.startsWith(`${path}.`)),
      placeholder
    },
    ''
  );
}

function filterObject(
  record: Record<string, unknown>,
  filter: FieldFilter,
  parentPath: string
): Record<string, unknown> {
  const entries: [string, unknown][] = [];
  for (const [key, value] of Object.entries(record)) {
    for (const kept of filterValue(value, `${parentPath}${key}`, filter)) {
      entries.push([key, kept]);
    }
  }
  return Object.fromEntries(entries);
}

/** Returns the filtered value in a one-item array, or an empty array when it is left out. */
function filterValue(value: unknown, path: string, filter: FieldFilter): unknown[] {
  const { placeholder } = filter;
  const hidden = placeholder === undefined ? [] : [placeholder];
  const isVisible = filter.isVisible(path);

  if (!isVisible && !filter.hasGrantBelow(path)) {
    return hidden;
  }
  if (Array.isArray(value)) {
    return [value.flatMap((item) => filterValue(item, path, filter))];
  }
  if (isPlainObject(value)) {
    return [filterObject(value, filter, `${path}.`)];
  }
  return isVisible && isLeaf(value) ? [value] : hidden;
}

/** Maps, class instances and similar are not leaves: they can hold masked data that cannot be checked. */
function isLeaf(value: unknown): boolean {
  return value === null || typeof value !== 'object' || value instanceof Date;
}

/** Paths in `changes` that `isEditable` refuses, merging nested objects into `current`. */
export function collectRefusedEdits(
  changes: Record<string, unknown>,
  current: Record<string, unknown>,
  isEditable: (path: string) => boolean,
  parentPath = ''
): string[] {
  return Object.entries(changes).flatMap(([key, value]) => {
    const path = `${parentPath}${key}`;
    // A dotted key could be read as a nested path, which would skip the check of what it replaces.
    if (key.includes('.')) {
      return [path];
    }
    const existing = Object.hasOwn(current, key) ? current[key] : undefined;
    if (isPlainObject(value) && isPlainObject(existing) && Object.keys(value).length > 0) {
      return collectRefusedEdits(value, existing, isEditable, `${path}.`);
    }
    const replacesProtected =
      existing !== undefined && refusedLeaves(existing, path, isEditable).length > 0;
    return replacesProtected ? [path] : refusedLeaves(value, path, isEditable);
  });
}

function refusedLeaves(
  value: unknown,
  path: string,
  isEditable: (path: string) => boolean
): string[] {
  if (Array.isArray(value) && value.length > 0) {
    return value.flatMap((item) => refusedLeaves(item, path, isEditable));
  }
  if (isPlainObject(value) && Object.keys(value).length > 0) {
    return Object.entries(value).flatMap(([key, child]) =>
      refusedLeaves(child, `${path}.${key}`, isEditable)
    );
  }
  const isCheckable = isLeaf(value) || Array.isArray(value) || isPlainObject(value);
  return isCheckable && isEditable(path) ? [] : [path];
}
