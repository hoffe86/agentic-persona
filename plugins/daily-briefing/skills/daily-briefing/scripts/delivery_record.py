"""Offline helper for the Daily Briefing Teams delivery record.

It validates `05-teams-delivery.json`, checks status transitions and builds the
sanitized message with its intent hash. It has no network or Teams access and
never prints message text, links or file contents.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from pathlib import Path
from typing import Any

STATUSES = ("disabled", "dry_run", "blocked", "pending", "sent", "uncertain", "failed", "skipped")
TERMINAL = {"disabled", "dry_run", "blocked", "sent", "failed", "skipped"}
TRANSITIONS = {
    "pending": {"sent", "uncertain", "failed"},
    "uncertain": {"sent", "uncertain"},
}
VERIFIED_BY = {"returned_id", "read_back", "reconciled"}
REASON_RE = re.compile(r"^[a-z0-9_ .:-]{1,80}$")
HASH_RE = re.compile(r"^[0-9a-f]{64}$")
LOCAL_LINK_RE = re.compile(r"^(?:[a-zA-Z]:[\\/]|file:|\\\\|/)")
MAX_LINES = 8
MAX_CHARS = 600
FIELDS = {"run_id", "status", "reason", "chat_id", "intent_hash", "links", "intent_written", "sent_message_id", "verified_by"}


class RecordError(ValueError):
    pass


def is_web_link(value: Any, web_base: str | None = None) -> bool:
    if not isinstance(value, str) or not value.startswith("https://"):
        return False
    if LOCAL_LINK_RE.match(value) or any(c in value for c in "\r\n \t<>"):
        return False
    if web_base is not None:
        base = web_base.rstrip("/") + "/"
        return value.startswith(base)
    return True


def validate(record: Any) -> list[str]:
    problems: list[str] = []
    if not isinstance(record, dict):
        return ["record must be an object"]
    for extra in sorted(set(record) - FIELDS):
        problems.append(f"unknown field {extra}")
    status = record.get("status")
    if status not in STATUSES:
        problems.append("status invalid")
        return problems
    if not isinstance(record.get("run_id"), str) or not record.get("run_id"):
        problems.append("run_id required")
    reason = record.get("reason")
    if reason is not None and (not isinstance(reason, str) or not REASON_RE.match(reason)):
        problems.append("reason must be a short non-sensitive code")
    if status in {"blocked", "failed", "skipped"} and reason is None:
        problems.append(f"{status} requires reason")
    links = record.get("links", {"report": None, "podcast": None})
    if not isinstance(links, dict) or set(links) - {"report", "podcast"}:
        problems.append("links must contain only report and podcast")
        links = {}
    for key, value in links.items():
        if value is not None and not is_web_link(value):
            problems.append(f"links.{key} must be a verified https web link")
    sending = status in {"pending", "sent", "uncertain"}
    if sending:
        if not HASH_RE.match(str(record.get("intent_hash") or "")):
            problems.append("intent_hash required before send")
        if not record.get("chat_id"):
            problems.append("chat_id required before send")
        if not record.get("intent_written"):
            problems.append("intent_written required before send")
        if not links.get("report"):
            problems.append("verified report link required before send")
    if status == "sent":
        if record.get("verified_by") not in VERIFIED_BY:
            problems.append("sent requires verified_by")
        if record.get("verified_by") == "returned_id" and not record.get("sent_message_id"):
            problems.append("returned_id requires sent_message_id")
    elif record.get("sent_message_id") is not None or record.get("verified_by") is not None:
        problems.append("only sent records carry delivery evidence")
    return problems


def check_transition(current: str, new: str) -> None:
    if current in TERMINAL:
        raise RecordError(f"{current} is final")
    if new not in TRANSITIONS.get(current, set()):
        raise RecordError(f"transition {current} -> {new} not allowed")


def _clean(value: str) -> str:
    value = re.sub(r"[\r\n\t]+", " ", value).replace("<!--", "").replace("-->", "")
    return re.sub(r" {2,}", " ", value).strip()


def build_message(summary: dict[str, Any], web_base: str) -> dict[str, Any]:
    """Build the sanitized self-chat message from verified outcome values."""
    report = summary.get("report_url")
    if not is_web_link(report, web_base):
        return {"status": "blocked", "reason": "link_unverified", "message": None, "intent_hash": None,
                "links": {"report": None, "podcast": None}}
    podcast_url = summary.get("podcast_url")
    podcast_ok = summary.get("include_podcast_link", True) and is_web_link(podcast_url, web_base)
    podcast_line = podcast_url if podcast_ok else _clean(str(summary.get("podcast_status") or "skipped"))
    if podcast_url and not podcast_ok and summary.get("include_podcast_link", True):
        podcast_line = "podcast link unverified"
    lines = [
        _clean(str(summary.get("headline", "Daily Briefing"))),
        f"Report: {report}",
        f"To Do: {_clean(str(summary.get('todo', '')))}",
        f"Podcast: {podcast_line}",
    ]
    message = "\n".join(lines)
    if len(lines) > MAX_LINES or len(message) > MAX_CHARS:
        return {"status": "blocked", "reason": "message_too_long", "message": None, "intent_hash": None,
                "links": {"report": None, "podcast": None}}
    return {
        "status": "pending",
        "reason": None,
        "message": message,
        "intent_hash": hashlib.sha256(message.encode("utf-8")).hexdigest(),
        "links": {"report": report, "podcast": podcast_url if podcast_ok else None},
    }


def _load(path: Path) -> Any:
    with path.open(encoding="utf-8-sig") as handle:
        return json.load(handle)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    v = sub.add_parser("validate")
    v.add_argument("record", type=Path)
    t = sub.add_parser("transition")
    t.add_argument("record", type=Path)
    t.add_argument("status", choices=STATUSES)
    args = parser.parse_args(argv)
    try:
        record = _load(args.record)
    except (OSError, json.JSONDecodeError):
        print("INVALID: record unreadable")
        return 2
    problems = validate(record)
    if args.command == "transition" and not problems:
        try:
            check_transition(record["status"], args.status)
        except RecordError as error:
            problems.append(str(error))
    if problems:
        print("INVALID: " + "; ".join(problems))
        return 2
    print("OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
