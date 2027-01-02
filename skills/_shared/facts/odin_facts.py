# odin_facts.py: the Python facts adapter's one interpreter call (facts/python.mjs).
# Run as `<project python> -I -S -B odin_facts.py` (-S: no `site`, so no `.pth` file or
# `sitecustomize` of the venv runs): it reads
#   {"sources": [{"key": "...", "text": "..."}]}
# as UTF-8 JSON on stdin and prints one JSON line on stdout:
#   {"status": "ok", "python": "3.12.1", "files": {key: facts}}
# Each facts entry is {"status": "ok", "defs": [...], "classes": [...], "module_marks": [...]}
# (a def whose marks may hold rows has "rows": the text of the constants they name, null when
# the file does not settle what one holds)
# or {"status": "broken", "why": "SyntaxError line 7 (Python 3.12)"}: a file the parser
# cannot read (a syntax error, a null byte, a nesting too deep: MemoryError or
# RecursionError) is broken alone. A leading UTF-8 BOM is dropped.
# It only parses text with `ast`: it never imports, runs or reads project code.

import ast
import json
import sys

KINDS = ("skip", "skipif", "xfail", "parametrize")
SKIPS = ("skip", "skipif", "xfail")


def dotted(node):
    """The dotted name of a Name/Attribute chain (`pytest.mark.skip`), or None."""
    parts = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    if not isinstance(node, ast.Name):
        return None
    parts.append(node.id)
    return ".".join(reversed(parts))


def mark_of(name):
    """The mark kind a dotted name `...mark.<kind>` names, or None."""
    if name is None:
        return None
    owner, _, kind = name.rpartition(".")
    is_mark = owner == "mark" or owner.endswith(".mark")
    return kind if is_mark and kind in KINDS else None


def decorator_facts(decorators, aliases):
    """The mark kinds of a decorator list, and whether one is an aliased mark."""
    marks, aliased = [], False
    for decorator in decorators:
        target = decorator.func if isinstance(decorator, ast.Call) else decorator
        kind = mark_of(dotted(target))
        if kind is not None:
            marks.append(kind)
        elif isinstance(target, ast.Name) and target.id in aliases:
            aliased = True
    return marks, aliased


def is_pytestmark(statement):
    """True for a `pytestmark = ...` assignment."""
    return isinstance(statement, ast.Assign) and any(
        isinstance(t, ast.Name) and t.id == "pytestmark" for t in statement.targets
    )


def skip_kinds(value):
    """The skip kinds of the `...mark.<kind>` names anywhere in the expression `value`."""
    kinds = (mark_of(dotted(n)) for n in ast.walk(value) if isinstance(n, ast.Attribute))
    return [kind for kind in kinds if kind in SKIPS]


def pytestmark_kinds(body):
    """The skip kinds of the `pytestmark = ...` statements directly in `body`."""
    return [kind for s in body if is_pytestmark(s) for kind in skip_kinds(s.value)]


def mark_aliases(tree):
    """Module-level names bound to a pytest mark (`skip = pytest.mark.skip`)."""
    names = set()
    for statement in tree.body:
        if not isinstance(statement, ast.Assign):
            continue
        value = statement.value.func if isinstance(statement.value, ast.Call) else statement.value
        if mark_of(dotted(value)) is None:
            continue
        names.update(t.id for t in statement.targets if isinstance(t, ast.Name))
    return names


def first_line(node):
    return min([node.lineno] + [d.lineno for d in node.decorator_list])


FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef)
CHANGERS = ("add append clear discard extend insert pop popitem remove reverse setdefault"
            " sort update").split()


def is_table(mark):
    """True for a mark that holds rows: a `parametrize(...)`, or one held in a variable."""
    if not isinstance(mark, ast.Call):
        return True
    return (dotted(mark.func) or "").split(".")[-1] == "parametrize"


def root_name(node):
    """`X` of `X[0].n`, or None."""
    while isinstance(node, (ast.Attribute, ast.Subscript)):
        node = node.value
    return node.id if isinstance(node, ast.Name) else None


def is_change(node):
    """True for a place changed (`X[0] = 1`, `del X.n`) or a method that changes it."""
    return isinstance(node, (ast.Attribute, ast.Subscript)) and (
        not isinstance(node.ctx, ast.Load) or getattr(node, "attr", None) in CHANGERS
    )


def names_in(places):
    return [n for p in places for n in ast.walk(p) if isinstance(n, ast.Name)]


def bindings(nodes):
    """Every name the file binds, once for each time."""
    bound = [n.id for n in nodes if isinstance(n, ast.Name) and not isinstance(n.ctx, ast.Load)]
    return bound + [getattr(n, key, None) for n in nodes for key in ("name", "asname", "arg", "rest")]


def assigned_name(statement):
    """The one name a plain assignment gives a value to, or None."""
    if not isinstance(statement, (ast.Assign, ast.AnnAssign)) or statement.value is None:
        return None
    targets = getattr(statement, "targets", None) or [statement.target]
    return targets[0].id if len(targets) == 1 and isinstance(targets[0], ast.Name) else None


