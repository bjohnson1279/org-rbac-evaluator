const WILDCARD = '*';

/** True when `path` is a granted field, or sits below a granted object (`address` grants `address.city`). */
export function isFieldGranted(path: string, granted: ReadonlySet<string>): boolean {
  if (granted.has(WILDCARD)) {
    return true;
  }
  const segments = path.split('.');
  return segments.some((_, i) => granted.has(segments.slice(0, i + 1).join('.')));
}

/**
 * True when a mask covers `path`. Masks ignore case and apply at any depth, so
 * `ssn` covers `SSN` and `dependents.ssn`, and `comp.bonus` covers everything below it.
 */
export function isFieldMasked(path: string, masked: Iterable<string>): boolean {
  const haystack = `.${path.toLowerCase()}.`;
  for (const mask of masked) {
    if (mask === WILDCARD || haystack.includes(`.${mask.toLowerCase()}.`)) {
      return true;
    }
  }
  return false;
}

function hasExactMask(path: string, masked: Iterable<string>): boolean {
  const lowerPath = path.toLowerCase();
  return [...masked].some((mask) => mask === WILDCARD || mask.toLowerCase() === lowerPath);
}

function hasGrantBelow(path: string, granted: ReadonlySet<string>): boolean {
  return [...granted].some((field) => field.startsWith(`${path}.`));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export interface FieldFilter {
  granted: ReadonlySet<string>;
  masked: ReadonlySet<string>;
  /** Replaces hidden values; when undefined, hidden values are left out. */
  placeholder?: string;
}

/** Copies `record`, keeping only values that are granted and not masked. */
export function filterFields(
  record: Record<string, unknown>,
  filter: FieldFilter,
  parentPath = ''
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
  const { granted, masked, placeholder } = filter;
  const hidden = placeholder === undefined ? [] : [placeholder];
  // Refused requests are listed in the masks too, so an exact grant beats a mask on a shorter path.
  const isVisible = granted.has(path)
    ? !hasExactMask(path, masked)
    : isFieldGranted(path, granted) && !isFieldMasked(path, masked);

  if (!isVisible && !hasGrantBelow(path, granted)) {
    return hidden;
  }
  if (Array.isArray(value)) {
    return [value.flatMap((item) => filterValue(item, path, filter))];
  }
  if (isPlainObject(value)) {
    return [filterFields(value, filter, `${path}.`)];
  }
  // Maps, class instances and similar can hold masked data that cannot be checked here.
  const isLeaf = value === null || typeof value !== 'object' || value instanceof Date;
  return isVisible && isLeaf ? [value] : hidden;
}
