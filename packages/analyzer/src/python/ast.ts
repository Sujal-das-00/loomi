import { execFileSync } from 'node:child_process';
import os from 'node:os';

export interface PyImport {
  module: string | null;
  name: string;
  alias: string;
  level: number;
}

export interface PyRoute {
  framework: 'fastapi' | 'flask';
  method: string;
  path: string;
  router?: string;
}

export interface PyRouterMount {
  router: string;
  prefix: string;
}

export interface PyCall {
  name: string;
  base: string | null;
  text: string;
  line: number;
  endLine: number;
  awaits: boolean;
  loopId: string | null;
  effectKind: 'db' | 'external_api' | null;
  effectOp: 'read' | 'write' | null;
  effectLabel: string | null;
}

export interface PyLoop {
  id: string;
  kind: 'for' | 'async for' | 'while';
  line: number;
  endLine: number;
}

export interface PyFlowStep {
  id: string;
  kind: 'step' | 'call' | 'loop' | 'branch' | 'try' | 'catch' | 'finally' | 'return' | 'throw';
  label: string;
  detail: string;
  startLine: number;
  endLine: number;
  awaits: boolean;
  touches?: 'db' | 'external_api';
  callName?: string;
  callBase?: string | null;
  text: string;
  inside?: { id: string; side: string };
  control?: 'break' | 'continue';
}

export interface PyFunction {
  name: string;
  simpleName: string;
  className: string | null;
  startLine: number;
  endLine: number;
  async: boolean;
  params: string[];
  returnType: string | null;
  decorators: string[];
  routes: PyRoute[];
  returns: string[];
  calls: PyCall[];
  loops: PyLoop[];
  steps: PyFlowStep[];
  hasDecorator: boolean;
}

export interface PyFileData {
  path: string;
  imports: PyImport[];
  functions: PyFunction[];
  moduleCalls: PyCall[];
  referencedNames: string[];
  routerPrefixes: Record<string, string>;
  routerMounts: PyRouterMount[];
  error?: string;
}

