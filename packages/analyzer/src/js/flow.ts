import { ts } from 'ts-morph';
import type { FlowEdge, FlowGraph, FlowKind, FlowNode, Risk } from '../schema.js';
import { iterationCallback, loopHeader, type LoopInfo } from './body.js';
import { clip, describeValue, flat } from './describe.js';
import { isChainLink, type Effect } from './effects.js';
import { calleeName, isFunctionNode, isInlineFunction, skipOuter, type Unit } from './units.js';

/** Where control can come from, and the label for the edge it will take. */
interface Exit {
  from: string;
  label: string;
  back?: boolean;
}

interface LoopScope {
  id: string;
  breaks: Exit[];
  isSwitch: boolean;
}

export interface FlowContext {
  loops: Map<ts.Node, LoopInfo>;
  loopRisks: Map<LoopInfo, Risk[]>;
  risks: Risk[];
  effectOf(node: ts.Node): Effect | undefined;
  calls(node: ts.Node): Unit | undefined;
}

const MAX_NODES = 250;
const LEAVES = new Set<FlowKind>(['step', 'call', 'return', 'throw']);

export function buildFlow(unit: Unit, ctx: FlowContext): FlowGraph {
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  const scopes: LoopScope[] = [];
  const ids = new Set<string>();
  let inside: FlowNode['inside'];
  const fn = unit.fn!;
  const sf = fn.getSourceFile();
  const line = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1;

  /** Draws steps as part of a loop, branch or `try`. */
  const within = <T>(id: string, side: string, draw: () => T): T => {
    const outer = inside;
    inside = { id, side };
    const result = draw();
    inside = outer;
    return result;
  };

  const link = (exits: Exit[], target: string) => {
    for (const e of exits) {
      if (edges.some((x) => x.source === e.from && x.target === target && x.label === e.label)) continue;
      edges.push({ id: `f${edges.length}`, source: e.from, target, label: e.label, back: e.back });
    }
  };

  const add = (
    kind: FlowKind,
    label: string,
    node: ts.Node,
    preds: Exit[],
    extra: Partial<FlowNode> & { end?: ts.Node; own?: string } = {},
  ): string => {
    const { end, own, ...rest } = extra;
    let id = rest.id ?? `${unit.id}~${kind}@${line(node.getStart())}`;
    for (let i = 2; ids.has(id); i++) id = `${rest.id ?? `${unit.id}~${kind}@${line(node.getStart())}`}.${i}`;
    ids.add(id);
    const startLine = line(node.getStart());
    const endLine = line((end ?? node).end);
    nodes.push({
      kind,
      label: clip(label, 64),
      detail: clip(flat(node.getText()), 160),
      filePath: unit.rel,
      startLine,
      endLine,
      awaits: false,
      text: own ?? tokensOf([node], callbacksIn(node)),
      inside,
      // Containers do not repeat the warnings of the steps inside them.
      risks: LEAVES.has(kind) ? ctx.risks.filter((r) => r.startLine >= startLine && r.endLine <= endLine) : [],
      ...rest,
      id,
    });
    link(preds, id);
    return id;
  };

  const facts = (node: ts.Node) => {
    let awaits = false;
    let effect: Effect | undefined;
    let call: Unit | undefined;
    let awaited: Unit | undefined;
    const visit = (n: ts.Node) => {
      if (isFunctionNode(n) && n !== node) return;
      if (ts.isAwaitExpression(n)) {
        awaits = true;
        awaited ??= ctx.calls(skipOuter(n.expression));
      }
      if ((ts.isCallExpression(n) || ts.isTaggedTemplateExpression(n)) && !isChainLink(n)) effect ??= ctx.effectOf(n);
      if (ts.isCallExpression(n)) call ??= ctx.calls(n);
      ts.forEachChild(n, visit);
    };
    visit(node);
    // In `send(res, await load())` the work happens in `load`.
    return { awaits, effect, call: awaited ?? call };
  };

  /** `items.map(async (x) => { ... })` anywhere inside a statement. */
  const iterations = (node: ts.Node): ts.CallExpression[] => {
    const found: ts.CallExpression[] = [];
    const visit = (n: ts.Node) => {
      const callback = iterationCallback(n);
      if (callback && isInlineFunction(callback) && ctx.loops.get(n)?.significant) {
        found.push(n as ts.CallExpression);
        return;
      }
      if (isFunctionNode(n)) return;
      ts.forEachChild(n, visit);
    };
    visit(node);
    return found;
  };

  /** The bodies that are drawn as steps of their own. */
  const callbacksIn = (node: ts.Node) => new Set<ts.Node>(iterations(node).map((call) => iterationCallback(call)!));

  const loopNode = (node: ts.Node, preds: Exit[]) => {
    const info = ctx.loops.get(node);
    const callback = iterationCallback(node);
    const body = callback ? (callback as ts.ArrowFunction).body : (node as ts.IterationStatement).statement;
    const source = ts.isForOfStatement(node) || ts.isForInStatement(node) ? node.expression : undefined;
    return add('loop', loopHeader(node), node, preds, {
      id: info?.id,
      own: tokensOf([node], new Set([body])),
      callsId: source && facts(source).call?.id,
      risks: (info && ctx.loopRisks.get(info)) ?? [],
    });
  };

  const block = (node: ts.Node | undefined, preds: Exit[]): Exit[] => {
    if (!node) return preds;
    return sequence(ts.isBlock(node) ? node.statements : [node as ts.Statement], preds);
  };

  const sequence = (statements: readonly ts.Statement[], start: Exit[]): Exit[] => {
    let preds = start;
    let plain: ts.Statement[] = [];
    const flush = () => {
      if (!plain.length) return;
      const [first] = plain;
      const more = plain.length > 1 ? `  +${plain.length - 1} more` : '';
      const id = add('step', clip(statementLabel(first!), 64 - more.length) + more, first!, preds, { end: plain.at(-1), own: tokensOf(plain) });
      preds = [{ from: id, label: '' }];
      plain = [];
    };
    for (const s of statements) {
      if (nodes.length > MAX_NODES) break;
      if (isFunctionNode(s) || ts.isTypeAliasDeclaration(s) || ts.isInterfaceDeclaration(s) || ts.isEmptyStatement(s)) continue;
      if (isPlain(s)) {
        plain.push(s);
        continue;
      }
      flush();
      preds = statement(s, preds);
      if (!preds.length) break; // Anything after a return is unreachable.
    }
    flush();
    return preds;
  };

  const isPlain = (s: ts.Statement) => {
    if (!ts.isExpressionStatement(s) && !ts.isVariableStatement(s) && !ts.isClassDeclaration(s)) return false;
    const { awaits, effect, call } = facts(s);
    return !awaits && !effect && !call && !iterations(s).length;
  };

  const statement = (s: ts.Statement, preds: Exit[]): Exit[] => {
    if (ts.isBlock(s)) return sequence(s.statements, preds);
    if (ts.isLabeledStatement(s)) return statement(s.statement, preds);

    if (ts.isIfStatement(s)) {
      const test = working(s.expression, preds);
      const id = add('branch', `if (${flat(s.expression.getText())})`, s, test, { own: `if ${tokensOf([s.expression], callbacksIn(s.expression))}`, awaits: facts(s.expression).awaits, callsId: facts(s.expression).call?.id });
      const yes = within(id, 'yes', () => block(s.thenStatement, [{ from: id, label: 'yes' }]));
      const no: Exit[] = [{ from: id, label: 'no' }];
      return [...yes, ...(s.elseStatement ? within(id, 'no', () => block(s.elseStatement, no)) : no)];
    }

    if (ts.isForOfStatement(s) || ts.isForInStatement(s) || ts.isForStatement(s) || ts.isWhileStatement(s) || ts.isDoStatement(s)) {
      const id = loopNode(s, preds);
      const scope: LoopScope = { id, breaks: [], isSwitch: false };
      scopes.push(scope);
      const exits = within(id, 'each', () => block(s.statement, [{ from: id, label: ts.isWhileStatement(s) || ts.isDoStatement(s) ? 'while true' : 'each' }]));
      scopes.pop();
      link(exits.map((e) => ({ ...e, label: e.label || 'next', back: true })), id);
      return [{ from: id, label: 'done' }, ...scope.breaks];
    }

    if (ts.isTryStatement(s)) {
      const id = add('try', 'try', s.tryBlock, preds, { own: 'try' });
      let exits = within(id, 'try', () => block(s.tryBlock, [{ from: id, label: '' }]));
      if (s.catchClause) {
        const name = s.catchClause.variableDeclaration?.name.getText();
        const caught = add('catch', name ? `catch (${name})` : 'catch', s.catchClause, [{ from: id, label: 'on error' }], { own: `catch ${name ?? ''}` });
        exits = [...exits, ...within(caught, '', () => block(s.catchClause!.block, [{ from: caught, label: '' }]))];
      }
      if (s.finallyBlock) {
        const final = add('finally', 'finally', s.finallyBlock, exits.length ? exits : [{ from: id, label: 'always' }], { own: 'finally' });
        const after = within(final, '', () => block(s.finallyBlock, [{ from: final, label: '' }]));
        return exits.length ? after : [];
      }
      return exits;
    }

    if (ts.isSwitchStatement(s)) {
      const id = add('branch', `switch (${flat(s.expression.getText())})`, s, preds, { own: tokensOf([s], new Set(s.caseBlock.clauses.flatMap((c) => stepsOf(c.statements)))), callsId: facts(s.expression).call?.id });
      const scope: LoopScope = { id, breaks: [], isSwitch: true };
      scopes.push(scope);
      let falling: Exit[] = [];
      let hasDefault = false;
      for (const clause of s.caseBlock.clauses) {
        const isDefault = ts.isDefaultClause(clause);
        hasDefault ||= isDefault;
        const label = isDefault ? 'default' : clip(flat(clause.expression.getText()), 24);
        falling = within(id, label, () => sequence(clause.statements, [...falling, { from: id, label }]));
      }
      scopes.pop();
      return [...falling, ...scope.breaks, ...(hasDefault ? [] : [{ from: id, label: 'no match' }])];
    }

    if (ts.isReturnStatement(s)) {
      const before = s.expression ? working(s.expression, preds) : preds;
      const f = facts(s);
      add('return', s.expression ? `return ${describeValue(s.expression)}` : 'return', s, before, {
        awaits: f.awaits,
        touches: f.effect?.kind,
        callsId: f.call?.id,
      });
      return [];
    }
    if (ts.isThrowStatement(s)) {
      add('throw', `throw ${describeValue(s.expression)}`, s, preds, { callsId: facts(s).call?.id });
      return [];
    }
    if (ts.isBreakStatement(s)) {
      const scope = scopes.at(-1);
      scope?.breaks.push(...preds.map((p) => ({ ...p, label: p.label || (scope.isSwitch ? '' : 'break') })));
      return [];
    }
    if (ts.isContinueStatement(s)) {
      const scope = scopes.findLast((x) => !x.isSwitch);
      if (scope) link(preds.map((p) => ({ ...p, label: p.label || 'continue', back: true })), scope.id);
      return [];
    }

    const inner = working(s, preds);
    const f = facts(s);
    // The loop node already tells the story of `items.forEach(...)`.
    if (inner !== preds && ts.isExpressionStatement(s) && iterationCallback(skipOuter(s.expression))) return inner;
    const id = add(f.effect || f.call ? 'call' : 'step', statementLabel(s), s, inner, {
      awaits: f.awaits,
      touches: f.effect?.kind,
      callsId: f.call?.id,
    });
    return [{ from: id, label: '' }];
  };

  /** Draws array-callback loops found inside an expression, before the expression itself. */
  const working = (node: ts.Node, start: Exit[]): Exit[] => {
    let preds = start;
    for (const call of iterations(node)) {
      const callback = iterationCallback(call) as ts.ArrowFunction | ts.FunctionExpression;
      const id = loopNode(call, preds);
      scopes.push({ id, breaks: [], isSwitch: false });
      const enter: Exit[] = [{ from: id, label: 'each' }];
      const { body } = callback;
      const exits = within(id, 'each', (): Exit[] => {
        if (ts.isBlock(body)) return sequence(body.statements, enter);
        const f = facts(body);
        const step = add(f.effect || f.call ? 'call' : 'step', flat(body.getText()), body, enter, {
          awaits: f.awaits,
          touches: f.effect?.kind,
          callsId: f.call?.id,
        });
        return [{ from: step, label: '' }];
      });
      scopes.pop();
      link(exits.map((e) => ({ ...e, label: e.label || 'next', back: true })), id);
      preds = [{ from: id, label: 'done' }];
    }
    return preds;
  };

  const entry = add('entry', `${unit.simpleName}(${fn.parameters.map((p) => p.name.getText()).join(', ')})`, unit.range, [], {
    risks: [],
    detail: '',
    own: tokensOf([fn], new Set(fn.body ? [fn.body] : [])),
  });
  const start: Exit[] = [{ from: entry, label: '' }];
  if (fn.body && ts.isBlock(fn.body)) sequence(fn.body.statements, start);
  else if (fn.body) {
    const body = fn.body as ts.Expression;
    const f = facts(body);
    add('return', `return ${describeValue(body)}`, body, working(body, start), { awaits: f.awaits, touches: f.effect?.kind, callsId: f.call?.id });
  }
  return { functionId: unit.id, nodes, edges };
}

