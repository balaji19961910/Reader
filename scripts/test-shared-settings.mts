// Tests for src/sharedSettings.ts: simulated devices sharing one Drive file. Run: node scripts/test-shared-settings.mts
import { mergeShared, type SharedFile } from "../src/sharedSettings.ts";

setTimeout(() => (console.error("TIMEOUT"), process.exit(2)), 10_000).unref();
let fails = 0;
const ok = (c: boolean, m: string) => void (!c && (fails++, console.log("FAIL", m)));

let drive: SharedFile | null = null;
let clock = 1000;
class Device {
  fp: Record<string, string> = {};
  at: Record<string, number> = {};
  name: string;
  vals: Record<string, unknown>;
  constructor(name: string, vals: Record<string, unknown>) {
    this.name = name;
    this.vals = vals;
  }
  sync() {
    clock += 10;
    const r = mergeShared(drive, this.vals, this.fp, this.at, clock, this.name);
    for (const [k, v] of Object.entries(r.apply)) this.vals[k] = v;
    this.fp = r.fp;
    this.at = r.at;
    if (r.push) drive = r.file;
    return r;
  }
}
const git = { repo: "me/vault", branch: "main", token: "TEST-token-1" };
const mac = new Device("mac", { git, runner: null, listen: { voice: "Puck", rate: 1.25 } });
const phone = new Device("phone", { git: null, runner: null, listen: { voice: "Ava", rate: 1 } }); // defaults

mac.sync();
ok(!!drive && (drive as SharedFile).sections.git?.data != null, "mac pushes its git");
const p1 = phone.sync();
ok((phone.vals.git as any)?.token === "TEST-token-1", "phone gets git from Drive");
ok((phone.vals.listen as any)?.voice === "Puck", "phone takes Drive's voice, not its own defaults");
ok(!p1.push, "phone pushes nothing on its first sync (nothing newer)");

phone.vals.listen = { voice: "Heart", rate: 1.5 }; // user changes the voice on the phone
phone.sync();
mac.sync();
ok((mac.vals.listen as any)?.voice === "Heart", "a later change on the phone reaches the mac");

mac.vals.git = { ...git, token: "TEST-token-2" }; // new token on the mac
mac.sync();
phone.sync();
ok((phone.vals.git as any)?.token === "TEST-token-2", "a new token reaches the phone");

phone.vals.git = null; // "Forget repository" on the phone
phone.sync();
const tablet = new Device("tablet", { git: null, listen: { voice: "Ava", rate: 1 } });
tablet.sync();
ok((tablet.vals.git as any)?.token === "TEST-token-2", "forgetting on one device does not wipe git in Drive");
ok((mac.vals.git as any)?.token === "TEST-token-2", "mac keeps its git");

// both change the same section; the later change wins everywhere
mac.vals.listen = { voice: "Andrew", rate: 1 };
mac.sync();
tablet.vals.listen = { voice: "Michael", rate: 1 };
tablet.sync();
mac.sync();
phone.sync();
ok((mac.vals.listen as any).voice === "Michael" && (phone.vals.listen as any).voice === "Michael", "newest change wins on every device");

const quiet = mac.sync();
ok(!quiet.push && !Object.keys(quiet.apply).length, "nothing changes when nothing changed");

console.log(`${fails} failures`);
process.exit(fails ? 1 : 0);
