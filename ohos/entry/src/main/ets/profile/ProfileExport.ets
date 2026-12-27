import { common } from '@kit.AbilityKit';
import { fileIo as fs, fileUri, picker } from '@kit.CoreFileKit';
import bridge from 'libflclash_bridge.so';
import { isStorageError, validName } from './ProfileStore';

const invalidBaseName = /[<>:"|?*]/;
const reservedBaseName = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

function exportFileName(expected: number, label: string): string {
  if (validName(label)) {
    const name = label.trim();
    const lower = name.toLowerCase();
    if (!name.startsWith('.') && !name.endsWith('.') && !invalidBaseName.test(name) && !reservedBaseName.test(name)) {
      return lower.endsWith('.yaml') || lower.endsWith('.yml') ? name : `${name}.yaml`;
    }
  }
  return `FlClash-${expected}-${Date.now()}.yaml`;
}

export async function exportProfile(context: common.UIAbilityContext, expected: number,
  active: () => boolean, pending: () => void, label: string = ''): Promise<boolean> {
  let reply: string;
  try {
    if (!Number.isInteger(expected) || expected < 1 || expected > 4294967295) {
      throw new Error('export');
    }
    const fileName = exportFileName(expected, label);
    const lower = fileName.toLowerCase();
    const suffix = lower.endsWith('.yml') ? fileName.substring(fileName.length - 4) :
      fileName.substring(fileName.length - 5);
    const options = new picker.DocumentSaveOptions();
    options.newFileNames = [fileName];
    options.fileSuffixChoices = [`YAML|${suffix}`];
    const uris = await new picker.DocumentViewPicker(context).save(options);
    if (!active() || uris.length === 0) {
      return false;
    }
    if (uris.length !== 1) {
      throw new Error('export');
    }
    const selected = new fileUri.FileUri(uris[0]);
    const selectedName = selected.name.toLowerCase();
    if (selected.isRemoteUri() || (!selectedName.endsWith('.yaml') && !selectedName.endsWith('.yml'))) {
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
