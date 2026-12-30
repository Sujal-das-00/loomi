import { ts } from 'ts-morph';
import type { JsProgram } from './program.js';
import { textOf } from './effects.js';
import { isFunctionNode, isInlineFunction, isTestFile, skipOuter, type Unit, type Units } from './units.js';

/** One stop on a request's way to the handler. */
export interface Stop {
  unit?: Unit;
  label: string;
  /** What it was configured with, e.g. `createOrderSchema`. */
  args: string;
  node: ts.Node;
  /** Mounted with `use` and imported from npm: listed, not drawn. */
  global: boolean;
}

export interface Route {
  method: string;
  path: string;
  framework: string;
  node: ts.Node;
  middleware: Stop[];
  handler?: Stop;
  wrappedBy?: string;
}

const VERBS = new Set(['get', 'post', 'put', 'patch', 'delete', 'del', 'options', 'head', 'all']);
const ROUTER_CALL = /(?:^|\.)(?:Router|express|[fF]astify|Hono|OpenAPIHono|polka|KoaRouter|Koa)$/;
const ROUTER_PARAM = /^(?:app|router|server|fastify|instance|routes?|r)$/i;
const FASTIFY_HOOKS = new Set(['onRequest', 'preParsing', 'preValidation', 'preHandler']);

type RouterKey = ts.Node;
type Op =
  | { kind: 'use'; path: string; items: ts.Expression[]; node: ts.CallExpression }
  | { kind: 'route'; method: string; paths: string[]; middleware: ts.Expression[]; handler: ts.Expression; node: ts.Node }
  | { kind: 'mount'; path: string; target: RouterKey; node: ts.Node };

interface Active {
  path: string;
  stop: Stop;
}

const joinPath = (a: string, b: string) => {
  const joined = `/${a}/${b}`.replace(/\/{2,}/g, '/').replace(/\/$/, '');
  return joined || '/';
};

export const covers = (scope: string, target: string) => {
  const base = scope.replace(/\/?\*.*$/, ''); // Hono writes `use('/api/*')`.
  return base === '' || base === '/' || target === base || target.startsWith(`${base}/`);
};

export class Routes {
  readonly routes: Route[] = [];
  /** Every function mounted on a router, even when no route ends up behind it. */
  readonly mountedUnits = new Set<Unit>();
  /** Express error middleware, with the path it covers. */
  readonly errorHandlers: { path: string; unit: Unit }[] = [];
  /** Calls such as `router.get(...)` and their direct arguments: wiring, not data flow. */
  readonly wiring = new Set<ts.Node>();
  /** Routes whose path is only known at runtime. */
  readonly dynamic: ts.Node[] = [];
  private readonly ops = new Map<RouterKey, Op[]>();
  private readonly mounted = new Set<RouterKey>();
  private readonly frameworks = new Map<RouterKey, string>();
  private readonly returned = new Map<Unit, RouterKey | null>();

  constructor(
    private readonly program: JsProgram,
    private readonly units: Units,
    private readonly describeArgs: (args: readonly ts.Expression[]) => string,
  ) {
    for (const file of program.files) {
      if (!isTestFile(units.rel(file.fileName))) this.visit(file);
    }
    for (const ops of this.ops.values()) {
      for (const op of ops) {
        for (const item of op.kind === 'use' ? op.items : []) {
          const router = this.routerOf(item);
          if (router) this.mounted.add(router);
        }
      }
    }
    for (const key of this.ops.keys()) {
      if (!this.mounted.has(key)) this.emit(key, '', [], this.frameworks.get(key), new Set());
    }
    for (const file of program.files) this.nextRoutes(file);
    this.routes.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  }

  // ---- Which router is this? ----------------------------------------------------

