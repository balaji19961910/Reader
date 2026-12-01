// ---------------------------------------------------------------------------
// Test scores and written drafts shared by this user's devices (reader-tests.json in Drive's hidden app folder).
// Pure: no Drive, no DOM; study.ts reads/writes the file, testView.ts keeps the local state. Tested in
// scripts/test-test-sync.mts.
//
//   * Scores: each device writes only its own entry (keyed by its device id), so two devices that answer the same
//     question never overwrite each other. The score you see adds up every device: right + right, wrong + wrong,
//     and "last answer" comes from the device that answered last.
//   * Drafts: one map for all devices; per question the newest edit wins. An emptied draft is kept as an empty text
//     with its time, so the deletion spreads too.
// ---------------------------------------------------------------------------

import type { QResult } from "./questions";

export interface Draft {
  t: string; // text ("" = deleted)
  at: number;
}
export interface TestsFile {
  v: 1;
  devices: Record<string, { name?: string; updated?: number; res: Record<string, QResult> }>;
  drafts: Record<string, Draft>;
}

/** Scores of several devices added together. */
export function combine(...lists: Record<string, QResult>[]): Record<string, QResult> {
  const out: Record<string, QResult> = {};
  for (const l of lists)
    for (const [id, r] of Object.entries(l || {})) {
      const o = out[id];
      if (!o) out[id] = { ...r };
      else out[id] = { right: o.right + r.right, wrong: o.wrong + r.wrong, at: Math.max(o.at, r.at), last: r.at > o.at ? r.last : o.last };
    }
  return out;
}

export interface TestsMerge {
  file: TestsFile; // what Drive should hold
  push: boolean; // the file changed
  others: Record<string, Record<string, QResult>>; // the other devices' scores, to keep on this device
  drafts: Record<string, Draft>; // every draft, newest per question (this device takes them all)
  changed: string[]; // drafts that are newer on Drive than on this device
}

export function mergeTests(
  remoteIn: TestsFile | null,
  me: string, // this device's id
  name: string, // this device's name (shown nowhere yet; helps to read the file)
  own: Record<string, QResult>,
  localDrafts: Record<string, Draft>,
  now: number,
): TestsMerge {
  const remote: TestsFile = remoteIn && remoteIn.v === 1 ? remoteIn : { v: 1, devices: {}, drafts: {} };
  const file: TestsFile = { v: 1, devices: { ...(remote.devices || {}) }, drafts: { ...(remote.drafts || {}) } };
  let push = false;

  const mine = file.devices[me];
  if (Object.keys(own).length && (!mine || JSON.stringify(mine.res) !== JSON.stringify(own))) {
    file.devices[me] = { name, updated: now, res: own };
    push = true;
  }

  const changed: string[] = [];
  for (const [id, d] of Object.entries(localDrafts)) {
    const r = file.drafts[id];
    if (!r || d.at > r.at) {
      if (!r || r.t !== d.t) push = true;
      file.drafts[id] = d;
    }
  }
  for (const [id, r] of Object.entries(file.drafts)) {
    const l = localDrafts[id];
    if (!l || r.at > l.at) if (!l || l.t !== r.t) changed.push(id);
  }

  const others: TestsMerge["others"] = {};
  for (const [id, d] of Object.entries(file.devices)) if (id !== me && d?.res) others[id] = d.res;
  return { file, push, others, drafts: file.drafts, changed };
}
