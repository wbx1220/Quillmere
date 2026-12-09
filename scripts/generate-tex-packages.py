"""Build the offline index with Python 3, using two public runtime inventories.

    python scripts/generate-tex-packages.py texlive.tlpdb.xz package-manifests.ini

2026-12-02 inputs (SHA-256):
https://tug.ctan.org/systems/texlive/tlnet/tlpkg/texlive.tlpdb.xz (TeX Live 2026)
738f5b1e9adf6257b3c98004cf78b12cd74c4a3fea0c4d6fc54b1a13fe5cba25
MiKTeX installation: miktex/config/package-manifests.ini
12fd7efe833387dc8d9df70512ff532da4afdc9a59db7a122a908cda3711e1fa
"""

import argparse
import json
import lzma
import re
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
NAME = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,96}\.(?:cls|sty|bst|tfm|pfb)")
PACKAGE = re.compile(r"[a-z0-9][a-z0-9_-]*")
TEX_DIRS = {"latex", "generic", "lualatex", "luatex", "xelatex", "platex", "uplatex"}
# Restrict font coverage to commonly used publication families. Check ownership
# against *all* runtime fonts first, including other packages with the same name.
FONT_TREES = {".tfm": "tfm", ".pfb": "type1"}
FONT_PACKAGES = set("""
times courier helvetic palatino symbol zapfding pslatex
cm cmextra cm-super cm-mf-extra-bold cmexb amsfonts ec lm inconsolata libertine
txfonts pxfonts newtx newpx mathpazo eulervm bbm doublestroke rsfs stmaryrd
wasy wasy-type1 sansmathaccent
""".split())
SKIP = re.compile(r"(?:^|[/_.-])(?:docs?|documentation|examples?|samples?|demos?|tests?|"
                  r"private|local|templates?|dev|source|tutorials?)(?:[/_.-]|$)|\d{4}-\d\d-\d\d", re.I)


def texlive(path):
    with lzma.open(path, "rt", encoding="utf-8") as src:
        run = False
        for line in src:
            if line.startswith("name "):
                package = line[5:].strip()
            if not line.startswith(" "):
                run = line.startswith("runfiles ")
            elif run:
                yield package, line.strip()


def miktex(path):
    with path.open(encoding="utf-8-sig") as src:
        for line in src:
            if line.startswith("["):
                package = line.strip()[1:-1]
            elif line.startswith("run[]="):
                yield package, line[6:].strip()


def owners(records):
    result = defaultdict(set)
    for package, path in records:
        if not path.endswith((".sty", ".cls", ".bst", ".tfm", ".pfb")):
            continue
        root, tree, folder, *rest = path.split("/")
        if root not in {"RELOC", "texmf-dist", "texmf"} or not rest:
            continue
        if path[-4:] in FONT_TREES:
            if (tree, folder) != ("fonts", FONT_TREES[path[-4:]]):
                continue
        elif path.endswith(".bst"):
            if (tree, folder) != ("bibtex", "bst"):
                continue
        elif tree != "tex" or folder not in TEX_DIRS:
            continue
        name = rest[-1]
        if NAME.fullmatch(name) and not SKIP.search(path) and not package.endswith("-dev"):
            result[name].add(package)
    return result


def generate(tl, mk):
    cas = json.loads((HERE / "cas-packages.json").read_text(encoding="utf-8"))
    excluded = {name.casefold() for row in cas for name in row["files"]}
    names = defaultdict(set)
    for name in tl.keys() | mk.keys():
        names[name.casefold()].add(name)
    groups = defaultdict(list)
    for key, spellings in names.items():
        if key in excluded or len(spellings) != 1:
            continue
        name, = spellings
        if name[-4:] in FONT_TREES and all(
            FONT_PACKAGES.isdisjoint(db.get(name, ())) for db in (tl, mk)
        ):
            continue
        # Never assume that one distribution uses the other one's package ID.
        pair = tuple(next(iter(ids)) if len(ids) == 1 else "" for ids in (tl.get(name, ()), mk.get(name, ())))
        if any(pair) and all(PACKAGE.fullmatch(pkg) for pkg in pair if pkg):
            groups[pair].append(name)
    rows = []
    for pair, files in sorted(groups.items()):
        row = {k: v for k, v in zip(("texlive", "miktex"), pair) if v}
        row["files"] = sorted(files, key=str.casefold)
        rows.append(json.dumps(row, separators=(",", ":")))
    return "[\n  " + ",\n  ".join(rows) + "\n]\n"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tlpdb", type=Path)
    parser.add_argument("manifests", type=Path)
    args = parser.parse_args()
    tl, mk = owners(texlive(args.tlpdb)), owners(miktex(args.manifests))
    if not all(db.get("IEEEtran.cls") == {"ieeetran"} for db in (tl, mk)):
        parser.error("Expected TeX Live and MiKTeX runtime inventories including IEEEtran.cls")
    (HERE / "tex-packages.json").write_bytes(generate(tl, mk).encode("utf-8"))
