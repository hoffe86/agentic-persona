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
from urllib.parse import parse_qs, quote, urlsplit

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
FIELDS = {"run_id", "status", "reason", "chat_id", "destination", "intent_hash", "links", "intent_written", "sent_message_id", "verified_by"}


class RecordError(ValueError):
    pass


def _id(value: Any) -> bool:
    return isinstance(value, str) and 0 < len(value) <= 2048 and not any(ord(c) < 33 for c in value)


def destination_errors(value: Any) -> list[str]:
    """Validate an explicit destination. Omission, not null, selects self-chat."""
    if not isinstance(value, dict):
        return ["destination must be an object"]
    kind = value.get("type")
    required = {"type", "chat_id"} if kind == "chat" else {"type", "team_id", "channel_id"}
    if kind not in ("chat", "channel"):
        return ["destination type invalid"]
    if set(value) - (required | {"tenant_id", "display_name"}):
        return ["destination has unsupported fields"]
    if any(not _id(value.get(key)) for key in required - {"type"}):
        return ["destination IDs required"]
    if "tenant_id" in value and not _id(value["tenant_id"]):
        return ["destination tenant_id invalid"]
    if "display_name" in value and (not isinstance(value["display_name"], str) or len(value["display_name"]) > 32768):
        return ["destination display_name invalid"]
    return []


def _chat_tenant(chat: dict[str, Any]) -> str | None:
    """Retain the legacy self-chat webUrl tenant check; reject conflicting proof."""
    tenant = chat.get("tenantId")
    if tenant is not None and not _id(tenant):
        raise RecordError("destination_unverified")
    url = chat.get("webUrl")
    url_tenant = None
    if isinstance(url, str):
        try:
            parsed = urlsplit(url)
        except ValueError as error:
            raise RecordError("destination_unverified") from error
        if parsed.scheme != "https" or parsed.hostname != "teams.microsoft.com":
            raise RecordError("destination_unverified")
        tenants = parse_qs(parsed.query).get("tenantId", [])
        if len(tenants) != 1:
            raise RecordError("destination_unverified")
        url_tenant = tenants[0]
    if tenant and url_tenant and tenant.casefold() != url_tenant.casefold():
        raise RecordError("destination_unverified")
    return tenant or url_tenant


def verify_destination(destination: dict[str, Any] | None, *, configured_tenant: str,
                       expected_account: str, actual_account: str,
                       chat: dict[str, Any] | None = None, team: dict[str, Any] | None = None,
                       channel: dict[str, Any] | None = None) -> dict[str, str]:
    """Check fresh successful delegated metadata reads, never picker cache.

    The runner supplies exact IDs from its connected read tool immediately
    before send/read-back, under the same account as phase 1. This offline
    helper cannot attest the provenance or freshness of those reads.
    """
    if not all(_id(item) for item in (configured_tenant, expected_account, actual_account)):
        raise RecordError("account_unverified")
    if expected_account.casefold() != actual_account.casefold():
        raise RecordError("account_mismatch")
    if destination is not None and destination_errors(destination):
        raise RecordError("destination_invalid")
    if destination and destination.get("tenant_id", configured_tenant).casefold() != configured_tenant.casefold():
        raise RecordError("destination_tenant_mismatch")
    kind = destination["type"] if destination else "chat"
    if kind == "chat":
        if not isinstance(chat, dict) or not _id(chat.get("id")):
            raise RecordError("destination_unverified")
        tenant = _chat_tenant(chat)
        if not _id(tenant) or tenant.casefold() != configured_tenant.casefold():
            raise RecordError("destination_tenant_mismatch")
        if destination:
            if chat["id"] != destination["chat_id"]:
                raise RecordError("destination_unverified")
        else:
            members = chat.get("members")
            if (chat.get("chatType") != "oneOnOne" or not isinstance(members, list) or len(members) != 1
                    or not isinstance(members[0], dict) or chat.get("members@odata.nextLink")
                    or str(members[0].get("userId", "")).casefold() != expected_account.casefold()):
                raise RecordError("self_chat_unverified")
        return {"type": "chat", "chat_id": chat["id"], "tenant_id": tenant}
    if (not isinstance(team, dict) or not isinstance(channel, dict)
            or team.get("id") != destination["team_id"] or channel.get("id") != destination["channel_id"]):
        raise RecordError("destination_unverified")
    tenant = team.get("tenantId")
    if (not _id(tenant) or tenant.casefold() != configured_tenant.casefold()
            or ("tenantId" in channel and channel["tenantId"] != tenant)):
        raise RecordError("destination_tenant_mismatch")
    return {"type": "channel", "team_id": team["id"], "channel_id": channel["id"], "tenant_id": tenant}


def message_path(destination: dict[str, Any]) -> str:
    """Fixed Graph/WorkIQ resource path; no arbitrary URL or action accepted."""
    if destination_errors(destination):
        raise RecordError("destination_invalid")
    if destination["type"] == "chat":
        return f"/chats/{quote(destination['chat_id'], safe='')}/messages"
    return (f"/teams/{quote(destination['team_id'], safe='')}/channels/"
            f"{quote(destination['channel_id'], safe='')}/messages")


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
    destination = record.get("destination")
    if "destination" in record:
        problems.extend(destination_errors(destination))
        if isinstance(destination, dict) and record.get("chat_id") is not None:
            if destination.get("type") != "chat" or record["chat_id"] != destination.get("chat_id"):
                problems.append("chat_id conflicts with destination")
    if sending:
        if not HASH_RE.match(str(record.get("intent_hash") or "")):
            problems.append("intent_hash required before send")
        if "destination" not in record and not record.get("chat_id"):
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
    """Build the sanitized delivery message from verified outcome values."""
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
    d = sub.add_parser("verify-destination")
    d.add_argument("record", type=Path, help="Local JSON of fresh metadata proof; no network calls.")
    args = parser.parse_args(argv)
    try:
        record = _load(args.record)
    except (OSError, json.JSONDecodeError):
        print("INVALID: record unreadable")
        return 2
    if args.command == "verify-destination":
        try:
            if not isinstance(record, dict):
                raise RecordError("destination_invalid")
            verify_destination(**record)
        except (RecordError, TypeError) as error:
            print("INVALID: " + (str(error) if isinstance(error, RecordError) else "destination_invalid"))
            return 2
        print("OK")
        return 0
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
