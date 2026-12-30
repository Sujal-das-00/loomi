import path from 'node:path';
import { ts } from 'ts-morph';
import type { Risk } from '../schema.js';
import type { Bodies, LoopInfo } from './body.js';
import type { JsProgram } from './program.js';
import type { Route } from './routes.js';
import { calleeName, isTestFile, requireTarget, skipOuter, type Unit, type Units } from './units.js';

const lineOf = (node: ts.Node, end = false) =>
  node.getSourceFile().getLineAndCharacterOfPosition(end ? node.end : node.getStart()).line + 1;

// ---- N_PLUS_ONE_LOOP ----------------------------------------------------------------

/** Finds queries and HTTP calls that run once per iteration, directly or through a helper. */
export function nPlusOne(bodies: Bodies): Map<LoopInfo, Risk[]> {
  const found = new Map<LoopInfo, Risk[]>();
  const report = (loop: LoopInfo, node: ts.Node, message: string) => {
    if (loop.deliberate) return;
    const list = found.get(loop) ?? [];
    const risk: Risk = { code: 'N_PLUS_ONE_LOOP', message, startLine: lineOf(node), endLine: lineOf(node, true) };
    if (!list.some((r) => r.startLine === risk.startLine && r.message === message)) list.push(risk);
    found.set(loop, list);
  };

  const touches = new Map<Unit, string>();
  for (const { from, effect, loop } of bodies.effects) {
    const what =
      effect.kind === 'db'
        ? `${effect.op === 'write' ? 'writes to' : 'queries'} ${effect.label}`
        : `sends a request to ${effect.label}`;
    if (!touches.has(from)) touches.set(from, what);
    if (loop) {
      const fix =
        effect.kind === 'external_api'
          ? 'Send one batched request if the service allows it.'
          : effect.op === 'write'
            ? 'Write all rows in one statement instead.'
            : 'Fetch all rows in one query before the loop.';
      report(loop, effect.node, `This loop ${what} on every iteration. ${fix}`);
    }
  }

  // Layered code hides the query behind a service or repository call.
  const direct = new Map<Unit, Unit[]>();
  for (const c of bodies.calls) {
    if (c.via !== 'call' || c.inferred) continue;
    const list = direct.get(c.from);
    if (list) list.push(c.to);
    else direct.set(c.from, [c.to]);
  }
  const reach = (unit: Unit, depth: number, seen: Set<Unit>): string | undefined => {
    if (seen.has(unit)) return undefined;
    seen.add(unit);
    const own = touches.get(unit);
    if (own || depth === 0) return own;
    for (const next of direct.get(unit) ?? []) {
      const hit = reach(next, depth - 1, seen);
      if (hit) return hit;
    }
    return undefined;
  };
  for (const c of bodies.calls) {
    if (!c.loop || c.inferred || c.via === 'render' || c.via === 'new' || c.to === c.from) continue;
    const what = reach(c.to, 3, new Set());
    if (what) report(c.loop, c.node, `This loop calls ${c.to.name}() on every iteration, and that ${what}.`);
  }
  return found;
}

// ---- UNHANDLED_ASYNC ----------------------------------------------------------------

/** Express 4 does not catch rejected promises; Express 5, Fastify, Hono, Koa and Next do. */
function catchesRejections(route: Route, program: JsProgram, patched: boolean): boolean {
  if (route.framework !== 'express' || patched) return true;
  const file = route.node.getSourceFile().fileName;
  for (const pkg of program.packages) {
    if (!file.startsWith(pkg.dir + path.sep)) continue;
    const range = { ...pkg.json.devDependencies, ...pkg.json.dependencies }.express;
    if (typeof range === 'string') return Number(/\d+/.exec(range)?.[0] ?? 4) >= 5;
  }
  return false;
}

function isCaught(node: ts.Node, fn: ts.Node): boolean {
  // `await load().catch(...)` and `load().catch(...)`
  let expr: ts.Node = ts.isAwaitExpression(node) ? skipOuter(node.expression) : node;
  while (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression)) {
    const name = expr.expression.name.text;
    if (name === 'catch' || (name === 'then' && expr.arguments.length > 1)) return true;
    expr = expr.expression.expression;
  }
  for (let child = node, p = node.parent; p && child !== fn; child = p, p = p.parent) {
    if (ts.isTryStatement(p) && p.catchClause && child === p.tryBlock) return true;
    if (ts.isPropertyAccessExpression(p) && p.name.text === 'catch') return true;
  }
  return false;
}

