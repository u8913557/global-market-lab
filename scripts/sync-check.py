#!/usr/bin/env python3
"""Space <-> self-hosted sync checks, driven by sync-map.json.

Usage:
  python3 scripts/sync-check.py [check] [--root DIR] [--strict]
  python3 scripts/sync-check.py preflight [--root DIR] [--expect-head SHA] [--strict]

check (default):
  - file-list diff: every tracked/untracked-unignored file in this
    tree must appear in sync-map.json entries (selfHosted side);
    mapped selfHosted paths must exist.
  - action-name diff: defineAction keys under server/src must equal
    actions.shared + actions.selfHostedOnly from the map.
  - whitelist: self-hosted-only actions may be defined only in
    server/src/routes-selfhost.ts; space-only (private seed)
    actions must not appear anywhere in server/src or client/src.

preflight (run before pushing to the public repo):
  - private-string scan over all published text files. The banned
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
    ("照護", "基金"),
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
    return json.loads(path.read_text(encoding="utf-8"))


def action_definitions(root: Path, files: list[str]) -> dict[str, str]:
    """action name -> defining file, from `name: defineAction({`."""
    found: dict[str, str] = {}
    pattern = re.compile(r"^\s{2}([A-Za-z][A-Za-z0-9]*): defineAction\(", re.M)
    for rel in files:
        if rel.startswith("server/src/") and rel.endswith(".ts"):
            for name in pattern.findall(read_text(root, rel)):
                found[name] = rel
    return found


def cmd_check(root: Path, strict: bool) -> int:
    sync_map = load_map(root)
    files = tree_files(root)
    errors: list[str] = []
    warnings: list[str] = []

    mapped = {
        e["selfHosted"] for e in sync_map["entries"] if e.get("selfHosted")
    }
    for rel in files:
        if rel not in mapped:
            errors.append(f"unmapped file (add to sync-map.json): {rel}")
    for rel in sorted(mapped):
        if not (root / rel).exists():
            errors.append(f"mapped file missing from tree: {rel}")

    actions = sync_map["actions"]
    expected = set(actions["shared"]) | set(actions["selfHostedOnly"])
    defined = action_definitions(root, files)
    for name in sorted(expected - set(defined)):
        errors.append(f"action in map but not defined: {name}")
    for name in sorted(set(defined) - expected):
        errors.append(
            f"action defined but not in map: {name} ({defined[name]})"
        )

    for name in actions["selfHostedOnly"]:
        where = defined.get(name)
        if where and where != "server/src/routes-selfhost.ts":
            errors.append(
                f"self-hosted-only action {name} defined in {where}, "
                "must live in server/src/routes-selfhost.ts"
            )
    for name in actions["spaceOnly"]:
        for rel in files:
            if rel.startswith(("server/src/", "client/src/")) and \
                    name in read_text(root, rel):
                errors.append(
                    f"space-only private action {name} found in {rel}"
                )

    categories = {}
    for entry in sync_map["entries"]:
        categories[entry["category"]] = \
            categories.get(entry["category"], 0) + 1
    print(f"files: {len(files)} in tree, {len(mapped)} mapped; "
          f"entries by category: {categories}")
    print(f"actions: {len(defined)} defined "
          f"({len(actions['shared'])} shared + "
          f"{len(actions['selfHostedOnly'])} self-hosted-only expected; "
          f"{len(actions['spaceOnly'])} space-only banned)")
    return report(errors, warnings, strict)


def cmd_preflight(root: Path, expect_head: str | None,
                  strict: bool) -> int:
    sync_map = load_map(root)
    files = tree_files(root)
    errors: list[str] = []
    warnings: list[str] = []

    # Private strings: zero tolerance in the public tree.
    for rel in files:
        if Path(rel).suffix not in TEXT_SUFFIXES and \
                not rel.endswith(".example"):
            continue
        text = read_text(root, rel)
        for banned in PRIVATE_STRINGS:
            if banned in text:
                errors.append(f"private string found in {rel}")
    print(f"private-string scan: {len(files)} files, "
          f"{len(PRIVATE_STRINGS)} banned strings (fragment-assembled)")

    # Large numeric constants: warn, do not fail (simulation cash,
    # thresholds and timeouts are legitimate). Review anything that
    # looks like a share count or cost amount in holdings data.
    numeric = re.compile(r"(?<![\w.])(\d{6,})(?:\.\d+)?(?![\w])")
    hits = []
    for rel in files:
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
          "(numbering differs, never overwrite drizzle/)")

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
    parser.add_argument("--strict", action="store_true",
                        help="treat warnings as failures")
    args = parser.parse_args()
    root = Path(args.root).resolve()
    if args.command == "preflight":
        return cmd_preflight(root, args.expect_head, args.strict)
    return cmd_check(root, args.strict)


if __name__ == "__main__":
    sys.exit(main())
