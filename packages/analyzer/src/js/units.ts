import path from 'node:path';
import { ts } from 'ts-morph';
import type { JsProgram } from './program.js';

export type FunctionNode =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.ConstructorDeclaration
  | ts.AccessorDeclaration;

/** One named piece of code that gets a node in the graph. */
export interface Unit {
  id: string;
  /** Qualified name, e.g. `OrderService.create`. */
  name: string;
  /** The last part of the name, which is what callers write. */
  simpleName: string;
  file: string;
  rel: string;
  /** Null for the top-level code of a file. */
  fn: FunctionNode | null;
  /** The node whose range is shown in the code panel. */
  range: ts.Node;
  nameNode?: ts.Node;
  exported: boolean;
  async: boolean;
  /** `asyncHandler` in `const x = asyncHandler(async () => ...)`. */
  wrappedBy?: string;
  owner: 'none' | 'class' | 'object' | 'returned-object';
  /** Variable holding the object literal this function is a member of. */
  container?: ts.VariableDeclaration;
  isDefault: boolean;
  isTest: boolean;
  parent?: Unit;
}

export const isFunctionNode = (n: ts.Node): n is FunctionNode =>
  ts.isFunctionDeclaration(n) ||
  ts.isFunctionExpression(n) ||
  ts.isArrowFunction(n) ||
  ts.isMethodDeclaration(n) ||
  ts.isConstructorDeclaration(n) ||
  ts.isGetAccessorDeclaration(n) ||
  ts.isSetAccessorDeclaration(n);

export const isInlineFunction = (n: ts.Node): n is ts.ArrowFunction | ts.FunctionExpression =>
  ts.isArrowFunction(n) || ts.isFunctionExpression(n);

const TEST_FILE =
  /(?:(?:^|\/)test[-_][^\/]*$)|(?:[._](?:test|spec|e2e)\.[cm]?[jt]sx?$)|(?:^|\/)(?:__tests__|__mocks__|tests?|testing|e2e|cypress|spec)\//;
export const isTestFile = (rel: string) => TEST_FILE.test(rel);

/** Array and promise helpers whose result is a value, not a wrapped function. */
const NOT_WRAPPERS =
  /^(?:map|forEach|filter|flatMap|reduce|reduceRight|some|every|find|findIndex|findLast|sort|then|catch|finally|on|once|addEventListener|setTimeout|setInterval|setImmediate|requestAnimationFrame|queueMicrotask|useMemo|useState|useReducer|useEffect|useLayoutEffect|useRef|useSyncExternalStore|createContext|lazy|dynamic|loadable|replace|from|describe|it|test|transaction|\$transaction)$/;
const LOCAL_WRAPPERS = /handler|wrap|async|memo|forwardRef|useCallback|catch|^with[A-Z]|debounce|throttle|action|cache/i;

export function calleeName(call: ts.CallExpression | ts.NewExpression): string {
  const callee = call.expression;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return ts.isIdentifier(callee) ? callee.text : '';
}

export function skipOuter(node: ts.Expression): ts.Expression {
  let n: ts.Expression = node;
  while (
    ts.isParenthesizedExpression(n) ||
    ts.isAsExpression(n) ||
    ts.isNonNullExpression(n) ||
    ts.isSatisfiesExpression(n) ||
    ts.isAwaitExpression(n) ||
    ts.isTypeAssertionExpression(n)
  ) {
    n = n.expression;
  }
  return n;
}

const hasModifier = (n: ts.Node, kind: ts.SyntaxKind) =>
  ts.canHaveModifiers(n) && !!ts.getModifiers(n)?.some((m) => m.kind === kind);

const baseName = (file: string) => {
  const base = path.basename(file).replace(/\.[cm]?[jt]sx?$/, '');
  return base === 'index' ? path.basename(path.dirname(file)) : base;
};

interface Named {
  name: string;
  simple: string;
  range: ts.Node;
  nameNode?: ts.Node;
  exported: boolean;
  wrappedBy?: string;
  owner: Unit['owner'];
  container?: ts.VariableDeclaration;
  isDefault?: boolean;
}

export class Units {
  readonly all: Unit[] = [];
  readonly byName = new Map<string, Unit[]>();
  /** `const requireStaff = createRequireStaff(...)`, so injected copies can be traced. */
  readonly madeBy = new Map<string, Unit | null>();
  private readonly byNode = new Map<ts.Node, Unit>();
  private readonly byId = new Map<string, Unit>();
  private readonly checker: ts.TypeChecker;

