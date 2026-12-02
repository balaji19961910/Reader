// ---------------------------------------------------------------------------
// Dataview, read-only: runs the ```dataview blocks of a note against the vault.
//
// Supported: LIST [expr] · TABLE [WITHOUT ID] expr AS "name", … · TASK
//   FROM "folder" | "file.md" | #tag | [[note]]  (with AND, OR, -, parentheses)
//   WHERE · SORT expr [ASC|DESC], … · LIMIT n · GROUP BY expr [AS name] · FLATTEN expr [AS name]
// Expressions: fields (file.name, status, rows.x …), literals, + - * / %, = != < > <= >=,
//   AND OR !, lambdas (t) => …, and the common functions (length, filter, map, sum,
//   contains, lower, upper, round, min, max, default, choice, meta, any, all, join …).
// Page data: YAML properties, file.* (name, path, folder, link, tags, tasks), tasks with
//   text, completed, section. Nothing is written back: the app never edits notes.
// ---------------------------------------------------------------------------

export interface DvNote {
  path: string;
  text: string;
}

interface Link {
  __link: true;
  path: string;
  subpath?: string;
  display?: string;
}
interface Task {
  text: string;
  completed: boolean;
  status: string;
  line: number;
  section: Link;
  path: string;
  link: Link;
  file?: any;
}
type Page = Record<string, any> & { file: any };

// ---- page index ---------------------------------------------------------------------
let cacheKey: DvNote[] | null = null;
let pages: Page[] = [];

const stemOf = (p: string) => p.split("/").pop()!.replace(/\.md$/, "");
const mkLink = (path: string, subpath?: string, display?: string): Link => ({ __link: true, path, subpath, display });

