"""Fail-closed checks for UI-observed To Do evidence; no app or network access."""

import argparse
from datetime import date
import json
import re
import sys
from pathlib import Path


def normalize_title(title):
    title = re.sub(
        r"(?: \[(?:high|normal|low)\]| [—-] due \d{4}-\d{2}-\d{2})$",
        "",
        title.lower().strip(),
    )
    return " ".join("".join(c for c in title if c.isalnum() or c.isspace()).split())


def valid_due(value):
    if value is None:
        return True
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        return False
    try:
        return date.fromisoformat(value).isoformat() == value
    except ValueError:
        return False


def stable_identity(task):
    identity = task.get("id")
    note = task.get("note")
    if not isinstance(identity, str) or not isinstance(note, str):
        return False
    lines = note.splitlines()
    match = re.fullmatch(r"Ref: DB2 (\S+)", lines[-1]) if lines else None
    reference = match[1] if match else None
    if task.get("ref") != reference:
        return False
    return bool(
        re.fullmatch(r"https://[^\s/?#]+/[^\s]+", identity)
        or (reference and identity == "ref:" + reference)
    )


def details_verified(task):
    title = task.get("title")
    return (
        task.get("details_read") is True
        and isinstance(title, str)
        and bool(title.strip())
        and task.get("detail_title") == title
        and isinstance(task.get("note"), str)
        and "ref" in task
        and task.get("importance") in ("normal", "high")
    )


def resolve_lists(todo, observed):
    """Resolve names only; duplicate observations remain ambiguous, never deduplicated."""
    def name(value):
        return isinstance(value, str) and bool(value.strip())

    if not isinstance(todo, dict) or not name(todo.get("target_list")):
        raise ValueError("Invalid target list")
    evidence = todo.get("evidence_lists")
    aliases = todo.get("evidence_list_aliases", {})
    if (
        not isinstance(observed, list) or not all(name(n) for n in observed)
        or not isinstance(evidence, list) or not all(name(n) for n in evidence)
        or not isinstance(aliases, dict)
        or any(not name(k) or not isinstance(v, list) or not all(name(n) for n in v)
               for k, v in aliases.items())
    ):
        raise ValueError("Invalid list resolution input")

    def match(configured, strict=False):
        canonical = configured.strip().casefold()
        alternatives = {
            alias.strip().casefold()
            for key, values in aliases.items() if key.strip().casefold() == canonical
            for alias in values
        } if not strict else set()
        matches = [
            item for item in observed
            if item == configured or (
                not strict and item.strip().casefold() in alternatives | {canonical}
            )
        ]
        actual = matches[0] if len(matches) == 1 else None
        if not matches:
            method = "missing"
        elif len(matches) != 1:
            method = "ambiguous"
        elif actual == configured:
            method = "exact"
        elif actual.strip().casefold() == canonical:
            method = "case_insensitive"
        else:
            method = "alias"
        return {"configured": configured, "name": actual, "method": method, "matches": matches}

    target = match(todo["target_list"], strict=True)
    resolved = [match(item) for item in evidence]
    return {
        "target_list": target,
        "evidence_lists": resolved,
        "allowed": all(row["name"] is not None for row in [target, *resolved]),
    }


def preflight(snapshot):
    resolution = None

    def blocked(reason):
        return {"allowed": False, "reason": reason, "capacity": 0,
                "list_resolution": resolution}

    if not isinstance(snapshot, dict):
        return blocked("baseline_invalid")
    if snapshot.get("mode") != "persist" or snapshot.get("config_mode") != "persist":
        return blocked("dry_run_or_mode_mismatch")
    if (
        snapshot.get("account_verified") is not True
        or not isinstance(snapshot.get("account"), str)
        or not snapshot["account"].strip()
    ):
        return blocked("account_unverified")
    target_record = snapshot.get("target_list")
    target = target_record.get("name") if isinstance(target_record, dict) else None
    if not isinstance(target, str) or not target.strip() or snapshot.get("lists_complete") is not True:
        return blocked("target_list_unverified")
    if any(not isinstance(snapshot.get(field), list) for field in ("coverage", "tasks", "evidence_lists")):
        return blocked("baseline_incomplete")
    if (
        any(not isinstance(row, dict) for row in snapshot["coverage"] + snapshot["tasks"])
        or any(not isinstance(name, str) or not name.strip() for name in snapshot["evidence_lists"])
    ):
        return blocked("baseline_invalid")
    try:
        resolution = resolve_lists(snapshot.get("todo_config"), snapshot.get("observed_lists"))
    except ValueError:
        return blocked("list_resolution_invalid")
    if resolution["target_list"]["name"] != target:
        return blocked("target_list_unverified")
    if not resolution["allowed"]:
        return blocked("evidence_list_unresolved")
    evidence_names = [row["name"] for row in resolution["evidence_lists"]]
    if snapshot["evidence_lists"] != evidence_names:
        return blocked("evidence_list_unverified")
    required = {(target, "incomplete"), (target, "completed")}
    required.update((name, "incomplete") for name in evidence_names)
    coverage = snapshot.get("coverage", [])
    for pair in required:
        matches = [c for c in coverage if (c.get("list"), c.get("status")) == pair]
        if len(matches) != 1 or matches[0].get("complete") is not True:
            return blocked("baseline_incomplete")
        section = matches[0]
        count = sum((t.get("list"), t.get("status")) == pair for t in snapshot["tasks"])
        if (
            section.get("omissions") is not False
            or type(section.get("observed_count")) is not int
            or section["observed_count"] != count
            or not (
                (type(section.get("total")) is int and section["total"] == count)
                or (section.get("total") is None and section.get("end_reached") is True)
            )
        ):
            return blocked("baseline_incomplete")
    tasks = snapshot.get("tasks", [])
    identities = set()
    for task in tasks:
        identity = (task.get("list"), task.get("id"))
        if (
            (task.get("list"), task.get("status")) not in required
            or not stable_identity(task)
            or identity in identities
            or not details_verified(task)
        ):
            return blocked("task_details_unverified")
        identities.add(identity)
    if snapshot.get("unresolved_journal_error") is True:
        return blocked("journal_unreadable")
    open_count = sum(t["list"] == target and t["status"] == "incomplete" for t in tasks)
    if open_count > 49:
        return blocked("open_task_ceiling")
    return {"allowed": True, "reason": None, "capacity": 49 - open_count,
            "list_resolution": resolution}


