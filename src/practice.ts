// ---------------------------------------------------------------------------
// Practice problems from the vault (practice/problems/<folder>/<id>/, written by the Mac runner's disk.py).
//
//   problem.json   title, kind, function (signature), compare, examples, difficulty, tags, largeTests …
//   README.md      the statement          tests.json   small test cases (large ones stay on the Mac / Drive)
//   code.<ext>     your code              starter.<ext> starter code
//   solutions/     NN-<name>.<ext> + solutions.json (name, lang, notes, reference)
//
// A problem folder links to a note by its leading number: "04-prefix-sums" → dsa-topics/04-*.md.
// ---------------------------------------------------------------------------

export type Lang = "java" | "python" | "javascript" | "rust";
export const LANG_EXT: Record<Lang, string> = { java: "java", python: "py", javascript: "js", rust: "rs" };
const EXT_LANG: Record<string, Lang> = { java: "java", py: "python", js: "javascript", rs: "rust" };
export const LANG_NAME: Record<Lang, string> = { java: "Java", python: "Python", javascript: "JavaScript", rust: "Rust" };

export interface Param {
  name: string;
  type: string;
}
export interface Signature {
  name: string;
  params: Param[];
  returns: string;
  outputParam?: number | null;
  [k: string]: unknown;
}
export interface TestCase {
  args: unknown[];
  expected: unknown;
  note: string;
}
export interface Solution {
  file: string;
  name: string;
  lang: Lang;
  notes: string;
  reference: boolean;
  code: string;
}
export interface Problem {
  id: string;
  dir: string; // vault path of the folder
  folderDir: string; // "04-prefix-sums"
  folder: string; // the app's folder name: "04 Prefix sums"
  title: string;
  kind: string; // tests | code | cluster | page
  difficulty: string;
  tags: string[];
  fn: Signature | null;
  compare: string;
  examples: number;
  notes: string;
  tests: TestCase[];
  largeCount: number; // cases left out of git (too big)
  code: Partial<Record<Lang, string>>;
  starter: Partial<Record<Lang, string>>;
  solutions: Solution[];
  sortOrder: number;
  options: Record<string, unknown>;
}

const parse = <T>(s: string | undefined, d: T): T => {
  if (s == null) return d;
  try {
    return JSON.parse(s) as T;
  } catch {
    return d;
  }
};

/** Every problem folder under `root` in the synced files. */
export function problemsFrom(files: Record<string, { text: string }>, root: string): Problem[] {
  const base = root.replace(/\/$/, "") + "/";
  const dirs = new Set<string>();
  for (const p of Object.keys(files)) {
    if (!p.startsWith(base) || !p.endsWith("/problem.json")) continue;
    const rel = p.slice(base.length).split("/");
    if (rel.length === 3) dirs.add(base + rel[0] + "/" + rel[1]);
  }
  const out: Problem[] = [];
  for (const dir of dirs) {
    const meta = parse<Record<string, any>>(files[dir + "/problem.json"]?.text, {});
    const folderDir = dir.slice(base.length).split("/")[0];
    const code: Problem["code"] = {};
    const starter: Problem["starter"] = {};
    for (const [ext, lang] of Object.entries(EXT_LANG)) {
      const c = files[`${dir}/code.${ext}`]?.text;
      if (c) code[lang] = c;
      const s = files[`${dir}/starter.${ext}`]?.text;
      if (s) starter[lang] = s;
    }
    const idx = parse<{ file: string; name: string; lang: Lang; notes?: string; reference?: boolean }[]>(files[`${dir}/solutions/solutions.json`]?.text, []);
    const solutions: Solution[] = idx
      .map((s) => ({ ...s, notes: s.notes || "", reference: !!s.reference, code: files[`${dir}/solutions/${s.file}`]?.text ?? "" }))
      .filter((s) => s.code);
    out.push({
      id: meta.id || dir.split("/").pop()!,
      dir,
      folderDir,
      folder: meta.folder || "",
      title: meta.title || dir.split("/").pop()!,
      kind: meta.kind || "code",
      difficulty: meta.difficulty || "",
      tags: Array.isArray(meta.tags) ? meta.tags : [],
      fn: meta.function || null,
      compare: meta.compare || "exact",
      examples: Number(meta.examples ?? 3),
      notes: files[dir + "/README.md"]?.text || "",
      tests: parse<TestCase[]>(files[dir + "/tests.json"]?.text, []),
      largeCount: Array.isArray(meta.largeTests) ? meta.largeTests.length : 0,
      code,
      starter,
      solutions,
      sortOrder: Number(meta.sortOrder ?? 0),
      options: meta.options || {},
    });
  }
  return out.sort((a, b) => a.folderDir.localeCompare(b.folderDir) || a.sortOrder - b.sortOrder || a.title.localeCompare(b.title));
}

/**
 * Problems for each note: the folder's leading number picks the note whose file name starts with the same
 * number inside `notesGlob`'s folder ("faang-staff-engineer-prep/dsa-topics/{n}-*.md").
 */
export function problemsByNote(problems: Problem[], notePaths: string[], folderPattern: string, notesGlob: string): Map<string, Problem[]> {
  const out = new Map<string, Problem[]>();
  let re: RegExp;
  try {
    re = new RegExp(folderPattern);
  } catch {
    return out;
  }
  const noteDir = notesGlob.slice(0, notesGlob.lastIndexOf("/") + 1);
  const namePat = notesGlob.slice(noteDir.length);
  const byNum = new Map<string, string>();
  for (const p of notePaths) {
    if (!p.startsWith(noteDir) || p.slice(noteDir.length).includes("/")) continue;
    const n = p.slice(noteDir.length).match(/^(\d+)-/)?.[1];
    if (n && namePat.startsWith("{n}") && !byNum.has(n)) byNum.set(n, p);
  }
  for (const pr of problems) {
    const n = pr.folderDir.match(re)?.[1];
    const note = n ? byNum.get(n) : undefined;
    if (!note) continue;
    (out.get(note) || out.set(note, []).get(note)!).push(pr);
  }
  return out;
}

const TYPE_JAVA: Record<string, string> = {
  int: "int", long: "long", double: "double", bool: "boolean", string: "String", char: "char",
  "int[]": "int[]", "long[]": "long[]", "double[]": "double[]", "bool[]": "boolean[]", "string[]": "String[]",
  "char[]": "char[]", "int[][]": "int[][]", "string[][]": "String[][]", "char[][]": "char[][]",
  "list<int>": "List<Integer>", "list<string>": "List<String>", "list<list<int>>": "List<List<Integer>>",
  "list<list<string>>": "List<List<String>>", void: "void",
};
/** "int[] twoSum(int[] nums, int target)" — the signature in Java words, for the problem header. */
export function signatureText(fn: Signature | null): string {
  if (!fn) return "";
  const t = (x: string) => TYPE_JAVA[x] || x;
  return `${t(fn.returns)} ${fn.name}(${(fn.params || []).map((p) => `${t(p.type)} ${p.name}`).join(", ")})`;
}

/** A short JSON-ish view of a value for the examples table (long arrays are cut). */
export function show(v: unknown, max = 160): string {
  const s = JSON.stringify(v);
  return s && s.length > max ? s.slice(0, max - 1) + "…" : s ?? "null";
}

export const DIFF_CLASS = (d: string) => (/easy/i.test(d) ? "easy" : /hard/i.test(d) ? "hard" : /med/i.test(d) ? "medium" : "");