/** What a `case` does, apart from the `break` that ends it: with or without one, the `switch` works differently. */
const stepsOf = (statements: readonly ts.Statement[]): ts.Statement[] =>
  statements.flatMap((s) => (ts.isBlock(s) ? stepsOf(s.statements) : ts.isBreakStatement(s) ? [] : [s]));

/** Code as it reads to the compiler, so comments, line breaks, quotes and trailing commas make no difference. */
function tokensOf(nodes: readonly ts.Node[], skip?: ReadonlySet<ts.Node>): string {
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if (skip?.has(n)) return void (out.at(-1) !== '…' && out.push('…'));
    if (n.kind >= ts.SyntaxKind.FirstJSDocNode && n.kind <= ts.SyntaxKind.LastJSDocNode) return;
    if (ts.isStringLiteral(n)) return void out.push(JSON.stringify(n.text));
    const children = n.getChildren();
    if (children.length) return children.forEach(visit);
    const text = ts.isJsxText(n) ? flat(n.text) : n.getText();
    if (!text || text === ';') return;
    if (/^[)\]}]$/.test(text) && out.at(-1) === ',') out.pop();
    out.push(text);
  };
  nodes.forEach(visit);
  return out.join(' ');
}

function statementLabel(s: ts.Statement): string {
  if (ts.isVariableStatement(s)) {
    const [d] = s.declarationList.declarations;
    if (d) {
      const init = d.initializer && skipOuter(d.initializer);
      const awaited = d.initializer && ts.isAwaitExpression(d.initializer) ? 'await ' : '';
      const value = init && ts.isCallExpression(init) ? `${awaited}${callText(init)}` : init ? describeValue(init) : '';
      return `${flat(d.name.getText())}${value ? ` = ${value}` : ''}`;
    }
  }
  if (ts.isExpressionStatement(s)) {
    const e = skipOuter(s.expression);
    const awaited = ts.isAwaitExpression(s.expression) ? 'await ' : '';
    if (ts.isCallExpression(e)) return awaited + callText(e);
  }
  return flat(s.getText()).replace(/;$/, '');
}

function callText(call: ts.CallExpression): string {
  const callee = flat(call.expression.getText()).replace(/^this\./, '');
  const name = callee.length > 40 ? calleeName(call) || clip(callee, 40) : callee;
  return `${name}(${call.arguments.length ? call.arguments.map((a) => (isInlineFunction(skipOuter(a)) ? '…' : describeValue(a))).join(', ') : ''})`;
}
