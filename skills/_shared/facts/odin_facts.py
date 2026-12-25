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
# With `"want": "imports"` beside the sources an entry is {"status": "ok", "imports": [...]}
# instead: per import statement its line, `level` (the dots of a relative one) and the
# module `names` it may be of; per load by a name worked out while it runs its line and the
# text that name starts with (`start`); `typing` true under `if TYPE_CHECKING:`.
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


LOADERS = ("import_module", "__import__")
WALKERS = ("walk_packages", "iter_modules")


def is_typing_only(node):
    """True for an `if TYPE_CHECKING:`, whose body no run reads."""
    return isinstance(node, ast.If) and (dotted(node.test) or "").split(".")[-1] == "TYPE_CHECKING"


def imported(node):
    """The modules an import statement may name: each, and each name taken from one."""
    if isinstance(node, ast.Import):
        return 0, [alias.name for alias in node.names]
    module = node.module or ""
    names = [alias.name for alias in node.names if alias.name != "*"]
    inside = ["%s.%s" % (module, name) if module else name for name in names]
    return node.level, ([module] if module or node.level else []) + inside


def start_of(node):
    """The text a computed string starts with, "" when nobody can tell."""
    while isinstance(node, ast.BinOp):
        node = node.left
    if isinstance(node, ast.JoinedStr) and node.values:
        node = node.values[0]
    is_text = isinstance(node, ast.Constant) and isinstance(node.value, str)
    return node.value if is_text else ""


def loaded(node):
    """What a call loads by name, or None for a call that loads nothing."""
    name = (dotted(node.func) or "").split(".")[-1]
    if name in WALKERS:
        return {"line": node.lineno, "start": ""}
    if name not in LOADERS:
        return None
    first = node.args[0] if node.args else None
    # A relative name is one of a package nobody can tell from here.
    text = start_of(first).partition(".")[0] and start_of(first)
    if text and isinstance(first, ast.Constant):
        return {"line": node.lineno, "level": 0, "names": [text]}
    return {"line": node.lineno, "start": text}


def import_of(node):
    """What one node imports or loads, or None."""
    if isinstance(node, (ast.Import, ast.ImportFrom)):
        level, names = imported(node)
        return {"line": node.lineno, "level": level, "names": names}
    return loaded(node) if isinstance(node, ast.Call) else None


def parts_of(node, typing):
    """The nodes in `node`, each with whether only a type checker reads it."""
    if not is_typing_only(node):
        return [(child, typing) for child in ast.iter_child_nodes(node)]
    return [(child, True) for child in node.body] + [(child, typing) for child in node.orelse]


def collect_imports(node, typing, out):
    """Every import statement and load by name in `node`, with its line."""
    for child, is_typing in parts_of(node, typing):
        found = import_of(child)
        if found is not None:
            out.append(dict(found, typing=is_typing))
        collect_imports(child, is_typing, out)


def read_imports(text):
    out = []
    collect_imports(ast.parse(text[1:] if text.startswith("\ufeff") else text), False, out)
    return {"status": "ok", "imports": out}


READERS = {"tests": read_facts, "imports": read_imports}


def broken(why):
    return {"status": "broken", "why": "%s (Python %s)" % (why, version())}


def facts_of(text, read):
    try:
        return read(text)
    except SyntaxError as error:
        return broken("SyntaxError line %s" % error.lineno)
    except (ValueError, MemoryError, RecursionError) as error:
        return broken("%s: %s" % (type(error).__name__, error))


def main():
    request = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    read = READERS[request.get("want", "tests")]
    files = {source["key"]: facts_of(source["text"], read) for source in request["sources"]}
    answer = {"status": "ok", "python": sys.version.split()[0], "files": files}
    sys.stdout.buffer.write(json.dumps(answer).encode("ascii") + b"\n")


if __name__ == "__main__":
    main()
