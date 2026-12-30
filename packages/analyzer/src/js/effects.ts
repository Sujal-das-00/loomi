import { ts } from 'ts-morph';
import { calleeName, isFunctionNode, isInlineFunction, rootOf, skipOuter, type Units } from './units.js';

/** A call that leaves the process: a database, queue or outside service. */
export interface Effect {
  kind: 'db' | 'external_api';
  /** Table, model or service name. */
  label: string;
  /** What it runs on, e.g. "Prisma" or "Stripe SDK". */
  engine: string;
  op: 'read' | 'write';
  node: ts.Node;
  /** HTTP only. */
  method?: string;
  /** HTTP only: the address to look for among this project's own endpoints. */
  path?: string;
  /** HTTP only: the function was given the address, so its callers know the real one. */
  forwards?: { base: string; method?: string; sends?: Sends };
}

/** `body ? 'POST' : 'GET'`: the verb a helper uses when it is given this argument, or this key of it. */
export interface Sends {
  arg: number;
  key?: string;
  verb: string;
}

/** Whether a call hands the helper what makes it send. */
export function isSending(sends: Sends | undefined, args: readonly ts.Expression[]): boolean {
  const arg = sends && args[sends.arg] && skipOuter(args[sends.arg]!);
  if (!arg || arg.getText() === 'undefined' || arg.kind === ts.SyntaxKind.NullKeyword) return false;
  return !sends.key || (ts.isObjectLiteralExpression(arg) && arg.properties.some((p) => p.name?.getText() === sends.key));
}

const DB_PACKAGES: Record<string, string> = {
  pg: 'PostgreSQL', 'pg-promise': 'PostgreSQL', postgres: 'PostgreSQL', '@vercel/postgres': 'PostgreSQL',
  '@neondatabase/serverless': 'PostgreSQL', slonik: 'PostgreSQL', mysql: 'MySQL', mysql2: 'MySQL',
  sqlite3: 'SQLite', 'better-sqlite3': 'SQLite', sqlite: 'SQLite', '@libsql/client': 'SQLite',
  mongodb: 'MongoDB', mongoose: 'MongoDB', '@prisma/client': 'Prisma', knex: 'Knex', kysely: 'Kysely',
  'drizzle-orm': 'Drizzle', sequelize: 'Sequelize', typeorm: 'TypeORM', redis: 'Redis', ioredis: 'Redis',
  '@upstash/redis': 'Redis', '@supabase/supabase-js': 'Supabase', kafkajs: 'Kafka', bullmq: 'BullMQ',
  bull: 'Bull', amqplib: 'RabbitMQ', mssql: 'SQL Server',
};

const HTTP_PACKAGES = new Set(['axios', 'node-fetch', 'undici', 'got', 'ky', 'superagent', 'needle', 'ofetch', 'cross-fetch']);