  constructor(
    private readonly program: JsProgram,
    private readonly root: string,
  ) {
    this.checker = program.checker;
    for (const file of program.files) this.collect(file, undefined);
    for (const file of program.files) this.collectMadeBy(file);
  }

  rel(file: string): string {
    return path.relative(this.root, file).split(path.sep).join('/');
  }

  /** The unit declared exactly at this node, if any. */
  at(node: ts.Node): Unit | undefined {
    return this.byNode.get(node);
  }

  get(id: string): Unit | undefined {
    return this.byId.get(id);
  }

  enclosing(node: ts.Node): Unit | undefined {
    for (let n: ts.Node | undefined = node; n; n = n.parent) {
      const unit = isFunctionNode(n) ? this.byNode.get(n) : undefined;
      if (unit) return unit;
    }
    return undefined;
  }

  add(fields: Omit<Unit, 'id' | 'rel' | 'isTest'>, nodes: ts.Node[]): Unit {
    const rel = this.rel(fields.file);
    let id = `${rel}#${fields.name}`;
    for (let i = 2; this.byId.has(id); i++) id = `${rel}#${fields.name}:${i}`;
    const unit: Unit = { ...fields, id, rel, isTest: isTestFile(rel) };
    this.all.push(unit);
    this.byId.set(id, unit);
    for (const node of nodes) this.byNode.set(node, unit);
    if (!unit.isTest) {
      const same = this.byName.get(unit.simpleName);
      if (same) same.push(unit);
      else this.byName.set(unit.simpleName, [unit]);
    }
    return unit;
  }

  private collect(node: ts.Node, parent: Unit | undefined) {
    let scope = parent;
    if (isFunctionNode(node)) {
      const named = this.nameOf(node, parent);
      if (named && node.body) {
        const unit = this.add(
          {
            name: parent && named.owner !== 'class' ? `${parent.name}.${named.name}` : named.name,
            simpleName: named.simple,
            file: node.getSourceFile().fileName,
            fn: node,
            range: named.range,
            nameNode: named.nameNode,
            exported: named.exported,
            async: hasModifier(node, ts.SyntaxKind.AsyncKeyword),
            wrappedBy: named.wrappedBy,
            owner: named.owner,
            container: named.container,
            isDefault: named.isDefault ?? false,
            parent,
          },
          [node, named.range, ...(named.nameNode?.parent ? [named.nameNode.parent] : [])],
        );
        scope = unit;
      }
    }
    ts.forEachChild(node, (child) => this.collect(child, scope));
  }

