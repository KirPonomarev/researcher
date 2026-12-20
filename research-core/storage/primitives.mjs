import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, linkSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const now = () => new Date().toISOString();
export const day = () => now().slice(0, 10);
export const sha = value => createHash('sha256').update(value).digest('hex');
export const hash = value => sha(JSON.stringify(value));
export const digestPattern = /^[a-f0-9]{64}$/;
export class WorkspaceError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
export function text(value, max, label) {
  if (typeof value !== 'string' || value.length > max) throw new WorkspaceError('Проверьте поле «' + label + '».');
  return value.trim();
}
export function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
export function blankOrDate(asOf) {
  if (asOf && !validDate(asOf)) throw new WorkspaceError('Укажите дату в формате ГГГГ-ММ-ДД.');
  return asOf ?? '';
}

function syncDirectory(directory) {
  const fd = openSync(directory, 'r');
  try {
    fsyncSync(fd);
  } catch (error) {
    if (!['EINVAL', 'ENOTSUP', 'ENOSYS'].includes(error.code)) throw error;
  } finally {
    closeSync(fd);
  }
}

export function putOriginal(directory, digest, bytes) {
  if (!digestPattern.test(digest) || sha(bytes) !== digest) throw new Error('Контрольная сумма оригинала не совпадает.');
  const target = join(directory, digest);
  if (!existsSync(target)) {
    const staged = join(directory, '.incoming-' + randomUUID());
    const fd = openSync(staged, 'wx', 0o600);
    try {
      try {
        writeFileSync(fd, bytes);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      try {
        linkSync(staged, target);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
      syncDirectory(directory);
    } finally {
      unlinkSync(staged);
    }
  }
  if (sha(readFileSync(target)) !== digest) throw new Error('Контрольная сумма оригинала не совпадает с архивом.');
}
