// Переименовать модули .js → .ts и поправить все импорты на них (во всех модулях js/ и в tools/).
//   node tools/refactor/to-ts.mjs js/a.js js/b.js …
import { readFileSync, writeFileSync, renameSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
const targets = new Set(process.argv.slice(2).map((p) => path.normalize(p)));
function walk(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = path.join(dir, f);
    if (f === "node_modules" || f === ".cache" || f === "golden") continue;
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(m?js|ts)$/.test(f)) out.push(p);
  }
  return out;
}
const files = walk("js").concat(walk("tools"));
for (const f of files) {
  let s = readFileSync(f, "utf8");
  let changed = false;
  s = s.replace(/((?:import|export)[^"'`;]*?["'])(\.{1,2}\/[^"']+?\.js)(["'])/g, (m, a, spec, b) => {
    const abs = path.normalize(path.join(path.dirname(f), spec));
    if (!targets.has(abs)) return m;
    changed = true;
    return a + spec.replace(/\.js$/, ".ts") + b;
  });
  // строковые пути в инструментах (path.join(ROOT, "js/…js"))
  for (const t of targets) {
    const rel = t.split(path.sep).join("/");
    if (s.includes(`"${rel}"`)) { s = s.split(`"${rel}"`).join(`"${rel.replace(/\.js$/, ".ts")}"`); changed = true; }
  }
  if (changed) writeFileSync(f, s);
}
for (const t of targets) renameSync(t, t.replace(/\.js$/, ".ts"));
console.log("переименовано:", [...targets].join(", "));
