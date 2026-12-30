import fs from 'node:fs';
import path from 'node:path';
import { ts } from 'ts-morph';
import type { HookUse } from '../schema.js';
import { clip, flat } from './describe.js';
import { textOf } from './effects.js';
import type { JsProgram } from './program.js';
import { calleeName, isInlineFunction, isTestFile, skipOuter, type Unit, type Units } from './units.js';

type JsxTag = ts.JsxOpeningElement | ts.JsxSelfClosingElement;
const isTag = (n: ts.Node): n is JsxTag => ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n);
const tagOf = (n: ts.Node): JsxTag | undefined => (ts.isJsxElement(n) ? n.openingElement : ts.isJsxSelfClosingElement(n) ? n : undefined);

export function attribute(tag: JsxTag, name: string): ts.Expression | true | undefined {
  for (const a of tag.attributes.properties) {
    if (!ts.isJsxAttribute(a) || a.name.getText() !== name) continue;
    if (!a.initializer) return true;
    return ts.isJsxExpression(a.initializer) ? a.initializer.expression : (a.initializer as ts.Expression);
  }
  return undefined;
}

/** The function behind `<Name>`, including class components. */
export function componentOf(tag: JsxTag, units: Units): Unit | undefined {
  const name = tag.tagName as ts.Expression;
  if (/^[a-z][\w-]*$/.test(name.getText())) return undefined;
  const unit = units.resolve(name);
  if (unit) return unit;
  const cls = units.symbol(name)?.declarations?.find(ts.isClassLike);
  const render = cls?.members.find((m) => ts.isMethodDeclaration(m) && m.name.getText() === 'render');
  return render && units.at(render);
}

export function hasJsx(node: ts.Node): boolean {
  if (isTag(node) || ts.isJsxFragment(node)) return true;
  return !!ts.forEachChild(node, (child) => hasJsx(child) || undefined);
}

// ---- What a component keeps and reacts to --------------------------------------------------

export function hooksOf(fn: ts.Node): { state: HookUse[]; effects: HookUse[] } {
  const state: HookUse[] = [];
  const effects: HookUse[] = [];
  const line = (n: ts.Node) => n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line + 1;
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n)) {
      const name = calleeName(n);
      if (/^use(?:State|Reducer)$/.test(name) && ts.isVariableDeclaration(n.parent)) {
        const target = n.parent.name;
        const first = ts.isArrayBindingPattern(target) ? target.elements.find(ts.isBindingElement)?.name : target;
        if (first) state.push({ label: clip(flat(first.getText()), 40), line: line(n) });
      } else if (/^use(?:Layout|Insertion)?Effect$/.test(name)) {
        const deps = n.arguments[1] && skipOuter(n.arguments[1]);
        const when = !deps
          ? 'after every render'
          : ts.isArrayLiteralExpression(deps) && !deps.elements.length
            ? 'once, when first shown'
            : `when ${clip(flat(deps.getText()).replace(/^\[\s*|,?\s*\]$/g, ''), 60)} changes`;
        effects.push({ label: when, line: line(n) });
      }
    }
    ts.forEachChild(n, visit);
  };
  const body = (fn as ts.FunctionLikeDeclaration).body;
  if (body) visit(body);
  return { state, effects };
}

export function propsOf(fn: ts.Node): string[] {
  const param = (fn as ts.FunctionLikeDeclaration).parameters[0];
  if (!param) return [];
  if (ts.isObjectBindingPattern(param.name)) return param.name.elements.map((e) => `${e.dotDotDotToken ? '…' : ''}${(e.propertyName ?? e.name).getText()}`);
  const found = new Set<string>();
  const name = param.name.getText();
  const visit = (n: ts.Node) => {
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name) found.add(n.name.text);
    ts.forEachChild(n, visit);
  };
  const body = (fn as ts.FunctionLikeDeclaration).body;
  if (body) visit(body);
  return [...found];
}

// ---- State shared through React context ----------------------------------------------------

export interface Context {
  name: string;
  decl: ts.VariableDeclaration;
  providers: { unit: Unit | undefined; value: ts.Expression | undefined; node: ts.Node }[];
}

