import mongoose from 'mongoose';
import { validationError } from './errors.js';

export function isValidObjectId(id) {
  return typeof id === 'string' && /^[0-9a-fA-F]{24}$/.test(id) && mongoose.Types.ObjectId.isValid(id);
}

/**
 * Rejects any object containing $-prefixed keys or dotted keys anywhere in the payload
 * to prevent MongoDB operator injection and prototype/path confusion.
 */
export function assertNoOperatorKeys(value, path = '') {
  if (value === null || value === undefined || typeof value !== 'object') {
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoOperatorKeys(value[i], `${path}[${i}]`);
    }
    return;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw validationError('Invalid payload shape', [
      { field: path || 'body', message: 'Unexpected object type' },
    ]);
  }
  for (const key of Object.keys(value)) {
    if (key.startsWith('$') || key.includes('.') || key === '__proto__' || key === 'constructor' || key === 'prototype') {
      throw validationError('Invalid field name in request payload', [
        { field: path ? `${path}.${key}` : key, message: 'Operator or dotted keys are not allowed' },
      ]);
    }
    assertNoOperatorKeys(value[key], path ? `${path}.${key}` : key);
  }
}

export function formatZodErrors(zodError) {
  return zodError.issues.map((issue) => {
    const field = issue.path.length > 0 ? issue.path.join('.') : 'body';
    if (issue.code === 'unrecognized_keys') {
      return {
        field: issue.keys?.[0] || field,
        message: `Unknown field: ${issue.keys?.join(', ') || field}`,
      };
    }
    return {
      field,
      message: issue.message,
    };
  });
}

export function parseWithSchema(schema, input) {
  assertNoOperatorKeys(input);
  const result = schema.safeParse(input);
  if (!result.success) {
    throw validationError('Validation failed', formatZodErrors(result.error));
  }
  return result.data;
}

/**
 * Encodes an opaque keyset pagination cursor for (checkedAt/createdAt, _id) ordering.
 */
export function encodeKeysetCursor(dateValue, idValue) {
  const iso = dateValue instanceof Date ? dateValue.toISOString() : new Date(dateValue).toISOString();
  const payload = JSON.stringify({ t: iso, id: String(idValue) });
  return Buffer.from(payload, 'utf8').toString('base64url');
}

/**
 * Decodes and validates a keyset pagination cursor. Rejects any tampering with 400.
 */
export function decodeKeysetCursor(cursor) {
  if (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > 256) {
    throw validationError('Invalid pagination cursor', [
      { field: 'cursor', message: 'Malformed pagination cursor' },
    ]);
  }
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8');
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.t !== 'string' ||
      typeof parsed.id !== 'string' ||
      !isValidObjectId(parsed.id)
    ) {
      throw new Error('Invalid cursor structure');
    }
    const ts = new Date(parsed.t);
    if (Number.isNaN(ts.getTime())) {
      throw new Error('Invalid cursor timestamp');
    }
    return {
      timestamp: ts,
      id: new mongoose.Types.ObjectId(parsed.id),
    };
  } catch {
    throw validationError('Invalid pagination cursor', [
      { field: 'cursor', message: 'Malformed pagination cursor' },
    ]);
  }
}
