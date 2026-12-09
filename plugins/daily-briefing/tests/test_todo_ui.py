"""Synthetic evidence and prompt-wiring tests; never connects to a browser."""

import copy
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


PLUGIN = Path(__file__).resolve().parents[1]
RULES = PLUGIN / "skills" / "daily-briefing" / "references"
SCRIPT = PLUGIN / "skills" / "daily-briefing" / "scripts" / "todo_ui.py"
SPEC = importlib.util.spec_from_file_location("todo_ui", SCRIPT)
UI = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(UI)


def candidate():
    return {
        "key": "cm:mail:synthetic#1",
        "account": "synthetic@example.test",
        "list": "Synthetic target",
        "title": "Send the synthetic report",
        "due": "2026-12-10",
        "importance": "high",
        "note": "What: synthetic report\nRef: DB2 cm:mail:synthetic#1",
    }


def task():
    item = candidate()
    return {
        **{k: v for k, v in item.items() if k != "key"},
        "id": "ref:" + item["key"],
        "ref": item["key"],
        "status": "incomplete",
        "details_read": True,
        "saved": True,
        "reopened": True,
    }


def baseline(tasks=None):
    tasks = [task()] if tasks is None else tasks
    return {
        "mode": "persist",
        "config_mode": "persist",
        "account_verified": True,
        "account": "synthetic@example.test",
        "target_list": {"name": "Synthetic target", "id": None},
        "lists_complete": True,
        "evidence_lists": [],
        "coverage": [
            {
                "list": "Synthetic target", "status": status, "complete": True,
                "omissions": False, "observed_count": sum(t["status"] == status for t in tasks),
                "total": sum(t["status"] == status for t in tasks),
            }
            for status in ("incomplete", "completed")
        ],
        "tasks": tasks,
    }


