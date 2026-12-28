import { GroupDetail, InventoryRow, InventorySection, readInventory } from '../profile/ProxyInventory';
import { ProfileLibrary } from './ProfileLibrary';

@ObservedV2
export class ProxyBrowser {
  @Trace section: InventorySection = InventorySection.Nodes;
  @Trace detail?: GroupDetail;
  @Trace offset: number = 0;
  @Trace rows: InventoryRow[] = [];
  @Trace loading: boolean = false;
  private version: number = 0;
  private closed: boolean = false;

  close(): void {
    this.closed = true;
  }

  async show(library: ProfileLibrary, section: InventorySection, offset: number = 0,
    detail?: GroupDetail): Promise<void> {
    if (!library.draft || this.closed || library.pending) {
      return;
    }
    this.section = section;
    this.offset = offset;
    this.detail = detail;
    this.rows = [];
    this.version++;
    if (this.loading) {
      return;
    }
    this.loading = true;
    try {
      while (!this.closed && library.draft && !library.pending) {
        const draft = library.draft;
        const requested = this.version;
        let rows: InventoryRow[] = [];
        let error: Error | undefined = undefined;
        try {
          rows = await readInventory(library.directory, draft, this.section, this.offset, this.detail);
        } catch (reason) {
          error = reason as Error;
        }
        if (requested !== this.version) {
          continue;
        }
        if (!this.closed && library.draft === draft && !library.pending) {
          if (error) {
            library.fail(error);
          } else {
            this.rows = rows;
          }
        }
        return;
      }
    } finally {
      this.loading = false;
    }
  }
}
