#!/usr/bin/env python3
"""Space <-> self-hosted sync checks, driven by sync-map.json.

Usage:
  python3 scripts/sync-check.py [check] [--root DIR] [--side space|selfHosted] [--strict]
  python3 scripts/sync-check.py preflight [--root DIR] [--side space|selfHosted] [--expect-head SHA] [--strict]

The side is auto-detected (space.json => Space tree, otherwise
self-hosted); --side overrides. The same script version runs in
both trees against the same sync-map.json.

check (default):
  - file-list diff: every tracked/untracked-unignored file in this
    tree must appear in sync-map.json entries (this side);
    mapped paths for this side must exist.
  - action-name diff: defineAction keys under server/src must equal
    actions.shared + this side's only-actions from the map.
  - whitelist: this side's only-actions may be defined only in
    their home file (Space: server/src/routes/holdings-seed.ts;
    self-hosted: server/src/routes-selfhost.ts); the other side's
    only-actions must not appear anywhere in server/src or client/src.

preflight (run before pushing to the public repo):
  - private-string scan over all published text files (zero
    tolerance in the self-hosted/public tree; in the private Space
    tree hits are reported as expected private-layer content, not
    errors). The banned
    strings are assembled from fragments so this script itself
    never contains them literally.
  - large numeric-constant warnings (possible holdings shares/cost
    amounts). Warnings only, never fail unless --strict; known
    simulation-cash and threshold constants are expected noise.
  - unique-fix key functions must still exist (guards against a
    sync overwriting the other side's fixes).
  - migration numbering report (self-hosted drizzle max vs map).
  - HEAD report: local git HEAD vs --expect-head when given.

Exit codes: 0 = ok (warnings allowed), 1 = differences/errors
found, 2 = usage or environment error.
"""

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

# Banned private strings, fragment-assembled on purpose: the public
# tree (including this script) must contain zero literal occurrences.
PRIVATE_FRAGMENTS = [
    ("台", "銀"),
    ("凱", "基"),
    ("母", "親"),
    ("照", "護"),
]
PRIVATE_STRINGS = ["".join(parts) for parts in PRIVATE_FRAGMENTS]

# Fixes that exist on one side and were once overwritten by a sync;
# presence is checked by name so a future overwrite is caught.
KEY_FUNCTIONS = {
    "eligibleShares": "ex-dividend eligible-shares fix (PR#2)",
    "dividendCoverageDisclosure": "dividend coverage disclosure (PR#4)",
    "applyTrade": "manual-trade adjustment logic",
    "adjustPosition": "manual-trade position adjustment",
}

TEXT_SUFFIXES = {
    ".ts", ".tsx", ".js", ".mjs", ".json", ".md", ".yml", ".yaml",
    ".toml", ".sql", ".html", ".css", ".py", ".txt", ".example",
}
SKIP_DIRS = {"node_modules", ".git", "dist", "pages-dist"}


def tree_files(root: Path) -> list[str]:
    try:
        out = subprocess.run(
            ["git", "ls-files", "--cached", "--others",
             "--exclude-standard"],
            cwd=root, capture_output=True, text=True, timeout=30,
        )
        if out.returncode == 0 and out.stdout.strip():
            return sorted(out.stdout.splitlines())
    except (OSError, subprocess.TimeoutExpired):
        pass
    files = []
    for path in root.rglob("*"):
        if path.is_file() and not (set(path.parts) & SKIP_DIRS):
            files.append(str(path.relative_to(root)))
    return sorted(files)


def read_text(root: Path, rel: str) -> str:
    try:
        return (root / rel).read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return ""


def load_map(root: Path) -> dict:
    path = root / "sync-map.json"
    if not path.exists():
        print(f"ERROR: {path} not found", file=sys.stderr)
        sys.exit(2)
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        print(f"ERROR: {path} is not valid JSON: {exc}", file=sys.stderr)
        sys.exit(2)


def detect_side(root: Path) -> str:
    """Space tree carries space.json; self-hosted tree does not."""
    return "space" if (root / "space.json").exists() else "selfHosted"


