// Какие имена из каких модулей нужны физике 2Т (замыкание по функциям), и где в них DOM.
import { readFileSync } from "node:fs";
import * as acorn from "acorn";
import * as es from "eslint-scope";
const files = [...readFileSync("js/index.js", "utf8").matchAll(/import "\.\/([^"]+)"/g)].map((m) => "js/" + m[1]);
const defs = new Map(); // "file#name" → { node, deps:Set("file#name"), dom:[] }
const byName = new Map(); // name → file (for REG.x)
const mod = {};
for (const f of files) {
  const src = readFileSync(f, "utf8");
  const ast = acorn.parse(src, { ecmaVersion: "latest", sourceType: "module", ranges: true, locations: true });
  const sm = es.analyze(ast, { ecmaVersion: 2022, sourceType: "module" });
  mod[f] = { src, ast, sm };
  const ms = sm.scopes.find((s) => s.type === "module");
  for (const v of ms.variables) if (v.defs[0].type !== "ImportBinding") byName.set(v.name, f);
}
const importsOf = (f) => {
  const map = new Map();
  for (const n of mod[f].ast.body) if (n.type === "ImportDeclaration") {
    const target = new URL(n.source.value, "file:///x/" + f).pathname.slice(3);
    for (const s of n.specifiers) map.set(s.local.name, target);
  }
  return map;
};
const DOMRX = /\b(document|window\.(?!TwostrokeModules|EngineModel|PhysicsRng|GeometrySharedConfig)|localStorage|canvas|ctx|requestAnimationFrame|getComputedStyle|Input\b|Label\b)/;
function topDeclOf(f, name) {
  for (const n of mod[f].ast.body) {
    const d = n.type === "ExportNamedDeclaration" ? n.declaration : n;
    if (!d) continue;
    if ((d.type === "FunctionDeclaration" || d.type === "ClassDeclaration") && d.id.name === name) return d;
    if (d.type === "VariableDeclaration" && d.declarations.some((x) => x.id.name === name)) return d;
  }
  return null;
}
const seen = new Map();
const parentOf = new Map();
function visit(f, name, from = null) {
  const key = f + "#" + name;
  if (seen.has(key)) return;
  parentOf.set(key, from);
  const node = topDeclOf(f, name);
  if (!node) return;
  const text = mod[f].src.slice(node.start, node.end);
  const info = { f, name, lines: node.loc.end.line - node.loc.start.line + 1, dom: [] };
  seen.set(key, info);
  for (const line of text.split("\n")) if (DOMRX.test(line) && !/^\s*(\/\/|\*)/.test(line)) info.dom.push(line.trim().slice(0, 110));
  // identifiers used in node
  const imps = importsOf(f);
  const ids = new Set();
  const regProps = [];
  let prev = null, prev2 = null;
  for (const t of acorn.tokenizer(text, { ecmaVersion: "latest", sourceType: "module" })) {
    if (t.type.label === "name") {
      if (!(prev && prev.type.label === ".")) ids.add(t.value);
      else if (prev2 && prev2.type.label === "name" && prev2.value === "REG") regProps.push(t.value);
    }
    prev2 = prev; prev = t;
  }
  for (const id of ids) {
    if (imps.has(id)) visit(imps.get(id), id, key);
    else if (topDeclOf(f, id) && id !== name) visit(f, id, key);
  }
  for (const p of regProps) if (byName.has(p)) visit(byName.get(p), p, key);
}
for (const root of process.argv.slice(2)) { const [f, n] = root.split("#"); visit(f, n); }
const perFile = {};
for (const i of seen.values()) (perFile[i.f] ||= []).push(i);
for (const [f, list] of Object.entries(perFile)) {
  const dom = list.filter((i) => i.dom.length);
  console.log(`${f}: ${list.length} names, ${list.reduce((a, i) => a + i.lines, 0)} lines, with DOM: ${dom.map((i) => i.name).join(", ")}`);
}
if (process.env.V) for (const i of seen.values()) if (i.dom.length) console.log("  DOM", i.f, i.name, "\n     " + i.dom.join("\n     "));

if (process.env.WHY) for (const target of process.env.WHY.split(",")) {
  const k = [...seen.keys()].find((x) => x.endsWith("#" + target));
  const chain = []; let c = k; while (c) { chain.push(c); c = parentOf.get(c); }
  console.log("WHY", chain.join(" <- "));
}
if (process.env.LIST) for (const f of process.env.LIST.split(",")) console.log("LIST", f, (perFile[f] || []).map((i) => i.name).join(" "));
