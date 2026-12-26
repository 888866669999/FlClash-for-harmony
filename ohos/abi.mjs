export const targets = new Map([
  ['arm64-v8a', 'aarch64'],
  ['x86_64', 'x86_64'],
]);

export const abi = process.argv[2] ?? 'arm64-v8a';
export const arch = targets.get(abi);
if (!arch || process.argv.length > 3) throw new Error('Specify arm64-v8a or x86_64.');