  private routerOf(expr: ts.Expression, depth = 0): RouterKey | undefined {
    if (depth > 8) return undefined;
    const e = skipOuter(expr);
    if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) {
      const symbol = this.units.symbol(e);
      return symbol && this.routerFromSymbol(symbol, depth + 1);
    }
    if (ts.isNewExpression(e) || ts.isCallExpression(e)) {
      const callee = e.expression.getText();
      if (ROUTER_CALL.test(callee)) {
        const unit = this.units.resolve(e.expression);
        if (!unit) {
          this.frameworks.set(e, this.frameworkOf(e, callee));
          return e;
        }
      }
      if (ts.isNewExpression(e)) return undefined;
      const target = this.units.resolve(e.expression);
      if (target) return this.returnedRouter(target, depth + 1);
      // `new Hono().get(...).post(...)` evaluates to the router itself.
      if (ts.isPropertyAccessExpression(e.expression) && (VERBS.has(e.expression.name.text) || e.expression.name.text === 'use')) {
        return this.routerOf(e.expression.expression, depth + 1);
      }
      const loaded = ts.isIdentifier(e.expression) && e.expression.text === 'require' ? e.arguments[0] : undefined;
      if (loaded) {
        const module = this.units.symbol(loaded);
        return module && this.routerFromModule(module, depth + 1);
      }
    }
    return undefined;
  }

  private routerFromModule(module: ts.Symbol, depth: number): RouterKey | undefined {
    const exported = module.exports?.get('export=' as ts.__String) ?? module.exports?.get('default' as ts.__String);
    return this.routerFromSymbol(exported ?? module, depth);
  }

  private routerFromSymbol(symbol: ts.Symbol, depth: number): RouterKey | undefined {
    if (depth > 8) return undefined;
    for (const decl of symbol.declarations ?? []) {
      let found: RouterKey | undefined;
      if (ts.isVariableDeclaration(decl) || ts.isPropertyDeclaration(decl) || ts.isPropertyAssignment(decl)) {
        if (decl.initializer) found = this.routerOf(decl.initializer, depth + 1);
        else if (ts.isPropertyDeclaration(decl) && ROUTER_PARAM.test(decl.name.getText())) found = decl;
      } else if (ts.isShorthandPropertyAssignment(decl)) {
        const value = this.units.shorthandValue(decl);
        found = value && this.routerFromSymbol(value, depth + 1);
      } else if (ts.isExportAssignment(decl)) found = this.routerOf(decl.expression, depth + 1);
      else if (ts.isSourceFile(decl)) {
        const s = decl as ts.SourceFile & { symbol?: ts.Symbol };
        const exported = s.symbol?.exports?.get('export=' as ts.__String) ?? s.symbol?.exports?.get('default' as ts.__String);
        found = exported && exported !== symbol ? this.routerFromSymbol(exported, depth + 1) : undefined;
      } else if (ts.isParameter(decl) && ts.isIdentifier(decl.name)) {
        if (ROUTER_PARAM.test(decl.name.text)) found = decl;
      } else if (ts.isBindingElement(decl) && ts.isIdentifier(decl.name)) {
        const property = this.units.boundProperty(decl);
        found = property && this.routerFromSymbol(property, depth + 1);
        if (!found && ROUTER_PARAM.test(decl.name.text)) found = decl;
      } else {
        const assignment = ts.isBinaryExpression(decl) ? decl : decl.parent;
        if (assignment && ts.isBinaryExpression(assignment)) found = this.routerOf(assignment.right, depth + 1);
      }
      if (found) return found;
    }
    return undefined;
  }

  private returnedRouter(unit: Unit, depth: number): RouterKey | undefined {
    const known = this.returned.get(unit);
    if (known !== undefined) return known ?? undefined;
    this.returned.set(unit, null);
    let found: RouterKey | undefined;
    const body = unit.fn && 'body' in unit.fn ? unit.fn.body : undefined;
    if (body && !ts.isBlock(body)) found = this.routerOf(body as ts.Expression, depth);
    else if (body) {
      const visit = (n: ts.Node) => {
        if (found || isFunctionNode(n)) return;
        if (ts.isReturnStatement(n) && n.expression) found = this.routerOf(n.expression, depth);
        ts.forEachChild(n, visit);
      };
      visit(body);
    }
    this.returned.set(unit, found ?? null);
    return found;
  }

  private frameworkOf(ctor: ts.CallExpression | ts.NewExpression, callee: string): string {
    const pkg = this.units.packageOf(ctor.expression) ?? callee;
    if (/fastify/i.test(pkg)) return 'fastify';
    if (/hono/i.test(pkg)) return 'hono';
    if (/koa/i.test(pkg)) return 'koa';
    return 'express';
  }

  // ---- Reading route registrations ------------------------------------------------

  private push(router: RouterKey, op: Op) {
    const list = this.ops.get(router);
    if (list) list.push(op);
    else this.ops.set(router, [op]);
    if (op.kind === 'mount') this.mounted.add(op.target);
  }

  private visit(node: ts.Node) {
    // Children first, so chained calls register in the order they run.
    ts.forEachChild(node, (child) => this.visit(child));
    if (!ts.isCallExpression(node)) return;
    if (ts.isPropertyAccessExpression(node.expression)) this.registration(node, node.expression);
    this.handedOver(node);
  }

  private registration(call: ts.CallExpression, callee: ts.PropertyAccessExpression) {
    const name = callee.name.text;
    const args = call.arguments;
    if (!args.length) return;

    if (VERBS.has(name)) {
      const receiver = skipOuter(callee.expression);
      // router.route('/x').get(a).post(b)
      let chained = receiver;
      while (ts.isCallExpression(chained) && ts.isPropertyAccessExpression(chained.expression)) {
        const link = chained.expression;
        if (link.name.text === 'route' && chained.arguments.length === 1) {
          const router = this.routerOf(link.expression);
          const paths = this.paths(chained.arguments[0]!);
          if (router && paths) this.route(router, name, paths, [...args], call);
          return;
        }
        if (!VERBS.has(link.name.text)) break;
        chained = skipOuter(link.expression);
      }
      if (args.length < 2) return;
      const paths = this.paths(args[0]!);
      const last = skipOuter(args[args.length - 1]!);
      if (ts.isStringLiteralLike(last)) return;
      const router = this.routerOf(receiver);
      if (!router) return;
      if (!paths) {
        if (!ts.isStringLiteralLike(skipOuter(args[0]!)) && (!ts.isParameter(router) || ts.isArrowFunction(last) || ts.isFunctionExpression(last))) this.dynamic.push(call);
        return;
      }
      // A parameter called `app` might be an HTTP client; only trust route-shaped calls.
      if (ts.isParameter(router) && ts.isObjectLiteralExpression(last)) return;
      this.route(router, name, paths, args.slice(1), call);
      return;
    }

    if (name === 'use') {
      const router = this.routerOf(callee.expression);
      if (!router) return;
      const path = args.length > 1 ? this.paths(args[0]!) : undefined;
      const items = (path ? args.slice(1) : [...args]).flatMap((a) => {
        const e = skipOuter(a);
        return ts.isArrayLiteralExpression(e) ? [...e.elements] : this.eachOf(e);
      });
      this.wire(call, [...args, ...items]);
      for (const prefix of path ?? ['']) this.push(router, { kind: 'use', path: prefix, items, node: call });
      return;
    }

    if (name === 'route' && args.length === 2) {
      // Hono: app.route('/orders', orders)
      const router = this.routerOf(callee.expression);
      const paths = this.paths(args[0]!);
      if (!router || !paths) return;
      for (const item of this.eachOf(args[1]!)) {
        const target = this.routerOf(item);
        if (!target) continue;
        this.wire(call, [...args, item]);
        this.push(router, { kind: 'mount', path: paths[0]!, target, node: call });
      }
      return;
    }

    if (name === 'route' && args.length === 1) this.routeObject(call, callee);
    if (name === 'register') this.plugin(call, callee);
    if (name === 'addHook' && args.length === 2) {
      const hook = textOf(args[0], this.units);
      const router = hook && FASTIFY_HOOKS.has(hook) ? this.routerOf(callee.expression) : undefined;
      if (router) {
        this.wire(call, args);
        this.push(router, { kind: 'use', path: '', items: [args[1]!], node: call });
      }
    }
  }

  /** `for (const r of [a, b])` and `[a, b].forEach((r) => …)`: what `r` stands for. Anything else stands for itself. */
  private eachOf(expr: ts.Expression): ts.Expression[] {
    const e = skipOuter(expr);
    const decl = ts.isIdentifier(e) ? this.units.symbol(e)?.declarations?.[0] : undefined;
    let list: ts.Expression | undefined;
    if (decl && ts.isVariableDeclaration(decl) && ts.isForOfStatement(decl.parent.parent)) list = decl.parent.parent.expression;
    else if (decl && ts.isParameter(decl) && decl.parent.parameters[0] === decl) {
      const call = decl.parent.parent;
      if (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'forEach') list = call.expression.expression;
    }
    list = list && skipOuter(list);
    if (list && ts.isIdentifier(list)) {
      const from = this.units.symbol(list)?.declarations?.[0];
      list = from && ts.isVariableDeclaration(from) && from.initializer ? skipOuter(from.initializer) : undefined;
    }
    return list && ts.isArrayLiteralExpression(list) ? [...list.elements] : [expr];
  }

  private wire(call: ts.Node, args: readonly ts.Expression[]) {
    this.wiring.add(call);
    for (const arg of args) {
      const e = skipOuter(arg);
      this.wiring.add(e);
      if (ts.isArrayLiteralExpression(e)) for (const item of e.elements) this.wiring.add(skipOuter(item));
    }
  }

  private route(router: RouterKey, verb: string, paths: string[], rest: ts.Expression[], node: ts.CallExpression) {
    const flat = rest.flatMap((a) => {
      const e = skipOuter(a);
      return ts.isArrayLiteralExpression(e) ? [...e.elements] : [a];
    });
    const handler = flat.at(-1);
    if (!handler) return;
    const middleware: ts.Expression[] = [];
    for (const item of flat.slice(0, -1)) {
      const e = skipOuter(item);
      if (ts.isObjectLiteralExpression(e)) middleware.push(...this.fastifyHooks(e));
      else middleware.push(item);
    }
    this.wire(node, rest);
    const method = verb === 'del' ? 'DELETE' : verb.toUpperCase();
    this.push(router, { kind: 'route', method, paths, middleware, handler, node });
  }

  private fastifyHooks(options: ts.ObjectLiteralExpression): ts.Expression[] {
    const hooks: ts.Expression[] = [];
    for (const p of options.properties) {
      if (!p.name || !FASTIFY_HOOKS.has(p.name.getText())) continue;
      if (ts.isShorthandPropertyAssignment(p)) hooks.push(p.name);
      else if (ts.isPropertyAssignment(p)) {
        const value = skipOuter(p.initializer);
        hooks.push(...(ts.isArrayLiteralExpression(value) ? value.elements : [value]));
      }
    }
    return hooks;
  }

  /** fastify.route({ method, url, preHandler, handler }) */
  private routeObject(call: ts.CallExpression, callee: ts.PropertyAccessExpression) {
    const options = skipOuter(call.arguments[0]!);
    if (!ts.isObjectLiteralExpression(options)) return;
    const router = this.routerOf(callee.expression);
    if (!router) return;
    const read = (key: string) => {
      const p = options.properties.find((x) => x.name?.getText() === key);
      if (!p) return undefined;
      return ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) ? p.name : undefined;
    };
    const handler = read('handler');
    const paths = read('url') && this.paths(read('url')!);
    if (!handler || !paths) return;
    const methods = read('method');
    const list = methods && ts.isArrayLiteralExpression(methods) ? [...methods.elements] : [methods];
    this.wire(call, [handler]);
    for (const m of list) {
      const method = (textOf(m, this.units) ?? 'ALL').toUpperCase();
      this.push(router, { kind: 'route', method, paths, middleware: this.fastifyHooks(options), handler, node: call });
    }
  }

  /** fastify.register(plugin, { prefix }) */
  private plugin(call: ts.CallExpression, callee: ts.PropertyAccessExpression) {
    const router = this.routerOf(callee.expression);
    if (!router) return;
    const arg = skipOuter(call.arguments[0]!);
    let target: ts.Node | undefined = this.units.resolve(arg)?.fn ?? undefined;
    if (isInlineFunction(arg)) target = arg;
    if (!target && ts.isCallExpression(arg) && arg.arguments[0]) {
      const module = this.units.symbol(arg.arguments[0]);
      const exported = module?.exports?.get('default' as ts.__String) ?? module?.exports?.get('export=' as ts.__String);
      target = exported && (this.units.fromSymbol(exported)?.fn ?? undefined);
    }
    const param = target && isFunctionNode(target) ? target.parameters[0] : undefined;
    if (!param) return;
    const options = call.arguments[1] && skipOuter(call.arguments[1]);
    let prefix = '';
    if (options && ts.isObjectLiteralExpression(options)) {
      const p = options.properties.find((x) => x.name?.getText() === 'prefix');
      if (p && ts.isPropertyAssignment(p)) prefix = textOf(p.initializer, this.units) ?? '';
    }
    this.wire(call, call.arguments);
    this.push(router, { kind: 'mount', path: prefix, target: param, node: call });
  }

  /** `registerRoutes(app)`: routes added to the parameter belong to `app`. */
  private handedOver(call: ts.CallExpression) {
    if (!call.arguments.length || this.wiring.has(call)) return;
    const link = (arg: ts.Expression, param: RouterKey | undefined) => {
      const router = param && this.routerOf(arg);
      if (router && router !== param) this.push(router, { kind: 'mount', path: '', target: param, node: call });
    };
    call.arguments.forEach((arg, i) => {
      const e = skipOuter(arg);
      const isObject = ts.isObjectLiteralExpression(e);
      if (!isObject && !(ts.isIdentifier(e) && ROUTER_PARAM.test(e.text)) && !ts.isPropertyAccessExpression(e)) return;
      const param = this.units.resolve(call.expression)?.fn?.parameters[i];
      if (!param) return;
      if (!isObject) return link(arg, ts.isIdentifier(param.name) && ROUTER_PARAM.test(param.name.text) ? param : undefined);
      if (!ts.isObjectBindingPattern(param.name)) return;
      for (const p of e.properties) {
        const key = p.name?.getText();
        const value = ts.isShorthandPropertyAssignment(p) ? p.name : ts.isPropertyAssignment(p) ? p.initializer : undefined;
        if (!key || !value || !ROUTER_PARAM.test(key)) continue;
        link(value, param.name.elements.find((b) => (b.propertyName ?? b.name).getText() === key));
      }
    });
  }

  private paths(expr: ts.Expression): string[] | undefined {
    const e = skipOuter(expr);
    if (ts.isArrayLiteralExpression(e)) {
      const all = e.elements.map((x) => textOf(x, this.units));
      return all.length && all.every((x): x is string => x !== undefined) ? all : undefined;
    }
    if (e.kind === ts.SyntaxKind.RegularExpressionLiteral) return [e.getText()];
    const text = textOf(e, this.units);
    // `app.get('trust proxy')` is a setting, not a route.
    return text !== undefined && (text === '' || /^[/*{(:]/.test(text)) ? [text] : undefined;
  }

  // ---- Walking the mount tree -------------------------------------------------------

  private emit(key: RouterKey, prefix: string, inherited: Active[], framework: string | undefined, seen: Set<RouterKey>) {
    if (seen.has(key)) return;
    const path = new Set(seen).add(key);
    const active = [...inherited];
    const fw = this.frameworks.get(key) ?? framework ?? (ts.isParameter(key) && /fastify|instance/.test(key.name.getText()) ? 'fastify' : 'express');
    for (const op of this.ops.get(key) ?? []) {
      if (op.kind === 'mount') {
        const base = joinPath(prefix, op.path);
        this.emit(op.target, base, active.filter((a) => covers(a.path, base)), fw, path);
      } else if (op.kind === 'use') {
        const base = joinPath(prefix, op.path);
        for (const item of op.items) {
          const router = this.routerOf(item);
          if (router) {
            this.emit(router, base, active.filter((a) => covers(a.path, base)), fw, path);
            continue;
          }
          const stop = this.stop(item, 'middleware', base, true);
          if (stop?.unit) this.mountedUnits.add(stop.unit);
          if (stop?.unit && isErrorHandler(stop)) this.errorHandlers.push({ path: base, unit: stop.unit });
          else if (stop) active.push({ path: base, stop });
        }
      } else {
        for (const p of op.paths) {
          const full = joinPath(prefix, p);
          const own = op.middleware
            .map((m) => this.stop(m, `${op.method} ${full} middleware`, full, false))
            .filter((s): s is Stop => !!s);
          this.routes.push({
            method: op.method,
            path: full,
            framework: fw,
            node: op.node,
            middleware: [...active.filter((a) => covers(a.path, full)).map((a) => a.stop), ...own],
            handler: this.stop(op.handler, `${op.method} ${full} handler`, full, false, true),
            wrappedBy: this.wrapperOf(op.handler),
          });
        }
      }
    }
  }

  private wrapperOf(expr: ts.Expression): string | undefined {
    const e = skipOuter(expr);
    return ts.isCallExpression(e) && !this.units.resolve(e.expression)?.async && this.wrapped(e)
      ? e.expression.getText()
      : undefined;
  }

  /** The function inside `asyncHandler(controller.create)`, or undefined for factories. */
  private wrapped(call: ts.CallExpression): ts.Expression | undefined {
    for (const arg of call.arguments) {
      const e = skipOuter(arg);
      if (isInlineFunction(e) || this.units.resolve(e)) return e;
      if (ts.isCallExpression(e)) {
        const inner = this.wrapped(e);
        if (inner) return inner;
      }
      if (ts.isPropertyAccessExpression(e) && this.units.guess(e)) return e;
    }
    return undefined;
  }

  private stop(expr: ts.Expression, inlineName: string, path: string, viaUse: boolean, isHandler = false): Stop | undefined {
    let e = skipOuter(expr);
    if (ts.isSpreadElement(e)) e = skipOuter((e as ts.SpreadElement).expression);
    let args = '';
    if (ts.isCallExpression(e)) {
      const inner = this.wrapped(e);
      if (inner) e = inner;
      else {
        const maker = this.units.resolve(e.expression) ?? this.units.guess(e.expression);
        const label = e.expression.getText().replace(/\s+/g, '');
        args = this.describeArgs(e.arguments);
        return { unit: maker, label, args, node: e, global: viaUse && !maker };
      }
    }
    if (isInlineFunction(e)) {
      const unit =
        this.units.at(e) ??
        this.units.add(
          {
            name: viaUse ? `middleware ${path}` : inlineName,
            simpleName: inlineName,
            file: e.getSourceFile().fileName,
            fn: e,
            range: e,
            exported: false,
            async: !!e.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword),
            owner: 'none',
            isDefault: false,
            parent: this.units.enclosing(e.parent),
          },
          [e],
        );
      return { unit, label: unit.name, args, node: e, global: false };
    }
    const label = e.getText().replace(/\s+/g, ' ').slice(0, 60);
    let unit = this.units.resolve(e) ?? this.units.guess(e);
    if (!unit && ts.isIdentifier(e)) {
      // const requireStaff = createRequireStaff(...), possibly passed in as a parameter.
      const decl = this.units.symbol(e)?.declarations?.[0];
      if (decl && ts.isVariableDeclaration(decl) && decl.initializer) {
        const init = skipOuter(decl.initializer);
        if (ts.isCallExpression(init)) unit = this.units.resolve(init.expression);
      } else if (this.units.isParameter(e)) unit = this.units.madeBy.get(e.text) ?? undefined;
    }
    const external = !unit && !!this.units.packageOf(e);
    if (!isHandler && !unit && ts.isObjectLiteralExpression(e)) return undefined;
    return { unit, label, args, node: e, global: viaUse && external };
  }

  // ---- Next.js ------------------------------------------------------------------------

  private nextRoutes(file: ts.SourceFile) {
    const rel = this.units.rel(file.fileName);
    const app = /(?:^|\/)app\/(?:(.*)\/)?route\.[cm]?[jt]sx?$/.exec(rel);
    const pages = /(?:^|\/)pages\/(api\/.*)\.[cm]?[jt]sx?$/.exec(rel);
    if (!app && !pages) return;
    const segments = (app ? (app[1] ?? '') : pages![1]!.replace(/(?:^|\/)index$/, ''))
      .split('/')
      .filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith('@'))
      .map((s) => s.replace(/^\[\[?\.\.\.(\w+)\]?\]$/, '*$1').replace(/^\[(\w+)\]$/, ':$1'));
    const path = `/${segments.join('/')}`;
    const exported = (file as ts.SourceFile & { symbol?: ts.Symbol }).symbol?.exports;
    if (!exported) return;
    for (const [key, raw] of exported) {
      const name = String(key);
      const isRoute = app ? /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(name) : name === 'default';
      if (!isRoute) continue;
      const symbol = raw.flags & ts.SymbolFlags.Alias ? this.program.checker.getAliasedSymbol(raw) : raw;
      const unit = this.units.fromSymbol(symbol);
      const node = unit?.range ?? raw.declarations?.[0];
      if (!node) continue;
      this.routes.push({
        method: app ? name : 'ALL',
        path,
        framework: 'next',
        node,
        middleware: [],
        handler: { unit, label: unit?.name ?? name, args: '', node, global: false },
        wrappedBy: unit?.wrappedBy,
      });
    }
  }
}

const isErrorHandler = (stop: Stop) => stop.unit?.fn?.parameters.length === 4;
