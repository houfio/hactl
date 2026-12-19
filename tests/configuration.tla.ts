// npx tla@0.0.22 tests/configuration.tla.ts -checkDeadlock -noTE
// Two writers, one configuration directory. Profiles are a bitset: A=1, B=2.
let scenario = 0;
let profiles = 0;
let choice = 0;
let owner = 0;
let left = 0;
let right = 0;
let snapshotA = 0;
let snapshotB = 0;
let clear = false;
let tick = false;

// 1: create A and B. 2/3: delete A while selecting A/B respectively.
export function start(pair: 1 | 2 | 3) {
  if (scenario !== 0) return;
  scenario = pair;
  if (pair !== 1) {
    profiles = 3;
    choice = 1;
  }
}

export function readLeft() {
  if (!scenario || left !== 0 || owner !== 0) return;
  owner = 1;
  snapshotA = profiles;
  left = 1;
}

export function writeProfiles() {
  if (left !== 1) return;
  profiles = scenario === 1 ? snapshotA + 1 : snapshotA - 1;
  left = scenario === 1 ? 3 : 2;
}

export function checkSelection() {
  if (left !== 2) return;
  clear = choice === 1;
  left = 3;
}

export function finishLeft() {
  if (left !== 3) return;
  if (scenario === 1 && snapshotA === 0) choice = 1;
  if (clear) choice = 0;
  left = 4;
  owner = 0;
}

export function readRight() {
  if (!scenario || right !== 0 || owner !== 0) return;
  owner = 2;
  snapshotB = profiles;
  right = 1;
}

export function createB() {
  if (scenario !== 1 || right !== 1) return;
  profiles = snapshotB + 2;
  right = 2;
}

export function finishRight() {
  if (right !== (scenario === 1 ? 2 : 1)) return;
  if (scenario === 1 && snapshotB === 0) choice = 2;
  if (scenario === 2 && snapshotB === 3) choice = 1;
  if (scenario === 3) choice = 2;
  right = 3;
  owner = 0;
}

// Only completed operations may idle; deadlock checking stays enabled elsewhere.
export function idle() {
  if (left === 4 && right === 3) tick = !tick;
}

export const retainBoth = () => scenario !== 1 || left !== 4 || right !== 3 || profiles === 3;
export const validChoice = () =>
  scenario !== 1 ||
  left !== 4 ||
  right !== 3 ||
  (choice !== 0 && (profiles === 3 || choice === profiles));
export const useDeleted = () => scenario !== 2 || left !== 4 || right !== 3 || choice !== 1;
export const retainSelection = () => scenario !== 3 || left !== 4 || right !== 3 || choice === 2;