def action_definitions(root: Path, files: list[str]) -> dict[str, str]:
    """action name -> defining file, from `name: defineAction({`."""
    found: dict[str, str] = {}
    pattern = re.compile(r"^\s{2}([A-Za-z][A-Za-z0-9]*): defineAction\(", re.M)
    for rel in files:
        if rel.startswith("server/src/") and rel.endswith(".ts"):
            for name in pattern.findall(read_text(root, rel)):
                found[name] = rel
    return found


def cmd_check(root: Path, strict: bool, side: str) -> int:
    sync_map = load_map(root)
    files = tree_files(root)
    errors: list[str] = []
    warnings: list[str] = []

    entries = sync_map.get("entries") or []
    if not entries:
        errors.append("sync-map.json has no entries section")
    mapped = {e[side] for e in entries if e.get(side)}
    for rel in files:
        if rel not in mapped:
            errors.append(f"unmapped file (add to sync-map.json): {rel}")
    for rel in sorted(mapped):
        if not (root / rel).exists():
            errors.append(f"mapped file missing from tree: {rel}")

    actions = sync_map.get("actions") or {}
    if not actions:
        errors.append("sync-map.json has no actions section")
    shared = actions.get("shared") or []
    own_only = actions.get(
        "spaceOnly" if side == "space" else "selfHostedOnly") or []
    other_only = actions.get(
        "selfHostedOnly" if side == "space" else "spaceOnly") or []
    own_home = ("server/src/routes/holdings-seed.ts" if side == "space"
                else "server/src/routes-selfhost.ts")
    expected = set(shared) | set(own_only)
    defined = action_definitions(root, files)
    for name in sorted(expected - set(defined)):
        errors.append(f"action in map but not defined: {name}")
    for name in sorted(set(defined) - expected):
        errors.append(
            f"action defined but not in map: {name} ({defined[name]})"
        )

    for name in own_only:
        where = defined.get(name)
        if where and where != own_home:
            errors.append(
                f"{side}-only action {name} defined in {where}, "
                f"must live in {own_home}"
            )
    for name in other_only:
        # Private seed names must not appear at all in the public
        # tree; other-side-only actions are banned as definitions
        # (the same name may legitimately exist as a service
        # function on this side, e.g. restartMantraAccount).
        definition = re.compile(rf"\b{name}\s*:\s*defineAction\(")
        for rel in files:
            if not rel.startswith(("server/src/", "client/src/")):
                continue
            text = read_text(root, rel)
            if side == "selfHosted" and name in text:
                errors.append(
                    f"other-side-only action {name} found in {rel}"
                )
            elif definition.search(text):
                errors.append(
                    f"other-side-only action {name} defined in {rel}"
                )

    categories = {}
    for entry in entries:
        cat = entry.get("category", "(none)")
        categories[cat] = categories.get(cat, 0) + 1
    print(f"side: {side}")
    print(f"files: {len(files)} in tree, {len(mapped)} mapped; "
          f"entries by category: {categories}")
    print(f"actions: {len(defined)} defined "
          f"({len(shared)} shared + {len(own_only)} {side}-only "
          f"expected; {len(other_only)} other-side-only banned)")
    return report(errors, warnings, strict)


