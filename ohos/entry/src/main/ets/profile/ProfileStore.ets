import bridge from 'libflclash_bridge.so';

export enum Action {
  Read = 'read',
  Preview = 'preview',
  Import = 'import',
  Restore = 'restore',
  Delete = 'delete',
  Add = 'add',
  Select = 'select'
}

export interface Draft {
  revision: number;
  proxies: number;
  groups: number;
  rules: number;
  previous: boolean;
  selected: number;
  ids: number[];
}

const previewErrors: string[] = ['scope', 'node', 'group'];
const inputErrors: string[] = ['size', 'encoding', 'syntax', 'unsupported', 'duplicate', 'limit'];
const storageErrors: string[] = ['corrupt', 'vault', 'legacy', 'stale', 'storage'];
const maxRevision = 4294967295;
export const maxProfiles = 32;

export function isStorageError(code: string): boolean {
  return storageErrors.includes(code);
}

function parseId(raw: string): number {
  if (!/^[1-9]\d{0,9}$/.test(raw)) {
    return 0;
  }
  const id = Number(raw);
  return id <= maxRevision && String(id) === raw ? id : 0;
}

function selectionId(input: ArrayBuffer): number {
  if (input.byteLength !== 4) {
    return 0;
  }
  return new DataView(input).getUint32(0, true);
}

export function selectionInput(id: number): ArrayBuffer {
  if (!Number.isInteger(id) || id <= 0 || id > maxRevision) {
    throw new Error('selection');
  }
  const buffer = new ArrayBuffer(4);
  new DataView(buffer).setUint32(0, id, true);
  return buffer;
}

function decodeDraft(raw: string, operation: Action): Draft {
  const parts: string[] = raw.split(':');
  if (parts.length !== 7 && parts.length !== 5) {
    throw new Error('storage');
  }
  const baseRaw = parts.slice(0, 5).join(':');
  if (!/^\d{1,10}:\d{1,6}:\d{1,6}:\d{1,6}:[01]$/.test(baseRaw)) {
    throw new Error('storage');
  }
  const base = parts.slice(0, 5).map((part: string): number => Number(part));
  const revision = base[0];
  const proxies = base[1];
  const groups = base[2];
  const rules = base[3];
  const previous = base[4] === 1;
  if (base.join(':') !== baseRaw || revision > maxRevision || proxies + groups + rules > 100000 ||
    (revision === 0 && proxies > 0) || (!proxies && (groups || rules || previous)) || (previous && revision < 2)) {
    throw new Error('storage');
  }
  let selected = 0;
  let ids: number[] = [];
  if (parts.length === 7) {
    selected = parseId(parts[5]);
    const idParts: string[] = parts[6].split(',');
    if (!selected || idParts.length < 1 || idParts.length > maxProfiles) {
      throw new Error('storage');
    }
    let last = 0;
    for (let index = 0; index < idParts.length; index++) {
      const id = parseId(idParts[index]);
      if (!id || id <= last || id > revision) {
        throw new Error('storage');
      }
      ids.push(id);
      last = id;
    }
    if (!proxies || !ids.includes(selected)) {
      throw new Error('storage');
    }
  } else if (proxies) {
    if (operation === Action.Delete) {
      throw new Error('storage');
    }
    selected = 1;
    ids = [1];
  }
  return { revision, proxies, groups, rules, previous, selected, ids };
}

function checkResult(draft: Draft, operation: Action, expected: number, target: number): void {
  if (operation === Action.Preview) {
    if (draft.revision !== expected || draft.proxies !== 1 || draft.groups > 1) {
      throw new Error('storage');
    }
  } else if (operation === Action.Add) {
    if (draft.revision !== expected + 1 || draft.ids.length < 2 ||
      draft.ids[draft.ids.length - 1] !== draft.revision || draft.selected === draft.revision) {
      throw new Error('storage');
    }
  } else if (operation === Action.Select) {
    if (draft.selected !== target || (draft.revision !== expected && draft.revision !== expected + 1)) {
      throw new Error('storage');
    }
  } else if (operation !== Action.Read && draft.revision !== expected + 1 &&
    !(operation === Action.Import && draft.revision === expected)) {
    throw new Error('storage');
  }
  if ((operation === Action.Delete && draft.proxies > 0 && draft.selected !== draft.ids[0]) ||
    (operation === Action.Import && !draft.proxies) ||
    (operation === Action.Restore && (!draft.proxies || draft.previous || expected < 2))) {
    throw new Error('storage');
  }
}

export async function profile(directory: string, operation: Action, expected: number,
  input: ArrayBuffer = new ArrayBuffer(0)): Promise<Draft> {
  if (!Number.isInteger(expected) || expected < 0 || expected > maxRevision ||
    (operation === Action.Add && expected === 0)) {
    throw new Error('storage');
  }
  const target = operation === Action.Select ? selectionId(input) : 0;
  if (operation === Action.Select && (!target || target > expected)) {
    throw new Error('storage');
  }
  let raw: string;
  try {
    const request: Promise<string> = bridge.profile(directory, operation, expected, input);
    raw = await request;
  } catch {
    throw new Error('storage');
  }
  if (typeof raw !== 'string') {
    throw new Error('storage');
  }
  if (isStorageError(raw) ||
    ((operation === Action.Add || operation === Action.Import) && inputErrors.includes(raw)) ||
    (operation === Action.Preview && previewErrors.includes(raw)) ||
    (operation === Action.Add && raw === 'full')) {
    throw new Error(raw);
  }
  if (operation === Action.Preview) {
    if (!raw.startsWith('preview:') || input.byteLength !== 0) {
      throw new Error('storage');
    }
    raw = raw.slice('preview:'.length);
  }
  const draft = decodeDraft(raw, operation);
  checkResult(draft, operation, expected, target);
  return draft;
}

export async function previewProfile(directory: string, draft: Draft): Promise<void> {
  const result = await profile(directory, Action.Preview, draft.revision);
  if (result.proxies !== draft.proxies || result.groups !== draft.groups || result.rules !== draft.rules ||
    result.previous !== draft.previous || result.selected !== draft.selected ||
    result.ids.length !== draft.ids.length ||
    result.ids.some((id: number, index: number): boolean => id !== draft.ids[index])) {
    throw new Error('stale');
  }
}
