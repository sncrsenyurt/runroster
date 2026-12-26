import { readFileSync, statSync } from 'node:fs';

export function loadReport(file, label) {
  let bytes;
  try {
    const info = statSync(file);
    if (!info.isFile() || info.size > 64 * 1024 * 1024) throw new Error();
    bytes = readFileSync(file, 'utf8');
  } catch {
    throw new Error(label + ': cannot read a regular JSON file (64 MiB limit)');
  }
  try {
    return JSON.parse(bytes.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error(label + ': invalid JSON');
  }
}