export class Contexts {
  private readonly byDecl = new Map<ts.Node, Context>();

  constructor(
    program: JsProgram,
    private readonly units: Units,
  ) {
    const files = program.files.filter((f) => !isTestFile(units.rel(f.fileName)) && /createContext|Provider/.test(f.text));
    const each = (visit: (n: ts.Node) => void) => {
      const walk = (n: ts.Node) => {
        visit(n);
        ts.forEachChild(n, walk);
      };
      files.forEach(walk);
    };
    each((n) => {
      if (!ts.isVariableDeclaration(n) || !n.initializer || !ts.isIdentifier(n.name)) return;
      const init = skipOuter(n.initializer);
      if (ts.isCallExpression(init) && calleeName(init) === 'createContext') this.byDecl.set(n, { name: n.name.text, decl: n, providers: [] });
    });
    if (!this.byDecl.size) return;
    each((n) => {
      if (!isTag(n)) return;
      const tag = n.tagName as ts.Expression;
      const context = this.of(ts.isPropertyAccessExpression(tag) && tag.name.text === 'Provider' ? tag.expression : tag);
      if (!context) return;
      const value = attribute(n, 'value');
      context.providers.push({ unit: units.enclosing(n), value: value === true ? undefined : value, node: n });
    });
  }

  get all(): Iterable<Context> {
    return this.byDecl.values();
  }

  private of(expr: ts.Expression): Context | undefined {
    if (!ts.isIdentifier(expr) && !ts.isPropertyAccessExpression(expr)) return undefined;
    const decl = this.units.symbol(expr)?.declarations?.[0];
    return decl && this.byDecl.get(decl);
  }

  /** The context that `useContext(X)` or `use(X)` reads. */
  readBy(call: ts.CallExpression): Context | undefined {
    return this.byDecl.size && /^use(?:Context)?$/.test(calleeName(call)) && call.arguments[0] ? this.of(skipOuter(call.arguments[0])) : undefined;
  }

  /**
   * `login` in `const { login } = useAuth()`: found through the provider's `value`.
   * The provider that is really above a component is only known at runtime, so this is a guess.
   */
  member(expr: ts.Expression): Unit | undefined {
    if (!this.byDecl.size) return undefined;
    const e = skipOuter(expr);
    if (ts.isPropertyAccessExpression(e)) {
      const context = this.held(e.expression);
      return context && this.provided(context, e.name.text);
    }
    if (!ts.isIdentifier(e)) return undefined;
    const decl = this.units.symbol(e)?.declarations?.[0];
    if (decl && ts.isBindingElement(decl) && ts.isObjectBindingPattern(decl.parent)) {
      const holder = decl.parent.parent;
      const context = ts.isVariableDeclaration(holder) && holder.initializer ? this.held(holder.initializer) : undefined;
      return context && this.provided(context, (decl.propertyName ?? decl.name).getText());
    }
    const context = this.held(e);
    return context && this.provided(context, undefined);
  }

