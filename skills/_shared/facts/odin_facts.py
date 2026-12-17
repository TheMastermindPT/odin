# odin_facts.py: the Python facts adapter's one interpreter call (facts/python.mjs).
# Run as `<project python> -I -S -B odin_facts.py` (-S: no `site`, so no `.pth` file or
# `sitecustomize` of the venv runs): it reads
#   {"sources": [{"key": "...", "text": "..."}]}
# as UTF-8 JSON on stdin and prints one JSON line on stdout:
#   {"status": "ok", "python": "3.12.1", "files": {key: facts}}
# Each facts entry is {"status": "ok", "defs": [...], "classes": [...], "module_marks": [...]}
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


def collect(nodes, chain, aliases, out):
    """Every def and class pytest could collect: module and class bodies, and the
    blocks (if, try, with, ...) inside them; never inside a function."""
    for node in nodes:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            out["defs"].append(entry(node, chain, aliases))
        elif isinstance(node, ast.ClassDef):
            found = entry(node, chain, aliases)
            found["pytestmark"] = pytestmark_kinds(node.body)
            out["classes"].append(found)
            collect(node.body, chain + [node.name], aliases, out)
        elif isinstance(node, ast.stmt):
            collect(ast.iter_child_nodes(node), chain, aliases, out)


def version():
    return "%d.%d" % sys.version_info[:2]


def read_facts(text):
    tree = ast.parse(text[1:] if text.startswith("\ufeff") else text)
    out = {"status": "ok", "defs": [], "classes": []}
    collect(tree.body, [], mark_aliases(tree), out)
    out["module_marks"] = pytestmark_kinds(tree.body)
    return out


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
