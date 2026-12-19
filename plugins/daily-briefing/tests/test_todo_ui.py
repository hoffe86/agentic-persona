"""Synthetic evidence and prompt-wiring tests; never connects to a browser."""

import copy
import importlib.util
import json
from pathlib import Path, PurePosixPath, PureWindowsPath
import re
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
        "detail_title": item["title"],
        "due_verified": True,
        "saved": True,
        "reopened": True,
    }


def task_without_date_evidence():
    item = task()
    del item["due"], item["due_verified"]
    return item


def completed_tasks(count):
    return [
        {**task(), "status": "completed", "id": f"ref:synthetic:{i}",
         "ref": f"synthetic:{i}", "note": f"Ref: DB2 synthetic:{i}"}
        for i in range(count)
    ]


def baseline(tasks=None):
    tasks = [task()] if tasks is None else tasks
    return {
        "mode": "persist",
        "config_mode": "persist",
        "account_verified": True,
        "account": "synthetic@example.test",
        "target_list": {"name": "Synthetic target", "id": None},
        "todo_config": {"target_list": "Synthetic target", "evidence_lists": []},
        "observed_lists": ["Synthetic target"],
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


class ListResolutionTests(unittest.TestCase):
    def setUp(self):
        self.todo = {
            "target_list": "Tasks",
            "evidence_lists": ["Flagged email"],
            "evidence_list_aliases": {
                "Flagged email": ["Flagged Emails", "Gekennzeichnete E-Mail"],
            },
        }

    def test_evidence_matching_matrix_preserves_actual_names(self):
        for observed, method in (
            ("Flagged email", "exact"),
            ("Flagged Email", "case_insensitive"),
            ("Flagged Emails", "alias"),
            ("Gekennzeichnete E-Mail", "alias"),
            ("  FLAGGED EMAIL  ", "case_insensitive"),
            ("  gekennzeichnete e-mail  ", "alias"),
        ):
            with self.subTest(observed=observed):
                result = UI.resolve_lists(self.todo, ["Tasks", observed])
                self.assertTrue(result["allowed"])
                self.assertEqual(result["target_list"]["method"], "exact")
                self.assertEqual(result["evidence_lists"][0],
                                 {"configured": "Flagged email", "name": observed,
                                  "method": method, "matches": [observed]})

    def test_casefold_and_trim_apply_to_configured_names_and_alias_keys(self):
        todo = {"target_list": "Tasks", "evidence_lists": [" STRASSE "],
                "evidence_list_aliases": {" straße ": [" GELÖSCHT "]}}
        self.assertEqual(UI.resolve_lists(todo, ["Tasks", "Straße"])["evidence_lists"][0]["method"],
                         "case_insensitive")
        self.assertEqual(UI.resolve_lists(todo, ["Tasks", "gelöscht"])["evidence_lists"][0]["method"],
                         "alias")

    def test_plural_is_missing_without_alias_and_old_config_is_supported(self):
        del self.todo["evidence_list_aliases"]
        result = UI.resolve_lists(self.todo, ["Tasks", "Flagged Emails"])
        self.assertFalse(result["allowed"])
        self.assertEqual(result["evidence_lists"][0]["method"], "missing")
        self.assertIsNone(result["evidence_lists"][0]["name"])
        self.assertTrue(UI.resolve_lists(self.todo, ["Tasks", "Flagged Email"])["allowed"])

    def test_all_matching_observations_count_even_with_an_exact_match(self):
        for observed in (
            ["Flagged email", "Flagged Email"],
            ["Flagged email", "Flagged Emails"],
            ["Flagged Emails", "Gekennzeichnete E-Mail"],
            ["Flagged email", "Flagged email"],
        ):
            with self.subTest(observed=observed):
                result = UI.resolve_lists(self.todo, ["Tasks", *observed])
                self.assertFalse(result["allowed"])
                self.assertEqual(result["evidence_lists"][0]["method"], "ambiguous")
                self.assertIsNone(result["evidence_lists"][0]["name"])
                self.assertEqual(result["evidence_lists"][0]["matches"], observed)

    def test_target_never_uses_casefold_trim_or_aliases(self):
        self.todo["evidence_list_aliases"]["Tasks"] = ["tasks", "Other"]
        for observed, method in (
            (["tasks"], "missing"), ([" Tasks "], "missing"),
            (["Other"], "missing"), (["Tasks", "Tasks"], "ambiguous"),
        ):
            with self.subTest(observed=observed):
                result = UI.resolve_lists(self.todo, [*observed, "Flagged email"])
                self.assertFalse(result["allowed"])
                self.assertEqual(result["target_list"]["method"], method)
        self.assertTrue(UI.resolve_lists(self.todo, ["Tasks", "tasks", "Flagged email"])["allowed"])

    def test_invalid_inputs_fail_closed(self):
        for todo, observed in (
            (None, []), ({**self.todo, "target_list": " "}, []),
            ({**self.todo, "evidence_lists": "Flagged email"}, []),
            ({**self.todo, "evidence_list_aliases": None}, []),
            ({**self.todo, "evidence_list_aliases": {"Flagged email": "wrong"}}, []),
            ({**self.todo, "evidence_list_aliases": {" ": ["alias"]}}, []),
            ({**self.todo, "evidence_list_aliases": {"Flagged email": [" "]}}, []),
            (self.todo, [None]), (self.todo, [" "]), (self.todo, None),
        ):
            with self.subTest(todo=todo, observed=observed), self.assertRaises(ValueError):
                UI.resolve_lists(todo, observed)

    def evidence_baseline(self, observed="Flagged Emails"):
        snapshot = baseline([])
        snapshot["todo_config"].update(
            evidence_lists=self.todo["evidence_lists"],
            evidence_list_aliases=self.todo["evidence_list_aliases"],
        )
        snapshot["observed_lists"].append(observed)
        snapshot["evidence_lists"] = [observed]
        snapshot["coverage"].append({
            "list": observed, "status": "incomplete", "complete": True,
            "omissions": False, "observed_count": 1, "total": 1,
        })
        snapshot["tasks"] = [{**task(), "list": observed}]
        return snapshot

    def test_preflight_uses_observed_names_for_coverage_and_duplicate_evidence(self):
        snapshot = self.evidence_baseline(" Flagged Emails ")
        result = UI.preflight(snapshot)
        self.assertTrue(result["allowed"])
        self.assertEqual(result["capacity"], 49)
        self.assertEqual(result["list_resolution"]["evidence_lists"][0]["method"], "alias")
        snapshot["coverage"][-1]["list"] = "Flagged email"
        self.assertEqual(UI.preflight(snapshot)["reason"], "baseline_incomplete")

    def test_unreadable_evidence_list_date_does_not_block_creation(self):
        snapshot = self.evidence_baseline()
        item = snapshot["tasks"][0]
        del item["due"]
        item["due_verified"] = False
        result = UI.preflight(snapshot)
        self.assertTrue(result["allowed"])
        self.assertEqual(result["capacity"], 49)
        item["details_read"] = False
        self.assertEqual(UI.preflight(snapshot)["reason"], "task_details_unverified")

    def test_preflight_recomputes_and_blocks_missing_ambiguous_or_relabelled_lists(self):
        for change, reason in (
            (lambda s: s["todo_config"].pop("evidence_list_aliases"), "evidence_list_unresolved"),
            (lambda s: s["observed_lists"].append("Flagged Email"), "evidence_list_unresolved"),
            (lambda s: s["observed_lists"].append("Flagged Emails"), "evidence_list_unresolved"),
            (lambda s: s.update(evidence_lists=["Flagged email"]), "evidence_list_unverified"),
            (lambda s: s["observed_lists"].pop(0), "target_list_unverified"),
            (lambda s: s["todo_config"].update(target_list="synthetic target"), "target_list_unverified"),
            (lambda s: s.pop("todo_config"), "list_resolution_invalid"),
            (lambda s: s.pop("observed_lists"), "list_resolution_invalid"),
        ):
            with self.subTest(reason=reason):
                snapshot = self.evidence_baseline()
                change(snapshot)
                self.assertEqual(UI.preflight(snapshot)["reason"], reason)
                self.assertFalse(UI.preflight(snapshot)["allowed"])

    def test_resolved_evidence_does_not_bypass_other_write_guards(self):
        for change in (
            lambda s: s.update(account_verified=False),
            lambda s: s.update(mode="dry_run"),
            lambda s: s.update(lists_complete=False),
            lambda s: s["coverage"][-1].update(complete=False),
            lambda s: s["coverage"][-1].update(total=2),
            lambda s: s["tasks"].append(copy.deepcopy(s["tasks"][0])),
            lambda s: s["tasks"][0].update(details_read=False),
            lambda s: s.update(unresolved_journal_error=True),
        ):
            snapshot = self.evidence_baseline()
            change(snapshot)
            self.assertFalse(UI.preflight(snapshot)["allowed"])
        snapshot = self.evidence_baseline()
        snapshot["observed_lists"].append("Flagged email")
        self.assertFalse(UI.reconcile(candidate(), snapshot)["retry_allowed"])
        self.assertEqual(UI.reconcile(candidate(), snapshot)["outcome"], "uncertain")

    def test_cli_resolution_uses_config_and_observed_inventory(self):
        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory) / "config.json"
            inventory = Path(directory) / "inventory.json"
            config.write_text(json.dumps({"todo": self.todo}), encoding="utf-8")
            inventory.write_text(json.dumps({"observed_lists": ["Tasks", "Flagged Emails"]}), encoding="utf-8")
            result = subprocess.run(
                [sys.executable, "-B", str(SCRIPT), "resolve-lists", str(config), str(inventory)],
                capture_output=True, text=True, check=False,
            )
        self.assertEqual(result.returncode, 0)
        self.assertTrue(json.loads(result.stdout)["allowed"])
        self.assertEqual(json.loads(result.stdout)["evidence_lists"][0]["name"], "Flagged Emails")

    def resolve_in_memory(self, todo, observed, script=SCRIPT):
        with tempfile.TemporaryDirectory() as directory:
            result = subprocess.run(
                [sys.executable, "-B", str(script), "resolve-lists", "-"],
                input=json.dumps({"todo": todo, "observed_lists": observed}, ensure_ascii=False),
                cwd=directory, capture_output=True, encoding="utf-8",
            )
            self.assertEqual(list(Path(directory).iterdir()), [])
            return result

    def test_documented_resolver_runs_from_both_read_only_skill_bases(self):
        contract = (RULES / "todo-browser.md").read_text(encoding="utf-8")
        command = re.search(r'`python -B "(<SKILL>[^"]+)" resolve-lists -`', contract)
        self.assertIsNotNone(command)
        template = command[1]
        self.assertEqual(PurePosixPath(template).parts, PureWindowsPath(template).parts)
        for caller in ("briefing-source-research", "daily-agenda"):
            with self.subTest(caller=caller):
                script = Path(template.replace("<SKILL>", str(PLUGIN / "skills" / caller)))
                self.assertEqual(script.resolve(), SCRIPT)
                result = self.resolve_in_memory(self.todo, ["Tasks", "Flagged Emails"], script)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertTrue(json.loads(result.stdout)["allowed"])

    def test_read_only_cli_resolves_request_names_without_config_or_inventory_files(self):
        target_only = {"target_list": "Tâches", "evidence_lists": []}
        for todo, observed in (
            (target_only, ["Tâches"]),
            (target_only, ["tâches"]),
            (self.todo, ["Tasks", " Flagged Emails "]),
            (self.todo, ["Tasks", "Flagged email", "Flagged email"]),
        ):
            with self.subTest(observed=observed):
                result = self.resolve_in_memory(todo, observed)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout), UI.resolve_lists(todo, observed))

    def test_read_only_cli_never_guesses_missing_selections(self):
        for todo in ({"target_list": "Private"}, {"evidence_lists": []}):
            with self.subTest(todo=todo):
                result = self.resolve_in_memory(todo, ["Private"])
                self.assertEqual(result.returncode, 2)
                self.assertEqual(result.stdout, "")
                self.assertNotIn("Private", result.stderr)

    def test_cli_rejects_mixing_stdin_and_files_in_either_order(self):
        payload = json.dumps({"todo": self.todo, "observed_lists": ["Tasks", "Flagged Emails"]})
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            # Even a literal file named "-" would resolve successfully if treated as inventory.
            (root / "-").write_text(payload, encoding="utf-8")
            (root / "lists.json").write_text(payload, encoding="utf-8")
            for args in (("-", "lists.json"), ("lists.json", "-")):
                with self.subTest(args=args):
                    result = subprocess.run(
                        [sys.executable, "-B", str(SCRIPT), "resolve-lists", *args],
                        input=payload, cwd=root, capture_output=True, encoding="utf-8",
                    )
                    self.assertEqual(result.returncode, 2)
                    self.assertEqual(result.stdout, "")
                    self.assertIn("resolve-lists - takes one JSON object on stdin", result.stderr)
                    self.assertEqual({p.name: p.read_text(encoding="utf-8") for p in root.iterdir()},
                                     {"-": payload, "lists.json": payload})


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
            lambda t: t.pop("note"),
            lambda t: t.update(details_read=False),
            lambda t: t.update(id=None),
            lambda t: t.update(id="old-connector-id"),
            lambda t: t.update(ref=None),
            lambda t: t.update(importance=None),
        ):
            item = task()
            change(item)
            self.assertFalse(UI.preflight(baseline([item]))["allowed"])
        self.assertFalse(UI.preflight(baseline([task(), task()]))["allowed"])

    def test_title_normalization_for_duplicate_prevention(self):
        self.assertEqual(UI.normalize_title("  Send: THE report! [high] "), "send the report")
        self.assertEqual(UI.normalize_title("Send_the report — due 2026-12-10"), "sendthe report")
        self.assertNotEqual(UI.normalize_title("Report 2026"), UI.normalize_title("Report 2027"))

    def test_selected_row_cannot_verify_a_stale_detail_pane(self):
        for observed_title in (None, "", "Previously opened task"):
            with self.subTest(detail_title=observed_title):
                item = {**task(), "detail_title": observed_title}
                self.assertEqual(UI.preflight(baseline([item]))["reason"],
                                 "task_details_unverified")
        item = task()
        del item["detail_title"]
        self.assertFalse(UI.preflight(baseline([item]))["allowed"])

    def test_open_task_dates_are_optional_for_preflight(self):
        for fields in (
            {}, {"due_verified": False}, {"due": None, "due_verified": True},
            {"due": None, "due_verified": False}, {"due": "2026-12-10", "due_verified": False},
            {"due": "tomorrow", "due_verified": False}, {"due": "Thu, December 10"},
            {"due": "2026-02-31", "due_verified": True},
        ):
            with self.subTest(fields=fields):
                item = {**task_without_date_evidence(), **fields}
                result = UI.preflight(baseline([item]))
                self.assertTrue(result["allowed"])
                self.assertEqual(result["capacity"], 48)

    def test_preflight_accepts_96_completed_tasks_with_36_unverified_dates(self):
        tasks = completed_tasks(96)
        for item in tasks[:36]:
            del item["due"]
            item["due_verified"] = False
        result = UI.preflight(baseline(tasks))
        self.assertTrue(result["allowed"])
        self.assertEqual(result["capacity"], 49)

    def test_completed_total_requires_every_task_detail_not_only_rows(self):
        tasks = completed_tasks(94)
        self.assertTrue(UI.preflight(baseline(tasks))["allowed"])
        snapshot = baseline(tasks[:27])
        snapshot["coverage"][1]["total"] = 94
        self.assertEqual(UI.preflight(snapshot)["reason"], "baseline_incomplete")
        snapshot = baseline(tasks)
        for item in snapshot["tasks"][27:]:
            item["details_read"] = False
        self.assertEqual(UI.preflight(snapshot)["reason"], "task_details_unverified")

    def test_saved_and_completed_verification_reject_stale_panes(self):
        action = {"decision_id": "D-synthetic", "user_confirmed": True,
                  "task_list": "Synthetic target", "task_ref": candidate()["key"]}
        for title in ("Previous task", None):
            with self.subTest(detail_title=title):
                observed = {**baseline(), "task": {**task(), "detail_title": title},
                            "match_count": 1}
                self.assertFalse(UI.verify(candidate(), observed)["verified"])
                observed["task"]["status"] = "completed"
                self.assertFalse(UI.verify_completion(action, observed)["verified"])
                snapshot = baseline([observed["task"]])
                self.assertEqual(UI.reconcile(candidate(), snapshot)["outcome"], "uncertain")
                self.assertFalse(UI.reconcile(candidate(), snapshot)["retry_allowed"])

    def test_creation_without_a_deadline_ignores_saved_date_evidence(self):
        plain = candidate()
        del plain["due"]
        observed = {**baseline(), "task": task_without_date_evidence(), "match_count": 1}
        self.assertTrue(UI.verify(plain, observed)["verified"])
        plain["due"] = None
        self.assertTrue(UI.verify(plain, observed)["verified"])
        observed["task"] = task()
        self.assertTrue(UI.verify(plain, observed)["verified"])
        self.assertEqual(observed["task"], task())
        observed["task"]["saved"] = False
        self.assertFalse(UI.verify(plain, observed)["verified"])

    def test_undated_creation_still_requires_exact_saved_fields(self):
        plain = candidate()
        del plain["due"]

        def assert_mismatch(field, **changes):
            saved = {**task_without_date_evidence(), **changes}
            observed = {**baseline(), "task": saved, "match_count": 1}
            expected = {"verified": False, "differences": [field]}
            with self.subTest(field=field, due="omitted"):
                self.assertEqual(UI.verify(plain, observed), expected)
            with self.subTest(field=field, due=None):
                self.assertEqual(UI.verify({**plain, "due": None}, observed), expected)

        assert_mismatch("title", title="Another title", detail_title="Another title")
        assert_mismatch("note", note="Changed body\nRef: DB2 " + plain["key"])
        assert_mismatch("importance", importance="normal")

    def test_requested_deadline_requires_verified_exact_saved_date(self):
        requested = candidate()
        due = requested["due"]
        for fields in (
            {"due_verified": True}, {"due": "2026-12-11", "due_verified": True},
            {"due": due}, {"due": due, "due_verified": False},
            {"due": due, "due_verified": None}, {"due": due, "due_verified": "true"},
            {"due": due, "due_verified": 1},
        ):
            with self.subTest(fields=fields):
                saved = {**task_without_date_evidence(), **fields}
                observed = {**baseline(), "task": saved, "match_count": 1}
                self.assertEqual(UI.verify(requested, observed),
                                 {"verified": False, "differences": ["due"]})

    def test_invalid_requested_deadline_cannot_match_even_if_saved(self):
        for due in ("", False, "tomorrow", "Thu, December 10", "2026-02-31"):
            with self.subTest(due=due):
                observed = {**baseline(), "task": {**task(), "due": due}, "match_count": 1}
                self.assertFalse(UI.verify({**candidate(), "due": due}, observed)["verified"])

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
        observed["task"] = {**task_without_date_evidence(), "status": "completed"}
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

    def test_reconciliation_requires_date_proof_only_for_a_requested_deadline(self):
        saved = {**task_without_date_evidence(), "due_verified": False, "status": "completed"}
        snapshot = baseline([saved])
        self.assertEqual(UI.reconcile({**candidate(), "due": None}, snapshot),
                         {"outcome": "created_after_uncertain", "retry_allowed": False})
        self.assertEqual(UI.reconcile(candidate(), snapshot),
                         {"outcome": "needs_review", "retry_allowed": False})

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
    def test_read_only_consumers_use_request_selections_not_run_files(self):
        skills = PLUGIN / "skills"
        agenda = (skills / "daily-agenda/SKILL.md").read_text(encoding="utf-8")
        tasks = (skills / "briefing-source-research/references/tasks.md").read_text(encoding="utf-8")
        contract = (RULES / "todo-browser.md").read_text(encoding="utf-8")
        self.assertIn("request", agenda.split("| `tasks` |")[1].splitlines()[0])
        self.assertIn("`missing`", tasks)
        self.assertIn("`evidence_lists`", tasks)
        self.assertIn("resolve-lists -", contract)
        self.assertIn("stdin", contract)
        self.assertIn('resolve-lists "$DATA\\config.json" "$run\\todo-list-inventory.json"', contract)

    def test_cold_start_is_bounded_and_does_not_bypass_setup_or_account_checks(self):
        contract = " ".join((RULES / "todo-browser.md").read_text(encoding="utf-8").split())
        startup = contract.split("### Closed-browser startup", 1)[1].split(
            "### Browser authentication", 1)[0]
        for guard in (
            "at most one browser launch attempt", "host permissions allow it",
            "supported computer-use tools", "Do not use shell commands",
            "at most three times", "then verify the exact WorkIQ account",
            "A launch result alone never establishes readiness",
            "without waiting or retrying launch",
            "permission denial or authentication failure",
            "task writes remain blocked",
        ):
            self.assertIn(guard, startup)

    def test_consumers_keep_detail_and_date_evidence_and_traversal_checkpoints(self):
        for name in ("todo-browser.md", "phase-1-collect.md", "phase-3-persist-tasks.md"):
            text = (RULES / name).read_text(encoding="utf-8")
            for field in ("detail_title", "due_verified"):
                self.assertIn(field, text)
        contract = " ".join((RULES / "todo-browser.md").read_text(encoding="utf-8").split())
        for guard in (
            "at most three opening attempts", "fresh observation between them",
            "an already-open pane for another task is not a successful open",
            "at most ten tasks", "persist those records",
            "not a remembered row offset", "unselected calendar month",
            "Dismiss without saving", "do not count them as fully read",
            "Read-only diagnostics that prohibit file writes",
        ):
            self.assertIn(guard, contract)

    def test_workflow_skips_existing_date_pickers_and_only_verifies_requested_dates(self):
        browser = " ".join((RULES / "todo-browser.md").read_text(encoding="utf-8").split())
        collect = " ".join((RULES / "phase-1-collect.md").read_text(encoding="utf-8").split())
        persist = " ".join((RULES / "phase-3-persist-tasks.md").read_text(encoding="utf-8").split())
        self.assertIn("Never open a date picker for an existing task", browser)
        self.assertIn("Skip due-date checks for completed tasks", browser)
        self.assertIn("`due_verified: false` and omit `due`", browser)
        self.assertIn("record `due: null` and `due_verified: true`", browser)
        self.assertIn("Use only verified dates for due or overdue reporting", browser)
        self.assertIn("Never overwrite or remove an existing date", browser)
        self.assertIn("Missing date evidence alone never affects `details_read`, coverage or run health", collect)
        self.assertIn("Flag an invalid request for review without writing or dropping the deadline", persist)
        self.assertIn("If `due` is omitted or null, leave the date untouched", persist)
        self.assertIn("Only a requested deadline requires `due_verified: true`", persist)
        self.assertIn("Never overwrite or remove an existing date", persist)

    def test_collection_preflight_and_publication_keep_deterministic_resolution_boundary(self):
        for name in ("phase-1-collect.md", "phase-3-persist-tasks.md"):
            text = (RULES / name).read_text(encoding="utf-8-sig")
            for field in ("todo_ui.py resolve-lists", "todo_config", "observed_lists", "list_resolution"):
                self.assertIn(field, text)
        contract = (RULES / "todo-browser.md").read_text(encoding="utf-8-sig")
        for guard in ("case-sensitive", "casefold()", "todo.evidence_list_aliases",
                      "never overrides", "block all phase 3 writes", "never a resolved source",
                      "without normalization", "recomputes `list_resolution`"):
            self.assertIn(guard, contract)
        publish = (RULES / "phase-4-publish-briefing.md").read_text(encoding="utf-8-sig")
        self.assertIn("unconfirmed suggestion", publish)
        self.assertIn("Never suggest a target substitution", publish)

    def test_all_consumers_load_browser_contract_and_keep_other_workiq_sources(self):
        for name in ("run-local.md", "phase-1-collect.md", "phase-3-persist-tasks.md"):
            text = (RULES / name).read_text(encoding="utf-8-sig")
            self.assertIn("todo-browser.md", text)
            self.assertNotIn("Never use the browser", text)
        shared = (RULES / "shared-rules.md").read_text(encoding="utf-8-sig")
        self.assertIn("mapped read tools and read-only WorkIQ ask for non-To-Do sources", shared)
        self.assertIn("Never use:", shared)
        self.assertIn("WorkIQ To Do tools", shared)
        browser = (RULES / "todo-browser.md").read_text(encoding="utf-8-sig")
        self.assertIn("Playwright", browser)
        self.assertIn("Never grant permissions or alter browser/headless settings", browser)

    def test_reusing_contract_does_not_replace_fresh_preflight_or_journal_recovery(self):
        collect = (RULES / "phase-1-collect.md").read_text(encoding="utf-8")
        persist = (RULES / "phase-3-persist-tasks.md").read_text(encoding="utf-8")
        self.assertLess(collect.index("todo-browser.md"), collect.index("Recover unresolved"))
        start, preflight = persist.split("## 2. Preflight and reconciliation")
        self.assertIn("todo-write-journal.json", start)
        self.assertIn("`dry_run`", start)
        self.assertNotIn("todo-browser.md", start)
        self.assertIn("todo-browser.md", preflight)
        self.assertIn("compaction", preflight)
        self.assertIn("fresh complete baseline", preflight)
        self.assertIn("Reconcile all `reconcile_actions`", preflight)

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
