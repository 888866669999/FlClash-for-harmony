import { common } from '@kit.AbilityKit';
import { fileIo as fs, fileUri, picker } from '@kit.CoreFileKit';
import bridge from 'libflclash_bridge.so';
import { isStorageError } from './ProfileStore';

export async function exportProfile(context: common.UIAbilityContext, expected: number,
  active: () => boolean, pending: () => void): Promise<boolean> {
  let reply: string;
  try {
    if (!Number.isInteger(expected) || expected < 1 || expected > 4294967295) {
      throw new Error('export');
    }
    const options = new picker.DocumentSaveOptions();
    options.newFileNames = [`FlClash-${expected}-${Date.now()}.yaml`];
    options.fileSuffixChoices = ['YAML|.yaml'];
    const uris = await new picker.DocumentViewPicker(context).save(options);
    if (!active() || uris.length === 0) {
      return false;
    }
    if (uris.length !== 1) {
      throw new Error('export');
    }
    const selected = new fileUri.FileUri(uris[0]);
    const name = selected.name.toLowerCase();
    if (selected.isRemoteUri() || (!name.endsWith('.yaml') && !name.endsWith('.yml'))) {
      throw new Error('export');
    }
    const file = await fs.open(uris[0], fs.OpenMode.WRITE_ONLY | fs.OpenMode.NOFOLLOW | fs.OpenMode.NONBLOCK);
    try {
      const info = await fs.stat(file.fd);
      if (!active()) {
        return false;
      }
      if (!info.isFile() || info.size !== 0) {
        throw new Error('export');
      }
      pending();
      const request: Promise<string> = bridge.exportProfile(context.filesDir, expected, file.fd);
      reply = await request;
    } finally {
      await fs.close(file);
    }
  } catch {
    throw new Error('export');
  }
  if (isStorageError(reply)) {
    throw new Error(reply);
  }
  if (reply !== `ok:${expected}`) {
    throw new Error('export');
  }
  return true;
}
