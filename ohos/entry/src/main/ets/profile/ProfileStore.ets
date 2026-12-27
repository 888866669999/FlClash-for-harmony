import bridge from 'libflclash_bridge.so';

export enum Action {
  Read = 'read',
  Preview = 'preview',
  Import = 'import',
  Restore = 'restore',
  Delete = 'delete'
}

export interface Draft {
  revision: number;
  proxies: number;
  groups: number;
  rules: number;
  previous: boolean;
}

const previewErrors: string[] = ['scope', 'node', 'group'];
const inputErrors: string[] = ['size', 'encoding', 'syntax', 'unsupported', 'duplicate', 'limit'];
const storageErrors: string[] = ['corrupt', 'vault', 'legacy', 'stale', 'storage'];

export function isStorageError(code: string): boolean {
  return storageErrors.includes(code);
}

export async function profile(directory: string, operation: Action, expected: number,
  input: ArrayBuffer = new ArrayBuffer(0)): Promise<Draft> {
  let raw: string;
  try {
    const request: Promise<string> = bridge.profile(directory, operation, expected, input);
    raw = await request;
  } catch {
    throw new Error('storage');
  }
  if (isStorageError(raw) || inputErrors.includes(raw) ||
    (operation === Action.Preview && previewErrors.includes(raw))) {
    throw new Error(raw);
  }
  if (typeof raw !== 'string') {
    throw new Error('storage');
  }
  if (operation === Action.Preview) {
    if (!raw.startsWith('preview:') || input.byteLength !== 0) {
      throw new Error('storage');
    }
    raw = raw.slice('preview:'.length);
  }
  if (!/^\d{1,10}:\d{1,6}:\d{1,6}:\d{1,6}:[01]$/.test(raw)) {
    throw new Error('storage');
  }
  const fields = raw.split(':').map((part: string): number => Number(part));
  const revision = fields[0];
  const proxies = fields[1];
  const groups = fields[2];
  const rules = fields[3];
  const previous = fields[4] === 1;
  if (fields.join(':') !== raw || revision > 4294967295 || proxies + groups + rules > 100000 ||
    (revision === 0 && proxies > 0) || (!proxies && (groups || rules || previous)) || (previous && revision < 2)) {
    throw new Error('storage');
  }
  if (operation === Action.Preview) {
    if (revision !== expected || proxies !== 1 || groups > 1) {
      throw new Error('storage');
    }
  } else if (operation !== Action.Read && revision !== expected + 1 &&
    !(operation === Action.Import && revision === expected)) {
    throw new Error('storage');
  }
  if ((operation === Action.Delete && proxies !== 0) || (operation === Action.Import && !proxies) ||
    (operation === Action.Restore && (!proxies || previous || expected < 2))) {
    throw new Error('storage');
  }
  return { revision, proxies, groups, rules, previous };
}

export async function previewProfile(directory: string, draft: Draft): Promise<void> {
  const result = await profile(directory, Action.Preview, draft.revision);
  if (result.proxies !== draft.proxies || result.groups !== draft.groups || result.rules !== draft.rules ||
    result.previous !== draft.previous) {
    throw new Error('stale');
  }
}