/** A small YAML reader for note properties (scalars, [inline], - block lists). */
export function parseYaml(src: string): Record<string, any> {
  const out: Record<string, any> = {};
  let listKey: string | null = null;
  for (const raw of src.split("\n")) {
    const line = raw.replace(/\s+#.*$/, "");
    if (!line.trim()) continue;
    const item = line.match(/^\s+-\s+(.*)$/) || line.match(/^-\s+(.*)$/);
    if (item && listKey) {
      out[listKey].push(scalar(item[1]));
      continue;
    }
    const kv = line.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
    if (!kv) continue;
    const [, k, v] = kv;
    if (v === "") {
      out[k] = [];
      listKey = k;
    } else {
      listKey = null;
      out[k] = v.startsWith("[") && v.endsWith("]") ? splitInline(v.slice(1, -1)).map(scalar) : scalar(v);
    }
  }
  for (const [k, v] of Object.entries(out)) if (Array.isArray(v) && v.length === 0) out[k] = null;
  return out;
}
function splitInline(s: string): string[] {
  const parts: string[] = [];
  let cur = "",
    q = "";
  for (const ch of s) {
    if (q) {
      if (ch === q) q = "";
      cur += ch;
    } else if (ch === '"' || ch === "'") {
      q = ch;
      cur += ch;
    } else if (ch === ",") {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}
function scalar(v: string): any {
  v = v.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
  else if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  else if (v === "true" || v === "false") return v === "true";
  else if (v === "null" || v === "~") return null;
  const l = v.match(/^\[\[([^\]|#]+)(?:#([^\]|]+))?(?:\|([^\]]+))?\]\]$/);
  return l ? mkLink(l[1], l[2], l[3]) : v;
}

function buildPage(n: DvNote): Page {
  const fm = n.text.match(/^---\n([\s\S]*?)\n---\n/);
  const props = fm ? parseYaml(fm[1]) : {};
  const body = fm ? n.text.slice(fm[0].length) : n.text;
  const link = mkLink(n.path);
  const tags = new Set<string>();
  const addTag = (t: string) => {
    const parts = t.replace(/^#/, "").split("/");
    for (let i = 1; i <= parts.length; i++) tags.add("#" + parts.slice(0, i).join("/"));
  };
  for (const t of ([] as any[]).concat(props.tags || [])) if (typeof t === "string") addTag(t);
  for (const m of body.matchAll(/(?:^|\s)#([A-Za-z][\w/-]*)/g)) addTag(m[1]);
  const tasks: Task[] = [];
  let heading = "";
  let fence = false;
  body.split("\n").forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) return;
    const h = line.match(/^#{1,6}\s+(.*)$/);
    if (h) heading = h[1].trim();
    const t = line.match(/^\s*[-*+]\s+\[(.)\]\s+(.*)$/);
    if (t)
      tasks.push({
        text: t[2],
        completed: t[1] !== " ",
        status: t[1],
        line: i,
        section: mkLink(n.path, heading),
        path: n.path,
        link: mkLink(n.path, heading),
      });
  });
  const file = {
    name: stemOf(n.path),
    path: n.path,
    folder: n.path.split("/").slice(0, -1).join("/"),
    link,
    tags: [...tags],
    etags: ([] as any[]).concat(props.tags || []).map((t: string) => "#" + t),
    tasks,
    frontmatter: props,
  };
  const page: Page = { ...props, file };
  for (const t of tasks) t.file = file;
  return page;
}

function index(notes: DvNote[]): Page[] {
  if (cacheKey !== notes) {
    pages = notes.filter((n) => n.path.endsWith(".md")).map(buildPage);
    cacheKey = notes;
  }
  return pages;
}

// ---- tokenizer + parser ------------------------------------------------------------
type Tok = { t: "num" | "str" | "id" | "op" | "tag" | "link"; v: string };

function tokenize(s: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1,
        v = "";
      while (j < s.length && s[j] !== c) {
        if (s[j] === "\\" && j + 1 < s.length) j++;
        v += s[j++];
      }
      out.push({ t: "str", v });
      i = j + 1;
      continue;
    }
    if (s.startsWith("[[", i)) {
      const j = s.indexOf("]]", i);
      out.push({ t: "link", v: s.slice(i + 2, j) });
      i = j + 2;
      continue;
    }
    if (c === "#" && /[A-Za-z]/.test(s[i + 1] || "")) {
      const m = s.slice(i).match(/^#[\w/-]+/)!;
      out.push({ t: "tag", v: m[0] });
      i += m[0].length;
      continue;
    }
    const num = s.slice(i).match(/^\d+(\.\d+)?/);
    if (num) {
      out.push({ t: "num", v: num[0] });
      i += num[0].length;
      continue;
    }
    const id = s.slice(i).match(/^[A-Za-z_À-￿][\wÀ-￿-]*/);
    if (id) {
      // a hyphen only belongs to a name when a letter follows (so "a-1" is not one name)
      let v = id[0];
      while (v.endsWith("-")) v = v.slice(0, -1);
      out.push({ t: "id", v });
      i += v.length;
      continue;
    }
    const op = s.slice(i).match(/^(=>|!=|<=|>=|&&|\|\||[=<>+\-*/%!(),.[\]{}:])/);
    if (!op) throw new Error(`Unexpected "${c}"`);
    out.push({ t: "op", v: op[0] });
    i += op[0].length;
  }
  return out;
}

type Expr =
  | { k: "lit"; v: any }
  | { k: "var"; name: string }
  | { k: "get"; obj: Expr; name: string }
  | { k: "idx"; obj: Expr; i: Expr }
  | { k: "call"; fn: string; args: Expr[] }
  | { k: "un"; op: string; e: Expr }
  | { k: "bin"; op: string; a: Expr; b: Expr }
  | { k: "lambda"; params: string[]; body: Expr }
  | { k: "list"; items: Expr[] };

class Parser {
  p = 0;
  constructor(public toks: Tok[]) {}
  peek(o = 0) {
    return this.toks[this.p + o];
  }
  isOp(v: string, o = 0) {
    const t = this.peek(o);
    return t?.t === "op" && t.v === v;
  }
  isKw(v: string) {
    const t = this.peek();
    return t?.t === "id" && t.v.toUpperCase() === v;
  }
  eat(v: string) {
    if (!this.isOp(v)) throw new Error(`Expected "${v}"`);
    this.p++;
  }
  expr(): Expr {
    return this.or();
  }
  or(): Expr {
    let a = this.and();
    while (this.isKw("OR") || this.isOp("||")) {
      this.p++;
      a = { k: "bin", op: "or", a, b: this.and() };
    }
    return a;
  }
  and(): Expr {
    let a = this.cmp();
    while (this.isKw("AND") || this.isOp("&&")) {
      this.p++;
      a = { k: "bin", op: "and", a, b: this.cmp() };
    }
    return a;
  }
  cmp(): Expr {
    let a = this.add();
    while (["=", "!=", "<", ">", "<=", ">="].some((o) => this.isOp(o))) {
      const op = this.toks[this.p++].v;
      a = { k: "bin", op, a, b: this.add() };
    }
    return a;
  }
  add(): Expr {
    let a = this.mul();
    while (this.isOp("+") || this.isOp("-")) {
      const op = this.toks[this.p++].v;
      a = { k: "bin", op, a, b: this.mul() };
    }
    return a;
  }
  mul(): Expr {
    let a = this.unary();
    while (this.isOp("*") || this.isOp("/") || this.isOp("%")) {
      const op = this.toks[this.p++].v;
      a = { k: "bin", op, a, b: this.unary() };
    }
    return a;
  }
  unary(): Expr {
    if (this.isOp("!") || this.isOp("-")) {
      const op = this.toks[this.p++].v;
      return { k: "un", op, e: this.unary() };
    }
    return this.postfix(this.primary());
  }
  postfix(e: Expr): Expr {
    for (;;) {
      if (this.isOp(".")) {
        this.p++;
        e = { k: "get", obj: e, name: this.toks[this.p++].v };
      } else if (this.isOp("[")) {
        this.p++;
        const i = this.expr();
        this.eat("]");
        e = { k: "idx", obj: e, i };
      } else return e;
    }
  }
  lambdaAhead(): boolean {
    // ( id , id ) =>
    let i = this.p + 1;
    while (this.toks[i] && !(this.toks[i].t === "op" && this.toks[i].v === ")")) i++;
    return this.toks[i + 1]?.t === "op" && this.toks[i + 1].v === "=>";
  }
  primary(): Expr {
    const t = this.peek();
    if (!t) throw new Error("Unexpected end of query");
    if (t.t === "num") return this.p++, { k: "lit", v: Number(t.v) };
    if (t.t === "str") return this.p++, { k: "lit", v: t.v };
    if (t.t === "link") {
      this.p++;
      const [f, h] = t.v.split("|")[0].split("#");
      return { k: "lit", v: mkLink(f, h) };
    }
    if (t.t === "op" && t.v === "(") {
      if (this.lambdaAhead()) {
        this.p++;
        const params: string[] = [];
        while (!this.isOp(")")) {
          params.push(this.toks[this.p++].v);
          if (this.isOp(",")) this.p++;
        }
        this.eat(")");
        this.eat("=>");
        return { k: "lambda", params, body: this.expr() };
      }
      this.p++;
      const e = this.expr();
      this.eat(")");
      return e;
    }
    if (t.t === "op" && t.v === "[") {
      this.p++;
      const items: Expr[] = [];
      while (!this.isOp("]")) {
        items.push(this.expr());
        if (this.isOp(",")) this.p++;
      }
      this.eat("]");
      return { k: "list", items };
    }
    if (t.t === "id") {
      this.p++;
      const low = t.v.toLowerCase();
      if (low === "true" || low === "false") return { k: "lit", v: low === "true" };
      if (low === "null") return { k: "lit", v: null };
      if (this.isOp("(")) {
        this.p++;
        const args: Expr[] = [];
        while (!this.isOp(")")) {
          args.push(this.expr());
          if (this.isOp(",")) this.p++;
        }
        this.eat(")");
        return { k: "call", fn: low, args };
      }
      return { k: "var", name: t.v };
    }
    throw new Error(`Unexpected "${t.v}"`);
  }
}

// ---- evaluation ---------------------------------------------------------------------
type Scope = { get(name: string): any };

const isLink = (v: any): v is Link => v && typeof v === "object" && v.__link === true;

function field(obj: any, name: string): any {
  if (obj == null) return null;
  if (Array.isArray(obj)) return obj.flatMap((o) => (o == null ? [] : ([] as any[]).concat(field(o, name) ?? [])));
  if (isLink(obj)) {
    if (name === "subpath") return obj.subpath ?? null;
    if (name === "path") return obj.path;
    const p = pageByPath(obj.path);
    return p ? field(p, name) : null;
  }
  if (typeof obj === "object") {
    if (name in obj) return obj[name];
    const low = name.toLowerCase();
    const k = Object.keys(obj).find((x) => x.toLowerCase() === low);
    return k ? obj[k] : null;
  }
  if (name === "length" && typeof obj === "string") return obj.length;
  return null;
}

function pageByPath(path: string): Page | undefined {
  const want = path.replace(/\.md$/, "").toLowerCase();
  return pages.find((p) => p.file.path.replace(/\.md$/, "").toLowerCase() === want) ||
    pages.find((p) => p.file.name.toLowerCase() === want.split("/").pop());
}

const truthy = (v: any) =>
  !(v == null || v === false || v === 0 || v === "" || (Array.isArray(v) && v.length === 0));

function cmpVals(a: any, b: any): number {
  if (a == null && b == null) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  if (isLink(a)) a = stemOf(a.path);
  if (isLink(b)) b = stemOf(b.path);
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}
const eq = (a: any, b: any) =>
  isLink(a) && isLink(b) ? stemOf(a.path) === stemOf(b.path) : a === b || (a != null && b != null && cmpVals(a, b) === 0 && typeof a === typeof b);

function strOf(v: any): string {
  if (v == null) return "null";
  if (isLink(v)) return `[[${v.path.replace(/\.md$/, "")}${v.subpath ? "#" + v.subpath : ""}]]`;
  if (Array.isArray(v)) return v.map(strOf).join(", ");
  return String(v);
}

function callFn(fn: string, args: any[], lambdas: ((...a: any[]) => any)[]): any {
  const [a, b, c] = args;
  const list = (v: any) => (v == null ? [] : Array.isArray(v) ? v : [v]);
  switch (fn) {
    case "length":
      return a == null ? 0 : Array.isArray(a) || typeof a === "string" ? a.length : Object.keys(a).length;
    case "filter":
      return list(a).filter((x) => truthy(lambdas[1](x)));
    case "map":
      return list(a).map((x) => lambdas[1](x));
    case "any":
      return lambdas[1] ? list(a).some((x) => truthy(lambdas[1](x))) : list(a).some(truthy);
    case "all":
      return lambdas[1] ? list(a).every((x) => truthy(lambdas[1](x))) : list(a).every(truthy);
    case "none":
      return lambdas[1] ? !list(a).some((x) => truthy(lambdas[1](x))) : !list(a).some(truthy);
    case "sum":
      return list(a).reduce((s, x) => s + (Number(x) || 0), 0);
    case "average":
      return list(a).length ? callFn("sum", [a], lambdas) / list(a).length : null;
    case "min":
      return args.length > 1 ? args.reduce((m, x) => (cmpVals(x, m) < 0 ? x : m)) : list(a).reduce((m, x) => (cmpVals(x, m) < 0 ? x : m), null);
    case "max":
      return args.length > 1 ? args.reduce((m, x) => (cmpVals(x, m) > 0 ? x : m)) : list(a).reduce((m, x) => (cmpVals(x, m) > 0 ? x : m), null);
    case "contains":
    case "icontains": {
      const ci = fn === "icontains";
      const has = (x: any, y: any): boolean =>
        typeof x === "string" ? (ci ? x.toLowerCase().includes(String(y).toLowerCase()) : x.includes(String(y))) : eq(x, y);
      return Array.isArray(a) ? a.some((x) => (typeof x === "string" ? (ci ? x.toLowerCase() === String(b).toLowerCase() : x === b) : eq(x, b))) : a != null && has(a, b);
    }
    case "econtains":
      return Array.isArray(a) ? a.some((x) => eq(x, b)) : a === b;
    case "startswith":
      return typeof a === "string" && a.startsWith(b);
    case "endswith":
      return typeof a === "string" && a.endsWith(b);
    case "lower":
      return a == null ? null : String(a).toLowerCase();
    case "upper":
      return a == null ? null : String(a).toUpperCase();
    case "string":
      return strOf(a);
    case "number":
      return a == null ? null : Number(String(a).match(/-?\d+(\.\d+)?/)?.[0] ?? NaN);
    case "round":
      return a == null ? null : Math.round(a * 10 ** (b || 0)) / 10 ** (b || 0);
    case "floor":
      return a == null ? null : Math.floor(a);
    case "ceil":
      return a == null ? null : Math.ceil(a);
    case "default":
      return a == null ? b : a;
    case "choice":
      return truthy(a) ? b : c;
    case "join":
      return list(a).map(strOf).join(b ?? ", ");
    case "list":
      return args;
    case "reverse":
      return [...list(a)].reverse();
    case "sort":
      return [...list(a)].sort(cmpVals);
    case "flat":
      return list(a).flat(b ?? 1);
    case "unique":
      return [...new Set(list(a))];
    case "nonnull":
      return list(a).filter((x) => x != null);
    case "link":
      return mkLink(String(a), undefined, b);
    case "meta":
      return isLink(a) ? { path: a.path, subpath: a.subpath ?? null, display: a.display ?? null, type: a.subpath ? "header" : "file" } : null;
    case "replace":
      return a == null ? null : String(a).split(b).join(c);
    case "regextest":
      return new RegExp(a).test(String(b));
    case "split":
      return a == null ? [] : String(a).split(b);
    case "truncate":
      return a == null ? null : String(a).length > b ? String(a).slice(0, b) + (c ?? "…") : a;
    case "padleft":
      return String(a).padStart(b, c ?? " ");
    case "padright":
      return String(a).padEnd(b, c ?? " ");
    case "typeof":
      return a == null ? "null" : Array.isArray(a) ? "array" : isLink(a) ? "link" : typeof a;
    case "date":
      return a === "today" ? new Date().toISOString().slice(0, 10) : a;
    default:
      throw new Error(`Function ${fn}() is not supported in Reader`);
  }
}

function evaluate(e: Expr, scope: Scope): any {
  switch (e.k) {
    case "lit":
      return e.v;
    case "var":
      return scope.get(e.name);
    case "get":
      return field(evaluate(e.obj, scope), e.name);
    case "idx": {
      const o = evaluate(e.obj, scope);
      const i = evaluate(e.i, scope);
      return Array.isArray(o) ? o[i] ?? null : field(o, String(i));
    }
    case "list":
      return e.items.map((x) => evaluate(x, scope));
    case "lambda":
      return (...vals: any[]) =>
        evaluate(e.body, {
          get: (n) => {
            const i = e.params.indexOf(n);
            return i >= 0 ? vals[i] : scope.get(n);
          },
        });
    case "call": {
      const vals = e.args.map((a) => evaluate(a, scope));
      return callFn(e.fn, vals, vals as any);
    }
    case "un": {
      const v = evaluate(e.e, scope);
      return e.op === "!" ? !truthy(v) : -v;
    }
    case "bin": {
      if (e.op === "and") return truthy(evaluate(e.a, scope)) && truthy(evaluate(e.b, scope));
      if (e.op === "or") return truthy(evaluate(e.a, scope)) || truthy(evaluate(e.b, scope));
      const a = evaluate(e.a, scope);
      const b = evaluate(e.b, scope);
      switch (e.op) {
        case "+":
          return typeof a === "number" && typeof b === "number" ? a + b : strOf(a) + strOf(b);
        case "-":
          return a - b;
        case "*":
          return a * b;
        case "/":
          return a / b;
        case "%":
          return a % b;
        case "=":
          return eq(a, b);
        case "!=":
          return !eq(a, b);
        case "<":
          return cmpVals(a, b) < 0;
        case ">":
          return cmpVals(a, b) > 0;
        case "<=":
          return cmpVals(a, b) <= 0;
        case ">=":
          return cmpVals(a, b) >= 0;
      }
    }
  }
  return null;
}

// ---- sources (FROM) --------------------------------------------------------------------
function parseSource(p: Parser): (pg: Page) => boolean {
  const or = (): ((pg: Page) => boolean) => {
    let a = and();
    while (p.isKw("OR")) {
      p.p++;
      const x = a,
        y = and();
      a = (pg) => x(pg) || y(pg);
    }
    return a;
  };
  const and = (): ((pg: Page) => boolean) => {
    let a = atom();
    while (p.isKw("AND")) {
      p.p++;
      const x = a,
        y = atom();
      a = (pg) => x(pg) && y(pg);
    }
    return a;
  };
  const atom = (): ((pg: Page) => boolean) => {
    const t = p.peek();
    if (!t) throw new Error("FROM needs a source");
    if (t.t === "op" && (t.v === "-" || t.v === "!")) {
      p.p++;
      const x = atom();
      return (pg) => !x(pg);
    }
    if (t.t === "op" && t.v === "(") {
      p.p++;
      const x = or();
      p.eat(")");
      return x;
    }
    p.p++;
    if (t.t === "tag") {
      const tag = t.v.toLowerCase();
      return (pg) => pg.file.tags.some((x: string) => x.toLowerCase() === tag);
    }
    if (t.t === "str") {
      const want = t.v.replace(/\/$/, "");
      return (pg) =>
        pg.file.path === want || pg.file.path === want + ".md" || pg.file.path.startsWith(want + "/");
    }
    if (t.t === "link") {
      const target = pageByPath(t.v.split("|")[0].split("#")[0]);
      return (pg) => pg === target;
    }
    throw new Error(`Unknown source "${t.v}"`);
  };
  return or();
}

// ---- query --------------------------------------------------------------------------------
interface Query {
  type: "list" | "table" | "task";
  withoutId: boolean;
  cols: { e: Expr; name: string }[];
  listExpr?: Expr;
  from?: (pg: Page) => boolean;
  steps: (
    | { k: "where"; e: Expr }
    | { k: "sort"; keys: { e: Expr; desc: boolean }[] }
    | { k: "limit"; n: number }
    | { k: "group"; e: Expr; as: string }
    | { k: "flatten"; e: Expr; as: string }
  )[];
}

const CLAUSE = /^(FROM|WHERE|SORT|LIMIT|GROUP\s+BY|FLATTEN)\b/i;

function exprSource(src: string, e: Expr): string {
  // a column without AS is titled by its own text
  void e;
  return src.trim();
}

function parseQuery(src: string): Query {
  // split into clauses at line starts / keywords (Dataview queries are one clause per line in this vault,
  // but a clause may span lines, as TABLE columns do)
  const text = src.replace(/\/\/.*$/gm, "").trim();
  const head = text.match(/^(LIST|TABLE|TASK)\b/i);
  if (!head) throw new Error("Only LIST, TABLE and TASK queries are supported");
  const type = head[1].toLowerCase() as Query["type"];
  const lines = text.slice(head[0].length).split("\n");
  const chunks: string[] = [""];
  for (const l of lines) {
    if (CLAUSE.test(l.trim())) chunks.push(l.trim());
    else chunks[chunks.length - 1] += "\n" + l;
  }
  const q: Query = { type, withoutId: false, cols: [], steps: [] };
  // header: columns / list expression
  let h = chunks[0].trim();
  if (/^WITHOUT\s+ID\b/i.test(h)) {
    q.withoutId = true;
    h = h.replace(/^WITHOUT\s+ID\b/i, "").trim();
  }
  if (h) {
    const p = new Parser(tokenize(h));
    if (type === "table") {
      while (p.peek()) {
        const start = p.p;
        const e = p.expr();
        let name = exprSource(
          p.toks.slice(start, p.p).map((t) => (t.t === "str" ? JSON.stringify(t.v) : t.v)).join(" "),
          e,
        );
        if (p.isKw("AS")) {
          p.p++;
          name = p.toks[p.p++].v;
        }
        q.cols.push({ e, name });
        if (p.isOp(",")) p.p++;
        else if (p.peek()) throw new Error(`Unexpected "${p.peek().v}" in columns`);
      }
    } else if (type === "list") q.listExpr = p.expr();
  }
  for (const c of chunks.slice(1)) {
    const kw = c.match(CLAUSE)![1].toUpperCase().replace(/\s+/, " ");
    const rest = c.slice(c.match(CLAUSE)![0].length).trim();
    const p = new Parser(tokenize(rest));
    if (kw === "FROM") q.from = parseSource(p);
    else if (kw === "WHERE") q.steps.push({ k: "where", e: p.expr() });
    else if (kw === "LIMIT") q.steps.push({ k: "limit", n: Number(rest) });
    else if (kw === "SORT") {
      const keys: { e: Expr; desc: boolean }[] = [];
      while (p.peek()) {
        const e = p.expr();
        let desc = false;
        if (p.isKw("DESC") || p.isKw("DESCENDING")) (desc = true), p.p++;
        else if (p.isKw("ASC") || p.isKw("ASCENDING")) p.p++;
        keys.push({ e, desc });
        if (p.isOp(",")) p.p++;
      }
      q.steps.push({ k: "sort", keys });
    } else {
      const e = p.expr();
      let as = kw === "GROUP BY" ? "key" : "";
      if (p.isKw("AS")) {
        p.p++;
        as = p.toks[p.p++].v;
      } else if (kw === "FLATTEN") as = rest.trim();
      q.steps.push(kw === "GROUP BY" ? { k: "group", e, as } : { k: "flatten", e, as });
    }
    if (kw !== "LIMIT" && p.peek()) throw new Error(`Unexpected "${p.peek().v}" in ${kw}`);
  }
  return q;
}

/** Rows are pages, tasks or groups; each has a scope for its fields. */
type Row = { data: any; extra: Record<string, any>; group?: { key: any; rows: Row[] } };

function scopeOf(r: Row, thisPage: Page | undefined): Scope {
  return {
    get: (name) => {
      if (name in r.extra) return r.extra[name];
      if (name === "this") return thisPage ?? null;
      if (r.group) {
        if (name === "rows") return r.group.rows.map((x) => ({ ...x.data, ...x.extra }));
        if (name === "key") return r.group.key;
        return null;
      }
      const v = field(r.data, name);
      if (v != null) return v;
      // a task also sees its page's properties (status, topic …)
      const isTask = r.data && "completed" in r.data && "path" in r.data;
      return isTask ? field(pageByPath(r.data.path), name) : null;
    },
  };
}

export interface DvResult {
  html: string;
  count: number;
}

/** Run one query. Values are turned into HTML by `cell` (links, markdown, HTML strings). */
export function runQuery(
  src: string,
  notes: DvNote[],
  thisPath: string,
  render: { link: (l: Link) => string; inline: (md: string) => string },
): DvResult {
  const all = index(notes);
  const q = parseQuery(src);
  const thisPage = all.find((p) => p.file.path === thisPath);
  let rows: Row[] = (q.from ? all.filter(q.from) : all).flatMap((pg) =>
    q.type === "task" ? pg.file.tasks.map((t: Task) => ({ data: t, extra: {} })) : [{ data: pg, extra: {} }],
  );
  for (const s of q.steps) {
    if (s.k === "where") rows = rows.filter((r) => truthy(evaluate(s.e, scopeOf(r, thisPage))));
    else if (s.k === "limit") rows = rows.slice(0, s.n);
    else if (s.k === "sort")
      rows = rows
        .map((r, i) => ({ r, i, v: s.keys.map((k) => evaluate(k.e, scopeOf(r, thisPage))) }))
        .sort((a, b) => {
          for (let k = 0; k < s.keys.length; k++) {
            const c = cmpVals(a.v[k], b.v[k]);
            if (c) return s.keys[k].desc ? -c : c;
          }
          return a.i - b.i;
        })
        .map((x) => x.r);
    else if (s.k === "flatten")
      rows = rows.flatMap((r) => {
        const v = evaluate(s.e, scopeOf(r, thisPage));
        return (Array.isArray(v) ? v : [v]).map((x) => ({ ...r, extra: { ...r.extra, [s.as]: x } }));
      });
    else if (s.k === "group") {
      const groups = new Map<string, { key: any; rows: Row[] }>();
      for (const r of rows) {
        const key = evaluate(s.e, scopeOf(r, thisPage));
        const id = strOf(key);
        if (!groups.has(id)) groups.set(id, { key, rows: [] });
        groups.get(id)!.rows.push(r);
      }
      rows = [...groups.values()].map((g) => ({ data: null, extra: { [s.as]: g.key }, group: g }));
    }
  }

  const cell = (v: any): string => {
    if (v == null) return `<span class="dv-null">–</span>`;
    if (isLink(v)) return render.link(v);
    if (Array.isArray(v)) return v.length ? `<ul class="dv-list">${v.map((x) => `<li>${cell(x)}</li>`).join("")}</ul>` : "";
    if (typeof v === "boolean") return v ? "true" : "false";
    if (typeof v === "number") return String(Math.round(v * 1000) / 1000);
    if (typeof v === "object") return render.inline(JSON.stringify(v));
    return render.inline(String(v));
  };

  if (q.type === "task" && rows.some((r) => r.group)) {
    const html = rows
      .map(
        (r) =>
          `<div class="dv-taskfile">${cell(r.group!.key)} <small>(${r.group!.rows.length})</small></div><ul class="dv-tasks">${r.group!.rows
            .map((x) => x.data as Task)
            .map(
              (t) =>
                `<li class="${t.completed ? "done" : ""}"><input type="checkbox" disabled ${t.completed ? "checked" : ""}> ${render.inline(t.text)}</li>`,
            )
            .join("")}</ul>`,
      )
      .join("");
    return { html: html || `<p class="dv-empty">No tasks.</p>`, count: rows.length };
  }
  if (q.type === "task") {
    const byFile = new Map<string, Task[]>();
    for (const r of rows) {
      const t = r.data as Task;
      if (!byFile.has(t.path)) byFile.set(t.path, []);
      byFile.get(t.path)!.push(t);
    }
    const html = [...byFile.entries()]
      .map(
        ([path, ts]) =>
          `<div class="dv-taskfile">${render.link(mkLink(path))} <small>(${ts.length})</small></div><ul class="dv-tasks">${ts
            .map(
              (t) =>
                `<li class="${t.completed ? "done" : ""}"><input type="checkbox" disabled ${t.completed ? "checked" : ""}> ${render.inline(t.text)}</li>`,
            )
            .join("")}</ul>`,
      )
      .join("");
    return { html: html || `<p class="dv-empty">No tasks.</p>`, count: rows.length };
  }

  const idOf = (r: Row) => (r.group ? cell(r.group.key) : render.link(r.data.file.link));
  if (q.type === "list") {
    const items = rows.map((r) => {
      const v = q.listExpr ? cell(evaluate(q.listExpr, scopeOf(r, thisPage))) : "";
      if (q.withoutId) return v;
      return v ? `${idOf(r)}: ${v}` : idOf(r);
    });
    return { html: items.length ? `<ul class="dv-list">${items.map((i) => `<li>${i}</li>`).join("")}</ul>` : `<p class="dv-empty">No results.</p>`, count: rows.length };
  }
  const heads = (q.withoutId ? [] : [rows[0]?.group ? "Group" : "File"]).concat(q.cols.map((c) => c.name));
  const body = rows
    .map(
      (r) =>
        `<tr>${q.withoutId ? "" : `<td>${idOf(r)}</td>`}${q.cols
          .map((c) => {
            try {
              return `<td>${cell(evaluate(c.e, scopeOf(r, thisPage)))}</td>`;
            } catch (e: any) {
              return `<td class="dv-err">${render.inline(String(e?.message || e))}</td>`;
            }
          })
          .join("")}</tr>`,
    )
    .join("");
  return {
    html: `<table class="dv-table"><thead><tr>${heads.map((h) => `<th>${render.inline(h)}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table>`,
    count: rows.length,
  };
}