const SDK_PACKAGES: [RegExp, string][] = [
  [/^stripe$|^@stripe\//, 'Stripe'], [/^razorpay$/, 'Razorpay'], [/paypal/, 'PayPal'], [/^twilio$/, 'Twilio'],
  [/^openai$/, 'OpenAI'], [/^@anthropic-ai\/sdk$/, 'Anthropic'], [/^@google\/(?:generative-ai|genai)$/, 'Google AI'],
  [/^groq-sdk$/, 'Groq'], [/^nodemailer$/, 'Email (SMTP)'], [/^resend$/, 'Resend'], [/^@sendgrid\//, 'SendGrid'],
  [/^@aws-sdk\/|^aws-sdk$/, 'AWS'], [/^googleapis$/, 'Google APIs'], [/^cloudinary$/, 'Cloudinary'],
  [/^firebase-admin$|^firebase$/, 'Firebase'], [/^pusher$/, 'Pusher'], [/^web-push$/, 'Web Push'],
  [/^@slack\//, 'Slack'], [/^@octokit\//, 'GitHub'], [/^@elastic\//, 'Elasticsearch'],
];

/** Names that mean "database" whatever is called on them. */
const STRONG_DB = /^_?(?:prisma|mongoose|knex|sequelize|supabase|redis|redisClient|drizzle)$/i;
/** Names that usually mean a connection, trusted only with a query-like method. */
const WEAK_DB = /^_?(?:db|database|pool|conn|connection|tx|trx|sql|mysql|sqlite|pgClient|dbClient|dataSource|entityManager|getDb|getPool|getDatabase)$/i;
const DB_METHOD =
  /^(?:query|queryRow|execute|exec|raw|select|selectFrom|insert|insertInto|update|updateTable|delete|deleteFrom|prepare|run|all|get|one|many|any|none|oneOrNone|manyOrNone|collection|from|table|with|find\w*|create\w*|upsert\w*|aggregate|count\w*|save|groupBy|\$queryRaw\w*|\$executeRaw\w*|rpc)$/;
const NOT_A_QUERY =
  /^(?:\$?transaction|\$connect|\$disconnect|\$on|\$extends|\$use|connect|disconnect|end|close|release|getConnection|beginTransaction|commit|rollback|on|once|model|Schema|Types|define|authenticate|sync|createPool|createClient|createConnection|config|configure|set|init|use|createTransport|startSession|isValidObjectId|startTransaction|commitTransaction|abortTransaction|endSession|duplicate|quit|escape|escapeId|format|pragma|then|catch|finally)$/;
const WRITE = /^(?:insert|create|update|delete|upsert|save|remove|destroy|set|hset|lpush|rpush|sadd|zadd|incr|decr|expire|del|add|push|publish|send|replace|bulk|execute|\$execute|findOneAnd|findByIdAnd|increment|decrement)/i;
const MODEL_METHOD =
  /^(?:find\w*|create|insert\w*|update\w*|delete\w*|count\w*|estimatedDocumentCount|aggregate|exists|distinct|bulkWrite|bulkCreate|upsert|destroy|replaceOne|where|populate)$/;

interface Link {
  name: string;
  args?: readonly ts.Expression[];
}

/** `db.select().from(users)` -> [db, select(), from(users)] */
function chainOf(expr: ts.Expression): Link[] {
  const links: Link[] = [];
  let e = skipOuter(expr);
  let args: readonly ts.Expression[] | undefined;
  for (;;) {
    if (ts.isCallExpression(e)) {
      args = e.arguments;
      e = skipOuter(e.expression);
    } else if (ts.isTaggedTemplateExpression(e)) {
      args = [e.template];
      e = skipOuter(e.tag);
    } else if (ts.isPropertyAccessExpression(e)) {
      links.unshift({ name: e.name.text, args });
      args = undefined;
      e = skipOuter(e.expression);
    } else if (ts.isElementAccessExpression(e)) {
      const key = e.argumentExpression;
      links.unshift({ name: ts.isStringLiteralLike(key) ? key.text : key.getText(), args });
      args = undefined;
      e = skipOuter(e.expression);
    } else {
      const name = ts.isIdentifier(e) ? e.text : e.kind === ts.SyntaxKind.ThisKeyword ? 'this' : '';
      links.unshift({ name, args });
      return links;
    }
  }
}

/** Literal text of a string, template or constant. `${x}` becomes `{x}`. */
export function textOf(expr: ts.Expression | undefined, units: Units, depth = 0): string | undefined {
  if (!expr || depth > 4) return undefined;
  const e = skipOuter(expr);
  if (ts.isStringLiteralLike(e)) return e.text;
  if (ts.isTemplateExpression(e)) {
    return (
      e.head.text +
      e.templateSpans
        .map((s) => (textOf(s.expression, units, depth + 1) ?? `{${s.expression.getText()}}`) + s.literal.text)
        .join('')
    );
  }
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = textOf(e.left, units, depth + 1) ?? `{${e.left.getText()}}`;
    const right = textOf(e.right, units, depth + 1) ?? `{${e.right.getText()}}`;
    return left + right;
  }
  if (ts.isTaggedTemplateExpression(e)) return textOf(e.template as ts.Expression, units, depth + 1);
  if (ts.isIdentifier(e)) {
    const decl = units.symbol(e)?.declarations?.[0];
    if (decl && ts.isVariableDeclaration(decl) && decl.initializer && decl.parent.flags & ts.NodeFlags.Const) {
      return textOf(decl.initializer, units, depth + 1);
    }
  }
  return undefined;
}

function fromSql(sql: string): { table?: string; op: Effect['op'] } | undefined {
  if (!/^\s*(?:--.*\n\s*)*(?:select|insert|update|delete|with|replace|create|alter|drop|truncate|merge|call|show|begin|set)\b/i.test(sql)) {
    return undefined;
  }
  const write = /^\s*(?:insert|update|delete|replace|create|alter|drop|truncate|merge)\b/i.test(sql);
  const table = /\b(?:from|into|update|table|join)\s+(?:only\s+|if\s+(?:not\s+)?exists\s+)?[`"[]?([A-Za-z_][\w.]*)/i.exec(sql)?.[1];
  return { table, op: write || /\b(?:insert\s+into|update\s+\w+\s+set|delete\s+from)\b/i.test(sql) ? 'write' : 'read' };
}

/** The table and verb of a SQL string passed to some helper function. */
export function sqlEffect(node: ts.Node, args: readonly ts.Expression[], units: Units): Effect | undefined {
  for (const arg of args) {
    const text = textOf(arg, units);
    const sql = text && /\s/.test(text) ? fromSql(text) : undefined;
    if (sql?.table) return { kind: 'db', label: sql.table, engine: 'Database', op: sql.op, node };
  }
  return undefined;
}

/** The request made by a project helper such as `api('/orders', { method: 'POST' })`. */
export function remoteEffect(node: ts.Node, args: readonly ts.Expression[], units: Units): Effect | undefined {
  const at = args.findIndex((a) => /^(?:https?:\/\/|\/[\w{:-])/.test(textOf(a, units) ?? ''));
  if (at < 0) return undefined;
  const text = textOf(args[at], units);
  const method = verbOf(node, args);
  return {
    kind: 'external_api',
    label: externalLabel(text, args[at]),
    engine: 'HTTP',
    op: method && !/^(?:GET|HEAD)$/.test(method) ? 'write' : 'read',
    node,
    method,
    path: ownPath(text),
  };
}

/** The verb of `request('POST', '/x')`, `api('/x', { method: 'POST' })` or `api.post('/x')`. */
export function verbOf(node: ts.Node, args: readonly ts.Expression[]): string | undefined {
  for (const a of args) {
    const e = skipOuter(a);
    if (isInlineFunction(e)) continue;
    const written = ts.isStringLiteralLike(e) ? /^(GET|POST|PUT|PATCH|DELETE|HEAD)$/i.exec(e.text) : ts.isObjectLiteralExpression(e) ? /\bmethod:\s*['"`](\w+)['"`]/.exec(e.getText()) : null;
    if (written) return written[1]!.toUpperCase();
  }
  const called = ts.isCallExpression(node) ? calleeName(node) : '';
  if (/^del(?:ete)?$/i.test(called)) return 'DELETE';
  return /^(?:get|post|put|patch|head)$/i.test(called) ? called.toUpperCase() : undefined;
}

/**
 * `{BASE}/users/{user.id}{query(x)}?a=1` -> `/users/:id`. A value counts as a path part only
 * when it fills one, because `/users{query}` is still `/users`.
 */
function pathIn(url: string | undefined): string | undefined {
  if (!url) return undefined;
  let text = '';
  for (let i = 0; i < url.length; i++) {
    if (url[i] !== '{') {
      text += url[i];
      continue;
    }
    let depth = 0;
    let end = i;
    for (; end < url.length; end++) {
      if (url[end] === '{') depth++;
      else if (url[end] === '}' && --depth === 0) break;
    }
    text += `\0${/(\w+)\W*$/.exec(url.slice(i + 1, end))?.[1] ?? 'value'}\0`;
    i = end;
  }
  text = text.replace(/^(?:https?|wss?):\/\/[^/\0]*/, '').replace(/^\0\w+\0(?=\/)/, '').split(/[?#]/)[0]!;
  if (!text.startsWith('/')) return undefined;
  const parts = text.split('/').map((p) => p.replace(/^\0(\w+)\0$/, ':$1').replace(/\0\w+\0/g, ''));
  return parts.join('/').replace(/(.)\/+$/, '$1');
}

/** The part of an address that could be served by this same project. */
function ownPath(url: string | undefined): string | undefined {
  return isElsewhere(url) ? undefined : pathIn(url);
}

/** Whether an address names a machine other than this one. */
function isElsewhere(url: string | undefined): boolean {
  const host = /^\w+:\/\/([^/:{?]+)/.exec(url ?? '')?.[1];
  return !!host && !/^(?:localhost|127\.0\.0\.1)$/.test(host);
}

/** The fixed start of an address: `/api/v1` in `(env.URL ?? 'http://localhost:4000/api/v1') + path`. */
function basePath(expr: ts.Expression | undefined, units: Units, depth = 0): string {
  if (!expr || depth > 6) return '';
  const e = skipOuter(expr);
  if (ts.isBinaryExpression(e)) {
    const either = e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || e.operatorToken.kind === ts.SyntaxKind.BarBarToken;
    return either ? basePath(e.right, units, depth + 1) || basePath(e.left, units, depth + 1) : basePath(e.left, units, depth + 1);
  }
  if (ts.isTemplateExpression(e)) return e.head.text ? basePathOf(e.head.text) : basePath(e.templateSpans[0]?.expression, units, depth + 1);
  if (ts.isIdentifier(e)) {
    const decl = units.symbol(e)?.declarations?.[0];
    return decl && ts.isVariableDeclaration(decl) ? basePath(decl.initializer, units, depth + 1) : '';
  }
  return basePathOf(textOf(e, units) ?? '');
}
/** Parameters with such a name carry an address, not an id or a query. */
export const ADDRESS_NAME = /url|path|endpoint|uri|route|href/i;

const basePathOf = (text: string) => (/^(?:https?:\/\/[^/]*)?(\/[\w./-]*)$/.exec(text)?.[1] ?? '').replace(/\/$/, '');

function externalLabel(url: string | undefined, raw: ts.Expression | undefined): string {
  if (url) {
    const host = /^(?:https?|wss?):\/\/([^/:{?]+)/.exec(url)?.[1];
    const tail = pathIn(url);
    if (host && (!tail || !/^(?:localhost|127\.0\.0\.1)$/.test(host))) return host;
    if (tail && tail.length > 1) return tail.length > 48 ? `${tail.slice(0, 46)}…` : tail;
    const base = /^\{([^}]+)\}/.exec(url);
    if (base) return base[1]!.split('.').pop()!;
  }
  const text = raw?.getText() ?? '';
  return /^[\w.]{1,30}$/.test(text) ? `HTTP: ${text}` : 'HTTP request';
}

export function isChainLink(node: ts.Node): boolean {
  let p = node.parent;
  while (p && (ts.isParenthesizedExpression(p) || ts.isNonNullExpression(p))) p = p.parent;
  return ts.isPropertyAccessExpression(p) && ts.isCallExpression(p.parent) && p.parent.expression === p;
}

export class Effects {
  constructor(private readonly units: Units) {}

  /** Expects the outermost call of a chain. */
  classify(node: ts.CallExpression | ts.TaggedTemplateExpression): Effect | undefined {
    const links = chainOf(node);
    const root = links[0]!;
    const methods = links.slice(1).filter((l) => l.args);
    const rootExpr = rootOf(node);
    const pkg = this.units.packageOf(node);
    return (
      this.database(node, links, root, methods, pkg) ??
      this.model(node, links, rootExpr) ??
      this.http(node, links, root, methods, pkg, rootExpr) ??
      this.sdk(node, methods, pkg)
    );
  }

  private database(
    node: ts.Node,
    links: Link[],
    root: Link,
    methods: Link[],
    pkg: string | undefined,
  ): Effect | undefined {
    let engine = pkg ? DB_PACKAGES[pkg] : undefined;
    const at = links.findIndex((l) => STRONG_DB.test(l.name));
    const weakAt = links.findIndex((l) => WEAK_DB.test(l.name));
    const strong = at >= 0 && at < links.length;
    if (!engine && !strong && weakAt < 0) return undefined;
    // A known non-database package wins over a variable that happens to be called `db`.
    if (pkg && !engine && !strong && !/^\.|^@app/.test(pkg) && weakAt === 0) {
      if (HTTP_PACKAGES.has(pkg) || SDK_PACKAGES.some(([re]) => re.test(pkg))) return undefined;
    }

    // `sql\`...\`` and `db('users')` call the root itself.
    const calls = root.args ? [root, ...methods] : methods;
    const real = calls.filter((c) => !NOT_A_QUERY.test(c.name));
    if (real.length === 0) return undefined;
    const base = engine || strong ? (at >= 0 ? at : 0) : weakAt;
    const after = links.slice(base + 1);
    const firstCall = after.find((l) => l.args) ?? (root.args ? root : undefined);
    if (!firstCall || NOT_A_QUERY.test(firstCall.name)) return undefined;
    if (!engine && !strong && firstCall !== root && !DB_METHOD.test(firstCall.name)) return undefined;
    // Building blocks such as `eq(...)` or `new Queue(...)` are not queries.
    if (engine && !strong && weakAt < 0) {
      if (root.args && methods.length === 0) {
        if (!ts.isTaggedTemplateExpression(node) && !/^(?:sql|knex)$/i.test(root.name)) return undefined;
      } else if (!methods.some((m) => DB_METHOD.test(m.name) || WRITE.test(m.name) || MODEL_METHOD.test(m.name))) {
        if (engine !== 'Redis') return undefined;
      }
    }

    engine ??= this.engineFromName(links[base]?.name ?? '');
    let label: string | undefined;
    let op: Effect['op'] | undefined;
    for (const call of calls) {
      const first = call.args?.[0];
      if (!first) continue;
      const text = textOf(first, this.units);
      const sql = text && fromSql(text);
      if (sql) {
        label = sql.table;
        op = sql.op;
        break;
      }
      if (/^(?:from|into|table|collection|insert|insertInto|update|updateTable|delete|deleteFrom|selectFrom)$/.test(call.name) || call === root) {
        const name = text ?? (ts.isIdentifier(first) ? first.text : undefined);
        if (name && /^[\w.]+$/.test(name)) label ??= name;
      }
    }
    // prisma.order.findMany(): the model sits between the client and the method.
    if (!label && /Prisma|TypeORM|Drizzle/.test(engine)) {
      const between = after.slice(0, after.indexOf(firstCall)).filter((l) => l.name !== 'query');
      label = between.at(-1)?.name;
    }
    op ??= real.some((c) => WRITE.test(c.name)) ? 'write' : 'read';
    return { kind: 'db', label: label ?? engine, engine, op, node };
  }

  private engineFromName(name: string): string {
    if (/prisma/i.test(name)) return 'Prisma';
    if (/mongo/i.test(name)) return 'MongoDB';
    if (/redis/i.test(name)) return 'Redis';
    if (/supabase/i.test(name)) return 'Supabase';
    if (/knex/i.test(name)) return 'Knex';
    if (/sequelize/i.test(name)) return 'Sequelize';
    if (/drizzle/i.test(name)) return 'Drizzle';
    if (/mysql/i.test(name)) return 'MySQL';
    if (/sqlite/i.test(name)) return 'SQLite';
    return 'Database';
  }

  /** `Order.find()` where Order = mongoose.model(...) or a Sequelize model class. */
  private model(node: ts.Node, links: Link[], root: ts.Expression): Effect | undefined {
    if (!ts.isIdentifier(root) || !/^[A-Z]/.test(root.text)) return undefined;
    const call = links.find((l) => l.args);
    if (!call || !MODEL_METHOD.test(call.name)) return undefined;
    let engine: string | undefined;
    for (const decl of this.units.symbol(root)?.declarations ?? []) {
      if (ts.isVariableDeclaration(decl) || ts.isExportAssignment(decl) || ts.isBinaryExpression(decl)) {
        const text = decl.getText();
        if (/\bmodel\s*(?:<[^>]*>)?\(/.test(text)) engine = 'MongoDB';
        else if (/\.define\(/.test(text)) engine = 'Sequelize';
      } else if (ts.isClassLike(decl)) {
        const base = decl.heritageClauses?.[0]?.types[0]?.expression.getText();
        if (base && /^(?:Model|BaseEntity|Sequelize\.Model)$/.test(base)) engine = base === 'BaseEntity' ? 'TypeORM' : 'Sequelize';
      }
    }
    if (!engine) return undefined;
    return { kind: 'db', label: root.text, engine, op: WRITE.test(call.name) ? 'write' : 'read', node };
  }

  private http(
    node: ts.Node,
    links: Link[],
    root: Link,
    methods: Link[],
    pkg: string | undefined,
    rootExpr: ts.Expression,
  ): Effect | undefined {
    const isFetch = root.name === 'fetch' && !!root.args && !this.units.resolve(rootExpr);
    const isWindowFetch = /^(?:window|globalThis|self)$/.test(root.name) && links[1]?.name === 'fetch';
    const isClient = (pkg && HTTP_PACKAGES.has(pkg)) || (root.name === 'axios' && !this.units.resolve(rootExpr));
    if (!isFetch && !isWindowFetch && !isClient) return undefined;
    const call = isFetch ? root : isWindowFetch ? links[1]! : root.args ? root : methods[0];
    if (!call?.args) return undefined;
    if (isClient && call !== root && !/^(?:get|post|put|patch|delete|head|options|request|stream|fetch)$/.test(call.name)) return undefined;
    let target = call.args[0];
    let method = call.name;
    const config = [...call.args].map(skipOuter).find(ts.isObjectLiteralExpression);
    for (const p of config?.properties ?? []) {
      if (!ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name)) continue;
      if (p.name.text === 'method') method = textOf(p.initializer, this.units) ?? method;
      if (p.name.text === 'url' && target && ts.isObjectLiteralExpression(skipOuter(target))) target = p.initializer;
    }
    const text = textOf(target, this.units);
    const verb = /^(?:get|post|put|patch|delete|head)$/i.test(method) ? method.toUpperCase() : undefined;
    const start = target && this.beforePath(target, text);
    const own = start === undefined ? ownPath(text) : undefined;
    const base = start ?? ((isClient && this.clientBase(rootExpr)) || (!text || text.startsWith('{') ? basePath(target, this.units) : ''));
    const given = start !== undefined || (!pathIn(text) && !isElsewhere(text) && !!target && this.takesAddress(target));
    return {
      kind: 'external_api',
      label: externalLabel(text, target),
      engine: 'HTTP',
      op: verb && !/^(?:GET|HEAD)$/.test(verb) ? 'write' : 'read',
      node,
      // A verb held in a variable is unknown, but a plain fetch is a GET.
      method: verb ?? (/^(?:fetch|request|stream|options|axios)$/.test(method) && !config?.properties.some((p) => p.name?.getText() === 'method') ? 'GET' : undefined),
      path: own && base + own,
      forwards: given ? { base, method: verb, sends: verb ? undefined : this.sendsWhen(node, config) } : undefined,
    };
  }

  private sendsWhen(node: ts.Node, config: ts.ObjectLiteralExpression | undefined): Sends | undefined {
    const property = config?.properties.find((p) => p.name?.getText() === 'method');
    if (!property?.name) return undefined;
    let fn: ts.Node | undefined = node;
    while (fn && !isFunctionNode(fn)) fn = fn.parent;
    if (!fn || !isFunctionNode(fn)) return undefined;
    const params = fn.parameters.map((p) => (ts.isObjectBindingPattern(p.name) ? [...p.name.elements] : [p]));
    let value = skipOuter(ts.isPropertyAssignment(property) ? property.initializer : (property.name as ts.Expression));
    if (ts.isIdentifier(value)) {
      const name = value.text;
      const local = this.units.symbol(value)?.declarations?.[0];
      const from = params.flat().find((p) => p.name.getText() === name)?.initializer ?? (local && ts.isVariableDeclaration(local) ? local.initializer : undefined);
      if (!from) return undefined;
      value = skipOuter(from);
    }
    if (!ts.isConditionalExpression(value)) return undefined;
    const verbs = [value.whenTrue, value.whenFalse].map((e) => (ts.isStringLiteralLike(skipOuter(e)) ? (skipOuter(e) as ts.StringLiteral).text.toUpperCase() : ''));
    const verb = verbs.find((v) => /^(?:POST|PUT|PATCH|DELETE)$/.test(v));
    if (!verb || !verbs.includes('GET')) return undefined;
    const asked = new Set(value.condition.getText().match(/[\w$]+/g));
    for (const [arg, names] of params.entries()) {
      const hit = names.find((p) => asked.has(p.name.getText()));
      if (hit) return { arg, key: ts.isBindingElement(hit) ? (hit.propertyName ?? hit.name).getText() : undefined, verb };
    }
    return undefined;
  }

  /** `/api` for `axios.create({ baseURL: 'https://x.test/api' })`. */
  private clientBase(root: ts.Expression): string {
    const decl = ts.isIdentifier(root) ? this.units.symbol(root)?.declarations?.[0] : undefined;
    const init = decl && ts.isVariableDeclaration(decl) && decl.initializer ? skipOuter(decl.initializer) : undefined;
    const config = init && ts.isCallExpression(init) && init.arguments[0] ? skipOuter(init.arguments[0]) : undefined;
    const base = config && ts.isObjectLiteralExpression(config) ? config.properties.find((p) => p.name?.getText() === 'baseURL') : undefined;
    return base && ts.isPropertyAssignment(base) ? basePath(base.initializer, this.units) : '';
  }

  /**
   * `/api` for `/api${path}` or `BASE + path`, where `path` was handed to this function: only its
   * callers know the address. Undefined for anything else, such as `/users/${id}` or `/users${query}`.
   */
  private beforePath(target: ts.Expression, text: string | undefined): string | undefined {
    const e = skipOuter(target);
    const last = ts.isTemplateExpression(e) ? (e.templateSpans.at(-1)!.literal.text ? undefined : e.templateSpans.at(-1)!.expression) : ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken ? e.right : undefined;
    const name = last && skipOuter(last);
    if (!text || !name || !ts.isIdentifier(name) || !ADDRESS_NAME.test(name.text) || !this.units.isParameter(name)) return undefined;
    const before = text.slice(0, -`{${last!.getText()}}`.length);
    if (/[/?=&]$/.test(before)) return undefined;
    if (isElsewhere(before)) return undefined;
    if (!before.startsWith('{')) return basePathOf(before);
    return basePath(target, this.units) + basePathOf(/^\{[^{}]*\}(.*)$/.exec(before)?.[1] ?? '');
  }

  private takesAddress(target: ts.Expression): boolean {
    if (this.units.isParameter(skipOuter(target))) return true;
    return !!ts.forEachChild(target, (c) => (ts.isExpression(c) || ts.isTemplateSpan(c)) && this.takesAddress(c as ts.Expression) ? true : undefined);
  }

  private sdk(node: ts.Node, methods: Link[], pkg: string | undefined): Effect | undefined {
    const hit = pkg && SDK_PACKAGES.find(([re]) => re.test(pkg));
    if (!hit || methods.length === 0) return undefined;
    if (methods.every((m) => NOT_A_QUERY.test(m.name) || /^(?:constructEvent|setApiKey|setVapidDetails|credential|cert)$/.test(m.name))) return undefined;
    return { kind: 'external_api', label: hit[1], engine: pkg!, op: 'write', node };
  }
}
