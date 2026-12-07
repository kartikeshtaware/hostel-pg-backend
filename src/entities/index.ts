import * as core from './core';
import * as inv from './inventory';
import * as fin from './finance';
import * as ops from './ops';
export * from './core';
export * from './inventory';
export * from './finance';
export * from './ops';
export const ALL_ENTITIES = [
  ...Object.values(core),
  ...Object.values(inv),
  ...Object.values(fin),
  ...Object.values(ops),
].filter((e: any) => typeof e === 'function');
