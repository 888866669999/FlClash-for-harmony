import bridge from 'libflclash_bridge.so';
import { Draft, isStorageError } from './ProfileStore';

export enum InventorySection {
  Nodes = 'nodes',
  Groups = 'groups',
  Members = 'members'
}

export interface GroupDetail {
  id: number;
  count: number;
}

export interface InventoryRow {
  kind: string;
  members: number;
  source?: string;
  id?: number;
}

export const pageSize = 12;
const nodeTypes: string[] = [
  'direct', 'reject', 'ss', 'vmess', 'vless', 'trojan', 'hysteria2', 'tuic', 'anytls', 'socks5', 'http',
  'wireguard', 'masque', 'openvpn', 'hysteria', 'ssr', 'snell', 'mieru', 'ssh', 'shadowquic', 'dns',
  'rematch', 'gost-relay', 'naive', 'easytier', 'tailscale', 'zerotier', 'sudoku', 'trusttunnel', 'other'
];
const groupTypes: string[] = ['select', 'url-test', 'fallback', 'load-balance', 'smart', 'other'];

const builtins: string[] = [
  'DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'PASS-RULE', 'COMPATIBLE', 'REJECT-NO-DROP', 'REJECT-TINYGIF',
  'REJECT-IMG', 'REJECT-DICT', 'REJECT-ARRAY', 'REJECT-200', 'REJECT-VIDEO'
];

function bounded(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

function decodeMember(parts: string[], draft: Draft): InventoryRow {
  const source = parts[0];
  if (parts.length === 1 && source === 'missing') {
    return { source, kind: '', members: -1 };
  }
  if (parts.length === 2 && source === 'builtin' && builtins.includes(parts[1])) {
    return { source, kind: parts[1], members: -1 };
  }
  const id = Number(parts[1]);
  const kind = parts[2];
  if (parts.length === 3 && id.toString() === parts[1] &&
    ((source === 'node' && bounded(id, 1, draft.proxies) && nodeTypes.includes(kind)) ||
      (source === 'group' && bounded(id, 1, draft.groups) && groupTypes.includes(kind)))) {
    return { source, id, kind, members: -1 };
  }
  throw new Error('storage');
}

function decodeRow(line: string, section: InventorySection, draft: Draft): InventoryRow {
  if (section === InventorySection.Nodes && nodeTypes.includes(line)) {
    return { kind: line, members: -1 };
  }
  const parts = line.split(':');
  if (section === InventorySection.Members) {
    return decodeMember(parts, draft);
  }
  if (section !== InventorySection.Groups || parts.length !== 2 || !groupTypes.includes(parts[0])) {
    throw new Error('storage');
  }
  const count = parts[1];
  if (count === '-') {
    return { kind: parts[0], members: -1 };
  }
  const members = Number(count);
  if (!bounded(members, 0, 100000) || members.toString() !== count) {
    throw new Error('storage');
  }
  return { kind: parts[0], members };
}

export async function readInventory(filesDir: string, draft: Draft, section: InventorySection,
  offset: number, detail?: GroupDetail): Promise<InventoryRow[]> {
  if (section === InventorySection.Members) {
    if (!detail || !bounded(detail.id, 1, draft.groups) || !bounded(detail.count, 0, 100000)) {
      throw new Error('storage');
    }
  } else if (detail || (section !== InventorySection.Nodes && section !== InventorySection.Groups)) {
    throw new Error('storage');
  }
  const total = detail ? detail.count : (section === InventorySection.Nodes ? draft.proxies : draft.groups);
  const revision = draft.revision;
  const selected = draft.selected;
  if (!bounded(revision, 1, 4294967295) || !bounded(selected, 1, revision) || !draft.ids.includes(selected) ||
    !bounded(draft.proxies, 1, 100000) || !bounded(draft.groups, 0, 100000) ||
    !bounded(offset, 0, Math.max(0, total - 1)) || offset % pageSize !== 0) {
    throw new Error('storage');
  }
  const input = new ArrayBuffer(detail ? 12 : 8);
  const view = new DataView(input);
  view.setUint32(0, selected, true);
  view.setUint32(4, offset, true);
  const suffix = detail ? `:${detail.id}` : '';
  if (detail) {
    view.setUint32(8, detail.id, true);
  }
  let raw: string;
  try {
    const request: Promise<string> = bridge.profile(filesDir, section, revision, input);
    raw = await request;
  } catch {
    throw new Error('storage');
  }
  if (typeof raw !== 'string' || raw.length > 512) {
    throw new Error('storage');
  }
  if (isStorageError(raw)) {
    throw new Error(raw);
  }
  const lines = raw.split('\n');
  if (lines[0] !== `${section}:${revision}:${selected}:${offset}:${total}${suffix}` ||
    lines.length !== 1 + Math.min(pageSize, total - offset)) {
    throw new Error('storage');
  }
  return lines.slice(1).map((line: string): InventoryRow => decodeRow(line, section, draft));
}
