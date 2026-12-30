import { ts } from 'ts-morph';
import { describeArgs, clip, flat } from './describe.js';
import { ADDRESS_NAME, isChainLink, isSending, remoteEffect, sqlEffect, verbOf, type Effect, type Effects } from './effects.js';
import { componentOf, type Context, type Contexts, type Pages } from './react.js';
import type { Routes } from './routes.js';
import { calleeName, isFunctionNode, isInlineFunction, skipOuter, type Unit, type Units } from './units.js';

export interface LoopInfo {
  id: string;
  unit: Unit;
  node: ts.Node;
  kind: string;
  label: string;
  /** Worth listing: a real loop statement, or a callback that does more than reshape data. */
  significant: boolean;
  /** Retry and paging loops repeat calls by design. */
  deliberate: boolean;
}

export interface CallRecord {
  from: Unit;
  to: Unit;
  args: string;
  inferred: boolean;
  /** `prop`: handed to a component or element, as in `onSubmit={save}`. */
  via: 'call' | 'callback' | 'render' | 'new' | 'prop';
  node: ts.Node;
  loop?: LoopInfo;
  /** The caller forwards its own `sql` parameter. */
  passesSql?: boolean;
  /** Set when a URL is passed, as in `api('/orders')`. */
  remote?: Effect;
  /** The caller forwards an address it was given. */
  passesUrl?: boolean;
  /** Set when a SQL string is passed, as in `queryOne(db, 'SELECT ...')`. */
  sql?: Effect;
}

export interface EffectRecord {
  from: Unit;
  effect: Effect;
  loop?: LoopInfo;
}

const ITERATORS = /^(?:map|forEach|filter|flatMap|reduce|reduceRight|some|every|find|findIndex)$/;
const DELIBERATE =
  /attempt|retr(?:y|ies)|\btries\b|backoff|\bpoll|while\s*\(\s*(?:true|1)\s*\)|for\s*\(\s*;\s*;\s*\)|batch|chunk|\bpages?\b|cursor|offset|hasMore|hasNext/i;

