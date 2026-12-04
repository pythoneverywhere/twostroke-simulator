// Импорты «через посредника» → напрямую из модуля, где имя объявлено.
// Если модуль A импортирует x из B, а B сам импортирует x из C и лишь экспортирует дальше,
// A начинает импортировать x из C. Порядок выполнения не меняется: C и так выполнялся раньше B.
//   node tools/refactor/retarget.mjs [файлы…]   (по умолчанию — все модули из js/index*.js)
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as acorn from "acorn";

const entries = ["js/index.js", "js/index-4t.js"];
const all = entries.flatMap((e) => [...readFileSync(e, "utf8").matchAll(/import "\.\/([^"]+)"/g)].map((m) => "js/" + m[1]));
const targets = process.argv.slice(2).length ? process.argv.slice(2) : all;
const norm = (p) => path.normalize(p).split(path.sep).join("/");
const resolve = (from, spec) => norm(path.join(path.dirname(from), spec));
const rel = (from, to) => {
  const p = path.relative(path.dirname(from), to).split(path.sep).join("/");
  return p.startsWith(".") ? p : "./" + p;
};
const cache = new Map();
function info(f) {
  if (cache.has(f)) return cache.get(f);
  const src = readFileSync(f, "utf8");
  const ast = acorn.parse(src, { ecmaVersion: "latest", sourceType: "module" });
  const imported = new Map(); // local → { from, imported }
  const declared = new Set();
  for (const n of ast.body) {
    if (n.type === "ImportDeclaration") for (const s of n.specifiers) if (s.type === "ImportSpecifier") imported.set(s.local.name, { from: resolve(f, n.source.value), name: s.imported.name });
    const d = n.type === "ExportNamedDeclaration" ? n.declaration : n;
    if (d && (d.type === "FunctionDeclaration" || d.type === "ClassDeclaration")) declared.add(d.id.name);
    if (d && d.type === "VariableDeclaration") for (const x of d.declarations) declared.add(x.id.name);
  }
  const r = { src, ast, imported, declared };
  cache.set(f, r);
  return r;
}
function origin(file, name, depth = 0) {
  if (depth > 20) throw new Error("цикл реэкспорта " + file + " " + name);
  const i = info(file);
  if (i.declared.has(name)) return file;
  const imp = i.imported.get(name);
  if (imp) return origin(imp.from, imp.name, depth + 1);
  return file; // не нашли — оставляем как есть
}
let changed = 0;
for (const f of targets) {
  const i = info(f);
  const groups = new Map(); // файл-источник → Set(имён)
  const keep = [];
  const edits = [];
  for (const n of i.ast.body) {
    if (n.type !== "ImportDeclaration" || !n.specifiers.length) continue;
    const from = resolve(f, n.source.value);
    let moved = false;
    const stay = [];
    for (const s of n.specifiers) {
      if (s.type !== "ImportSpecifier" || s.imported.name !== s.local.name) { stay.push(s); continue; }
      const o = origin(from, s.imported.name);
      if (o !== from) { moved = true; if (!groups.has(o)) groups.set(o, new Set()); groups.get(o).add(s.local.name); }
      else stay.push(s);
    }
    if (moved) edits.push({ n, from, stay });
    else keep.push({ n, from });
  }
  if (!edits.length) continue;
  // объединить с существующими импортами из тех же файлов
  for (const k of keep.concat(edits.map((e) => ({ n: e.n, from: e.from, stay: e.stay })))) {
    if (groups.has(k.from)) {
      const names = k.stay ? k.stay : k.n.specifiers;
      for (const s of names) groups.get(k.from).add(s.local.name);
      k.merged = true;
    }
  }
  let src = i.src;
  const repl = [];
  for (const e of edits) repl.push([e.n.start, e.n.end, e.stay.length && !groups.has(e.from) ? `import { ${e.stay.map((s) => s.local.name).sort().join(", ")} } from "${e.n.source.value}";` : ""]);
  for (const k of keep) if (groups.has(k.from)) repl.push([k.n.start, k.n.end, ""]);
  const lastImport = i.ast.body.filter((n) => n.type === "ImportDeclaration").pop();
  const lines = [...groups].map(([o, s]) => `import { ${[...s].sort().join(", ")} } from "${rel(f, o)}";`).join("\n");
  repl.push([lastImport.end, lastImport.end, "\n" + lines]);
  repl.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  for (const [s, e, t] of repl) src = src.slice(0, s) + t + src.slice(e);
  src = src.replace(/^\n+/, "").replace(/\n{3,}(?=import)/g, "\n");
  // пустые строки, оставшиеся от удалённых импортов в начале файла
  const head = src.match(/^(?:import[^\n]*\n|\n)*/)[0];
  src = head.split("\n").filter((l) => l.trim()).join("\n") + "\n\n" + src.slice(head.length);
  writeFileSync(f, src);
  cache.delete(f);
  changed += 1;
}
console.log("перенаправлено модулей:", changed);
