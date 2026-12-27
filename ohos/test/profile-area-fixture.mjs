import assert from 'node:assert/strict';
import { compile } from './ets.mjs';

export const protectedDir = '/protected/files';
const kit = { contextConstant: { AreaMode: { EL2: 1, EL4: 3 } } };
export const profileArea = {};
compile('profile/ProfileArea')(profileArea, key => {
  assert.equal(key, '@kit.AbilityKit');
  return kit;
});

export function applicationContext(filesDir) {
  return {
    filesDir, area: 1,
    createAreaModeContext(area) {
      assert.equal(area, kit.contextConstant.AreaMode.EL4);
      return { area, filesDir: protectedDir };
    },
  };
}