  private nameOf(fn: FunctionNode, parent: Unit | undefined): Named | undefined {
    const file = fn.getSourceFile().fileName;
    if (ts.isFunctionDeclaration(fn)) {
      const isDefault = hasModifier(fn, ts.SyntaxKind.DefaultKeyword);
      const name = fn.name?.text ?? baseName(file);
      return {
        name,
        simple: name,
        range: fn,
        nameNode: fn.name,
        exported: hasModifier(fn, ts.SyntaxKind.ExportKeyword) || this.isExportedName(fn.name),
        owner: 'none',
        isDefault,
      };
    }
    if (!isInlineFunction(fn)) {
      if (ts.isClassLike(fn.parent)) return this.classMember(fn, fn.parent, fn);
      const key = fn.name && this.keyText(fn.name);
      return key && ts.isObjectLiteralExpression(fn.parent)
        ? this.objectMember(key, fn.parent, fn, fn.name!, parent)
        : undefined;
    }

    // Climb out of parentheses, casts and wrapper calls: `x = asyncHandler(async () => {})`.
    let current: ts.Node = fn;
    let wrappedBy: string | undefined;
    for (;;) {
      const p = current.parent;
      if (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isSatisfiesExpression(p)) {
        current = p;
      } else if (ts.isCallExpression(p) && p.expression !== current) {
        const callee = calleeName(p);
        if (!callee || NOT_WRAPPERS.test(callee)) return undefined;
        // `z.object(...).refine(fn)` builds a value; `asyncHandler(fn)` returns a function.
        if ((parent || !ts.isIdentifier(p.expression)) && !LOCAL_WRAPPERS.test(callee)) return undefined;
        wrappedBy = callee;
        current = p;
      } else break;
    }

    const holder = current.parent;
    if (ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name)) {
      if (parent && !this.worthANode(fn)) return undefined;
      const statement = holder.parent.parent;
      const single = ts.isVariableStatement(statement) && statement.declarationList.declarations.length === 1;
      return {
        name: holder.name.text,
        simple: holder.name.text,
        range: single ? statement : holder,
        nameNode: holder.name,
        exported:
          (ts.isVariableStatement(statement) && hasModifier(statement, ts.SyntaxKind.ExportKeyword)) ||
          this.isExportedName(holder.name),
        wrappedBy,
        owner: 'none',
      };
    }
    if (ts.isPropertyAssignment(holder)) {
      const key = this.keyText(holder.name);
      const member = key && this.objectMember(key, holder.parent, holder, holder.name, parent);
      return member ? { ...member, wrappedBy } : undefined;
    }
    if (ts.isPropertyDeclaration(holder) && ts.isClassLike(holder.parent)) {
      const member = this.classMember(holder, holder.parent, holder);
      return member && { ...member, wrappedBy };
    }
    if (ts.isExportAssignment(holder)) {
      const name = baseName(file);
      return { name, simple: name, range: holder, exported: true, wrappedBy, owner: 'none', isDefault: true };
    }
    if (ts.isBinaryExpression(holder) && holder.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const named = this.assigned(holder, file);
      return named && { ...named, wrappedBy };
    }
    return undefined;
  }

  /** `exports.x = fn`, `module.exports = fn`, `Foo.prototype.bar = fn`. */
  private assigned(node: ts.BinaryExpression, file: string): Named | undefined {
    if (!ts.isPropertyAccessExpression(node.left)) return undefined;
    const text = node.left.getText();
    const base = { range: node.parent, exported: true, owner: 'none' as const };
    if (text === 'module.exports') {
      const name = baseName(file);
      return { ...base, name, simple: name, isDefault: true };
    }
    const simple = node.left.name.text;
    const name = text
      .replace(/^(?:module\.)?exports\./, '')
      .replace(/^(?:window|globalThis|global|self|this)\./, '')
      .replace('.prototype.', '.');
    return { ...base, name, simple, nameNode: node.left.name };
  }

  /** Small local helpers read better as part of the function that contains them. */
  private worthANode(fn: FunctionNode): boolean {
    if (hasModifier(fn, ts.SyntaxKind.AsyncKeyword)) return true;
    const sf = fn.getSourceFile();
    const lines =
      sf.getLineAndCharacterOfPosition(fn.end).line - sf.getLineAndCharacterOfPosition(fn.getStart()).line;
    return lines >= 2;
  }

  private keyText(name: ts.PropertyName): string | undefined {
    return ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isPrivateIdentifier(name)
      ? name.text
      : undefined;
  }

  private classMember(
    member: ts.ClassElement,
    cls: ts.ClassLikeDeclaration,
    range: ts.Node,
  ): Named | undefined {
    const key = ts.isConstructorDeclaration(member)
      ? 'constructor'
      : member.name && this.keyText(member.name as ts.PropertyName);
    if (!key) return undefined;
    const holder = cls.parent;
    const className =
      cls.name?.text ??
      (ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name) ? holder.name.text : baseName(cls.getSourceFile().fileName));
    return {
      name: `${className}.${key}`,
      simple: key,
      range,
      nameNode: member.name,
      exported: hasModifier(cls, ts.SyntaxKind.ExportKeyword) || this.isExportedName(cls.name),
      owner: 'class',
    };
  }

  private objectMember(
    key: string,
    literal: ts.ObjectLiteralExpression,
    range: ts.Node,
    nameNode: ts.Node,
    parent: Unit | undefined,
  ): Named | undefined {
    const base = { simple: key, range, nameNode };
    let current: ts.Node = literal;
    let prefix = '';
    for (;;) {
      const p = current.parent;
      if (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isSatisfiesExpression(p)) {
        current = p;
      } else if (ts.isPropertyAssignment(p)) {
        const outer = this.keyText(p.name);
        if (!outer) return undefined;
        prefix = `${outer}.${prefix}`;
        current = p.parent;
      } else if (ts.isCallExpression(p) && p.expression !== current && !parent) {
        current = p;
      } else if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) {
        const statement = p.parent.parent;
        return {
          ...base,
          name: `${p.name.text}.${prefix}${key}`,
          exported: hasModifier(statement, ts.SyntaxKind.ExportKeyword) || this.isExportedName(p.name),
          owner: 'object',
          container: p,
        };
      } else if (ts.isReturnStatement(p) || (ts.isArrowFunction(p) && p.body === current)) {
        return { ...base, name: prefix + key, exported: false, owner: 'returned-object' };
      } else if (
        ts.isExportAssignment(p) ||
        (ts.isBinaryExpression(p) && /^(?:module\.)?exports\b/.test(p.left.getText()))
      ) {
        const name = `${baseName(literal.getSourceFile().fileName)}.${prefix}${key}`;
        return { ...base, name, exported: true, owner: 'object' };
      } else return undefined;
    }
  }

  private exportedNames = new Map<ts.SourceFile, Set<string>>();
  /** Covers `export { a, b }` and `module.exports = { a, b }`. */
  private isExportedName(name: ts.Node | undefined): boolean {
    if (!name || !ts.isIdentifier(name)) return false;
    const sf = name.getSourceFile();
    let names = this.exportedNames.get(sf);
    if (!names) {
      names = new Set();
      for (const st of sf.statements) {
        if (ts.isExportDeclaration(st) && st.exportClause && ts.isNamedExports(st.exportClause)) {
          for (const e of st.exportClause.elements) names.add((e.propertyName ?? e.name).text);
        } else if (ts.isExportAssignment(st) && ts.isIdentifier(st.expression)) {
          names.add(st.expression.text);
        } else if (
          ts.isExpressionStatement(st) &&
          ts.isBinaryExpression(st.expression) &&
          /^(?:module\.)?exports\b/.test(st.expression.left.getText())
        ) {
          const right = st.expression.right;
          if (ts.isIdentifier(right)) names.add(right.text);
          else if (ts.isObjectLiteralExpression(right)) {
            for (const p of right.properties) {
              if (ts.isShorthandPropertyAssignment(p)) names.add(p.name.text);
              else if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.initializer)) names.add(p.initializer.text);
            }
          }
        }
      }
      this.exportedNames.set(sf, names);
    }
    return names.has(name.text);
  }

  private collectMadeBy(file: ts.SourceFile) {
    if (isTestFile(this.rel(file.fileName))) return;
    const visit = (node: ts.Node) => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer &&
        ts.isCallExpression(node.initializer)
      ) {
        const maker = this.resolve(node.initializer.expression);
        if (maker) {
          const known = this.madeBy.get(node.name.text);
          // Two different makers for one name: too ambiguous to use.
          this.madeBy.set(node.name.text, known === undefined || known === maker ? maker : null);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }

  // ---- Resolution -------------------------------------------------------------

  symbol(node: ts.Node): ts.Symbol | undefined {
    const target = ts.isPropertyAccessExpression(node) ? node.name : node;
    let symbol: ts.Symbol | undefined;
    try {
      symbol = this.checker.getSymbolAtLocation(target);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = this.checker.getAliasedSymbol(symbol);
    } catch {
      return undefined; // Broken source can trip the checker; treat it as unknown.
    }
    return symbol?.declarations?.length ? symbol : undefined;
  }

  /** Which function does this expression refer to? Uses real scoping and types. */
  resolve(expr: ts.Expression, depth = 0): Unit | undefined {
    if (depth > 8) return undefined;
    const e = skipOuter(expr);
    const direct = this.byNode.get(e);
    if (direct) return direct;
    if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) {
      const symbol = this.symbol(e);
      return symbol && this.fromSymbol(symbol, depth + 1);
    }
    if (ts.isCallExpression(e)) {
      if (/^(?:lazy|dynamic|loadable)$/.test(calleeName(e)) && e.arguments[0]) return this.imported(e.arguments[0], ['default']);
      if (ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === 'bind') {
        return this.resolve(e.expression.expression, depth + 1);
      }
      if (LOCAL_WRAPPERS.test(calleeName(e))) {
        for (const arg of e.arguments) {
          const unit = this.resolve(arg, depth + 1);
          if (unit) return unit;
        }
      }
    }
    return undefined;
  }

  /** What a file exports under a name. */
  exported(file: ts.SourceFile, name: string): Unit | undefined {
    const raw = (file as ts.SourceFile & { symbol?: ts.Symbol }).symbol?.exports?.get(name as ts.__String);
    if (!raw) return undefined;
    const symbol = raw.flags & ts.SymbolFlags.Alias ? this.checker.getAliasedSymbol(raw) : raw;
    return this.fromSymbol(symbol);
  }

  /** The function behind `() => import('./Page')` or `() => import('./pages').then((m) => m.Page)`. */
  imported(node: ts.Node, names: string[]): Unit | undefined {
    let file: ts.SourceFile | undefined;
    let picked: string | undefined;
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const target = requireTarget(n);
        const full = target && this.program.resolveModule(target, n.getSourceFile().fileName);
        if (full) file ??= this.program.file(full);
      }
      if (ts.isCallExpression(n) && calleeName(n) === 'then') {
        const pick = n.arguments[0] && skipOuter(n.arguments[0]);
        const param = pick && isInlineFunction(pick) ? pick.parameters[0]?.name.getText() : undefined;
        if (param) picked = new RegExp(`\\b${param.replace(/\W/g, '')}\\.(\\w+)`).exec(pick!.getText())?.[1];
      }
      ts.forEachChild(n, visit);
    };
    visit(node);
    if (!file) return undefined;
    for (const name of picked ? [picked] : names) {
      const unit = this.exported(file, name);
      if (unit) return unit;
    }
    return undefined;
  }

  fromSymbol(symbol: ts.Symbol, depth = 0): Unit | undefined {
    if (depth > 8) return undefined;
    for (const decl of symbol.declarations ?? []) {
      const direct = this.byNode.get(decl);
      if (direct) return direct;
      const unit = this.fromDeclaration(decl, depth + 1);
      if (unit) return unit;
    }
    return undefined;
  }

  private fromDeclaration(decl: ts.Declaration, depth: number): Unit | undefined {
    if (ts.isVariableDeclaration(decl) || ts.isPropertyAssignment(decl) || ts.isPropertyDeclaration(decl)) {
      return decl.initializer && this.resolve(decl.initializer, depth);
    }
    if (ts.isShorthandPropertyAssignment(decl)) {
      const value = this.shorthandValue(decl);
      return value && this.fromSymbol(value, depth);
    }
    if (ts.isExportAssignment(decl)) return this.resolve(decl.expression, depth);
    if (ts.isBindingElement(decl)) {
      const property = this.boundProperty(decl);
      const unit = property && this.fromSymbol(property, depth);
      return unit ?? (decl.initializer && this.resolve(decl.initializer, depth));
    }
    const assignment = ts.isBinaryExpression(decl) ? decl : decl.parent;
    if (assignment && ts.isBinaryExpression(assignment) && assignment.left !== assignment.right) {
      return this.byNode.get(assignment) ?? this.resolve(assignment.right, depth);
    }
    return undefined;
  }

  shorthandValue(decl: ts.ShorthandPropertyAssignment): ts.Symbol | undefined {
    let value = this.checker.getShorthandAssignmentValueSymbol(decl);
    if (value && value.flags & ts.SymbolFlags.Alias) value = this.checker.getAliasedSymbol(value);
    return value;
  }

  /** For `const { a } = thing`, the symbol of `thing.a`. */
  boundProperty(decl: ts.BindingElement): ts.Symbol | undefined {
    const key = decl.propertyName ?? decl.name;
    if (!ts.isIdentifier(key)) return undefined;
    try {
      let property = this.checker.getTypeAtLocation(decl.parent).getProperty(key.text);
      if (property && property.flags & ts.SymbolFlags.Alias) property = this.checker.getAliasedSymbol(property);
      return property?.declarations?.length && !property.declarations.includes(decl) ? property : undefined;
    } catch {
      return undefined;
    }
  }

  /** The constructor that `new X()` runs, when the class is in this project. */
  resolveConstructor(node: ts.NewExpression): Unit | undefined {
    const cls = this.symbol(skipOuter(node.expression))?.declarations?.find(ts.isClassLike);
    const ctor = cls?.members.find(ts.isConstructorDeclaration);
    return ctor && this.byNode.get(ctor);
  }

  /**
   * Fallback for values the type checker cannot follow, mostly injected dependencies.
   * Only answers when a single candidate fits; callers mark the edge as inferred.
   */
  guess(expr: ts.Expression): Unit | undefined {
    const e = skipOuter(expr);
    const receiver = ts.isPropertyAccessExpression(e) ? e.expression : undefined;
    const name = ts.isPropertyAccessExpression(e) ? e.name.text : ts.isIdentifier(e) ? e.text : '';
    if (name.length < 4 || BUILTIN_METHODS.has(name)) return undefined;
    if (receiver) {
      const root = rootOf(receiver);
      if (root.kind !== ts.SyntaxKind.ThisKeyword) {
        if (!ts.isIdentifier(root) || FRAMEWORK_OBJECTS.has(root.text)) return undefined;
        if (!this.checker.getSymbolAtLocation(root)) return undefined; // A global such as Math.
      }
      if (this.packageOf(receiver)) return undefined;
    } else if (!this.isParameter(e)) return undefined;

    const candidates = this.byName.get(name) ?? [];
    if (candidates.length === 1) return candidates[0];
    if (!receiver || candidates.length === 0) return undefined;
    const last = ts.isPropertyAccessExpression(receiver) ? receiver.name.text : receiver.getText();
    const hint = normalize(last);
    if (hint.length < 4) return undefined;
    const fitting = candidates.filter(
      (c) => normalize(baseName(c.file)).includes(hint) || normalize(c.name).startsWith(hint),
    );
    return fitting.length === 1 ? fitting[0] : undefined;
  }

  isParameter(expr: ts.Expression): boolean {
    const decl = ts.isIdentifier(expr) ? this.symbol(expr)?.declarations?.[0] : undefined;
    let node: ts.Node | undefined = decl;
    while (node && (ts.isBindingElement(node) || ts.isObjectBindingPattern(node))) node = node.parent;
    return !!node && ts.isParameter(node);
  }

  private packageCache = new Map<ts.Node, string | null>();
  /** The npm package a value comes from: `stripe` for `new Stripe(key).charges`. */
  packageOf(expr: ts.Expression, depth = 0): string | undefined {
    if (depth > 8) return undefined;
    const root = rootOf(expr);
    if (ts.isCallExpression(root)) return requireTarget(root) ?? undefined;
    if (root.kind === ts.SyntaxKind.ThisKeyword) {
      // `this.stripe.charges.create()`: look at how the property was set.
      let access: ts.Node = root;
      if (!ts.isPropertyAccessExpression(access.parent)) return undefined;
      access = access.parent;
      const decl = this.symbol(access)?.declarations?.[0];
      return decl && this.packageOfDeclaration(decl, depth + 1);
    }
    if (!ts.isIdentifier(root)) return undefined;
    let raw: ts.Symbol | undefined;
    try {
      raw = this.checker.getSymbolAtLocation(root);
    } catch {
      return undefined;
    }
    for (const decl of raw?.declarations ?? []) {
      const hit = this.packageOfDeclaration(decl, depth + 1);
      if (hit) return hit;
    }
    return undefined;
  }

  private packageOfDeclaration(decl: ts.Declaration, depth: number): string | undefined {
    if (depth > 8) return undefined;
    const known = this.packageCache.get(decl);
    if (known !== undefined) return known ?? undefined;
    this.packageCache.set(decl, null); // Guards against cycles.
    const found = this.findPackage(decl, depth);
    this.packageCache.set(decl, found ?? null);
    return found;
  }

  private findPackage(decl: ts.Declaration, depth: number): string | undefined {
    const file = decl.getSourceFile().fileName;
    const external = (specifier: ts.Expression) => {
      if (!ts.isStringLiteral(specifier)) return undefined;
      return this.program.resolveModule(specifier.text, file) ? undefined : packageName(specifier.text);
    };
    const follow = () => {
      const name = (decl as ts.NamedDeclaration).name;
      const symbol = name && this.symbol(name);
      const next = symbol?.declarations?.[0];
      return next && next !== decl ? this.packageOfDeclaration(next, depth + 1) : undefined;
    };
    if (ts.isImportSpecifier(decl)) return external(decl.parent.parent.parent.moduleSpecifier) ?? follow();
    if (ts.isImportClause(decl)) return external(decl.parent.moduleSpecifier) ?? follow();
    if (ts.isNamespaceImport(decl)) return external(decl.parent.parent.moduleSpecifier);
    if (ts.isExportAssignment(decl)) return this.packageOf(decl.expression, depth);
    if (ts.isShorthandPropertyAssignment(decl)) {
      const next = this.shorthandValue(decl)?.declarations?.[0];
      return next && this.packageOfDeclaration(next, depth + 1);
    }
    if (ts.isParameter(decl) || ts.isPropertyDeclaration(decl) || ts.isPropertySignature(decl)) {
      if (decl.type && ts.isTypeReferenceNode(decl.type) && ts.isIdentifier(decl.type.typeName)) {
        const hit = this.packageOf(decl.type.typeName, depth);
        if (hit) return hit;
      }
    }
    if (ts.isVariableDeclaration(decl) || ts.isPropertyDeclaration(decl) || ts.isPropertyAssignment(decl)) {
      if (!decl.initializer) return undefined;
      const init = skipOuter(decl.initializer);
      if (ts.isCallExpression(init)) {
        const required = requireTarget(init);
        if (required) return this.program.resolveModule(required, file) ? follow() : packageName(required);
        // `const rows = await prisma.user.findMany()` holds data, not the client.
        const method = calleeName(init);
        if (RETURNS_DATA.test(method)) return undefined;
        if (ts.isAwaitExpression(decl.initializer) && !RETURNS_CLIENT.test(method)) return undefined;
      }
      if (ts.isBinaryExpression(init)) {
        return this.packageOf(init.right, depth) ?? this.packageOf(init.left, depth);
      }
      return this.packageOf(init, depth);
    }
    if (ts.isBindingElement(decl)) {
      const holder = decl.parent.parent;
      if (ts.isVariableDeclaration(holder) && holder.initializer) {
        const init = skipOuter(holder.initializer);
        const required = ts.isCallExpression(init) ? requireTarget(init) : undefined;
        if (required && !this.program.resolveModule(required, file)) return packageName(required);
      }
      const next = this.boundProperty(decl)?.declarations?.[0];
      return next && this.packageOfDeclaration(next, depth + 1);
    }
    const assignment = ts.isBinaryExpression(decl) ? decl : decl.parent;
    if (assignment && ts.isBinaryExpression(assignment)) return this.packageOf(assignment.right, depth);
    return undefined;
  }
}