const PY_AST_SCRIPT = String.raw`
import ast, json, re, sys

DB_WRITE_METHODS = {
    "add", "add_all", "delete", "merge", "insert", "insert_one", "insert_many",
    "update", "update_one", "update_many", "delete_one", "delete_many",
    "bulk_save_objects", "commit", "flush", "save", "create", "bulk_create",
}
DB_READ_METHODS = {
    "query", "get", "scalars", "scalar", "fetchone", "fetchall", "fetchmany",
    "find", "find_one", "select", "filter", "filter_by", "first", "all",
    "execute", "executemany",
}
DB_BASES = {"session", "db", "cursor", "conn", "connection", "engine", "collection", "objects", "repo", "repository"}
HTTP_BASES = {"requests", "httpx", "aiohttp", "urllib", "client", "http_client"}
HTTP_METHODS = {"get", "post", "put", "patch", "delete", "head", "options", "request", "urlopen", "send"}
FASTAPI_METHODS = {"get", "post", "put", "patch", "delete", "head", "options", "api_route"}

def clip(s, n=80):
    s = re.sub(r"\s+", " ", (s or "")).strip()
    return s if len(s) <= n else s[: n - 1] + "…"

def seg(lines, node):
    try:
        sl = node.lineno - 1
        el = node.end_lineno - 1
        sc = node.col_offset
        ec = node.end_col_offset
        if sl == el:
            return lines[sl][sc:ec]
        parts = [lines[sl][sc:]]
        for i in range(sl + 1, el):
            parts.append(lines[i])
        parts.append(lines[el][:ec])
        return "\n".join(parts)
    except Exception:
        return ""

def norm_text(s):
    return re.sub(r"\s+", " ", (s or "")).strip()

def unparse(node):
    if node is None:
        return None
    try:
        return ast.unparse(node)
    except Exception:
        return None

def join_route_paths(*parts):
    segs = []
    for p in parts:
        if not p:
            continue
        s = p.strip("/")
        if s:
            segs.append(s)
    return "/" + "/".join(segs) if segs else "/"

def _extract_kw_str(call_node, kw_name):
    for kw in call_node.keywords:
        if kw.arg == kw_name and isinstance(kw.value, ast.Constant) and isinstance(kw.value.value, str):
            return kw.value.value
    return None

def _is_db_call(call_node):
    fn = call_node.func
    if not isinstance(fn, ast.Attribute):
        return False
    method = fn.attr
    base_str = unparse(fn.value) or ""
    parts = base_str.lower().split(".")
    tail = parts[-1] if parts else ""
    if method in DB_WRITE_METHODS and (tail in DB_BASES or any(p in DB_BASES for p in parts) or method in {"insert_one", "update_one", "delete_one", "bulk_save_objects", "bulk_create"}):
        return True
    if method in DB_READ_METHODS and (tail in DB_BASES or any(p in DB_BASES for p in parts) or method in {"fetchone", "fetchall", "fetchmany", "executemany"}):
        return True
    return False

def _db_chain_label(call_node):
    """Walk down a chained DB expression to extract one stable label (model/table name or root object)."""
    cur = call_node
    model_label = None
    root_name = None
    while isinstance(cur, ast.Call) and isinstance(cur.func, ast.Attribute):
        method = cur.func.attr
        if method in {"query", "select", "get"} and cur.args:
            arg = cur.args[0]
            if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
                model_label = arg.value
            elif isinstance(arg, ast.Name):
                model_label = arg.id
            elif isinstance(arg, ast.Attribute):
                model_label = unparse(arg)
        if isinstance(cur.func.value, ast.Call) and _is_db_call(cur.func.value):
            cur = cur.func.value
            continue
        base_str = unparse(cur.func.value) or ""
        root_name = base_str.split(".")[0] if base_str else None
        # Django style: Model.objects.filter(...)
        if root_name and ".objects" in base_str:
            root_name = base_str.split(".objects")[0]
        break
    return model_label or root_name or "database"

def classify_effect(call_node):
    fn = call_node.func
    if isinstance(fn, ast.Attribute):
        method = fn.attr
        base_str = unparse(fn.value) or ""
        parts = base_str.lower().split(".")
        tail = parts[-1] if parts else ""
        if any(p in HTTP_BASES for p in parts) and method.lower() in HTTP_METHODS:
            label = base_str
            if call_node.args and isinstance(call_node.args[0], ast.Constant) and isinstance(call_node.args[0].value, str):
                url = call_node.args[0].value
                m = re.match(r"^https?://([^/]+)", url)
                if m:
                    label = m.group(1)
            return ("external_api", "read", label)
        if method in DB_WRITE_METHODS and (tail in DB_BASES or any(p in DB_BASES for p in parts) or method in {"insert_one", "update_one", "delete_one", "bulk_save_objects", "bulk_create"}):
            return ("db", "write", _db_chain_label(call_node))
        if method in DB_READ_METHODS and (tail in DB_BASES or any(p in DB_BASES for p in parts) or method in {"fetchone", "fetchall", "fetchmany", "executemany"}):
            op = "write" if method in {"execute", "executemany"} and call_node.args and isinstance(call_node.args[0], ast.Constant) and isinstance(call_node.args[0].value, str) and re.match(r"^\s*(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER)\b", call_node.args[0].value, re.I) else "read"
            return ("db", op, _db_chain_label(call_node))
    return (None, None, None)

def parse_routes(decorators, router_prefixes=None):
    routes = []
    router_prefixes = router_prefixes or {}
    for dec in decorators:
        if not isinstance(dec, ast.Call) or not isinstance(dec.func, ast.Attribute):
            continue
        attr = dec.func.attr.lower()
        router_name = unparse(dec.func.value) or ""
        route_path = None
        if dec.args and isinstance(dec.args[0], ast.Constant) and isinstance(dec.args[0].value, str):
            route_path = dec.args[0].value
        if route_path is None:
            wanted_kw = "rule" if attr == "route" else "path"
            route_path = _extract_kw_str(dec, wanted_kw)
        if route_path is None:
            route_path = "/"
        own_prefix = router_prefixes.get(router_name, "")
        full_path = join_route_paths(own_prefix, route_path)
        if attr in FASTAPI_METHODS:
            if attr == "api_route":
                methods = ["GET"]
                for kw in dec.keywords:
                    if kw.arg == "methods" and isinstance(kw.value, (ast.List, ast.Tuple)):
                        methods = [e.value.upper() for e in kw.value.elts if isinstance(e, ast.Constant) and isinstance(e.value, str)] or ["GET"]
                for m in methods:
                    routes.append({"framework": "fastapi", "method": m, "path": full_path, "router": router_name})
            else:
                routes.append({"framework": "fastapi", "method": attr.upper(), "path": full_path, "router": router_name})
        elif attr == "route":
            methods = ["GET"]
            for kw in dec.keywords:
                if kw.arg == "methods" and isinstance(kw.value, (ast.List, ast.Tuple)):
                    methods = [e.value.upper() for e in kw.value.elts if isinstance(e, ast.Constant) and isinstance(e.value, str)] or ["GET"]
            for m in methods:
                routes.append({"framework": "flask", "method": m, "path": full_path, "router": router_name})
    return routes

def call_target(node):
    fn = node.func
    if isinstance(fn, ast.Name):
        return (None, fn.id)
    if isinstance(fn, ast.Attribute):
        return (unparse(fn.value), fn.attr)
    return (None, "")

def walk_fn_body(fn_node, lines, rel):
    calls, loops, returns, steps = [], [], [], []
    loop_seq = 0
    step_seq = 0

    def next_step_id():
        nonlocal step_seq
        step_seq += 1
        return f"s{step_seq}"

    def collect_expr_calls(node, loop_id, awaited=False):
        nonlocal loop_seq
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
            return
        if isinstance(node, ast.Await):
            collect_expr_calls(node.value, loop_id, awaited=True)
            return
        if isinstance(node, (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)):
            current_loop = loop_id
            for gen in node.generators:
                collect_expr_calls(gen.iter, current_loop, False)
                loop_seq += 1
                comp_lid = f"loop:{rel}:{getattr(node, 'lineno', 1)}:c{loop_seq}"
                loops.append({
                    "id": comp_lid,
                    "kind": "async for" if getattr(gen, "is_async", 0) else "for",
                    "line": getattr(node, "lineno", 1),
                    "endLine": getattr(node, "end_lineno", getattr(node, "lineno", 1)),
                })
                current_loop = comp_lid
                for if_clause in gen.ifs:
                    collect_expr_calls(if_clause, current_loop, False)
            if isinstance(node, ast.DictComp):
                collect_expr_calls(node.key, current_loop, False)
                collect_expr_calls(node.value, current_loop, False)
            else:
                collect_expr_calls(node.elt, current_loop, False)
            return
        if isinstance(node, ast.Call):
            base, name = call_target(node)
            ek = None
            if name:
                ek, eo, el = classify_effect(node)
                calls.append({
                    "name": name,
                    "base": base,
                    "text": clip(unparse(node) or name, 120),
                    "line": getattr(node, "lineno", 1),
                    "endLine": getattr(node, "end_lineno", getattr(node, "lineno", 1)),
                    "awaits": awaited,
                    "loopId": loop_id,
                    "effectKind": ek,
                    "effectOp": eo,
                    "effectLabel": el,
                })
            for a in node.args:
                collect_expr_calls(a, loop_id, False)
            for kw in node.keywords:
                collect_expr_calls(kw.value, loop_id, False)
            # For chained DB calls (e.g. session.query("orders").filter_by(...).first()),
            # don't emit duplicate DB effect entries for inner chain segments.
            if ek == "db" and isinstance(node.func, ast.Attribute) and isinstance(node.func.value, ast.Call) and _is_db_call(node.func.value):
                inner = node.func.value
                while isinstance(inner, ast.Call) and isinstance(inner.func, ast.Attribute) and _is_db_call(inner):
                    for a in inner.args:
                        collect_expr_calls(a, loop_id, False)
                    for kw in inner.keywords:
                        collect_expr_calls(kw.value, loop_id, False)
                    inner = inner.func.value
                collect_expr_calls(inner, loop_id, False)
            else:
                collect_expr_calls(node.func, loop_id, False)
            return
        for child in ast.iter_child_nodes(node):
            collect_expr_calls(child, loop_id, False)

    def find_first_call(node):
        if isinstance(node, ast.Await):
            c = find_first_call(node.value)
            if c:
                return (c[0], True)
        if isinstance(node, ast.Call):
            return (node, False)
        if isinstance(node, ast.Assign):
            return find_first_call(node.value)
        if isinstance(node, ast.AnnAssign) and node.value:
            return find_first_call(node.value)
        if isinstance(node, ast.Expr):
            return find_first_call(node.value)
        return None

    def attach_call_meta(step, expr):
        fc = find_first_call(expr)
        if fc:
            base, name = call_target(fc[0])
            step["awaits"] = bool(fc[1])
            step["callName"] = name
            step["callBase"] = base
            ek, _, _ = classify_effect(fc[0])
            if ek:
                step["touches"] = ek

    def visit_stmts(stmts, loop_id, inside):
        nonlocal loop_seq
        for stmt in stmts:
            if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                continue
            sl = getattr(stmt, "lineno", 1)
            el = getattr(stmt, "end_lineno", sl)
            full_text = norm_text(seg(lines, stmt) or unparse(stmt) or "")
            raw = clip(full_text, 100)

            if isinstance(stmt, (ast.For, ast.AsyncFor, ast.While)):
                loop_seq += 1
                lid = f"loop:{rel}:{sl}:{loop_seq}"
                kind = "while" if isinstance(stmt, ast.While) else ("async for" if isinstance(stmt, ast.AsyncFor) else "for")
                if isinstance(stmt, ast.While):
                    collect_expr_calls(stmt.test, lid)
                    test_text = norm_text(unparse(stmt.test) or "")
                    full_header = f"while {test_text}"
                    header = f"while {clip(test_text, 60)}"
                else:
                    collect_expr_calls(stmt.iter, loop_id)
                    target_text = norm_text(unparse(stmt.target) or "")
                    iter_text = norm_text(unparse(stmt.iter) or "")
                    full_header = f"{kind} {target_text} in {iter_text}"
                    header = f"{kind} {clip(target_text, 30)} in {clip(iter_text, 40)}"
                loops.append({"id": lid, "kind": kind, "line": sl, "endLine": el})
                sid = next_step_id()
                step = {"id": sid, "kind": "loop", "label": header, "detail": "", "startLine": sl, "endLine": el, "awaits": False, "text": full_header}
                if inside:
                    step["inside"] = inside
                steps.append(step)
                visit_stmts(stmt.body, lid, {"id": sid, "side": "each"})
                if stmt.orelse:
                    visit_stmts(stmt.orelse, loop_id, {"id": sid, "side": "else"})
                continue

            if isinstance(stmt, ast.If):
                collect_expr_calls(stmt.test, loop_id)
                test_text = norm_text(unparse(stmt.test) or "")
                full_header = f"if {test_text}"
                header = f"if {clip(test_text, 60)}"
                sid = next_step_id()
                step = {"id": sid, "kind": "branch", "label": header, "detail": "", "startLine": sl, "endLine": el, "awaits": False, "text": full_header}
                if inside:
                    step["inside"] = inside
                steps.append(step)
                visit_stmts(stmt.body, loop_id, {"id": sid, "side": "yes"})
                if stmt.orelse:
                    visit_stmts(stmt.orelse, loop_id, {"id": sid, "side": "no"})
                continue

            if isinstance(stmt, ast.Break):
                sid = next_step_id()
                step = {"id": sid, "kind": "step", "label": "break", "detail": "", "startLine": sl, "endLine": el, "awaits": False, "text": "break", "control": "break"}
                if inside:
                    step["inside"] = inside
                steps.append(step)
                continue

            if isinstance(stmt, ast.Continue):
                sid = next_step_id()
                step = {"id": sid, "kind": "step", "label": "continue", "detail": "", "startLine": sl, "endLine": el, "awaits": False, "text": "continue", "control": "continue"}
                if inside:
                    step["inside"] = inside
                steps.append(step)
                continue

            if isinstance(stmt, ast.Try):
                sid = next_step_id()
                step = {"id": sid, "kind": "try", "label": "try", "detail": "", "startLine": sl, "endLine": el, "awaits": False, "text": "try"}
                if inside:
                    step["inside"] = inside
                steps.append(step)
                visit_stmts(stmt.body, loop_id, {"id": sid, "side": "try"})
                for h in stmt.handlers:
                    hsl = getattr(h, "lineno", sl)
                    hel = getattr(h, "end_lineno", hsl)
                    label = f"except {clip(unparse(h.type) or '', 40)}".strip()
                    hs = next_step_id()
                    steps.append({"id": hs, "kind": "catch", "label": label, "detail": "", "startLine": hsl, "endLine": hel, "awaits": False, "text": label, "inside": {"id": sid, "side": "catch"}})
                    visit_stmts(h.body, loop_id, {"id": hs, "side": "catch"})
                if stmt.orelse:
                    es = next_step_id()
                    esl = stmt.orelse[0].lineno
                    eel = getattr(stmt.orelse[-1], "end_lineno", esl)
                    steps.append({"id": es, "kind": "branch", "label": "else", "detail": "", "startLine": esl, "endLine": eel, "awaits": False, "text": "else", "inside": {"id": sid, "side": "else"}})
                    visit_stmts(stmt.orelse, loop_id, {"id": es, "side": "else"})
                if stmt.finalbody:
                    fs = next_step_id()
                    steps.append({"id": fs, "kind": "finally", "label": "finally", "detail": "", "startLine": stmt.finalbody[0].lineno, "endLine": stmt.finalbody[-1].end_lineno, "awaits": False, "text": "finally", "inside": {"id": sid, "side": "finally"}})
                    visit_stmts(stmt.finalbody, loop_id, {"id": fs, "side": "finally"})
                continue

            if isinstance(stmt, ast.With) or isinstance(stmt, ast.AsyncWith):
                for item in stmt.items:
                    collect_expr_calls(item.context_expr, loop_id)
                visit_stmts(stmt.body, loop_id, inside)
                continue

            if isinstance(stmt, ast.Return):
                if stmt.value is not None:
                    collect_expr_calls(stmt.value, loop_id)
                    returns.append(clip(unparse(stmt.value) or "", 60))
                sid = next_step_id()
                step = {"id": sid, "kind": "return", "label": raw or "return", "detail": "", "startLine": sl, "endLine": el, "awaits": isinstance(stmt.value, ast.Await), "text": full_text or "return"}
                if stmt.value is not None:
                    attach_call_meta(step, stmt.value)
                if inside:
                    step["inside"] = inside
                steps.append(step)
                continue

            if isinstance(stmt, ast.Raise):
                if stmt.exc is not None:
                    collect_expr_calls(stmt.exc, loop_id)
                sid = next_step_id()
                step = {"id": sid, "kind": "throw", "label": raw or "raise", "detail": "", "startLine": sl, "endLine": el, "awaits": False, "text": full_text or "raise"}
                if inside:
                    step["inside"] = inside
                steps.append(step)
                continue

            # Ignore standalone docstrings.
            if isinstance(stmt, ast.Expr) and isinstance(stmt.value, ast.Constant) and isinstance(stmt.value.value, str):
                continue

            collect_expr_calls(stmt, loop_id)
            sid = next_step_id()
            fc = find_first_call(stmt)
            step = {
                "id": sid,
                "kind": "call" if fc else "step",
                "label": raw,
                "detail": "",
                "startLine": sl,
                "endLine": el,
                "awaits": False,
                "text": full_text,
            }
            attach_call_meta(step, stmt)
            if inside:
                step["inside"] = inside
            steps.append(step)

    visit_stmts(fn_node.body, None, None)
    return calls, loops, returns, steps

def parse_file(rel, src):
    try:
        tree = ast.parse(src, filename=rel)
    except SyntaxError as exc:
        return {"path": rel, "imports": [], "functions": [], "moduleCalls": [], "referencedNames": [], "routerPrefixes": {}, "routerMounts": [], "error": f"line {exc.lineno}: {exc.msg}"}
    except (RecursionError, ValueError) as exc:
        return {"path": rel, "imports": [], "functions": [], "moduleCalls": [], "referencedNames": [], "routerPrefixes": {}, "routerMounts": [], "error": f"{type(exc).__name__}: {exc}"}

    lines = src.splitlines()
    imports = []
    functions = []
    module_calls = []
    referenced = set()
    router_prefixes = {}
    router_mounts = []

    def collect_names(node):
        for n in ast.walk(node):
            if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Load):
                referenced.add(n.id)
            elif isinstance(n, ast.Attribute):
                referenced.add(n.attr)

    def add_fn(node, class_name=None):
        simple = node.name
        full_name = f"{class_name}.{simple}" if class_name else simple
        params = [a.arg for a in node.args.posonlyargs + node.args.args + node.args.kwonlyargs]
        decs = [clip(unparse(d) or "", 80) for d in node.decorator_list]
        routes = parse_routes(node.decorator_list, router_prefixes)
        calls, loops, returns, steps = walk_fn_body(node, lines, rel)
        functions.append({
            "name": full_name,
            "simpleName": simple,
            "className": class_name,
            "startLine": node.lineno,
            "endLine": getattr(node, "end_lineno", node.lineno),
            "async": isinstance(node, ast.AsyncFunctionDef),
            "params": params,
            "returnType": unparse(node.returns),
            "decorators": decs,
            "routes": routes,
            "returns": returns[:4],
            "calls": calls,
            "loops": loops,
            "steps": steps,
            "hasDecorator": bool(node.decorator_list),
        })

    try:
        for stmt in tree.body:
            if isinstance(stmt, ast.Import):
                for alias in stmt.names:
                    imports.append({"module": None, "name": alias.name, "alias": alias.asname or alias.name.split(".")[0], "level": 0})
            elif isinstance(stmt, ast.ImportFrom):
                for alias in stmt.names:
                    imports.append({"module": stmt.module, "name": alias.name, "alias": alias.asname or alias.name, "level": stmt.level or 0})
            elif isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
                add_fn(stmt)
                collect_names(stmt)
            elif isinstance(stmt, ast.ClassDef):
                for item in stmt.body:
                    if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                        add_fn(item, stmt.name)
                collect_names(stmt)
            else:
                # Capture router/blueprint declarations with prefix/url_prefix.
                if isinstance(stmt, ast.Assign) and len(stmt.targets) == 1 and isinstance(stmt.targets[0], ast.Name) and isinstance(stmt.value, ast.Call):
                    var_name = stmt.targets[0].id
                    _, ctor = call_target(stmt.value)
                    if ctor == "APIRouter":
                        pref = _extract_kw_str(stmt.value, "prefix")
                        if pref:
                            router_prefixes[var_name] = pref
                    elif ctor == "Blueprint":
                        pref = _extract_kw_str(stmt.value, "url_prefix")
                        if pref:
                            router_prefixes[var_name] = pref
                # Capture app.include_router(router, prefix=...) and app.register_blueprint(bp, url_prefix=...).
                if isinstance(stmt, ast.Expr) and isinstance(stmt.value, ast.Call) and isinstance(stmt.value.func, ast.Attribute):
                    mname = stmt.value.func.attr
                    if mname in {"include_router", "register_blueprint"} and stmt.value.args:
                        target_router = unparse(stmt.value.args[0]) or ""
                        kw_name = "prefix" if mname == "include_router" else "url_prefix"
                        pref = _extract_kw_str(stmt.value, kw_name) or ""
                        if target_router and pref:
                            router_mounts.append({"router": target_router, "prefix": pref})
                collect_names(stmt)
                for n in ast.walk(stmt):
                    if isinstance(n, ast.Call):
                        base, name = call_target(n)
                        if name:
                            ek, eo, el = classify_effect(n)
                            module_calls.append({
                                "name": name, "base": base, "text": clip(unparse(n) or name, 120),
                                "line": getattr(n, "lineno", 1), "endLine": getattr(n, "end_lineno", getattr(n, "lineno", 1)),
                                "awaits": False, "loopId": None, "effectKind": ek, "effectOp": eo, "effectLabel": el,
                            })
    except (RecursionError, ValueError) as exc:
        return {"path": rel, "imports": [], "functions": [], "moduleCalls": [], "referencedNames": [], "routerPrefixes": {}, "routerMounts": [], "error": f"{type(exc).__name__}: {exc}"}

    return {
        "path": rel,
        "imports": imports,
        "functions": functions,
        "moduleCalls": module_calls,
        "referencedNames": sorted(referenced),
        "routerPrefixes": router_prefixes,
        "routerMounts": router_mounts,
    }

payload = json.load(sys.stdin)
out = [parse_file(f["path"], f["code"]) for f in payload["files"]]
sys.stdout.write(json.dumps(out))
`;