def cmd_preflight(root: Path, expect_head: str | None,
                  strict: bool, side: str) -> int:
    sync_map = load_map(root)
    files = tree_files(root)
    errors: list[str] = []
    warnings: list[str] = []

    # Private strings: zero tolerance in the public (self-hosted)
    # tree. In the private Space tree they are expected in the
    # private data layer, so hits are reported, not errors.
    private_hits = []
    for rel in files:
        if Path(rel).suffix not in TEXT_SUFFIXES and \
                not rel.endswith(".example"):
            continue
        text = read_text(root, rel)
        for banned in PRIVATE_STRINGS:
            if banned in text:
                private_hits.append(rel)
                break
    print(f"side: {side}")
    print(f"private-string scan: {len(files)} files, "
          f"{len(PRIVATE_STRINGS)} banned strings (fragment-assembled)")
    if side == "space":
        print(f"private strings present in {len(private_hits)} "
              "private-tree files (expected, not an error): "
              + ", ".join(private_hits))
    else:
        for rel in private_hits:
            errors.append(f"private string found in {rel}")

    # Large numeric constants: warn, do not fail (simulation cash,
    # thresholds and timeouts are legitimate). Review anything that
    # looks like a share count or cost amount in holdings data.
    numeric = re.compile(r"(?<![\w.])(\d{6,})(?:\.\d+)?(?![\w])")
    hits = []
    private_layer = {"server/src/real-holdings.ts",
                     "server/src/account-labels.custom.ts"}
    for rel in files:
        if side == "space" and rel in private_layer:
            continue  # private data: do not echo its numbers
        if rel.startswith(("server/src/", "client/src/")) and \
                rel.endswith((".ts", ".tsx")):
            for lineno, line in enumerate(
                    read_text(root, rel).splitlines(), 1):
                for match in numeric.finditer(line):
                    if int(match.group(1)) >= 100_000:
                        hits.append(f"{rel}:{lineno}: {match.group(0)}")
    warnings.append(
        f"{len(hits)} large numeric constants (>=100000) to eyeball "
        "for holdings shares/cost amounts"
    )
    for hit in hits[:20]:
        warnings.append(f"  numeric: {hit}")
    if len(hits) > 20:
        warnings.append(f"  numeric: ... and {len(hits) - 20} more")

    # Unique-fix key functions.
    corpus = "\n".join(
        read_text(root, rel) for rel in files
        if rel.startswith("server/src/") and rel.endswith(".ts")
    )
    for name, why in KEY_FUNCTIONS.items():
        if name not in corpus:
            errors.append(f"key function missing: {name} ({why})")
        else:
            print(f"key function present: {name} ({why})")

    # Migration numbering.
    migrations = sorted(
        rel for rel in files
        if re.match(r"drizzle/\d{4}_.*\.sql$", rel)
    )
    latest = migrations[-1] if migrations else "(none)"
    expected = sync_map.get("freezePoint", {}).get("migrations", {})
    print(f"migrations: {len(migrations)} files, latest {latest}; "
          f"map freeze: space {expected.get('space')}, "
          f"self-hosted {expected.get('selfHosted')} "
          "(0001-0065 same numbering; 0021/0065 divergent, never overwrite)")

    # HEAD.
    try:
        head = subprocess.run(
            ["git", "rev-parse", "HEAD"], cwd=root,
            capture_output=True, text=True, timeout=10,
        ).stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        head = ""
    print(f"local HEAD: {head or '(unknown)'}")
    if expect_head:
        print(f"expected HEAD: {expect_head}")
        if head and not head.startswith(expect_head):
            errors.append(
                f"HEAD mismatch: local {head} != expected {expect_head}"
            )
    return report(errors, warnings, strict)


def report(errors: list[str], warnings: list[str], strict: bool) -> int:
    for warning in warnings:
        print(f"WARN: {warning}")
    for error in errors:
        print(f"ERROR: {error}")
    if errors or (strict and warnings):
        print(f"FAIL: {len(errors)} error(s), {len(warnings)} warning(s)")
        return 1
    print(f"OK: 0 errors, {len(warnings)} warning(s)")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", nargs="?", default="check",
                        choices=["check", "preflight"])
    parser.add_argument("--root", default=".",
                        help="repository root (default: cwd)")
    parser.add_argument("--expect-head",
                        help="expected local HEAD sha/prefix (preflight)")
    parser.add_argument("--side", choices=["space", "selfHosted"],
                        help="tree side (default: auto-detect)")
    parser.add_argument("--strict", action="store_true",
                        help="treat warnings as failures")
    args = parser.parse_args()
    root = Path(args.root).resolve()
    side = args.side or detect_side(root)
    if args.command == "preflight":
        return cmd_preflight(root, args.expect_head, args.strict, side)
    return cmd_check(root, args.strict, side)


if __name__ == "__main__":
    sys.exit(main())
