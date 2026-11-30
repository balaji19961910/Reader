// ---------------------------------------------------------------------------
// Where each file is: this device's file list, and the lists other devices published.
//
// Every device writes .reader/devices/<name>.json in the vault (names, sizes, ids; never paths), so the Library can
// mark a book "only on phone" even while the phone is off. A book id is "<file name>-<bytes>", the same on every
// device for the same file. See docs/SYNC-DESIGN.md §3–4.
// ---------------------------------------------------------------------------

export type DeviceKind = "android" | "mac" | "ios" | "windows" | "linux" | "web";
export interface InventoryItem {
  id: string; // book id: "<file name>-<bytes>"
  title: string;
  fileName: string;
  size: number;
  type: string; // file extension
  here: boolean; // the bytes are on this device (false = freed up, re-downloads from Drive)
  drive: boolean; // also in the Drive book library
}
export interface Inventory {
  v: 1;
  device: string;
  kind: DeviceKind;
  updated: number;
  items: InventoryItem[];
  lan?: { port: number; name: string }; // same-Wi-Fi sync (phase D)
}
export interface Location {
  device: string;
  kind: DeviceKind;
  updated: number;
}

export function deviceKind(): DeviceKind {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return "android";
  if (/iPad|iPhone/i.test(ua)) return "ios";
  if ((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__) {
    if (/Mac/i.test(ua)) return "mac";
    if (/Win/i.test(ua)) return "windows";
    return "linux";
  }
  return "web";
}
export const KIND_ICON: Record<DeviceKind, string> = { android: "📱", ios: "📱", mac: "💻", windows: "💻", linux: "💻", web: "🌐" };

/** This device's list, from the book database. */
export function buildInventory(
  device: string,
  books: { id: string; title?: string; fileName: string; data?: ArrayBuffer; evicted?: boolean; size?: number }[],
  inDrive: (id: string) => boolean,
): Inventory {
  const items = books
    .map((b) => {
      const m = b.id.match(/-(\d+)$/);
      return {
        id: b.id,
        title: b.title || b.fileName,
        fileName: b.fileName,
        size: b.size || b.data?.byteLength || (m ? Number(m[1]) : 0),
        type: (b.fileName.split(".").pop() || "").toLowerCase(),
        here: !b.evicted,
        drive: inDrive(b.id),
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
  return { v: 1, device, kind: deviceKind(), updated: Date.now(), items };
}

/** The list without its time stamp, to see whether anything changed since the last write. */
export const inventoryFingerprint = (inv: Inventory) => JSON.stringify({ ...inv, updated: 0 });

export function renderInventory(inv: Inventory): string {
  return (
    "{\n" +
    `  "v": 1,\n  "device": ${JSON.stringify(inv.device)},\n  "kind": ${JSON.stringify(inv.kind)},\n  "updated": ${inv.updated},\n` +
    (inv.lan ? `  "lan": ${JSON.stringify(inv.lan)},\n` : "") +
    `  "items": [\n${inv.items.map((i) => "    " + JSON.stringify(i)).join(",\n")}\n  ]\n}\n`
  );
}

// ---- other devices' lists (set by study.ts after each vault index) --------------------------------------------
let others: Inventory[] = [];
const listeners = new Set<() => void>();
export function setInventories(all: Inventory[], self: string) {
  others = all.filter((i) => i && i.device !== self && Array.isArray(i.items));
  for (const f of listeners) f();
}
export function onInventories(f: () => void) {
  listeners.add(f);
}
export function parseInventory(text: string): Inventory | null {
  try {
    const d = JSON.parse(text);
    return d?.v === 1 && typeof d.device === "string" && Array.isArray(d.items) ? d : null;
  } catch {
    return null;
  }
}
/** Devices that have the bytes of this book. */
export function devicesWith(id: string): Location[] {
  return others.filter((i) => i.items.some((x) => x.id === id && x.here)).map((i) => ({ device: i.device, kind: i.kind, updated: i.updated }));
}
/** Books other devices have that this device has not, with where they are. */
export function elsewhere(localIds: Set<string>): { item: InventoryItem; on: Location[] }[] {
  const out = new Map<string, { item: InventoryItem; on: Location[] }>();
  for (const inv of others)
    for (const it of inv.items) {
      if (localIds.has(it.id) || !it.here) continue;
      const e = out.get(it.id) || out.set(it.id, { item: it, on: [] }).get(it.id)!;
      e.on.push({ device: inv.device, kind: inv.kind, updated: inv.updated });
    }
  return [...out.values()].sort((a, b) => a.item.title.localeCompare(b.item.title));
}
export const otherDevices = () => others.map((i) => ({ device: i.device, kind: i.kind, updated: i.updated, lan: i.lan }));
