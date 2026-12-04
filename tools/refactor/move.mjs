// Перенос объявлений верхнего уровня между ES-модулями (по дереву разбора).
//   node tools/refactor/move.mjs <из.js> <в.js> имя1,имя2,… [--before <модуль-в-index.js>]
// • объявление уходит вместе с комментарием над ним;
// • в исходном модуле появляется import перенесённых имён (если они там ещё нужны), а список
//   export остаётся прежним — остальные модули по-прежнему импортируют их оттуда же;
// • в новом модуле — import всего, что ему нужно (из тех же модулей, откуда брал исходный);
//   если перенесённому коду нужно имя, которое остаётся в исходном модуле, — ошибка (цикл);
// • регистрация имён в реестре REG переезжает вместе с ними;
// • новый модуль вставляется в js/index.js перед исходным (порядок выполнения сохраняется).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import * as acorn from "acorn";
import * as es from "eslint-scope";

const [srcFile, dstFile, namesArg] = process.argv.slice(2);
const AFTER = process.argv.includes("--after"); // новый модуль после исходного: берёт из него остальное
const NAMES = new Set(namesArg.split(",").map((s) => s.trim()).filter(Boolean));
const rel = (from, to) => {
  let p = path.relative(path.dirname(from), to).split(path.sep).join("/");
  return p.startsWith(".") ? p : "./" + p;
};
const resolve = (from, spec) => path.normalize(path.join(path.dirname(from), spec)).split(path.sep).join("/");
const parse = (src) => {
  const comments = [];
  const ast = acorn.parse(src, { ecmaVersion: "latest", sourceType: "module", ranges: true, locations: true, onComment: comments });
  return { ast, comments };
};
const declNames = (n) => {
  const d = n.type === "ExportNamedDeclaration" ? n.declaration : n;
  if (!d) return [];
  if (d.type === "FunctionDeclaration" || d.type === "ClassDeclaration") return [d.id.name];
  if (d.type === "VariableDeclaration") return d.declarations.map((x) => x.id.name);
  return [];
};
const regName = (n, src) => {
  // REG.x = x;  /  Object.defineProperty(REG, "x", …);
  const t = src.slice(n.start, n.end);
  let m = t.match(/^REG\.([\w$]+) = ([\w$]+);$/);
  if (m) return m[1];
  m = t.match(/^Object\.defineProperty\(REG, "([\w$]+)"/);
  return m ? m[1] : null;
};

let src = readFileSync(srcFile, "utf8");
const { ast, comments } = parse(src);
const pieces = [];
const regPieces = { head: [], tail: [] };
const cut = [];
let firstDeclIdx = ast.body.findIndex((n) => declNames(n).length || (n.type === "ExpressionStatement" && !regName(n, src)));
ast.body.forEach((n, i) => {
  const names = declNames(n);
  const rn = n.type === "ExpressionStatement" ? regName(n, src) : null;
  if (rn && NAMES.has(rn)) {
    (i < firstDeclIdx ? regPieces.head : regPieces.tail).push(src.slice(n.start, n.end));
    cut.push([n.start, n.end]);
    return;
  }
  if (!names.length || !names.some((x) => NAMES.has(x))) return;
  const missing = names.filter((x) => !NAMES.has(x));
  if (missing.length) throw new Error(`объявление ${names.join(",")} переносится только целиком: добавьте ${missing.join(",")}`);
  // комментарии непосредственно над объявлением
  let start = n.start;
  for (let k = comments.length - 1; k >= 0; k -= 1) {
    const c = comments[k];
    if (c.end > start) continue;
    if (/^\s*$/.test(src.slice(c.end, start)) && !/\n\s*\n/.test(src.slice(c.end, start))) start = c.start;
    else break;
  }
  pieces.push(src.slice(start, n.end));
  cut.push([start, n.end]);
});
const found = new Set(pieces.length ? [...NAMES].filter((x) => pieces.some((p) => new RegExp(`(function|class|const|let|var)\\s+${x.replace("$", "\\$")}\\b`).test(p))) : []);
for (const x of NAMES) if (!found.has(x)) throw new Error("не найдено объявление " + x + " в " + srcFile);

// импорты исходного модуля: имя → файл
const srcImports = new Map();
for (const n of ast.body) if (n.type === "ImportDeclaration") for (const s of n.specifiers) srcImports.set(s.local.name, resolve(srcFile, n.source.value));
const srcTop = new Set(ast.body.flatMap(declNames));

// вырезаем
cut.sort((a, b) => b[0] - a[0]);
for (const [s, e] of cut) {
  let e2 = e;
  while (src[e2] === "\n" && src[e2 + 1] === "\n") e2 += 1;
  src = src.slice(0, s) + src.slice(e2);
}

// новый модуль
let dst = existsSync(dstFile) ? readFileSync(dstFile, "utf8") : "";
const isNew = !dst;
const body = pieces.join("\n\n");
// что нужно перенесённому коду
const probe = parse(body + "\n" + regPieces.head.join("\n") + "\n" + regPieces.tail.join("\n"));
const sm = es.analyze(probe.ast, { ecmaVersion: 2022, sourceType: "module" });
const need = new Map(); // файл → Set
const dstExisting = dst ? parse(dst) : null;
const dstTop = new Set(dstExisting ? dstExisting.ast.body.flatMap(declNames) : []);
const dstImported = new Set();
if (dstExisting) for (const n of dstExisting.ast.body) if (n.type === "ImportDeclaration") for (const s of n.specifiers) dstImported.add(s.local.name);
const errors = [];
for (const r of sm.globalScope.through) {
  const id = r.identifier.name;
  if (dstTop.has(id) || dstImported.has(id)) continue;
  if (srcImports.has(id)) {
    const f = srcImports.get(id);
    if (path.normalize(f) === path.normalize(dstFile)) continue;
    if (!need.has(f)) need.set(f, new Set());
    need.get(f).add(id);
  } else if (srcTop.has(id) && !NAMES.has(id)) {
    if (AFTER) { if (!need.has(srcFile)) need.set(srcFile, new Set()); need.get(srcFile).add(id); }
    else errors.push(id);
  }
}
if (errors.length) throw new Error("переносимому коду нужны имена, остающиеся в " + srcFile + ": " + [...new Set(errors)].join(", "));

const importLines = [...need].map(([f, s]) => `import { ${[...s].sort().join(", ")} } from "${f === "js/engine-core/registry.ts" && false ? "" : rel(dstFile, f)}";`);
if (isNew) {
  dst = importLines.join("\n") + (importLines.length ? "\n\n" : "")
    + (regPieces.head.length ? regPieces.head.join("\n") + "\n\n" : "")
    + body + "\n"
    + (regPieces.tail.length ? "\n" + regPieces.tail.join("\n") + "\n" : "")
    + `\nexport { ${[...NAMES].sort().join(", ")} };\n`;
} else {
  // слить импорты/экспорт в существующий модуль
  const d = parse(dst);
  const exp = d.ast.body.find((n) => n.type === "ExportNamedDeclaration" && !n.declaration && !n.source);
  const all = new Set(exp ? exp.specifiers.map((s) => s.local.name) : []);
  for (const x of NAMES) all.add(x);
  let text = dst;
  if (exp) text = text.slice(0, exp.start) + text.slice(exp.end);
  text = text.replace(/\s*$/, "");
  // импорты: добавить недостающие (объединяя с существующими из того же файла)
  const lastImport = d.ast.body.filter((n) => n.type === "ImportDeclaration").pop();
  const existingFrom = new Map();
  for (const n of d.ast.body) if (n.type === "ImportDeclaration") existingFrom.set(resolve(dstFile, n.source.value), n);
  let addLines = [];
  const edits = [];
  for (const [f, s] of need) {
    const n = existingFrom.get(path.normalize(f).split(path.sep).join("/"));
    if (n) {
      const names = new Set(n.specifiers.map((x) => x.local.name));
      for (const x of s) names.add(x);
      edits.push([n.start, n.end, `import { ${[...names].sort().join(", ")} } from "${n.source.value}";`]);
    } else addLines.push(`import { ${[...s].sort().join(", ")} } from "${rel(dstFile, f)}";`);
  }
  edits.sort((a, b) => b[0] - a[0]);
  for (const [s, e, t] of edits) text = text.slice(0, s) + t + text.slice(e);
  if (addLines.length) {
    const at = lastImport ? text.indexOf("\n", lastImport.end - 0) : 0;
    const pos = lastImport ? (edits.length ? text.indexOf(";", lastImport.start) + 1 : lastImport.end) : 0;
    text = text.slice(0, pos) + (pos ? "\n" : "") + addLines.join("\n") + (pos ? "" : "\n\n") + text.slice(pos);
    void at;
  }
  if (regPieces.head.length) text += "\n\n" + regPieces.head.join("\n");
  text += "\n\n" + body;
  if (regPieces.tail.length) text += "\n\n" + regPieces.tail.join("\n");
  text += `\n\nexport { ${[...all].sort().join(", ")} };\n`;
  dst = text;
}

// исходный модуль: импорт перенесённых имён, если они ещё используются или экспортируются
{
  // список export (в нём ещё перенесённые имена) уберём на время разбора
  const expMatch = [...src.matchAll(/^export \{([^}]*)\};[ \t]*$/gm)].pop();
  const exported = expMatch ? expMatch[1].split(",").map((x) => x.trim()) : [];
  const forParse = expMatch ? src.slice(0, expMatch.index) + " ".repeat(expMatch[0].length) + src.slice(expMatch.index + expMatch[0].length) : src;
  const p = parse(forParse);
  const sm2 = es.analyze(p.ast, { ecmaVersion: 2022, sourceType: "module" });
  const used = new Set(sm2.globalScope.through.map((r) => r.identifier.name).filter((x) => NAMES.has(x)));
  if (AFTER && expMatch) {
    // перенесённые имена больше не экспортируются исходным модулем (их импортируют из нового)
    const keep = exported.filter((x) => !NAMES.has(x));
    src = src.slice(0, expMatch.index) + `export { ${keep.join(", ")} };` + src.slice(expMatch.index + expMatch[0].length);
  } else for (const x of exported) if (NAMES.has(x)) used.add(x);
  const writes = sm2.globalScope.through.filter((r) => NAMES.has(r.identifier.name) && r.isWrite()).map((r) => r.identifier.name + ":" + r.identifier.loc.start.line);
  if (writes.length) throw new Error("оставшийся код присваивает перенесённым переменным (сделайте сеттер или перенесите и его): " + writes.join(", "));
  if (used.size && AFTER) throw new Error("в режиме --after исходный модуль не может пользоваться перенесёнными именами: " + [...used].join(", "));
  if (used.size) {
    const spec = rel(srcFile, dstFile);
    const existing = p.ast.body.find((n) => n.type === "ImportDeclaration" && resolve(srcFile, n.source.value) === path.normalize(dstFile).split(path.sep).join("/"));
    if (existing) {
      const names = new Set(existing.specifiers.map((x) => x.local.name));
      for (const x of used) names.add(x);
      src = src.slice(0, existing.start) + `import { ${[...names].sort().join(", ")} } from "${spec}";` + src.slice(existing.end);
    } else {
      const lastImport = p.ast.body.filter((n) => n.type === "ImportDeclaration").pop();
      const line = `import { ${[...used].sort().join(", ")} } from "${spec}";`;
      src = lastImport ? src.slice(0, lastImport.end) + "\n" + line + src.slice(lastImport.end) : line + "\n" + src;
    }
  }
  // REG больше не нужен?
  if (!/\bREG\b/.test(src.replace(/^import \{ REG \} from [^\n]+\n/m, ""))) src = src.replace(/^import \{ REG \} from [^\n]+\n/m, "");
}
writeFileSync(dstFile, dst);
writeFileSync(srcFile, src);

