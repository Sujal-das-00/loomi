/**
 * The unified graph format. Everything downstream (UI, exports, future CI tooling)
 * depends on this file only, never on the parser. A new language front end just has
 * to produce a `CodeGraph` and, on demand, a `FlowGraph`.
 */

export const SCHEMA_VERSION = 1;

export type NodeType =
  | 'endpoint'
  /** A screen with its own address in a frontend. */
  | 'page'
  | 'middleware'
  | 'function'
  | 'service'
  | 'db'
  | 'external_api'
  /** Data shared between components, such as a React context. */
  | 'state'
  | 'loop'
  | 'branch';

export type EdgeType = 'calls' | 'routes_to' | 'reads_db' | 'writes_db' | 'contains' | 'data_flow' | 'uses_state';

export type RiskCode = 'N_PLUS_ONE_LOOP' | 'DEAD_FUNCTION' | 'UNHANDLED_ASYNC';

export interface Risk {
  code: RiskCode;
  /** One plain sentence saying what is wrong here. */
  message: string;
  startLine: number;
  endLine: number;
}

export interface CallSite {
  filePath: string;
  line: number;
  endLine: number;
  /** Source text of the call, shortened. */
  text: string;
}

/** A `useState` or `useEffect` inside a component. */
export interface HookUse {
  label: string;
  line: number;
}

export interface NodeMetadata {
  httpMethod?: string;
  route?: string;
  params?: string[];
  returnType?: string;
  riskFlags: RiskCode[];
  /** Details behind `riskFlags`. */
  risks?: Risk[];
  framework?: string;
  /** controller, service, repository, component, hook, middleware, module... */
  role?: string;
  async?: boolean;
  exported?: boolean;
  /** Request data a handler reads, e.g. `req.body`, `req.params.id`. */
  inputs?: string[];
  /** Short source text of what the function returns or responds with. */
  returns?: string[];
  /** Endpoint: ordered node ids, middleware first and the handler last. Page: layouts first, then the page component. */
  chain?: string[];
  /** Endpoint only: all middleware as written, e.g. `requireRole('admin')`, in order. */
  steps?: string[];
  /** Endpoint only: ids of the functions that turn its errors into responses. */
  errorHandlers?: string[];
  /** Endpoint only: third-party middleware such as `helmet()` that is not drawn. */
  globalMiddleware?: string[];
  /** Page only: the folder of the app it belongs to, when several apps were mapped together. */
  app?: string;
  /** Page only: the component that holds the routes. What it uses can affect every page. */
  shell?: string;
  /** Components and hooks: what they accept, keep and react to. */
  props?: string[];
  state?: HookUse[];
  effects?: HookUse[];
  /** Loop only: the function that contains it. */
  parentId?: string;
  loopKind?: string;
  /** db / external_api: every place the project touches it. */
  callSites?: CallSite[];
}

export interface GraphNode {
  id: string;
  type: NodeType;
  label: string;
  filePath: string;
  startLine: number;
  endLine: number;
  metadata: NodeMetadata;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  type: EdgeType;
  /** Data passed along the edge where it can be read from the source. */
  label: string;
  metadata?: {
    /** `routes_to` edges belong to one request path, because middleware is shared. */
    endpointId?: string;
    /** Matched by name, not by type. True in most cases, but not proven. */
    inferred?: boolean;
    line?: number;
    count?: number;
  };
}

export interface GraphStats {
  files: number;
  functions: number;
  endpoints: number;
  pages: number;
  components: number;
  loops: number;
  risks: Record<RiskCode, number>;
  durationMs: number;
}

export interface CodeGraph {
  schemaVersion: number;
  root: string;
  name: string;
  branch: string | null;
  generatedAt: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  stats: GraphStats;
  /** Problems worth telling the user about: skipped files, parse errors, caps hit. */
  notices: string[];
}

export type FlowKind =
  | 'entry'
  | 'step'
  | 'call'
  | 'loop'
  | 'branch'
  | 'try'
  | 'catch'
  | 'finally'
  | 'return'
  | 'throw';

export interface FlowNode {
  id: string;
  kind: FlowKind;
  label: string;
  detail: string;
  filePath: string;
  startLine: number;
  endLine: number;
  awaits: boolean;
  /** Set when the step touches a database or an outside service. */
  touches?: 'db' | 'external_api';
  /** Id of the project function this step calls, so a viewer can step into it. */
  callsId?: string;
  /** Its own code as bare tokens: no comments, layout or steps inside it. Equal in two versions means unchanged. */
  text: string;
  /** The loop, branch or `try` it sits in, and which side of it, such as `yes` or `each`. */
  inside?: { id: string; side: string };
  risks: Risk[];
}

export interface FlowEdge {
  id: string;
  source: string;
  target: string;
  label: string;
  /** Jumps back to the top of a loop. */
  back?: boolean;
}

export interface FlowGraph {
  functionId: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
}

/** The contract every language front end implements. */
export interface Analysis {
  graph: CodeGraph;
  /** Control flow inside one function, computed when asked for. */
  flow(functionId: string): FlowGraph | null;
  /** Source text of a scanned file, or null when the file was not part of the scan. */
  source(filePath: string): string | null;
}

// ---- Reviewing changes ----------------------------------------------------------------

export interface DiffLine {
  kind: 'same' | 'add' | 'del';
  old?: number;
  new?: number;
  text: string;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

export interface ChangedFile {
  path: string;
  /** Where a renamed file used to be. */
  oldPath?: string;
  status: 'added' | 'deleted' | 'modified' | 'renamed';
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
  binary?: boolean;
  /** Too long to send whole. */
  truncated?: boolean;
  /** Mapped code outside any function changed: imports, constants, route setup. */
  topLevel: boolean;
}

export interface ChangedFunction {
  id: string;
  label: string;
  type: NodeType;
  filePath: string;
  startLine: number;
  change: 'added' | 'changed' | 'removed';
  /** How its steps differ from the older version. Missing when it has no steps or is gone. */
  steps?: StepChanges;
}

/** `moved`: the same step in another place, such as out of a loop or into an `else`. */
export type StepChange = 'added' | 'changed' | 'moved';

export interface StepChanges {
  /** By the id of the step in today's `FlowGraph`. Steps that stayed the same are left out. */
  now: Record<string, StepChange>;
  /** Steps that are gone, with the line they were on. */
  removed: { label: string; line: number }[];
}

/** An endpoint or a page. */
export interface ChangedEndpoint {
  id: string;
  type: NodeType;
  label: string;
  filePath: string;
  /** `rewired`: same address, but it runs different middleware or a different handler. */
  change: 'added' | 'rewired' | 'removed';
  gained: string[];
  lost: string[];
}

export interface ChangedRisk {
  nodeId: string;
  label: string;
  filePath: string;
  risk: Risk;
  change: 'new' | 'fixed';
}

export interface GraphDiff {
  functions: ChangedFunction[];
  endpoints: ChangedEndpoint[];
  risks: ChangedRisk[];
}

export interface Review extends GraphDiff {
  /** The ref that was asked for, and the commit it stands for. */
  base: { ref: string; sha: string; subject: string };
  files: ChangedFile[];
}

export interface GitInfo {
  /** Why changes cannot be reviewed here, in words for the user. */
  problem: string | null;
  branch: string | null;
  /** Files changed since the last commit, in the mapped folder. */
  uncommitted: number;
  branches: string[];
  commits: { sha: string; subject: string; when: string; author: string }[];
}
