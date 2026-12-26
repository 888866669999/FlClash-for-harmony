import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';

const STORE = 'flclash_consent';
const KEY = 'acceptedDisclaimerVersion';
let unconfirmedWrite: boolean = false;

export async function hasConsent(context: common.UIAbilityContext): Promise<boolean> {
  try {
    const store = await preferences.getPreferences(context, { name: STORE });
    const accepted = await store.get(KEY, 0);
    const current = context.resourceManager.getNumber($r('app.integer.disclaimer_version').id);
    return !unconfirmedWrite && typeof accepted === 'number' && Number.isSafeInteger(accepted) &&
      current > 0 && accepted >= current;
  } catch {
    throw new Error('Could not read disclaimer acceptance');
  }
}

export async function saveConsent(context: common.UIAbilityContext): Promise<void> {
  try {
    const store = await preferences.getPreferences(context, { name: STORE });
    const current = context.resourceManager.getNumber($r('app.integer.disclaimer_version').id);
    if (current <= 0) {
      throw new Error('Invalid disclaimer revision');
    }
    unconfirmedWrite = true;
    await store.put(KEY, current);
    await store.flush();
    unconfirmedWrite = false;
  } catch {
    try {
      await preferences.removePreferencesFromCache(context, STORE);
    } catch {
      throw new Error('Could not discard unflushed preferences');
    }
    throw new Error('Could not save disclaimer acceptance');
  }
}

export enum Match {
  Partial,
  Complete,
  Mismatch
}

export function compareStatement(text: string, statement: string, composing: boolean): Match {
  if (composing || !statement) {
    return Match.Partial;
  }
  if (text.trim() === statement) {
    return Match.Complete;
  }
  return statement.startsWith(text.trimStart()) ? Match.Partial : Match.Mismatch;
}