const RETURNS_DATA =
  /^(?:find\w*|all|get|post|put|patch|delete|query|execute|select|first|many|one|any|insert\w*|update\w*|count\w*|aggregate|groupBy|fetch|request|then|map|filter)$/;
const RETURNS_CLIENT = /connect|create|client|pool|open|init|getDb|database/i;

/** The leftmost value in `a.b(c).d`, looking through calls and `new`. */
export function rootOf(expr: ts.Expression): ts.Expression {
  let e = skipOuter(expr);
  for (;;) {
    if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e) || ts.isNewExpression(e)) {
      e = skipOuter(e.expression);
    } else if (ts.isCallExpression(e) && !requireTarget(e)) e = skipOuter(e.expression);
    else if (ts.isTaggedTemplateExpression(e)) e = skipOuter(e.tag);
    else return e;
  }
}

export function requireTarget(call: ts.CallExpression): string | undefined {
  const arg = call.arguments[0];
  const isLoad =
    (ts.isIdentifier(call.expression) && call.expression.text === 'require') ||
    call.expression.kind === ts.SyntaxKind.ImportKeyword;
  return isLoad && arg && ts.isStringLiteralLike(arg) ? arg.text : undefined;
}

export const packageName = (specifier: string) =>
  specifier
    .replace(/^node:/, '')
    .split('/')
    .slice(0, specifier.startsWith('@') ? 2 : 1)
    .join('/');

const normalize = (s: string) => s.replace(/[^a-zA-Z]/g, '').toLowerCase();

const FRAMEWORK_OBJECTS = new Set(['req', 'res', 'request', 'response', 'reply', 'next', 'app', 'router', 'console']);

const BUILTIN_METHODS = new Set(
  (
    'push pop shift unshift slice splice concat join reverse sort map filter reduce forEach find findIndex some every ' +
    'flat flatMap includes indexOf lastIndexOf keys values entries fill from isArray then catch finally resolve reject ' +
    'race replace replaceAll split trim trimStart trimEnd toLowerCase toUpperCase padStart padEnd startsWith endsWith ' +
    'charAt charCodeAt match matchAll test exec search substring substr repeat toString toFixed valueOf getTime toISOString ' +
    'delete clear size json send status redirect render write close open emit once listen parse stringify assign freeze ' +
    'apply call bind log warn error info debug query execute append remove click focus blur submit reset select ' +
    'addEventListener removeEventListener preventDefault stopPropagation safeParse parseAsync optional nullable default ' +
    'connect disconnect start stop pause play load save update create insert'
  ).split(' '),
);
