import crypto from 'node:crypto';

/**
 * Computes deterministic checkId per IMPLEMENTATION_BLUEPRINT.md §5.4:
 *   slotKey = canonical UTC ISO-8601 of intended slot start (millisecond precision, 'Z')
 *   payload = monitorId + '|' + configVersion + '|' + slotKey
 *   checkId = lowercase hex SHA-256(payload)
 */
export function computeCheckId(monitorId, configVersion, intendedSlot) {
  const slotDate = intendedSlot instanceof Date ? intendedSlot : new Date(intendedSlot);
  if (Number.isNaN(slotDate.getTime())) {
    throw new Error('Invalid intendedSlot timestamp');
  }
  const slotKey = slotDate.toISOString();
  const payload = `${String(monitorId)}|${Number(configVersion)}|${slotKey}`;
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}
