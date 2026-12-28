import bridge from 'libflclash_bridge.so';

export enum Action {
  Read = 'read',
  Preview = 'preview',
  Import = 'import',
  Restore = 'restore',
  Delete = 'delete',
  Add = 'add',
  Select = 'select',
  Rename = 'rename'
}

export interface Draft {
  revision: number;
  proxies: number;
  groups: number;
  rules: number;
  previous: boolean;
  selected: number;
  ids: number[];
  names?: string[];
}

const previewErrors: string[] = ['scope', 'node', 'group'];
const inputErrors: string[] = ['size', 'encoding', 'syntax', 'unsupported', 'duplicate', 'limit'];
const storageErrors: string[] = ['corrupt', 'vault', 'legacy', 'stale', 'storage'];
const maxRevision = 4294967295;
export const maxProfiles = 32;
export const maxNameLength = 64;

export function isStorageError(code: string): boolean {
  return storageErrors.includes(code);
}

export function profileErrorCode(reason: Error): string {
  const code = reason?.message;
  return isStorageError(code) || inputErrors.includes(code) || previewErrors.includes(code) ||
    code === 'file' || code === 'name' || code === 'full' ? code : 'storage';
}

function parseId(raw: string): number {
  if (!/^[1-9]\d{0,9}$/.test(raw)) {
    return 0;
  }
  const id = Number(raw);
  return id <= maxRevision && String(id) === raw ? id : 0;
}

export function validName(value: string): boolean {
  if (typeof value !== 'string' || /[\/\\\x00-\x1f\x7f-\x9f\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]/.test(value)) {
    return false;
  }
  const text = value.trim();
  if (text.length > maxNameLength || !/[^\s\u200c\u200d\ufe00-\ufe0f]/.test(text)) {
    return false;
  }
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdfff) {
      const next = text.charCodeAt(++index);
      if (unit > 0xdbff || !(next >= 0xdc00 && next <= 0xdfff)) {
        return false;
      }
    }
  }
  return true;
}

function targetId(input: ArrayBuffer, rename: boolean): number {
  const length = input.byteLength;
  if (rename) {
    if (length < 6 || length > 4 + maxNameLength * 2 || length % 2 !== 0) {
      return 0;
    }
    const view = new DataView(input);
    let name = '';
    for (let i = 4; i < length; i += 2) {
      name += String.fromCharCode(view.getUint16(i, true));
    }
    if (!validName(name) || name.trim() !== name) {
      return 0;
    }
  } else if (length !== 4) {
    return 0;
  }
  return new DataView(input).getUint32(0, true);
}

function targetInput(id: number, name: string): ArrayBuffer {
  if (!Number.isInteger(id) || id <= 0 || id > maxRevision) {
    throw new Error('selection');
  }
  const buffer = new ArrayBuffer(4 + name.length * 2);
  const view = new DataView(buffer);
  view.setUint32(0, id, true);
  for (let i = 0; i < name.length; i++) {
    view.setUint16(4 + i * 2, name.charCodeAt(i), true);
  }
  return buffer;
}

export function selectionInput(id: number): ArrayBuffer {
  return targetInput(id, '');
}

export function renameInput(id: number, name: string): ArrayBuffer {
  if (!validName(name)) {
    throw new Error('name');
  }
  return targetInput(id, name.trim());
}

function decodeDraft(raw: string, operation: Action): Draft {
  const lines: string[] = raw.split('\n');
  const parts: string[] = lines[0].split(':');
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
  const draft: Draft = { revision, proxies, groups, rules, previous, selected, ids };
  if (lines.length > 1) {
    const names = lines.slice(1);
    const used = new Set<string>();
    if (parts.length !== 7 || names.length !== ids.length) {
      throw new Error('storage');
    }
    for (const name of names) {
      if (name.length === 0) {
        continue;
      }
      if (used.has(name) || name.trim() !== name || !validName(name)) {
        throw new Error('storage');
      }
      used.add(name);
    }
    if (used.size === 0) {
      throw new Error('storage');
    }
    draft.names = names;
  }
  return draft;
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
  } else if (operation === Action.Select || operation === Action.Rename) {
    if (draft.selected !== target || (draft.revision !== expected && draft.revision !== expected + 1) ||
      (operation === Action.Rename && !draft.names?.[draft.ids.indexOf(target)])) {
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
  const targeted = operation === Action.Select || operation === Action.Rename;
  const target = targeted ? targetId(input, operation === Action.Rename) : 0;
  if (targeted && (!target || target > expected)) {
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
    (operation === Action.Rename && raw === 'name') ||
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
    result.ids.some((id: number, index: number): boolean => id !== draft.ids[index] ||
      result.names?.[index] !== draft.names?.[index])) {
    throw new Error('stale');
  }
}
