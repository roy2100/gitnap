import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

export interface Diagnostic {
  file: string;
  line: number;
  column: number;
  snippet: string;
  message: string;
}

function isFunctionBoundary(node: ts.Node): boolean {
  return (
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node)
  );
}

function isJsxBoundary(node: ts.Node): boolean {
  return (
    ts.isJsxElement(node) ||
    ts.isJsxSelfClosingElement(node) ||
    ts.isJsxFragment(node)
  );
}

export function checkSource(src: string, file = "<memory>.tsx"): Diagnostic[] {
  const sourceFile = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const diagnostics: Diagnostic[] = [];

  function scanTopLevelExpr(node: ts.Node, exprText: string): void {
    if (isFunctionBoundary(node) || isJsxBoundary(node)) return;

    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "get" &&
      node.arguments.length === 0
    ) {
      const pos = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      diagnostics.push({
        file,
        line: pos.line + 1,
        column: pos.character + 1,
        snippet: `{${exprText}}`,
        message: "Bare `.get()` in JSX will not update. Use `{sig}` or `{() => ...}`.",
      });
      return;
    }

    ts.forEachChild(node, (child) => scanTopLevelExpr(child, exprText));
  }

  function visit(node: ts.Node): void {
    if (ts.isJsxExpression(node) && node.expression) {
      scanTopLevelExpr(node.expression, node.expression.getText(sourceFile).trim());
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return diagnostics;
}

function collectTsx(target: string, out: string[]): void {
  const st = fs.statSync(target);
  if (st.isFile() && target.endsWith(".tsx")) out.push(target);
  else if (st.isDirectory()) {
    for (const e of fs.readdirSync(target)) {
      if (e !== "node_modules" && e !== "dist") collectTsx(path.join(target, e), out);
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const files: string[] = [];
  const targets = process.argv.slice(2).length ? process.argv.slice(2) : ["src", "examples"];
  for (const t of targets) if (fs.existsSync(t)) collectTsx(t, files);
  const all = files.flatMap((f) => checkSource(fs.readFileSync(f, "utf8"), f));
  for (const d of all) {
    console.error(`${d.file}:${d.line}:${d.column} - ${d.message}\n  ${d.snippet}`);
  }
  process.exit(all.length > 0 ? 1 : 0);
}