def plain_constants(tree, nodes):
    """The assignments at the top of the file to one name that the file binds nowhere else
    and never changes in place, by that name; none under a star import, which may."""
    bound = bindings(nodes)
    changed = {root_name(n) for n in nodes if is_change(n)}
    named = {assigned_name(s): s for s in tree.body if "*" not in bound}
    return {n: s for n, s in named.items() if bound.count(n) == 1 and n not in changed}


def places_read_later(node):
    """What `node` holds that changes no table: its tables, and the body of a test, which
    runs after every table is read."""
    if is_pytestmark(node):
        return [node]
    is_test = isinstance(node, FUNCTIONS) and node.name.startswith("test")
    tables = [d for d in getattr(node, "decorator_list", []) if is_table(d)]
    return tables + (node.body if is_test else [])


def uses_outside(nodes):
    """The names used anywhere else (places_read_later), where a value may be handed on and
    changed before the tables are read."""
    later = {id(n) for n in names_in(p for node in nodes for p in places_read_later(node))}
    return [n for n in names_in(nodes[:1]) if id(n) not in later]


class Rows:
    """The constants the tables of one file name, for the ones the file itself settles."""

    def __init__(self, tree, text):
        nodes = list(ast.walk(tree))
        self.constants = plain_constants(tree, nodes)
        self.outside = uses_outside(nodes)
        self.lines = text.replace("\r\n", "\n").split("\n")

    def named_in(self, marks):
        """The constants `marks` name, by name, followed through the names each uses; one
        that is no plain constant is None."""
        found = {}
        queue = [n.id for n in names_in(marks)]
        for name in queue:
            if name in found or name in ("pytest", "mark"):
                continue
            found[name] = self.constants.get(name)
            if found[name] is not None:
                queue.extend(n.id for n in names_in([found[name].value]))
        return found

    def text_of(self, marks):
        """The text of every constant `marks` name; None when one is not settled: no plain
        constant, or used outside (uses_outside)."""
        found = self.named_in(marks)
        if None in found.values():
            return None
        own = {id(n) for n in names_in(found.values())}
        if any(n.id in found and id(n) not in own for n in self.outside):
            return None
        return "\n".join(self.source_of(s) for s in found.values())

    def source_of(self, statement):
        return "\n".join(self.lines[statement.lineno - 1 : statement.end_lineno])


def entry(node, chain, aliases):
    marks, aliased = decorator_facts(node.decorator_list, aliases)
    return {
        "chain": chain,
        "name": node.name,
        "start": first_line(node),
        "end": node.end_lineno,
        "marks": marks,
        "aliased": aliased,
    }


def collect(nodes, chain, out, tables):
    """Every def and class pytest could collect: module and class bodies, and the
    blocks (if, try, with, ...) inside them; never inside a function. `tables` holds the
    marks with rows of what encloses them, kept in a def's `tables` with its own."""
    for node in nodes:
        own = [d for d in getattr(node, "decorator_list", []) if is_table(d)]
        if isinstance(node, FUNCTIONS):
            out["defs"].append({**entry(node, chain, out["aliases"]), "tables": tables + own})
        elif isinstance(node, ast.ClassDef):
            found = entry(node, chain, out["aliases"])
            found["pytestmark"] = pytestmark_kinds(node.body)
            out["classes"].append(found)
            own += [s.value for s in node.body if is_pytestmark(s)]
            collect(node.body, chain + [node.name], out, tables + own)
        elif isinstance(node, ast.stmt):
            collect(ast.iter_child_nodes(node), chain, out, tables)


def with_rows(defs, tree, text):
    """Each def with, in place of its `tables`, its `rows` when it has any (Rows.text_of)."""
    rows = Rows(tree, text) if any(d["tables"] for d in defs) else None
    for found in defs:
        tables = found.pop("tables")
        if tables:
            found["rows"] = rows.text_of(tables)
    return defs


def version():
    return "%d.%d" % sys.version_info[:2]


def read_facts(text):
    tree = ast.parse(text[1:] if text.startswith("\ufeff") else text)
    out = {"defs": [], "classes": [], "aliases": mark_aliases(tree)}
    collect(tree.body, [], out, [s.value for s in tree.body if is_pytestmark(s)])
    return {
        "status": "ok",
        "defs": with_rows(out["defs"], tree, text),
        "classes": out["classes"],
        "module_marks": pytestmark_kinds(tree.body),
    }


def broken(why):
    return {"status": "broken", "why": "%s (Python %s)" % (why, version())}


def facts_of(text):
    try:
        return read_facts(text)
    except SyntaxError as error:
        return broken("SyntaxError line %s" % error.lineno)
    except (ValueError, MemoryError, RecursionError) as error:
        return broken("%s: %s" % (type(error).__name__, error))


def main():
    request = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    files = {source["key"]: facts_of(source["text"]) for source in request["sources"]}
    answer = {"status": "ok", "python": sys.version.split()[0], "files": files}
    sys.stdout.buffer.write(json.dumps(answer).encode("ascii") + b"\n")


if __name__ == "__main__":
    main()
