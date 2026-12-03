import { BadRequestException } from '@nestjs/common';

export type JsonInputObject = Record<string, unknown>;

/**
 * Parse a JSON request body as a strict object.
 * Reject arrays, null, primitives and unknown properties before business logic
 * sees the payload. This keeps malformed client input on the 400 path.
 */
export function parseInputObject(
  value: unknown,
  allowedKeys: readonly string[],
  requiredStringKeys: readonly string[] = [],
): JsonInputObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestException('Request body must be a JSON object.');
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new BadRequestException('Request body must be a plain JSON object.');
  }

  const input = value as JsonInputObject;
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) {
      throw new BadRequestException(`Unexpected request field: ${key}.`);
    }
  }

  for (const key of requiredStringKeys) {
    if (typeof input[key] !== 'string') {
      throw new BadRequestException(`${key} must be a string.`);
    }
  }

  return input;
}
