import { common } from '@kit.AbilityKit';
import { fileIo as fs, fileUri, picker } from '@kit.CoreFileKit';
import { MethodCall, MethodCallHandler, MethodResult } from '@ohos/flutter_ohos';

const LIMIT: number = 32 * 1024 * 1024;

export class Documents implements MethodCallHandler {
  private context: common.UIAbilityContext;
  private busy: boolean = false;

  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  onMethodCall(call: MethodCall, result: MethodResult): void {
    if (call.method !== 'open' && call.method !== 'save') {
      result.notImplemented();
      return;
    }
    if (this.busy) {
      result.error('busy', 'Document picker already open', null);
      return;
    }
    this.busy = true;
    const request: Promise<Object | null> = call.method === 'open' ? Documents.pick(this.context) : this.save(call);
    request.then((value: Object | null) => {
      this.busy = false;
      result.success(value);
    }, () => {
      this.busy = false;
      result.error('document', 'Cannot read or save this document', null);
    });
  }

  static async pick(context: common.UIAbilityContext, imageOnly: boolean = false): Promise<Map<string, Object> | null> {
    try {
      const options = new picker.DocumentSelectOptions();
      options.maxSelectNumber = 1;
      options.selectMode = picker.DocumentSelectMode.FILE;
      if (imageOnly) options.fileSuffixFilters = ['.png,.jpg,.jpeg,.webp,.bmp,.gif'];
      const uris = await new picker.DocumentViewPicker(context).select(options);
      if (uris.length === 0) return null;
      if (uris.length !== 1) throw new Error('source');
      const data = new Map<string, Object>();
      data.set('bytes', await Documents.readSelected(uris[0]));
      if (!imageOnly) data.set('name', new fileUri.FileUri(uris[0]).name);
      return data;
    } catch {
      throw new Error('open');
    }
  }

  static async readSelected(uri: string): Promise<Uint8Array> {
    try {
      if (new fileUri.FileUri(uri).isRemoteUri()) throw new Error('source');
      const file = await fs.open(uri, fs.OpenMode.READ_ONLY | fs.OpenMode.NOFOLLOW | fs.OpenMode.NONBLOCK);
      try {
        const info = await fs.stat(file.fd);
        if (!info.isFile() || info.size < 0 || info.size > LIMIT) throw new Error('size');
        const buffer = new ArrayBuffer(info.size);
        let offset = 0;
        while (offset < info.size) {
          const slice = new ArrayBuffer(Math.min(256 * 1024, info.size - offset));
          const count = await fs.read(file.fd, slice);
          if (count <= 0 || count > slice.byteLength) throw new Error('read');
          new Uint8Array(buffer, offset, count).set(new Uint8Array(slice, 0, count));
          offset += count;
        }
        if (await fs.read(file.fd, new ArrayBuffer(1)) !== 0) throw new Error('changed');
        return new Uint8Array(buffer);
      } finally {
        await fs.close(file);
      }
    } catch {
      throw new Error('read');
    }
  }

  private async save(call: MethodCall): Promise<string | null> {
    try {
      const name: Object | null = call.argument('name');
      const bytes: Object | null = call.argument('bytes');
      if (typeof name !== 'string' || !name.trim() || /[\\/\x00-\x1f]/.test(name) || name === '.' || name === '..' ||
        !(bytes instanceof Uint8Array) || bytes.byteLength > LIMIT) throw new Error('arguments');
      const options = new picker.DocumentSaveOptions();
      options.newFileNames = [name];
      const uris = await new picker.DocumentViewPicker(this.context).save(options);
      if (uris.length === 0) return null;
      if (uris.length !== 1 || new fileUri.FileUri(uris[0]).isRemoteUri()) throw new Error('destination');
      const file = await fs.open(uris[0], fs.OpenMode.WRITE_ONLY | fs.OpenMode.NOFOLLOW | fs.OpenMode.NONBLOCK);
      try {
        const info = await fs.stat(file.fd);
        if (!info.isFile() || info.size !== 0) throw new Error('nonempty');
        let offset = 0;
        while (offset < bytes.byteLength) {
          const chunk = bytes.slice(offset, offset + 256 * 1024);
          const count = await fs.write(file.fd, chunk.buffer);
          if (count <= 0 || count > chunk.byteLength) throw new Error('write');
          offset += count;
        }
        await fs.fsync(file.fd);
        return uris[0];
      } finally {
        await fs.close(file);
      }
    } catch {
      throw new Error('save');
    }
  }
}
