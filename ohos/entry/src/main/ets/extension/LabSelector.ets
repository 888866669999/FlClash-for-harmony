import { GroupInfo, Groups, verifyGroups, verifySelector } from './ProxyGroups';

const PRIMARY = 'LOCAL-A';
const ALTERNATE = 'LOCAL-B';
const MEMBERS: string[] = [PRIMARY, ALTERNATE];

export function labRoutes(primary: number, alternate: number): string {
  if (primary === alternate) {
    throw new Error('Expected independent proxies');
  }
  return `unified-delay: false
proxies:
  - {name: ${PRIMARY}, type: http, server: 127.0.0.1, port: ${primary}}
  - {name: ${ALTERNATE}, type: http, server: 127.0.0.1, port: ${alternate}}
proxy-groups:
  - name: GLOBAL
    type: select
    proxies: [${PRIMARY}, ${ALTERNATE}]
    empty-fallback: REJECT
    disable-udp: true
    interval: 0
    url: 'http://127.0.0.1:1/'
rules:
  - IP-CIDR,192.0.2.2/32,GLOBAL,no-resolve
  - MATCH,REJECT
`;
}

export interface SelectParams {
  group: string;
  proxy: string;
}

interface Selection {
  changed: boolean;
  seq: number;
}

interface Delta {
  groups: GroupInfo[];
}

interface Change {
  expected: string;
  seen: boolean;
  wake?: () => void;
}

export class LabSelector {
  private selected: string = PRIMARY;
  private lastChange: number = 0;
  private pending?: Change;
  private closed: boolean = false;

  constructor(snapshot: Groups) {
    verifyGroups(snapshot, MEMBERS, 'Http');
  }

  get leaf(): string {
    return this.selected;
  }

  get alternate(): boolean {
    return this.selected === ALTERNATE;
  }

  accept(value: Object): void {
    const change = this.pending;
    const delta = value as Delta;
    if (this.closed || !change || change.seen || !delta || Object.keys(delta).length !== 1 ||
      !Array.isArray(delta.groups) || delta.groups.length !== 1) {
      throw new Error('Unexpected proxy event');
    }
    verifySelector(delta.groups[0], MEMBERS, change.expected);
    change.seen = true;
    change.wake?.();
  }

  async toggle(select: (params: SelectParams) => Promise<Object>): Promise<void> {
    if (this.closed || this.pending) {
      throw new Error('Selection unavailable');
    }
    const change: Change = { expected: this.alternate ? PRIMARY : ALTERNATE, seen: false };
    this.pending = change;
    try {
      const receipt = await select({ group: 'GLOBAL', proxy: this.alternate ? '' : ALTERNATE }) as Selection;
      if (this.closed || receipt.changed !== true || !Number.isSafeInteger(receipt.seq) || receipt.seq <= this.lastChange) {
        throw new Error('Missing selection receipt');
      }
      if (!change.seen) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Missing proxy event')), 1500);
          change.wake = (): void => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
      if (this.closed || !change.seen) {
        throw new Error('Selection cancelled');
      }
      this.lastChange = receipt.seq;
      this.selected = change.expected;
    } finally {
      this.pending = undefined;
    }
  }

  close(): void {
    this.closed = true;
    this.pending?.wake?.();
  }
}