export function unhandledAsync(routes: Route[], units: Units, program: JsProgram): Map<Unit, Risk[]> {
  const found = new Map<Unit, Risk[]>();
  const patched = program.files.some((f) => /['"]express-async-errors['"]/.test(f.text));
  for (const route of routes) {
    const unit = route.handler?.unit;
    if (!unit?.fn || found.has(unit)) continue;
    const fn = unit.fn;
    const safe = !!route.wrappedBy || !!unit.wrappedBy || catchesRejections(route, program, patched);
    const risks: Risk[] = [];
    const visit = (n: ts.Node) => {
      if (n !== fn && ts.isFunctionLike(n)) {
        if (units.at(n)) return;
      }
      if (!safe && ts.isAwaitExpression(n) && !isCaught(n, fn) && !risks.length) {
        risks.push({
          code: 'UNHANDLED_ASYNC',
          message: 'If this await fails, Express 4 never sends a response and the request hangs. Wrap it in try/catch.',
          startLine: lineOf(n),
          endLine: lineOf(n, true),
        });
      }
      if (ts.isExpressionStatement(n) && ts.isCallExpression(n.expression)) {
        const target = units.resolve(n.expression.expression);
        if (target?.async && !isCaught(n.expression, fn)) {
          risks.push({
            code: 'UNHANDLED_ASYNC',
            message: `${target.name}() is async but is not awaited here, so its errors are lost.`,
            startLine: lineOf(n),
            endLine: lineOf(n, true),
          });
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(fn);
    if (risks.length) found.set(unit, risks);
  }
  return found;
}

// ---- DEAD_FUNCTION --------------------------------------------------------------------

const FRAMEWORK_FILE =
  /(?:^|\/)(?:pages\/.*|routes\/.*\+.*|migrations?\/.*|seeders?\/.*|(?:page|layout|loading|error|global-error|not-found|template|default|route|middleware|proxy|instrumentation|sitemap|robots|manifest|icon|apple-icon|opengraph-image|twitter-image)\.[jt]sx?|.*\.config\.[cm]?[jt]s|.*\.stories\.[jt]sx?|gulpfile\.[cm]?js)$/;
const FRAMEWORK_NAME =
  /^(?:constructor|handler|loader|action|meta|headers|links|toString|toJSON|valueOf|render|getServerSideProps|getStaticProps|getStaticPaths|getInitialProps|generateMetadata|generateStaticParams)$/;

/**
 * Flags functions nothing refers to. Any mention that could be this function counts as
 * use, because a false alarm here costs more trust than a miss.
 */
export function deadFunctions(
  units: Units,
  program: JsProgram,
  routes: Route[],
  mounted: Set<Unit>,
  templates: string[],
): Set<Unit> {
  const candidates = new Map<string, Unit[]>();
  const used = new Set<Unit>(mounted);
  for (const unit of units.all) {
    if (!unit.fn || unit.isTest || isExempt(unit)) used.add(unit);
    else {
      const list = candidates.get(unit.simpleName);
      if (list) list.push(unit);
      else candidates.set(unit.simpleName, [unit]);
    }
  }
  for (const route of routes) {
    for (const stop of [...route.middleware, route.handler]) if (stop?.unit) used.add(stop.unit);
  }
  for (const text of templates) {
    for (const word of new Set(text.match(/[A-Za-z_$][\w$]*/g))) for (const u of candidates.get(word) ?? []) used.add(u);
  }
  markPublicApi(units, program, used);

  const inside = (node: ts.Node, unit: Unit) =>
    node.getSourceFile().fileName === unit.file && node.pos >= unit.range.pos && node.end <= unit.range.end;
  const markDefault = (specifier: string, from: string) => {
    const file = program.resolveModule(specifier, from);
    if (file) for (const u of units.all) if (u.file === file && u.isDefault) used.add(u);
  };

  for (const file of program.files) {
    // Default and renamed imports are used under a different name in this file.
    const aliases = new Map<string, Unit>();
    const visit = (node: ts.Node) => {
      if (ts.isImportClause(node) && node.name) alias(node.name);
      if (ts.isImportSpecifier(node)) {
        if (node.propertyName) alias(node.name);
        return;
      }
      if (ts.isExportSpecifier(node)) {
        const unit = (node.propertyName || node.parent.parent.moduleSpecifier) && units.resolve(node.name as ts.Identifier);
        if (unit && (node.propertyName || unit.isDefault)) used.add(unit);
        return;
      }
      if (ts.isCallExpression(node)) {
        const target = requireTarget(node);
        if (target) markDefault(target, file.fileName);
      }
      if (ts.isStringLiteralLike(node)) {
        for (const u of candidates.get(node.text) ?? []) if (!inside(node, u)) used.add(u);
      }
      if (ts.isIdentifier(node)) identifier(node);
      ts.forEachChild(node, visit);
    };
    const alias = (name: ts.Identifier) => {
      const unit = units.resolve(name);
      if (unit) aliases.set(name.text, unit);
    };
    const identifier = (node: ts.Identifier) => {
      const parent = node.parent;
      if (ts.isImportClause(parent) || ts.isNamespaceImport(parent)) return;
      const renamed = aliases.get(node.text);
      if (renamed && !inside(node, renamed)) used.add(renamed);
      const list = candidates.get(node.text);
      if (!list || list.every((u) => used.has(u))) return;
      if ((ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent)) && parent.name === node) return;
      const target = ts.isShorthandPropertyAssignment(parent)
        ? resolveShorthand(parent)
        : units.resolve(ts.isPropertyAccessExpression(parent) && parent.name === node ? parent : node);
      for (const unit of list) {
        if (used.has(unit) || node === unit.nameNode || inside(node, unit)) continue;
        // Known to be some other function: not a use of this one.
        if (target && target !== unit) continue;
        if (!target && isLocalValue(node)) continue;
        used.add(unit);
      }
    };
    const resolveShorthand = (p: ts.ShorthandPropertyAssignment) => {
      const symbol = units.shorthandValue(p);
      return symbol && units.fromSymbol(symbol);
    };
    /** A plain variable that happens to share the name. */
    const isLocalValue = (node: ts.Identifier) => {
      if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) return false;
      const decl = units.symbol(node)?.declarations?.[0];
      return !!decl && (ts.isParameter(decl) || (ts.isVariableDeclaration(decl) && !isLoaded(decl)));
    };
    visit(file);
  }

  const dead = new Set<Unit>();
  for (const list of candidates.values()) for (const u of list) if (!used.has(u)) dead.add(u);
  return dead;

  function isExempt(unit: Unit): boolean {
    // `img.onload = () => {}` is called by the browser.
    if (/^on[a-z]+$/.test(unit.simpleName) && unit.nameNode && ts.isPropertyAccessExpression(unit.nameNode.parent)) return true;
    if (FRAMEWORK_NAME.test(unit.simpleName) || (unit.exported && FRAMEWORK_FILE.test(unit.rel))) return true;
    if (unit.isDefault && /(?:^|\/)(?:api|functions|scripts|bin|workers?)\//.test(unit.rel)) return true;
    if (ts.isGetAccessorDeclaration(unit.fn!) || ts.isSetAccessorDeclaration(unit.fn!)) return true;
    // Objects are often handed over whole, so a missing `.name` proves nothing.
    if (unit.owner === 'returned-object') return true;
    if (unit.owner === 'object') return !unit.container || escapes(unit.container);
    if (unit.owner === 'class') {
      const member = ts.isClassLike(unit.fn!.parent) ? unit.fn! : unit.range;
      const cls = member.parent as ts.ClassLikeDeclaration;
      // The base class, interface or decorator may be what calls it.
      return !!cls.heritageClauses?.length || hasDecorator(cls) || hasDecorator(member);
    }
    return false;
  }

  function escapes(container: ts.VariableDeclaration): boolean {
    const name = (container.name as ts.Identifier).text;
    let found = false;
    const visit = (n: ts.Node) => {
      if (found) return;
      if (ts.isIdentifier(n) && n.text === name && n !== container.name) {
        const p = n.parent;
        const plain = ts.isPropertyAccessExpression(p) && p.expression === n;
        const passing = ts.isImportSpecifier(p) || ts.isExportSpecifier(p) || ts.isImportClause(p);
        const isKey = ts.isPropertyAccessExpression(p) && p.name === n;
        if (!plain && !passing && !isKey) found = true;
      }
      ts.forEachChild(n, visit);
    };
    if (container.initializer && !ts.isObjectLiteralExpression(skipOuter(container.initializer))) return true;
    for (const f of program.files) if (f.text.includes(name)) visit(f);
    return found;
  }
}

const isLoaded = (decl: ts.VariableDeclaration) =>
  !!decl.initializer && ts.isCallExpression(decl.initializer) && calleeName(decl.initializer) === 'require';

const hasDecorator = (node: ts.Node) => ts.canHaveDecorators(node) && !!ts.getDecorators(node)?.length;

/** Whatever a package exports may be used by code outside this folder. */
function markPublicApi(units: Units, program: JsProgram, used: Set<Unit>) {
  const strings = (value: unknown): string[] =>
    typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
  for (const { dir, json } of program.packages) {
    const entries = [json.main, json.module, json.browser, json.exports, json.bin].flatMap(strings);
    for (const entry of entries) {
      const from = path.join(dir, 'package.json');
      const rel = `./${entry.replace(/^\.\//, '')}`;
      const file =
        program.resolveModule(rel, from) ??
        program.resolveModule(rel.replace(/^\.\/(?:dist|build|lib)\/(?:esm\/|cjs\/)?/, './src/'), from);
      const sf = file && program.files.find((f) => f.fileName === file);
      const module = sf && (sf as ts.SourceFile & { symbol?: ts.Symbol }).symbol;
      if (!module || isTestFile(units.rel(sf.fileName))) continue;
      for (const symbol of program.checker.getExportsOfModule(module)) {
        const real = symbol.flags & ts.SymbolFlags.Alias ? program.checker.getAliasedSymbol(symbol) : symbol;
        const unit = units.fromSymbol(real);
        if (unit) used.add(unit);
        const cls = real.declarations?.find(ts.isClassLike);
        for (const m of cls?.members ?? []) {
          const method = units.at(m);
          if (method) used.add(method);
        }
      }
    }
  }
}
