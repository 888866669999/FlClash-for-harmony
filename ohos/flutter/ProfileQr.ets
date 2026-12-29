import { common } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { detectBarcode, scanBarcode, scanCore } from '@kit.ScanKit';
import { MethodCall, MethodCallHandler, MethodResult } from '@ohos/flutter_ohos';
import { Documents } from './Documents';

const CAPABILITY_NOT_SUPPORTED: number = 801;

export class ProfileQr implements MethodCallHandler {
  private readonly context: common.UIAbilityContext;
  private busy: boolean = false;

  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  onMethodCall(call: MethodCall, result: MethodResult): void {
    if (call.method !== 'pick') {
      result.notImplemented();
      return;
    }
    if (this.busy) {
      result.error('busy', 'QR scanner is busy', null);
      return;
    }
    if (typeof call.args !== 'boolean') {
      result.error('arguments', 'Expected a boolean argument', null);
      return;
    }
    this.busy = true;
    const fromGallery: boolean = call.args as boolean;
    this.pick(fromGallery).then((value: Object | null) => {
      this.busy = false;
      result.success(value);
    }, () => {
      this.busy = false;
      result.error('qr', 'Could not read a QR code', null);
    });
  }

  private async pick(fromGallery: boolean): Promise<Object | null> {
    if (canIUse('SystemCapability.Multimedia.Scan.ScanBarcode')) {
      if (!canIUse('SystemCapability.Multimedia.Scan.Core')) return this.fromFile();
      if (!fromGallery && this.defaultScanSupported()) {
        try {
          const result = await scanBarcode.startScanForResult(this.context, {
            scanTypes: [scanCore.ScanType.QR_CODE],
            enableAlbum: true,
          });
          if (result.scanType !== scanCore.ScanType.QR_CODE || !result.originalValue) return [];
          return [result.originalValue];
        } catch (error) {
          const code = (error as BusinessError)?.code;
          if (code === scanCore.ScanErrorCode.SCAN_SERVICE_CANCELED) return null;
          if (code !== CAPABILITY_NOT_SUPPORTED) throw new Error('scan');
        }
      }
      return this.fromGallery();
    }
    return this.fromFile();
  }

  private async fromFile(): Promise<Object | null> {
    const file = await Documents.pick(this.context, true);
    return file?.get('bytes') ?? null;
  }

  private defaultScanSupported(): boolean {
    try {
      return scanCore.isDefaultScanSupported();
    } catch {
      return false;
    }
  }

  private async fromGallery(): Promise<Object | null> {
    if (canIUse('SystemCapability.FileManagement.PhotoAccessHelper.Core')) {
      let selected: photoAccessHelper.PhotoSelectResult;
      try {
        const options = new photoAccessHelper.PhotoSelectOptions();
        options.MIMEType = photoAccessHelper.PhotoViewMIMETypes.IMAGE_TYPE;
        options.maxSelectNumber = 1;
        selected = await new photoAccessHelper.PhotoViewPicker().select(options);
      } catch (error) {
        if ((error as BusinessError)?.code === CAPABILITY_NOT_SUPPORTED) return this.fromFile();
        throw new Error('gallery');
      }
      const uris = selected.photoUris;
      if (uris.length === 0) return null;
      if (uris.length !== 1 || typeof uris[0] !== 'string' || !uris[0]) throw new Error('selection');
      return this.decode(uris[0]);
    }
    return this.fromFile();
  }

  private async decode(uri: string): Promise<string[] | Uint8Array> {
    if (canIUse('SystemCapability.Multimedia.Scan.ScanBarcode')) {
      try {
        const results = await detectBarcode.decode({ uri }, { scanTypes: [scanCore.ScanType.QR_CODE] });
        const values: string[] = [];
        for (const result of results) {
          if (result.scanType === scanCore.ScanType.QR_CODE && result.originalValue) {
            values.push(result.originalValue);
          }
        }
        return values;
      } catch (error) {
        if ((error as BusinessError)?.code !== CAPABILITY_NOT_SUPPORTED) throw new Error('decode');
      }
    }
    return Documents.readSelected(uri);
  }
}
