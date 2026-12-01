// ---------------------------------------------------------------------------
// Merging the settings this user's devices share through Drive's hidden app folder (reader-shared.json).
// Pure: no Drive, no DOM; study.ts reads/writes the file and applies the result. Tested in
// scripts/test-shared-settings.mts.
//
// Rules, per section (git, runner, listen, picks, look):
//   * the newest change wins (time of the change on the device that made it);
//   * a device that has never synced a section takes Drive's value instead of pushing its defaults;
//   * an empty value (a forgotten repository, no runner) is never pushed, so it never spreads.
// ---------------------------------------------------------------------------

export interface SharedFile {
  v: 1;
  from?: string;
  updated?: number;
  sections: Record<string, { at: number; from?: string; data: unknown }>;
}
export interface MergeResult {
  apply: Record<string, unknown>; // sections to set on this device
  file: SharedFile; // what Drive should hold
  push: boolean; // whether the file changed
  fp: Record<string, string>; // what this device now holds, per section (JSON)
  at: Record<string, number>; // when each section last changed, as this device knows it
}

export function mergeShared(
  remoteIn: SharedFile | null,
  local: Record<string, unknown>, // this device's current values (null/undefined = empty)
  fpIn: Record<string, string>,
  atIn: Record<string, number>,
  now: number,
  me: string,
): MergeResult {
  const file: SharedFile = { v: 1, sections: { ...(remoteIn?.sections || {}) } };
  const fp = { ...fpIn };
  const at = { ...atIn };
  const apply: Record<string, unknown> = {};
  let push = false;
  for (const [name, data] of Object.entries(local)) {
    const f = data == null ? "" : JSON.stringify(data);
    const r = file.sections[name];
    const seen = fp[name] !== undefined;
    if (seen && f && f !== fp[name]) at[name] = now; // changed on this device since its last sync
    if (r && r.data != null && (!seen || r.at > (at[name] || 0))) {
      if (JSON.stringify(r.data) !== f) apply[name] = r.data;
      at[name] = r.at;
      fp[name] = JSON.stringify(r.data);
    } else if (f) {
      if (!seen) at[name] = now;
      fp[name] = f;
      if ((at[name] || 0) > (r?.at || 0)) {
        file.sections[name] = { at: at[name], from: me, data };
        push = true;
      }
    }
  }
  if (push) {
    file.from = me;
    file.updated = now;
  } else {
    file.from = remoteIn?.from;
    file.updated = remoteIn?.updated;
  }
  return { apply, file, push, fp, at };
}
