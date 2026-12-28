interface NodeInfo {
  name: string;
  type: string;
  provider?: string;
}

export interface GroupInfo {
  name: string;
  type: string;
  now: string;
  all: string[];
  hidden: boolean;
  emptyFallback: string;
}

export interface Groups {
  order: string[];
  groups: GroupInfo[];
  nodes: NodeInfo[];
}

const BUILTINS: string[] = ['DIRECT', 'REJECT', 'REJECT-DROP', 'COMPATIBLE', 'PASS', 'PASS-RULE'];

export function verifySelector(group: GroupInfo, members: string[], selected: string): void {
  if (group.name !== 'GLOBAL' || group.type !== 'Selector' || group.now !== selected || group.hidden !== false ||
    group.emptyFallback !== 'REJECT' || !Array.isArray(group.all) || group.all.length !== members.length ||
    !members.every((name: string, index: number) => group.all[index] === name)) {
    throw new Error('Unexpected selector');
  }
}

export function verifyGroups(value: Groups, members: string[], kind: string): void {
  if (!Array.isArray(value.order) || value.order.length !== 1 || value.order[0] !== 'GLOBAL' ||
    !Array.isArray(value.groups) || value.groups.length !== 1 || !Array.isArray(value.nodes)) {
    throw new Error('Unexpected group layout');
  }
  verifySelector(value.groups[0], members, members[0]);
  const nodes = value.nodes.filter((node: NodeInfo) => !BUILTINS.includes(node.name));
  if (nodes.length !== members.length || !members.every((name: string) =>
    nodes.some((node: NodeInfo) => node.name === name && node.type === kind && node.provider === undefined))) {
    throw new Error('Unexpected selector nodes');
  }
}
