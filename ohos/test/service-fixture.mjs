import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { compile } from './ets.mjs';

const units = new Map();
export function sandbox(modules = {}) {
  let now = 0, id = 0;
  const timers = new Map();
  function load(name, key = './' + name.split('/').at(-1)) {
    if (!units.has(name)) units.set(name, compile(name));
    const out = {};
    units.get(name)(out, path => {
      assert(path in modules, `Unknown import: ${path} in ${name}`);
      return modules[path];
    }, () => true, (fn, ms) => {
      timers.set(++id, { fn, time: now + ms });
      return id;
    }, i => timers.delete(i));
    modules[key] = out;
    return out;
  }
  async function advance(ms) {
    await flush();
    const end = now + ms;
    for (;;) {
      const next = [...timers].sort((a, b) => a[1].time - b[1].time)[0];
      if (!next || next[1].time > end) break;
      timers.delete(next[0]);
      now = next[1].time;
      next[1].fn();
      await flush();
    }
    now = end;
  }
  const types = load('service/TunnelSnapshot');
  const { TunnelCoordinator } = load('service/TunnelCoordinator');
  return { types, TunnelCoordinator, modules, load, now: () => now, timers, advance };
}