/** A loop that sleeps between rounds is polling or rate limiting. */
const WAITS = /\b(?:sleep|delay|wait|setTimeout)\s*\(/;

/** False for functions that run later, such as `onClick={() => remove(id)}` in a list. */
function runsInPlace(fn: ts.Node): boolean {
  let p = fn.parent;
  while (ts.isParenthesizedExpression(p)) p = p.parent;
  if (!ts.isCallExpression(p)) return false;
  return !/^(?:on|once|addEventListener|setTimeout|setInterval|setImmediate|subscribe|useCallback|useEffect|useMemo)$/.test(calleeName(p));
}

export const iterationCallback = (node: ts.Node): ts.Expression | undefined =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  ITERATORS.test(node.expression.name.text) &&
  node.arguments[0]
    ? skipOuter(node.arguments[0])
    : undefined;

export function loopHeader(node: ts.Node): string {
  if (ts.isCallExpression(node)) {
    const callee = node.expression as ts.PropertyAccessExpression;
    const list = flat(callee.expression.getText());
    return `${list.length > 30 ? `…${list.slice(-28)}` : list}.${callee.name.text}(…)`;
  }
  if (ts.isDoStatement(node)) return `do … while (${clip(flat(node.expression.getText()), 40)})`;
  const body = (node as ts.IterationStatement).statement;
  const text = node.getSourceFile().text.slice(node.getStart(), body.getStart());
  return clip(flat(text), 60);
}

/** Everything the graph needs to know about function bodies, gathered in one pass. */
export class Bodies {
  calls: CallRecord[] = [];
  effects: EffectRecord[] = [];
  readonly loops: LoopInfo[] = [];
  readonly loopAt = new Map<ts.Node, LoopInfo>();
  readonly contextReads: { from: Unit; context: Context; node: ts.Node }[] = [];
  private counters = new Map<Unit, number>();

  constructor(
    private readonly units: Units,
    private readonly effectsOf: Effects,
    private readonly routes: Routes,
    private readonly pages: Pages,
    private readonly contexts: Contexts,
  ) {}

  walk(unit: Unit, root: ts.Node) {
    if (unit.fn) {
      for (const p of unit.fn.parameters) if (p.initializer) this.visit(unit, p.initializer, undefined);
      if (unit.fn.body) this.visit(unit, unit.fn.body, undefined);
    } else ts.forEachChild(root, (child) => this.visit(unit, child, undefined));
  }

  /**
   * Many projects wrap their driver in a helper such as `execute(db, sql)`. Credit the
   * query to the function that wrote the SQL, where the table name is known. The same
   * goes for `api('/orders')` around fetch.
   */
  unwrapHelpers() {
    const helpers = new Map<Unit, string>();
    const clients = new Map<Unit, NonNullable<Effect['forwards']>>();
    const credited = new Set<Unit>();
    for (const { from, effect } of this.effects) {
      if (effect.forwards && from.fn) clients.set(from, effect.forwards);
      if (effect.kind === 'db' && effect.label === effect.engine) helpers.set(from, effect.engine);
    }
    // A helper may call another helper: queryOne -> query -> db.execute.
    for (let i = 0; i < 2; i++) {
      for (const c of this.calls) {
        const engine = helpers.get(c.to);
        if (engine && c.passesSql && !helpers.has(c.from)) helpers.set(c.from, engine);
        const client = clients.get(c.to);
        // const get = (path) => request('GET', path)
        if (client && c.passesUrl && !c.remote && c.from.fn && !clients.has(c.from)) {
          const args = ts.isCallExpression(c.node) ? c.node.arguments : [];
          const method = client.method ?? (ts.isCallExpression(c.node) ? verbOf(c.node, args) : undefined);
          // const act = (path, body) => api(path, body)
          const passed = client.sends && args[client.sends.arg] && skipOuter(args[client.sends.arg]!);
          const own = passed ? c.from.fn.parameters.findIndex((p) => p.name.getText() === passed.getText()) : -1;
          const always = !method && own < 0 && isSending(client.sends, args) ? client.sends!.verb : undefined;
          clients.set(c.from, { base: client.base, method: method ?? always, sends: own >= 0 ? { ...client.sends!, arg: own } : undefined });
        }
      }
    }
    this.calls = this.calls.filter((c) => {
      const client = clients.get(c.to);
      if (c.remote && client) {
        credited.add(c.to);
        const sent = ts.isCallExpression(c.node) && isSending(client.sends, c.node.arguments) ? client.sends!.verb : undefined;
        const method = client.method ?? c.remote.method ?? sent ?? 'GET';
        const effect: Effect = { ...c.remote, method, op: /^(?:GET|HEAD)$/.test(method) ? 'read' : 'write', path: c.remote.path && client.base + c.remote.path };
        this.effects.push({ from: c.from, effect, loop: c.loop });
        return false;
      }
      if (client && clients.has(c.from) && c.passesUrl) credited.add(c.to);
      const engine = c.sql && helpers.get(c.to);
      if (!engine) return true;
      this.effects.push({ from: c.from, effect: { ...c.sql!, engine }, loop: c.loop });
      return false;
    });
    // Its callers now show the real addresses, so the helper's own "some address" says nothing.
    this.effects = this.effects.filter(({ from, effect }) => !(effect.forwards && credited.has(from)));
  }

  private visit(unit: Unit, node: ts.Node, loop: LoopInfo | undefined): void {
    if (isFunctionNode(node) && this.units.at(node)) return; // Has its own node.
    if (loop && isInlineFunction(node) && !runsInPlace(node)) loop = undefined;
    const each = (child: ts.Node | undefined, l = loop) => child && this.visit(unit, child, l);

    if (ts.isForOfStatement(node) || ts.isForInStatement(node)) {
      // The iterable is evaluated once, so a query there is fine.
      each(node.expression);
      return each(node.statement, this.open(unit, node, ts.isForOfStatement(node) ? 'for…of' : 'for…in', true));
    }
    if (ts.isForStatement(node)) {
      const inner = this.open(unit, node, 'for', true);
      each(node.initializer);
      each(node.condition, inner);
      each(node.incrementor, inner);
      return each(node.statement, inner);
    }
    if (ts.isWhileStatement(node) || ts.isDoStatement(node)) {
      const inner = this.open(unit, node, ts.isDoStatement(node) ? 'do…while' : 'while', true);
      each(node.expression, inner);
      return each(node.statement, inner);
    }
    if (ts.isCallExpression(node)) return this.call(unit, node, loop);
    if (ts.isTaggedTemplateExpression(node) && !isChainLink(node)) {
      const effect = this.effectsOf.classify(node);
      if (effect) this.effect(unit, effect, loop);
    }
    if (ts.isNewExpression(node)) {
      const ctor = this.units.resolveConstructor(node);
      if (ctor) this.record(unit, ctor, node, node.arguments ?? [], false, 'new', loop);
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      // `<Route element={<Page />}>` says where a page lives. It does not render it here.
      const component = this.pages.wiring.has(node) ? undefined : componentOf(node, this.units);
      if (component) this.record(unit, component, node, [], false, 'render', loop);
    }
    if (ts.isJsxAttribute(node) && node.initializer && ts.isJsxExpression(node.initializer) && node.initializer.expression) {
      const e = skipOuter(node.initializer.expression);
      if ((ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) && !this.pages.wiring.has(e)) {
        const known = this.units.resolve(e);
        const passed = known ?? this.contexts.member(e);
        // It runs later, not once per round of the loop around it.
        if (passed) this.record(unit, passed, e, [], !known, 'prop', undefined, node.name.getText());
      }
    }
    ts.forEachChild(node, (child) => each(child));
  }

  private call(unit: Unit, node: ts.CallExpression, loop: LoopInfo | undefined) {
    const each = (child: ts.Node, l = loop) => this.visit(unit, child, l);
    if (this.routes.wiring.has(node)) return ts.forEachChild(node, (c) => each(c));

    const target = this.units.resolve(node.expression);
    const effect = !target && !isChainLink(node) ? this.effectsOf.classify(node) : undefined;
    const context = this.contexts.readBy(node);
    if (context) this.contextReads.push({ from: unit, context, node });
    const guessed = target || effect ? undefined : (this.contexts.member(node.expression) ?? this.units.guess(node.expression));
    if (effect) this.effect(unit, effect, loop);
    const callee = target ?? guessed;
    if (callee) this.record(unit, callee, node, node.arguments, !target, 'call', loop);

    const callback = !target && iterationCallback(node);
    const inner = callback ? this.iteration(unit, node, callback) : loop;
    each(node.expression);
    node.arguments.forEach((arg, i) => {
      const e = skipOuter(arg);
      const within = i === 0 ? inner : loop;
      if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) {
        const passed = this.units.resolve(e);
        if (passed) this.record(unit, passed, e, [], false, 'callback', within);
      }
      each(arg, within);
    });
  }

  private iteration(unit: Unit, node: ts.CallExpression, callback: ts.Expression): LoopInfo | undefined {
    const inline = isInlineFunction(callback);
    if (!inline && !this.units.resolve(callback)) return undefined;
    const sf = node.getSourceFile();
    const lines = inline
      ? sf.getLineAndCharacterOfPosition(callback.end).line - sf.getLineAndCharacterOfPosition(callback.getStart()).line
      : 0;
    const significant = inline && ts.isBlock(callback.body) && lines >= 2;
    return this.open(unit, node, `.${calleeName(node)}()`, significant);
  }

  private open(unit: Unit, node: ts.Node, kind: string, significant: boolean): LoopInfo {
    const n = (this.counters.get(unit) ?? 0) + 1;
    this.counters.set(unit, n);
    const label = loopHeader(node);
    const deliberate = DELIBERATE.test(label) || WAITS.test(node.getText());
    const loop: LoopInfo = { id: `${unit.id}~loop${n}`, unit, node, kind, label, significant, deliberate };
    this.loops.push(loop);
    this.loopAt.set(node, loop);
    return loop;
  }

  private effect(from: Unit, effect: Effect, loop: LoopInfo | undefined) {
    if (loop) loop.significant = true;
    this.effects.push({ from, effect, loop });
  }

  private record(
    from: Unit,
    to: Unit,
    node: ts.Node,
    args: readonly ts.Expression[],
    inferred: boolean,
    via: CallRecord['via'],
    loop: LoopInfo | undefined,
    label?: string,
  ) {
    if (to.isTest) return;
    if (loop && via === 'call' && to.async) loop.significant = true;
    this.calls.push({
      from,
      to,
      args: label ?? (via === 'render' ? 'renders' : describeArgs(args)),
      inferred,
      via,
      node,
      loop,
      remote: via === 'call' ? remoteEffect(node, args, this.units) : undefined,
      sql: via === 'call' ? sqlEffect(node, args, this.units) : undefined,
      passesUrl: via === 'call' && args.some((a) => ADDRESS_NAME.test(a.getText()) && this.units.isParameter(skipOuter(a))),
      passesSql: args.some((a) => /^(?:sql|query|text|statement)$/i.test(a.getText())),
    });
  }
}