  /** The context whose value an expression holds: `useContext(X)`, `useAuth()` or a variable set to one. */
  private held(expr: ts.Expression, depth = 0): Context | undefined {
    const e = skipOuter(expr);
    if (depth > 4) return undefined;
    if (ts.isIdentifier(e)) {
      const decl = this.units.symbol(e)?.declarations?.[0];
      return decl && ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name) && decl.initializer ? this.held(decl.initializer, depth + 1) : undefined;
    }
    if (!ts.isCallExpression(e)) return undefined;
    const direct = this.readBy(e);
    if (direct) return direct;
    const hook = this.units.resolve(e.expression);
    return hook?.fn && /^use[A-Z]/.test(hook.simpleName) ? this.returnedBy(hook) : undefined;
  }

  private readonly returned = new Map<Unit, Context | undefined>();
  private returnedBy(hook: Unit): Context | undefined {
    if (this.returned.has(hook)) return this.returned.get(hook);
    this.returned.set(hook, undefined); // Guards against hooks that call themselves.
    let found: Context | undefined;
    const visit = (n: ts.Node) => {
      if (n !== hook.fn && isInlineFunction(n)) return;
      if (ts.isReturnStatement(n) && n.expression) found ??= this.held(n.expression);
      ts.forEachChild(n, visit);
    };
    const { body } = hook.fn!;
    if (body && ts.isBlock(body)) visit(body);
    else if (body) found = this.held(body as ts.Expression);
    this.returned.set(hook, found);
    return found;
  }

  private provided(context: Context, key: string | undefined): Unit | undefined {
    for (const { value } of context.providers) {
      const v = value && this.settled(value);
      if (!v) continue;
      if (key === undefined) {
        const unit = this.units.resolve(v);
        if (unit) return unit;
        continue;
      }
      if (!ts.isObjectLiteralExpression(v)) continue;
      for (const p of v.properties) {
        if (p.name?.getText() !== key) continue;
        const direct = this.units.at(p);
        if (direct) return direct;
        if (ts.isPropertyAssignment(p)) return this.units.resolve(p.initializer);
        if (ts.isShorthandPropertyAssignment(p)) {
          const symbol = this.units.shorthandValue(p);
          return symbol && this.units.fromSymbol(symbol);
        }
      }
    }
    return undefined;
  }

  /** Looks through variables and `useMemo(() => ({ ... }))`. */
  private settled(expr: ts.Expression, depth = 0): ts.Expression {
    const e = skipOuter(expr);
    if (depth > 4) return e;
    if (ts.isIdentifier(e)) {
      const decl = this.units.symbol(e)?.declarations?.[0];
      return decl && ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name) && decl.initializer && !this.units.at(decl) ? this.settled(decl.initializer, depth + 1) : e;
    }
    if (ts.isCallExpression(e) && calleeName(e) === 'useMemo' && e.arguments[0] && isInlineFunction(e.arguments[0])) {
      const { body } = e.arguments[0];
      if (!ts.isBlock(body)) return this.settled(body, depth + 1);
      const back = body.statements.find(ts.isReturnStatement)?.expression;
      return back ? this.settled(back, depth + 1) : e;
    }
    return e;
  }
}

// ---- Pages ----------------------------------------------------------------------------------

export interface Page {
  path: string;
  framework: string;
  /** Where the route is declared. */
  node: ts.Node;
  /** Layouts and guards from the outside in, then the page itself. */
  chain: Unit[];
  /** The component that holds the routes, so everything around them can reach the page. */
  shell?: Unit;
}

const REDIRECT = /^(?:Navigate|Redirect)$/;
const ROUTERS = /^(?:react-router|wouter|@remix-run\/)/;
const joinPath = (base: string, part: string) => (part.startsWith('/') ? part : `${base.replace(/\/\*?$/, '')}/${part}`).replace(/\/+/g, '/').replace(/(.)\/$/, '$1');

interface Shown {
  units: Unit[];
  redirects: boolean;
}

export class Pages {
  readonly pages: Page[] = [];
  /** JSX and names that only declare which page a path shows. The component holding them does not render them all. */
  readonly wiring = new Set<ts.Node>();

  constructor(
    private readonly program: JsProgram,
    private readonly units: Units,
    root: string,
  ) {
    for (const file of program.files) {
      const rel = units.rel(file.fileName);
      if (isTestFile(rel)) continue;
      this.next(file, rel, root);
      if (/<Route\b|createBrowserRouter|createHashRouter|createMemoryRouter|useRoutes/.test(file.text)) this.routers(file);
    }
  }

  private routers(file: ts.SourceFile) {
    const visit = (n: ts.Node) => {
      const tag = tagOf(n);
      if (tag && this.isRoute(tag)) return this.element(n, '/', [], this.units.enclosing(n));
      if (ts.isCallExpression(n) && /^(?:create(?:Browser|Hash|Memory)Router|useRoutes)$/.test(calleeName(n)) && n.arguments[0]) {
        this.objects(n.arguments[0], '/', [], this.units.enclosing(n));
      }
      ts.forEachChild(n, visit);
    };
    visit(file);
  }