// порядок модулей
if (isNew) {
  for (const entry of ["js/index.js", "js/index-4t.js"]) {
    let idx = readFileSync(entry, "utf8");
    const srcSpec = `import "${rel(entry, srcFile)}";`;
    if (!idx.includes(srcSpec)) continue;
    idx = AFTER ? idx.replace(srcSpec, `${srcSpec}\nimport "${rel(entry, dstFile)}";`) : idx.replace(srcSpec, `import "${rel(entry, dstFile)}";\n${srcSpec}`);
    writeFileSync(entry, idx);
  }
}
console.log(`перенесено в ${dstFile}: ${[...NAMES].join(", ")}`);

// --after: импортёры перенесённых имён из исходного модуля → из нового
if (AFTER) {
  const order = ["js/index.js", "js/index-4t.js"].flatMap((e) => [...readFileSync(e, "utf8").matchAll(/import "\.\/([^"]+)"/g)].map((m) => "js/" + m[1]));
  const dstPos = order.indexOf(dstFile);
  for (const f of order) {
    if (f === srcFile) continue;
    let t = readFileSync(f, "utf8");
    const a = acorn.parse(t, { ecmaVersion: "latest", sourceType: "module" });
    const imp = a.body.find((n) => n.type === "ImportDeclaration" && resolve(f, n.source.value) === path.normalize(srcFile).split(path.sep).join("/"));
    if (!imp) continue;
    const movedHere = imp.specifiers.map((x) => x.local.name).filter((x) => NAMES.has(x));
    if (!movedHere.length) continue;
    if (order.indexOf(f) < dstPos) throw new Error(f + " подключён раньше нового модуля и импортирует " + movedHere.join(","));
    const stay = imp.specifiers.map((x) => x.local.name).filter((x) => !NAMES.has(x));
    const lines = (stay.length ? `import { ${stay.join(", ")} } from "${imp.source.value}";` : "") + (f === dstFile ? "" : `${stay.length ? "\n" : ""}import { ${movedHere.join(", ")} } from "${rel(f, dstFile)}";`);
    t = t.slice(0, imp.start) + lines + t.slice(imp.end);
    writeFileSync(f, t);
  }
}
