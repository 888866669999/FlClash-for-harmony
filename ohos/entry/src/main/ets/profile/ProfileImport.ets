import { common } from '@kit.AbilityKit';
import { fileIo as fs, fileUri, picker } from '@kit.CoreFileKit';

const MAX_BYTES: number = 2 * 1024 * 1024;
const CHUNK_BYTES: number = 64 * 1024;
const SIZE_MARKER: Error = new Error('size');

export async function pickProfile(context: common.UIAbilityContext): Promise<ArrayBuffer | undefined> {
  try {
    const options: picker.DocumentSelectOptions = new picker.DocumentSelectOptions();
    options.maxSelectNumber = 1;
    options.selectMode = picker.DocumentSelectMode.FILE;
    options.fileSuffixFilters = ['YAML|.yaml,.yml'];

    const uris: Array<string> = await new picker.DocumentViewPicker(context).select(options);
    if (uris.length === 0) {
      return undefined;
    }
    if (uris.length !== 1) {
      throw new Error('file');
    }

    const uri: string = uris[0];
    const selected: fileUri.FileUri = new fileUri.FileUri(uri);
    if (selected.isRemoteUri()) {
      throw new Error('file');
    }
    const name: string = selected.name.toLowerCase();
    if (!name.endsWith('.yaml') && !name.endsWith('.yml')) {
      throw new Error('file');
    }

    const file: fs.File = await fs.open(uri, fs.OpenMode.READ_ONLY);
    try {
      const info: fs.Stat = await fs.stat(file.fd);
      if (!info.isFile()) {
        throw new Error('file');
      }

      const input: ArrayBuffer = new ArrayBuffer(CHUNK_BYTES);
      const output: ArrayBuffer = new ArrayBuffer(MAX_BYTES);
      const outputBytes: Uint8Array = new Uint8Array(output);
      let total: number = 0;

      while (true) {
        const want: number = Math.min(CHUNK_BYTES, MAX_BYTES - total + 1);
        const read: number = await fs.read(file.fd, input, { length: want });
        if (!Number.isInteger(read) || read < 0 || read > want) {
          throw new Error('file');
        }
        if (read === 0) {
          break;
        }
        if (read > MAX_BYTES - total) {
          throw SIZE_MARKER;
        }
        outputBytes.set(new Uint8Array(input, 0, read), total);
        total += read;
      }

      return output.slice(0, total);
    } finally {
      await fs.close(file);
    }
  } catch (error) {
    if (error === SIZE_MARKER) {
      throw new Error('size');
    }
    throw new Error('file');
  }
}