class EvidenceTests(unittest.TestCase):
    def test_dry_run_mode_mismatch_and_unverified_identity_never_allow_writes(self):
        for field, value in (
            ("mode", "dry_run"), ("config_mode", "dry_run"),
            ("mode", None), ("account_verified", False), ("lists_complete", False),
        ):
            with self.subTest(field=field, value=value):
                snapshot = baseline()
                snapshot[field] = value
                self.assertFalse(UI.preflight(snapshot)["allowed"])

    def test_full_baseline_and_exact_ceiling(self):
        self.assertEqual(UI.preflight(baseline([]))["capacity"], 49)
        tasks = [
            {**task(), "id": f"ref:synthetic:{i}", "ref": f"synthetic:{i}",
             "note": f"Ref: DB2 synthetic:{i}"}
            for i in range(49)
        ]
        self.assertEqual(UI.preflight(baseline(tasks))["capacity"], 0)
        tasks.append({**task(), "id": "ref:synthetic:49", "ref": "synthetic:49",
                      "note": "Ref: DB2 synthetic:49"})
        self.assertEqual(UI.preflight(baseline(tasks))["reason"], "open_task_ceiling")

    def test_incomplete_completed_evidence_and_virtualized_sections_block(self):
        for change in (
            lambda s: s["coverage"].pop(),
            lambda s: s["evidence_lists"].append("Missing evidence"),
            lambda s: s["coverage"][0].update(total=2),
            lambda s: s["coverage"][0].update(omissions=True),
            lambda s: s["coverage"][0].update(complete=False),
            lambda s: s["coverage"][0].update(total=None),
            lambda s: s.pop("tasks"),
            lambda s: s.update(tasks=[None]),
            lambda s: s.update(evidence_lists=[{}]),
            lambda s: s.update(unresolved_journal_error=True),
        ):
            snapshot = baseline()
            change(snapshot)
            self.assertFalse(UI.preflight(snapshot)["allowed"])
        snapshot = baseline()
        snapshot["coverage"][0].update(total=None, end_reached=True)
        self.assertTrue(UI.preflight(snapshot)["allowed"])

    def test_unknown_details_and_duplicate_identity_block(self):
        for change in (
            lambda t: t.pop("due"),
            lambda t: t.pop("note"),
            lambda t: t.update(details_read=False),
            lambda t: t.update(id=None),
            lambda t: t.update(id="old-connector-id"),
            lambda t: t.update(ref=None),
            lambda t: t.update(importance=None),
            lambda t: t.update(due="2026-02-31"),
        ):
            item = task()
            change(item)
            self.assertFalse(UI.preflight(baseline([item]))["allowed"])
        self.assertFalse(UI.preflight(baseline([task(), task()]))["allowed"])

    def test_title_normalization_for_duplicate_prevention(self):
        self.assertEqual(UI.normalize_title("  Send: THE report! [high] "), "send the report")
        self.assertEqual(UI.normalize_title("Send_the report — due 2026-12-10"), "sendthe report")
        self.assertNotEqual(UI.normalize_title("Report 2026"), UI.normalize_title("Report 2027"))

    def test_saved_full_fields_not_just_toast_or_ref(self):
        observed = {**baseline(), "task": task(), "match_count": 1}
        self.assertTrue(UI.verify(candidate(), observed)["verified"])
        for field, value in (
            ("due", None), ("importance", "normal"), ("note", task()["note"] + "\nextra"),
            ("title", "Another title"), ("reopened", False), ("saved", False),
            ("list", "Another list"), ("id", None), ("ref", None),
        ):
            changed = copy.deepcopy(observed)
            changed["task"][field] = value
            self.assertFalse(UI.verify(candidate(), changed)["verified"], field)
        observed["account_verified"] = False
        self.assertFalse(UI.verify(candidate(), observed)["verified"])
        observed["account_verified"] = True
        observed["match_count"] = 2
        self.assertFalse(UI.verify(candidate(), observed)["verified"])
        plain = {**candidate(), "due": None, "importance": "normal"}
        observed.update(match_count=1, task={**task(), "due": None, "importance": "normal"})
        self.assertTrue(UI.verify(plain, observed)["verified"])

    def test_completion_requires_confirmed_exact_identity_and_reopened_completed_state(self):
        action = {"decision_id": "D-synthetic", "user_confirmed": True,
                  "task_list": "Synthetic target", "task_ref": candidate()["key"]}
        observed = {**baseline(), "task": {**task(), "status": "completed"}, "match_count": 1}
        self.assertTrue(UI.verify_completion(action, observed)["verified"])
        for field, value in (("user_confirmed", False), ("task_ref", None),
                             ("task_list", "Evidence list")):
            changed = {**action, field: value}
            self.assertFalse(UI.verify_completion(changed, observed)["verified"])
        for field, value in (("status", "incomplete"), ("reopened", False), ("saved", False)):
            changed = copy.deepcopy(observed)
            changed["task"][field] = value
            self.assertFalse(UI.verify_completion(action, changed)["verified"])
        observed["match_count"] = 2
        self.assertFalse(UI.verify_completion(action, observed)["verified"])

    def test_uncertain_saves_never_allow_replay(self):
        self.assertEqual(UI.reconcile(candidate(), baseline([]))["outcome"], "uncertain")
        partial = task()
        partial["note"] = "Partial autosave\nRef: DB2 " + candidate()["key"]
        self.assertEqual(UI.reconcile(candidate(), baseline([partial]))["outcome"], "needs_review")
        self.assertEqual(UI.reconcile(candidate(), baseline())["outcome"], "created_after_uncertain")
        duplicate = {**task(), "id": "https://to-do.office.com/observed-synthetic-task"}
        self.assertEqual(UI.reconcile(candidate(), baseline([task(), duplicate]))["outcome"], "uncertain")
        for snapshot in (baseline([]), baseline([partial]), baseline()):
            self.assertFalse(UI.reconcile(candidate(), snapshot)["retry_allowed"])
        snapshot = baseline()
        snapshot["coverage"][1]["complete"] = False
        self.assertEqual(UI.reconcile(candidate(), snapshot)["outcome"], "uncertain")
        changed_account = {**candidate(), "account": "another@example.test"}
        self.assertEqual(UI.reconcile(changed_account, baseline())["outcome"], "uncertain")

    def test_invalid_cli_evidence_blocks_without_echoing_private_input(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "synthetic.json"
            path.write_text('{"never-display-this-input":', encoding="utf-8")
            result = subprocess.run(
                [sys.executable, "-B", str(SCRIPT), "preflight", str(path)],
                capture_output=True, text=True, check=False,
            )
        self.assertEqual(result.returncode, 2)
        self.assertIn("block writes", result.stderr)
        self.assertNotIn("never-display-this-input", result.stdout + result.stderr)
        self.assertNotIn(str(path), result.stdout + result.stderr)


class ContractTests(unittest.TestCase):
    def test_all_consumers_load_browser_contract_and_keep_other_workiq_sources(self):
        definition = json.loads((PLUGIN / "adapters" / "scout" / "automation.json").read_text(encoding="utf-8-sig"))
        for index in (0, 2):
            self.assertIn("todo-browser.md", definition["steps"][index]["prompt"])
            self.assertNotIn("Never use the browser", definition["steps"][index]["prompt"])
        self.assertFalse(definition["enabled"])
        self.assertFalse(definition["permissions"]["servers"]["playwright"]["enabled"])
        self.assertTrue(definition["permissions"]["tools"]["tool:workiq_list_emails"])
        self.assertTrue(definition["permissions"]["tools"]["tool:workiq_list_chat_messages"])
        for name, enabled in definition["permissions"]["tools"].items():
            if "task" in name:
                self.assertFalse(enabled, name)
        scout_rules = (RULES / "hosts" / "scout.md").read_text(encoding="utf-8-sig")
        self.assertIn("todo-browser.md", scout_rules)
        self.assertIn("Playwright", scout_rules)
        self.assertIn("todo-browser.md", (RULES / "run-local.md").read_text(encoding="utf-8-sig"))

    def test_uncertain_outcomes_are_held_not_reported_filed_or_retried(self):
        persist = (RULES / "phase-3-persist-tasks.md").read_text(encoding="utf-8-sig")
        publish = (RULES / "phase-4-publish-briefing.md").read_text(encoding="utf-8-sig")
        browser = (RULES / "todo-browser.md").read_text(encoding="utf-8-sig")
        self.assertIn("needs_review` never counts as filed", persist)
        self.assertIn("write_attempted: false", publish)
        self.assertIn("Never replay an earlier intent", persist)
        self.assertIn("todo_write_holds", publish)
        self.assertIn("cookies/storage/profiles", browser)
        self.assertIn("UI evidence", browser)


if __name__ == "__main__":
    unittest.main()
