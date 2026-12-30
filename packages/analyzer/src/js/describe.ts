import { ts } from 'ts-morph';
import { calleeName, isFunctionNode, isInlineFunction, skipOuter } from './units.js';

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Connections and dependency bags say nothing about the data being passed. */
const PLUMBING = /^(?:(?:\w+\.)*(?:db|pool|prisma|tx|trx|conn|connection)|client|deps|dependencies|undefined|null|this)$/;

export function describeValue(expr: ts.Expression): string {
  const e = skipOuter(expr);
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return clip(flat(e.getText()).replace(/^this\./, ''), 32);
  if (ts.isObjectLiteralExpression(e)) {
    const keys = e.properties.map((p) => (ts.isSpreadAssignment(p) ? `…${p.expression.getText()}` : (p.name?.getText() ?? '')));
    return keys.length ? `{ ${keys.slice(0, 3).join(', ')}${keys.length > 3 ? ', …' : ''} }` : '{}';
  }
  if (ts.isArrayLiteralExpression(e)) return e.elements.length ? `[${describeValue(e.elements[0]!)}${e.elements.length > 1 ? ', …' : ''}]` : '[]';
  if (ts.isCallExpression(e)) return `${calleeName(e) || 'fn'}()`;
  if (ts.isNewExpression(e)) return `new ${clip(e.expression.getText(), 24)}`;
  if (ts.isSpreadElement(e)) return `…${describeValue(e.expression)}`;
  if (ts.isJsxElement(e) || ts.isJsxSelfClosingElement(e) || ts.isJsxFragment(e)) return 'JSX';
  return clip(flat(e.getText()), 32);
}

/** The variable names handed to a call, for edge labels. */
export function describeArgs(args: readonly ts.Expression[]): string {
  const parts: string[] = [];
  for (const arg of args) {
    const e = skipOuter(arg);
    if (isInlineFunction(e) || ts.isLiteralExpression(e) || PLUMBING.test(e.getText())) continue;
    if (e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword) continue;
    parts.push(describeValue(e));
  }
  return clip(parts.slice(0, 3).join(', ') + (parts.length > 3 ? ', …' : ''), 44);
}

/** What comes back: return values, plus `res.json(...)` style responses. */
export function describeReturns(fn: ts.Node): string[] {
  const found = new Set<string>();
  const body = (fn as ts.FunctionLikeDeclaration).body;
  if (!body) return [];
  const response = (call: ts.CallExpression) => {
    if (!ts.isPropertyAccessExpression(call.expression) || !/^(?:json|send|redirect|render)$/.test(call.expression.name.text)) return false;
    let status = '';
    let receiver = skipOuter(call.expression.expression);
    if (ts.isCallExpression(receiver) && calleeName(receiver) === 'status') {
      status = `${receiver.arguments[0]?.getText() ?? ''} `;
      receiver = skipOuter((receiver.expression as ts.PropertyAccessExpression).expression);
    }
    if (!/^(?:res|reply|response|c|ctx|NextResponse|Response)$/.test(receiver.getText())) return false;
    const arg = call.arguments[0];
    found.add(`${status}${arg ? describeValue(arg) : call.expression.name.text}`.trim());
    return true;
  };
  const visit = (n: ts.Node) => {
    if (isFunctionNode(n)) return;
    if (ts.isCallExpression(n) && response(n)) return;
    if (ts.isReturnStatement(n) && n.expression) {
      const e = skipOuter(n.expression);
      if (!(ts.isCallExpression(e) && response(e))) found.add(describeValue(e));
      if (ts.isCallExpression(e)) return;
    }
    ts.forEachChild(n, visit);
  };
  if (ts.isBlock(body)) visit(body);
  else {
    const e = skipOuter(body as ts.Expression);
    if (!(ts.isCallExpression(e) && response(e))) found.add(describeValue(e));
  }
  return [...found].slice(0, 6);
}

/** Request fields a handler reads. */
export function describeInputs(fn: ts.Node): string[] {
  const found = new Set<string>();
  const visit = (n: ts.Node) => {
    if (ts.isPropertyAccessExpression(n)) {
      const m = /^(?:req|request|ctx\.request|ctx|c\.req)\??\.(\w+)(?:\??\.(\w+))?/.exec(flat(n.getText()));
      if (m && /^(?:body|params|query|headers|cookies|file|files|user|session)$/.test(m[1]!)) {
        const keep = m[2] && !/^(?:get|forEach|map|filter|toString|length|find)$/.test(m[2]);
        found.add(keep ? `req.${m[1]}.${m[2]}` : `req.${m[1]}`);
        return;
      }
      if (m && /^(?:json|formData|text|nextUrl)$/.test(m[1]!)) {
        found.add(m[1] === 'nextUrl' ? 'req.query' : 'req.body');
        return;
      }
    }
    if (ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) && n.initializer) {
      const m = /^req(?:uest)?\.(body|params|query|headers|cookies)$/.exec(skipOuter(n.initializer).getText());
      if (m) {
        for (const e of n.name.elements) found.add(`req.${m[1]}.${(e.propertyName ?? e.name).getText()}`);
        return;
      }
    }
    ts.forEachChild(n, visit);
  };
  const body = (fn as ts.FunctionLikeDeclaration).body;
  if (body) visit(body);
  return [...found].slice(0, 12);
}

export function returnTypeOf(fn: ts.Node): string | undefined {
  const type = (fn as ts.FunctionLikeDeclaration).type ?? ts.getJSDocReturnType(fn);
  return type && clip(flat(type.getText()), 80);
}

export function paramsOf(fn: ts.Node): string[] {
  return (fn as ts.FunctionLikeDeclaration).parameters.map((p) => {
    const type = p.type && ts.isParameter(p) ? `: ${flat(p.type.getText())}` : '';
    const name = ts.isIdentifier(p.name) ? p.name.text : flat(p.name.getText());
    return clip(`${p.dotDotDotToken ? '...' : ''}${name}${type}`, 70);
  });
}

export { clip, flat };