def verify(candidate, observed):
    task = observed.get("task", {})
    differences = []
    if (
        observed.get("account_verified") is not True
        or not candidate.get("list")
        or observed.get("target_list", {}).get("name") != candidate["list"]
        or task.get("list") != candidate["list"]
    ):
        differences.append("account_or_list")
    if (
        not stable_identity(task)
        or type(observed.get("match_count")) is not int
        or observed["match_count"] != 1
        or not details_verified(task)
        or task.get("saved") is not True
        or task.get("reopened") is not True
        or task.get("status") not in ("incomplete", "completed")
    ):
        differences.append("saved_identity")
    for field in ("title", "importance", "note"):
        if field not in candidate or field not in task or candidate[field] != task[field]:
            differences.append(field)
    if candidate.get("importance") not in ("normal", "high"):
        differences.append("importance")
    if not isinstance(candidate.get("title"), str) or not candidate["title"].strip():
        differences.append("title")
    requested_due = candidate.get("due")
    if requested_due is not None and (
        not valid_due(requested_due)
        or task.get("due_verified") is not True
        or task.get("due") != requested_due
    ):
        differences.append("due")
    reference = "Ref: DB2 " + candidate.get("key", "")
    if not candidate.get("key") or not isinstance(task.get("note"), str):
        differences.append("ref")
    elif (
        not task["note"].splitlines()
        or task["note"].splitlines()[-1] != reference
        or task.get("ref") != candidate["key"]
    ):
        differences.append("ref")
    return {"verified": not differences, "differences": differences}


def verify_completion(action, observed):
    task = observed.get("task", {})
    differences = []
    if (
        action.get("user_confirmed") is not True
        or not action.get("decision_id")
        or observed.get("account_verified") is not True
        or not action.get("task_list")
        or observed.get("target_list", {}).get("name") != action["task_list"]
        or task.get("list") != action["task_list"]
    ):
        differences.append("authority_or_list")
    if (
        not stable_identity(task)
        or type(observed.get("match_count")) is not int
        or observed["match_count"] != 1
        or not (
            (action.get("task_ref") and task.get("ref") == action["task_ref"])
            or (action.get("task_id") and task.get("id") == action["task_id"])
        )
    ):
        differences.append("exact_identity")
    if (
        not details_verified(task)
        or task.get("saved") is not True
        or task.get("reopened") is not True
        or task.get("status") != "completed"
    ):
        differences.append("saved_completion")
    return {"verified": not differences, "differences": differences}


def reconcile(candidate, snapshot):
    """A prior attempt can be confirmed, but absence never permits replay."""
    if (
        not preflight(snapshot)["allowed"]
        or not candidate.get("key")
        or candidate.get("account") != snapshot["account"]
    ):
        return {"outcome": "uncertain", "retry_allowed": False}
    matches = [
        task for task in snapshot.get("tasks", [])
        if task.get("list") == candidate.get("list")
        and (
            task.get("ref") == candidate.get("key")
            or (candidate.get("task_id") and task.get("id") == candidate["task_id"])
        )
    ]
    if len(matches) != 1:
        return {"outcome": "uncertain", "retry_allowed": False}
    result = verify(candidate, {**snapshot, "task": matches[0], "match_count": 1})
    return {
        "outcome": "created_after_uncertain" if result["verified"] else "needs_review",
        "retry_allowed": False,
    }


def load_json(path):
    with path.open(encoding="utf-8-sig") as file:
        return json.load(file)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("resolve-lists", "preflight", "verify", "verify-completion", "reconcile"))
    parser.add_argument("first", type=Path, help="Input file, or - for resolve-lists with todo and observed_lists on stdin")
    parser.add_argument("second", type=Path, nargs="?")
    args = parser.parse_args()
    try:
        if args.operation == "preflight":
            result = preflight(load_json(args.first))
        else:
            if args.operation == "resolve-lists" and Path("-") in (args.first, args.second):
                if args.second is not None:
                    parser.error("resolve-lists - takes one JSON object on stdin, not a file")
                first = second = json.load(sys.stdin.buffer)
            else:
                if args.second is None:
                    parser.error("this operation requires two input files")
                first, second = load_json(args.first), load_json(args.second)
            if args.operation == "resolve-lists":
                result = resolve_lists(first["todo"], second["observed_lists"])
            else:
                operation = {"verify": verify, "verify-completion": verify_completion, "reconcile": reconcile}
                result = operation[args.operation](first, second)
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        print("To Do evidence is unreadable or invalid; block writes.", file=sys.stderr)
        return 2
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
