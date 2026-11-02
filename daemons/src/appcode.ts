// Loads one of the app's plain modules (app/src/<name>.ts) so a check can run the very
// code the browser runs - the transactions it builds (tx.ts), the practice wallet
// (wallet.ts) - instead of a copy of it.
//
// Why not a plain import: the app is its own package of browser modules, and the tools
// the tests and daemons run under refuse to load those directly. So the file is read,
// turned into plain JavaScript by the TypeScript compiler already used everywhere here,
// and run with this side's own libraries. Only for modules with no page or network in
// them; one that imports another such app file ("./math") gets it loaded the same way (75H).

import * as fs from "fs";
import * as path from "path";
import * as ts from "typescript";

const APP_SRC = path.join(__dirname, "..", "..", "app", "src");
const loaded = new Map<string, any>();

export function appModule(name: string): any {
  if (!loaded.has(name)) {
    const source = fs.readFileSync(path.join(APP_SRC, `${name}.ts`), "utf8");
    const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
    const mod = { exports: {} as any };
    const appRequire = (spec: string) => (spec.startsWith("./") ? appModule(spec.slice(2)) : require(spec));
    new Function("exports", "require", "module", js)(mod.exports, appRequire, mod);
    loaded.set(name, mod.exports);
  }
  return loaded.get(name);
}