  private isRoute(tag: JsxTag): boolean {
    if (tag.tagName.getText() !== 'Route') return false;
    return ROUTERS.test(this.units.packageOf(tag.tagName as ts.Expression) ?? '');
  }

  private add(base: string, paths: string[], node: ts.Node, chain: Unit[], shown: Shown, shell: Unit | undefined) {
    if (shown.redirects && !shown.units.length) return;
    for (const p of paths) {
      const unique = [...new Set([...chain, ...shown.units])];
      this.pages.push({ path: p === '*' && base === '/' ? '*' : joinPath(base, p), framework: 'React Router', node, chain: unique, shell });
    }
  }

  /** `<Route path="/a" element={<Guard><Page /></Guard>}>` with its nested routes. */
  private element(node: ts.Node, base: string, chain: Unit[], shell: Unit | undefined) {
    const tag = tagOf(node)!;
    const shown: Shown = { units: [], redirects: false };
    for (const name of ['element', 'Component', 'component', 'render', 'lazy']) {
      const value = attribute(tag, name);
      if (value && value !== true) this.follow(value, shown);
    }
    const nested: ts.Node[] = [];
    const inside = (children: readonly ts.Node[]) => {
      for (const c of children) {
        const child = tagOf(c);
        if (child && this.isRoute(child)) nested.push(c);
        else if (ts.isJsxFragment(c)) inside(c.children);
        else if (child && !shown.units.length) this.follow(c, shown); // React Router 5: <Route path><Page /></Route>
      }
    };
    if (ts.isJsxElement(node)) inside(node.children);

    const value = attribute(tag, 'path');
    const paths = value && value !== true ? this.paths(value) : [];
    if (nested.length) {
      const next = paths[0] ? joinPath(base, paths[0]) : base;
      for (const n of nested) this.element(n, next, [...chain, ...shown.units], shell);
    } else if (paths.length || attribute(tag, 'index')) this.add(base, paths.length ? paths : [''], tag, chain, shown, shell);
  }

  private paths(value: ts.Expression): string[] {
    const e = skipOuter(value);
    const list = ts.isArrayLiteralExpression(e) ? e.elements : [e];
    return list.map((x) => textOf(x, this.units)).filter((x): x is string => x !== undefined);
  }

  /** `[{ path: '/a', element: <Page />, children: [...] }]` */
  private objects(value: ts.Expression, base: string, chain: Unit[], shell: Unit | undefined, depth = 0) {
    const e = skipOuter(value);
    if (depth > 12) return;
    if (ts.isIdentifier(e)) {
      const decl = this.units.symbol(e)?.declarations?.[0];
      if (decl && ts.isVariableDeclaration(decl) && decl.initializer) this.objects(decl.initializer, base, chain, shell, depth + 1);
      return;
    }
    if (!ts.isArrayLiteralExpression(e)) return;
    for (const item of e.elements) {
      if (ts.isSpreadElement(item)) {
        this.objects(item.expression, base, chain, shell, depth + 1);
        continue;
      }
      const route = skipOuter(item);
      if (!ts.isObjectLiteralExpression(route)) continue;
      const prop = (name: string) => {
        const p = route.properties.find((x) => x.name?.getText() === name);
        return p && ts.isPropertyAssignment(p) ? p.initializer : p && ts.isShorthandPropertyAssignment(p) ? p.name : p && ts.isMethodDeclaration(p) ? (p as unknown as ts.Expression) : undefined;
      };
      const shown: Shown = { units: [], redirects: false };
      for (const name of ['element', 'Component', 'lazy']) {
        const v = prop(name);
        if (v) this.follow(v, shown);
      }
      const at = prop('path');
      const paths = at ? this.paths(at) : [];
      const children = prop('children');
      if (children) this.objects(children, paths[0] ? joinPath(base, paths[0]) : base, [...chain, ...shown.units], shell, depth + 1);
      else if (paths.length || prop('index')) this.add(base, paths.length ? paths : [''], route, chain, shown, shell);
    }
  }

