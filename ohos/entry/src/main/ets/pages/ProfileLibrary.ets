import { Action, Draft, isStorageError, previewProfile, profile, profileErrorCode, selectionInput } from '../profile/ProfileStore';

export function profileName(draft: Draft, id: number): string {
  return draft.names?.[draft.ids.indexOf(id)] ?? '';
}

@ObservedV2
export class ProfileLibrary {
  @Trace draft?: Draft;
  @Trace error: string = '';
  @Trace pending: boolean = false;
  private readonly directory: string;

  constructor(directory: string) {
    this.directory = directory;
  }

  get changing(): boolean {
    return this.pending && !!this.draft;
  }

  load(): void {
    if (this.draft) {
      this.error = '';
    } else if (!this.error) {
      this.run(Action.Read);
    }
  }

  select(shown: Draft, index: number): boolean {
    const id = shown.ids[index];
    if (this.pending || shown.revision !== this.draft?.revision || !id || id === shown.selected) {
      return false;
    }
    this.run(Action.Select, selectionInput(id));
    return true;
  }

  fail(reason: Error): void {
    this.error = profileErrorCode(reason);
    if (isStorageError(this.error)) {
      this.draft = undefined;
    }
  }

  async run(action: Action, input?: ArrayBuffer): Promise<void> {
    if (this.pending || (action === Action.Read ? !!this.draft : !this.draft)) {
      return;
    }
    this.pending = true;
    this.error = '';
    try {
      if (action === Action.Preview && this.draft) {
        await previewProfile(this.directory, this.draft);
      } else {
        const expected = this.draft?.revision ?? 0;
        const result = await profile(this.directory, action, expected, input);
        if (action === Action.Select && this.draft && (result.revision !== expected + 1 ||
          result.ids.length !== this.draft.ids.length ||
          result.ids.some((id: number, i: number): boolean => id !== this.draft?.ids[i] ||
            result.names?.[i] !== this.draft?.names?.[i]))) {
          throw new Error('stale');
        }
        this.draft = result;
      }
    } catch (reason) {
      this.fail(reason as Error);
    } finally {
      this.pending = false;
    }
  }
}
