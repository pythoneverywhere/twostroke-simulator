// Перенос модулей целиком (файл → другая папка) с переписыванием всех путей на них.
//   node tools/refactor/move-file.mjs <из> <в> [<из> <в> …]      (пути от корня репозитория)
// • файлы переносятся через `git mv` (история сохраняется);
// • во всех модулях js/ и tools/ (.js .ts .mjs) переписываются строки-пути, которые указывают на
//   перенесённый файл: относительные ("./x.js", "../app/x.ts" — в import/export from, import(),
//   new URL(…, import.meta.url) и любые другие строки) и от корня ("js/app/physics/x.js" — в tools/);
// • у самих перенесённых файлов пересчитываются их собственные относительные пути;
// • порядок выполнения модулей не меняется: меняются только пути, не список и не порядок импортов;
// • в конце — список упоминаний старых путей, которые инструмент не трогает (комментарии, *.md).
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";

const args = process.argv.slice(2);
if (!args.length || args.length % 2) {
  console.error("использование: node tools/refactor/move-file.mjs <из> <в> [<из> <в> …]");
  process.exit(2);
}
const norm = (p) => path.posix.normalize(p.split(path.sep).join("/"));
const moves = new Map(); // старый путь → новый
for (let i = 0; i < args.length; i += 2) {
  const from = norm(args[i]);
  const to = norm(args[i + 1]);
  if (!existsSync(from)) throw new Error(`нет файла ${from}`);
  if (existsSync(to)) throw new Error(`уже есть ${to}`);
  moves.set(from, to);
}
const newPathOf = (p) => moves.get(p) || p;
const relSpec = (fromFile, toFile) => {
  const r = path.posix.relative(path.posix.dirname(fromFile), toFile);
  return r.startsWith(".") ? r : "./" + r;
};

const files = execFileSync("git", ["ls-files", "js", "tools"], { encoding: "utf8" })
  .split("\n")
  .filter((f) => /\.(js|ts|mjs)$/.test(f));

const STR = /(["'`])((?:\.\.?\/|js\/)[^"'`\s\n]*?)\1/g;
const changed = new Map(); // новый путь файла → новый текст
let rewrites = 0;
for (const file of files) {
  const src = readFileSync(file, "utf8");
  const fileNew = newPathOf(file);
  const out = src.replace(STR, (all, q, spec) => {
    if (spec.startsWith("js/")) {
      // От корня репозитория (tools/harness: path.join(ROOT, "js/…"), url("js/…")).
      if (!moves.has(spec)) return all;
      rewrites += 1;
      return q + moves.get(spec) + q;
    }
    const target = norm(path.posix.join(path.posix.dirname(file), spec));
    const targetNew = newPathOf(target);
    if (targetNew === target && fileNew === file) return all;
    if (!existsSync(target)) return all; // не путь к файлу (или путь не к модулю репозитория)
    const next = relSpec(fileNew, targetNew);
    if (next === spec) return all;
    rewrites += 1;
    return q + next + q;
  });
  if (out !== src || fileNew !== file) changed.set(file, out);
}

for (const [from, to] of moves) {
  mkdirSync(path.dirname(to), { recursive: true });
  execFileSync("git", ["mv", from, to]);
  console.log(`перенесён ${from} → ${to}`);
}
for (const [file, text] of changed) writeFileSync(newPathOf(file), text);
console.log(`путей переписано: ${rewrites}, файлов затронуто: ${changed.size}`);

// Упоминания старых путей, которые инструмент не трогает: комментарии, документация.
const mentions = [];
for (const from of moves.keys()) {
  const needle = from.replace(/^js\//, "");
  try {
    const hits = execFileSync("git", ["grep", "-n", "-F", needle, "--", "js", "tools", "*.md", "*.html"], { encoding: "utf8" }).trim();
    // Строки, где уже стоит новый путь (переписанные импорты), — не упоминания старого.
    const fresh = moves.get(from).replace(/^js\//, "");
    const old = hits.split("\n").filter((l) => !l.includes(fresh));
    if (old.length) mentions.push(old.join("\n"));
  } catch {
    // нет совпадений
  }
}
if (mentions.length) console.log(`\nостались упоминания старых путей (комментарии, документация — проверить вручную):\n${mentions.join("\n")}`);