  /** Collects the components an element shows, from the outside in. */
  private follow(value: ts.Node, shown: Shown): void {
    const e = ts.isExpression(value) ? skipOuter(value) : value;
    const tag = tagOf(e);
    if (tag) {
      this.wiring.add(tag);
      const unit = componentOf(tag, this.units);
      if (unit) shown.units.push(unit);
      else if (REDIRECT.test(tag.tagName.getText())) shown.redirects = true;
      if (ts.isJsxElement(e)) this.firstChild(e.children, shown);
    } else if (ts.isJsxFragment(e)) this.firstChild(e.children, shown);
    else if (ts.isConditionalExpression(e)) {
      const before = shown.units.length;
      this.follow(e.whenTrue, shown);
      if (shown.units.length === before) this.follow(e.whenFalse, shown);
    } else if (ts.isBinaryExpression(e)) this.follow(e.right, shown);
    else if (isInlineFunction(e) || ts.isMethodDeclaration(e)) {
      const lazy = this.units.imported(e, ['Component', 'default']);
      if (lazy) shown.units.push(lazy);
      else if (e.body && !ts.isBlock(e.body)) this.follow(e.body, shown);
      else for (const s of e.body?.statements ?? []) if (ts.isReturnStatement(s) && s.expression) this.follow(s.expression, shown);
    } else if (ts.isExpression(e)) {
      const unit = this.units.resolve(e);
      if (unit) {
        this.wiring.add(e);
        shown.units.push(unit);
      }
    }
  }

  private firstChild(children: readonly ts.Node[], shown: Shown) {
    const child = children.find((c) => tagOf(c) || ts.isJsxFragment(c));
    if (child) this.follow(child, shown);
  }

  // ---- Next.js

  private next(file: ts.SourceFile, rel: string, root: string) {
    const app = /^((?:.*\/)?app\/)((?:.*\/)?)page\.[jt]sx?$/.exec(rel);
    const pages = app ? null : /^((?:.*\/)?pages\/)(?!api\/|_)(.+)\.[jt]sx?$/.exec(rel);
    if (!app && !(pages && this.usesNext(file.fileName, root))) return;
    const [, base, rest] = (app ?? pages)!;
    const folders = rest!.split('/').filter(Boolean);
    if (folders.some((f) => /^\(\.+\)/.test(f))) return; // Shown over another page.
    const unit = this.units.exported(file, 'default');
    if (!unit) return;
    const around: Unit[] = [];
    const wrap = (stem: string) => {
      const found = ['tsx', 'jsx', 'ts', 'js'].map((x) => this.program.file(path.join(root, `${stem}.${x}`))).find(Boolean);
      const layout = found && this.units.exported(found, 'default');
      if (layout) around.push(layout);
    };
    if (app) for (let i = 0; i <= folders.length; i++) wrap(`${base}${folders.slice(0, i).map((f) => `${f}/`).join('')}layout`);
    else wrap(`${base}_app`);
    const segments = folders
      .filter((f, i) => !/^\(.*\)$/.test(f) && !f.startsWith('@') && !(pages && f === 'index' && i === folders.length - 1))
      .map((f) => f.replace(/^\[\[?\.\.\.(.+?)\]?\]$/, '*$1').replace(/^\[(.+)\]$/, ':$1'));
    this.pages.push({ path: `/${segments.join('/')}`, framework: 'Next.js', node: unit.range, chain: [...new Set([...around, unit])] });
  }

  /** `src/pages/Home.tsx` is an ordinary folder name outside Next.js, so ask the package.json. */
  private usesNext(file: string, root: string): boolean {
    const uses = (json: any) => !!(json?.dependencies?.next ?? json?.devDependencies?.next);
    const near = this.program.packageOf(file);
    if (near) return uses(near.json);
    // A folder inside the project was opened, so its package.json was not part of the scan.
    this.above ??= (() => {
      for (let dir = path.dirname(root); ; dir = path.dirname(dir)) {
        try {
          return { next: uses(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))) };
        } catch {
          if (path.dirname(dir) === dir) return { next: false };
        }
      }
    })();
    return this.above.next;
  }
  private above?: { next: boolean };
}
