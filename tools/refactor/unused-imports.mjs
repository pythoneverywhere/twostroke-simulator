// Убрать неиспользуемые импортированные имена (порядок выполнения задаёт js/index*.js, не они).
import { readFileSync, writeFileSync } from "node:fs";
import * as acorn from "acorn";
import * as es from "eslint-scope";
const files = ["js/index.js", "js/index-4t.js"].flatMap((e) => [...readFileSync(e, "utf8").matchAll(/import "\.\/([^"]+)"/g)].map((m) => "js/" + m[1]));
let total = 0;
for (const f of files) {
  let src = readFileSync(f, "utf8");
  const ast = acorn.parse(src, { ecmaVersion: "latest", sourceType: "module", ranges: true });
  const sm = es.analyze(ast, { ecmaVersion: 2022, sourceType: "module" });
  const ms = sm.scopes.find((s) => s.type === "module");
  const exported = new Set();
  for (const n of ast.body) if (n.type === "ExportNamedDeclaration" && !n.source) for (const s of n.specifiers) exported.add(s.local.name);
  const unused = new Set(ms.variables.filter((v) => v.defs[0].type === "ImportBinding" && v.references.length === 0 && !exported.has(v.name)).map((v) => v.name));
  if (!unused.size) continue;
  const edits = [];
  for (const n of ast.body) {
    if (n.type !== "ImportDeclaration" || !n.specifiers.length) continue;
    const keep = n.specifiers.filter((s) => !unused.has(s.local.name));
    if (keep.length === n.specifiers.length) continue;
    let end = n.end;
    if (src[end] === "\n") end += 1;
    edits.push([n.start, end, keep.length ? `import { ${keep.map((s) => s.imported.name === s.local.name ? s.local.name : `${s.imported.name} as ${s.local.name}`).join(", ")} } from "${n.source.value}";\n` : ""]);
  }
  edits.sort((a, b) => b[0] - a[0]);
  for (const [s, e, t] of edits) src = src.slice(0, s) + t + src.slice(e);
  writeFileSync(f, src);
  total += unused.size;
}
console.log("убрано неиспользуемых импортов:", total);
