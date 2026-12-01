// Tests for src/testSync.ts: simulated devices sharing one Drive file. Run: node scripts/test-test-sync.mts
import { combine, mergeTests, type Draft, type TestsFile } from "../src/testSync.ts";
import { record, type QResult } from "../src/questions.ts";

setTimeout(() => (console.error("TIMEOUT"), process.exit(2)), 10_000).unref();
let fails = 0;
const ok = (c: boolean, m: string) => void (!c && (fails++, console.log("FAIL", m)));

let drive: TestsFile | null = null;
let clock = 1000;
class Device {
  own: Record<string, QResult> = {};
  others: Record<string, Record<string, QResult>> = {};
  drafts: Record<string, Draft> = {};
  id: string;
  constructor(id: string) {
    this.id = id;
  }
  view = () => combine(this.own, ...Object.values(this.others));
  answer(q: string, right: boolean) {
    record(this.own, q, right, (clock += 5));
  }
  write(q: string, t: string) {
    this.drafts[q] = { t, at: (clock += 5) };
  }
  sync() {
    clock += 10;
    const r = mergeTests(drive, this.id, this.id, this.own, this.drafts, clock);
    this.others = r.others;
    this.drafts = { ...r.drafts };
    if (r.push) drive = JSON.parse(JSON.stringify(r.file));
    return r;
  }
}
const mac = new Device("mac-id");
const phone = new Device("phone-id");

ok(!mac.sync().push, "nothing to push from an empty device");
mac.answer("q1", true);
mac.answer("q2", false);
ok(mac.sync().push, "mac pushes its scores");
phone.sync();
ok(phone.view().q1?.right === 1 && phone.view().q2?.wrong === 1, "phone sees the mac's scores");
ok(Object.keys(phone.own).length === 0, "the mac's scores do not become the phone's own");
ok(!phone.sync().push, "phone with no answers pushes nothing");

// both answer q1 before they sync: counts add up, nothing lost
mac.answer("q1", true);
phone.answer("q1", false);
mac.sync();
phone.sync();
mac.sync();
for (const d of [mac, phone]) {
  const v = d.view().q1;
  ok(v.right === 2 && v.wrong === 1, `${d.id}: q1 counts add up (${JSON.stringify(v)})`);
  ok(v.last === false, `${d.id}: last answer is the phone's (it answered later)`);
}
ok(!mac.sync().push && !phone.sync().push, "settled: no more pushes");

// drafts: newest wins, deletions spread
mac.write("w1", "Intro on federalism");
mac.sync();
let r = phone.sync();
ok(phone.drafts.w1?.t === "Intro on federalism" && r.changed.includes("w1"), "phone gets the mac's draft");
phone.write("w1", "Intro on federalism, then body");
mac.write("w2", "Mac only");
phone.sync();
r = mac.sync();
ok(mac.drafts.w1?.t === "Intro on federalism, then body" && r.changed.includes("w1"), "newer phone edit reaches the mac");
ok(mac.drafts.w2?.t === "Mac only", "the mac keeps its own new draft");
phone.sync();
ok(phone.drafts.w2?.t === "Mac only", "and the phone gets it");
// both edit offline: the later edit wins on both
mac.write("w1", "mac edit");
phone.write("w1", "phone edit (later)");
mac.sync();
phone.sync();
mac.sync();
ok(mac.drafts.w1.t === "phone edit (later)" && phone.drafts.w1.t === "phone edit (later)", "later of two offline edits wins");
phone.write("w2", "");
phone.sync();
mac.sync();
ok(mac.drafts.w2.t === "", "a deleted draft is deleted on the other device too");
ok(!mac.sync().push && !phone.sync().push, "drafts settled");

// a third device, and a bad file on Drive
const tab = new Device("tab-id");
tab.sync();
ok(tab.view().q1.right === 2 && tab.view().q1.wrong === 1 && tab.drafts.w1.t === "phone edit (later)", "a new device gets everything");
const bad = mergeTests({ v: 9 } as any, "x", "x", {}, {}, 1);
ok(Object.keys(bad.others).length === 0 && !bad.push, "an unknown file version is ignored");
ok(JSON.stringify(combine({}, {})) === "{}", "combine of nothing");

console.log(`${fails} failures`);
process.exit(fails ? 1 : 0);
