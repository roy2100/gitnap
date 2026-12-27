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

function unwrapParens(node: ts.Expression): ts.Expression {
  let cur = node;
  while (ts.isParenthesizedExpression(cur)) {
    cur = cur.expression;
  }
  return cur;
}

export function checkSource(src: string, file = "<memory>.tsx"): Diagnostic[] {
  const sourceFile = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const diagnostics: Diagnostic[] = [];

  function scanTopLevelExpr(node: ts.Node, exprText: string): void {
    if (isJsxBoundary(node)) return;

    // Immediately-invoked function expressions (IIFEs) execute eagerly on mount,
    // so scan inside their body instead of treating them as deferred thunks.
    if (ts.isCallExpression(node)) {
      const callee = unwrapParens(node.expression);
      if (ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)) {
        scanTopLevelExpr(callee.body, exprText);
        for (const arg of node.arguments) {
          scanTopLevelExpr(arg, exprText);
        }
        return;
      }
    }

    if (isFunctionBoundary(node)) return;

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

    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "read" &&
      node.arguments.length === 1
    ) {
      const pos = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      diagnostics.push({
        file,
        line: pos.line + 1,
        column: pos.character + 1,
        snippet: `{${exprText}}`,
        message: "Bare `read()` in JSX will not update. Use `{sig}` or `{() => read(...)}`.",
      });
      return;
    }

    ts.forEachChild(node, (child) => scanTopLevelExpr(child, exprText));
  }

  function visit(node: ts.Node, inReactiveThunk: boolean): void {
    if (ts.isJsxExpression(node) && node.expression) {
      const expr = node.expression;
      const parentAttr = ts.isJsxAttribute(node.parent) ? node.parent : null;
      const attrName = parentAttr ? parentAttr.name.getText(sourceFile) : "";
      const isEventOrRef =
        attrName === "ref" || (attrName.startsWith("on") && attrName.length > 2);

      if (!inReactiveThunk) {
        scanTopLevelExpr(expr, expr.getText(sourceFile).trim());
      }

      const unwrapped = unwrapParens(expr);
      if (
        !isEventOrRef &&
        (ts.isArrowFunction(unwrapped) || ts.isFunctionExpression(unwrapped)) &&
        unwrapped.parameters.length === 0
      ) {
        visit(unwrapped.body, true);
        return;
      }
    }

    if (ts.isJsxSpreadAttribute(node)) {
      if (!inReactiveThunk) {
        scanTopLevelExpr(node.expression, node.expression.getText(sourceFile).trim());
      }
    }

    // Any nested non-IIFE function boundary resets inReactiveThunk unless it's
    // explicitly entered as a zero-arg JSX reactive thunk above.
    if (isFunctionBoundary(node)) {
      ts.forEachChild(node, (child) => visit(child, false));
      return;
    }

    ts.forEachChild(node, (child) => visit(child, inReactiveThunk));
  }

  visit(sourceFile, false);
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
