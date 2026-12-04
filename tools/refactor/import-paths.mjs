// Пути статических импортов от корня до «запрещённых» модулей (UI, DOM).
import { readFileSync } from "node:fs";
import path from "node:path";
import * as acorn from "acorn";
const [root, ...bad] = process.argv.slice(2);
const norm = (p) => path.normalize(p).split(path.sep).join("/");
const deps = (f) => acorn.parse(readFileSync(f, "utf8"), { ecmaVersion: "latest", sourceType: "module" }).body
  .filter((n) => n.type === "ImportDeclaration").map((n) => ({ to: norm(path.join(path.dirname(f), n.source.value)), names: n.specifiers.map((s) => s.local.name) }));
const seen = new Map([[norm(root), null]]);
const q = [norm(root)];
const all = new Set();
while (q.length) {
  const f = q.shift();
  all.add(f);
  for (const d of deps(f)) if (!seen.has(d.to)) { seen.set(d.to, { from: f, names: d.names }); q.push(d.to); }
}
for (const b of bad.length ? bad : [...all]) {
  if (!seen.has(b)) continue;
  const chain = [];
  let c = b;
  while (c && seen.get(c)) { const s = seen.get(c); chain.push(`${s.from} → ${c} {${s.names.join(",")}}`); c = s.from; }
  console.log(chain.reverse().join("\n   "));
}
if (!bad.length) console.log([...all].join("\n"));
