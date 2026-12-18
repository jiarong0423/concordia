#!/usr/bin/env python3
"""Deploy gate: no deploy unless review-gate passed on exactly what ships.

The review covers the clean public export, not the working tree with its
internal notes. So this checks two things: the review of the export passed, and what `forge deploy` sends from this
folder is byte for byte the copy that was reviewed.

Usage: python3 scripts/require-review-gate.py [--root <export, default: <project>/output/public-export>]

Fails (exit 1, lines start with ERROR) unless all hold, read from review-gate's own ledger
(REVIEW_GATE_HOME, default ~/Developer/review-gate; checked through its hash chain and anchor):
  1. a review exists for the export root;
  2. its last release decision is PASS (a BLOCK, HALTED or no decision fails);
  3. review-gate's rules and code are the ones the review was opened with (code_sha);
  4. no file in the review's scope changed after the PASS;
  5. the scope covers what ships and every public document: manifest.yml, package.json, package-lock.json, every
     file under src, static/ui/src and static/ui/build, and every document review-gate itself picks for the export
     (README and the rest), so a file added later cannot slip past;
  6. every shipped file here is identical to its reviewed copy in the export (same SHA-256), and none is missing there.
     One file is compared by content, not bytes: package.json. The export drops the npm scripts that run a file it
     leaves out (export-public.mjs does this), so here the same scripts are dropped from this folder's package.json
     and the two are compared as parsed JSON. Nothing else in the file may differ.
PASS here is not the owner's go-ahead: the owner still says the word before `forge deploy`.
Exit 2: review-gate cannot be loaded (fails closed, never skipped).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
from pathlib import Path

GATE_HOME = Path(os.environ.get("REVIEW_GATE_HOME") or Path.home() / "Developer" / "review-gate")
APP = Path(__file__).resolve().parent.parent  # forge-app, the folder forge deploy sends
SHIPPED_DIRS = ("src", "static/ui/src", "static/ui/build")
SHIPPED_FILES = ("manifest.yml", "package.json", "package-lock.json")


def shipped() -> list[Path]:
    """What forge deploy sends from this app folder, relative to it (dependencies come from the lock file)."""
    files = [Path(f) for f in SHIPPED_FILES if (APP / f).exists()]
    for sub in SHIPPED_DIRS:
        files += [p.relative_to(APP) for p in sorted((APP / sub).rglob("*")) if p.is_file() and p.name != ".DS_Store" and "node_modules" not in p.parts]
    return files


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def same_shipped(rel: Path, export_app: Path) -> bool:
    """True when this folder's file is the reviewed copy. package.json: equal after the export's own script filter."""
    theirs = export_app / rel
    if not theirs.is_file():
        return False
    if sha(theirs) == sha(APP / rel):
        return True
    if str(rel) != "package.json":
        return False
    try:
        mine = json.loads((APP / rel).read_text(encoding="utf-8"))
        reviewed = json.loads(theirs.read_text(encoding="utf-8"))
    except ValueError:
        return False
    for name, cmd in list((mine.get("scripts") or {}).items()):
        files = re.findall(r"scripts/[\w.-]+\.mjs", str(cmd))
        if any(not (export_app / f).is_file() for f in files):
            del mine["scripts"][name]
    return mine == reviewed


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=str(APP.parent / "output" / "public-export"))
    root = Path(ap.parse_args().root).resolve()
    try:
        sys.path.insert(0, str(GATE_HOME))
        from review_gate.core import ReviewGate, code_sha, sha_text  # noqa: E402
    except Exception as e:  # fail closed: a missing gate never lets a deploy through
        print("ERROR review-gate cannot be loaded from %s: %r" % (GATE_HOME, e))
        return 2
    if not (root / "forge-app").is_dir():
        print("ERROR no export at %s: run node scripts/export-public.mjs, then review it with review-gate" % root)
        return 1
    gate = ReviewGate()
    errors = []
    reviews = gate.anchor.reviews_for_scope(sha_text(str(root))[:16])
    if not reviews:
        print("ERROR no review-gate review for %s: open one (rg_open) and take it to PASS before deploying" % root)
        return 1
    rid = reviews[-1]
    try:
        led, op = gate._ledger(rid)  # verifies the hash chain and the anchor
        st = gate._state(led.events())
    except Exception as e:
        print("ERROR review %s: its ledger does not verify: %s" % (rid, e))
        return 1
    last = st["releases"][-1] if st["releases"] else None
    if not last:
        errors.append("review %s has no release decision yet (rg_release)" % rid)
    elif last["decision"] != "PASS":
        errors.append("review %s ended %s: %s" % (rid, last["decision"], "; ".join(last.get("reasons", [])[:3])))
    if op.get("code_sha") != code_sha():
        errors.append("review-gate's rules or code changed after review %s was opened: open a new review" % rid)
    now = gate._hashes(op["scope"])
    if last and last.get("scope_hashes") != now:
        changed = sorted(f for f in now if last["scope_hashes"].get(f) != now[f])
        errors.append("%d file(s) changed after the decision, e.g. %s" % (len(changed), ", ".join(Path(f).name for f in changed[:5])))
    ship = shipped()
    exported = {str((root / "forge-app" / rel).resolve()) for rel in ship}
    scope = set(op["scope"])
    missing = sorted((exported | {str(p) for p in gate._scope_files(root, [])}) - scope)
    if missing:
        errors.append("%d shipped or public file(s) were not in review %s's scope, e.g. %s" % (len(missing), rid, ", ".join(str(Path(f).relative_to(root)) for f in missing[:5])))
    differ = [str(rel) for rel in ship if not same_shipped(rel, root / "forge-app")]
    if differ:
        errors.append("%d file(s) forge deploy would send differ from the reviewed export or are missing there, e.g. %s" % (len(differ), ", ".join(differ[:5])))
    for e in errors:
        print("ERROR " + e)
    if errors:
        return 1
    print("OK review %s PASS covers %d files; the %d files forge deploy sends match the reviewed export. The owner still says the word before forge deploy." % (rid, len(scope), len(ship)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