let cachedPython: string | null | undefined;

function findPython(): string | null {
  if (cachedPython !== undefined) return cachedPython;
  for (const bin of ['python3', 'python']) {
    try {
      const version = execFileSync(bin, ['-I', '--version'], {
        cwd: os.tmpdir(),
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 5_000,
      }).toString();
      const match = /^Python 3\.(\d+)/.exec(version.trim());
      if (match && Number(match[1]) >= 9) {
        cachedPython = bin;
        return bin;
      }
    } catch {
      // Try next binary.
    }
  }
  cachedPython = null;
  return null;
}

export function parsePythonFiles(files: { path: string; code: string }[]): {
  parsed: PyFileData[];
  pythonMissing: boolean;
  error?: string;
} {
  if (!files.length) return { parsed: [], pythonMissing: false };
  const bin = findPython();
  if (!bin) return { parsed: [], pythonMissing: true };
  try {
    const raw = execFileSync(bin, ['-I', '-c', PY_AST_SCRIPT], {
      cwd: os.tmpdir(),
      input: JSON.stringify({ files }),
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 128 * 1024 * 1024,
      timeout: 30_000,
    }).toString('utf8');
    return { parsed: JSON.parse(raw) as PyFileData[], pythonMissing: false };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { parsed: [], pythonMissing: false, error: message };
  }
}
