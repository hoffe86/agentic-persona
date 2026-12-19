"""Offline package, discovery, documentation and helper contracts for the plugin."""

import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest


PLUGIN = Path(__file__).resolve().parents[1]
SKILLS = {
    "briefing-source-research", "daily-briefing", "daily-agenda",
    "daily-briefing-podcast",
}
FRONTMATTER = re.compile(r"\Aname: [a-z0-9-]+\ndescription: >-\n(?:  \S[^\n]*\n)+\Z")
TEXT_SUFFIXES = {".md", ".json", ".py", ".ps1", ".mjs", ".js", ".jsx", ".html", ".css"}
sys.path.insert(0, str(PLUGIN / "skills" / "daily-briefing" / "scripts"))
import delivery_record  # noqa: E402


def files(suffixes=TEXT_SUFFIXES, include_self=True):
    found = []
    for directory, directories, names in os.walk(PLUGIN):
        directories[:] = [name for name in directories if name not in {"node_modules", "__pycache__"}]
        for name in names:
            path = Path(directory) / name
            if path.suffix in suffixes and (include_self or path.resolve() != Path(__file__).resolve()):
                found.append(path)
    return sorted(found)


def anchors(target):
    headings = re.findall(r"^#+ (.+)$", target.read_text(encoding="utf-8"), re.M)
    return {re.sub(r"[^\w -]", "", h.lower()).replace(" ", "-") for h in headings}


class ManifestTests(unittest.TestCase):
    def test_manifest_declares_relative_agent_skill_and_extension_folders(self):
        manifest = json.loads((PLUGIN / ".github/plugin/plugin.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["name"], "daily-briefing")
        self.assertEqual(manifest["agents"], ["agents/"])
        self.assertEqual(manifest["skills"], ["skills/"])
        self.assertEqual(manifest["extensions"], ["extensions/"])
        for key in ("agents", "skills", "extensions"):
            for entry in manifest[key]:
                self.assertTrue((PLUGIN / entry).is_dir(), entry)

    def test_exactly_one_agent_and_the_four_skills_with_discovery_frontmatter(self):
        self.assertEqual([p.name for p in (PLUGIN / "agents").iterdir()], ["daily-briefing.agent.md"])
        found = {p.parent.name for p in (PLUGIN / "skills").glob("*/SKILL.md")}
        self.assertEqual(found, SKILLS)
        for path in [*(PLUGIN / "skills").glob("*/SKILL.md"), PLUGIN / "agents/daily-briefing.agent.md"]:
            with self.subTest(path=path.relative_to(PLUGIN)):
                frontmatter = path.read_text(encoding="utf-8").split("---\n", 2)[1]
                discovery = frontmatter.split("skills:\n", 1)[0]
                self.assertRegex(discovery, FRONTMATTER)
                name = re.search(r"^name: (.+)$", frontmatter, re.M).group(1)
                self.assertEqual(name, path.parent.name if path.name == "SKILL.md" else "daily-briefing")
                description = " ".join(line.strip() for line in discovery.split("description: >-\n", 1)[1].splitlines())
                self.assertLessEqual(len(description), 500)
                self.assertIn("USE FOR:", description)
                self.assertIn("DO NOT USE FOR:", description)

    def test_agent_skill_allowlist_matches_all_packaged_skill_folders(self):
        agent = (PLUGIN / "agents/daily-briefing.agent.md").read_text(encoding="utf-8")
        allowlist = agent.split("## Skill allowlist\n", 1)[1].split("\n## ", 1)[0]
        entries = re.findall(r"^\|[^|\n]+\| `([a-z0-9-]+)`[^|\n]*\|$",
                             allowlist, re.M)
        folders = {p.name for p in (PLUGIN / "skills").iterdir() if p.is_dir()}
        self.assertEqual(set(entries), folders)
        self.assertEqual(len(entries), len(folders), "duplicate allowlist entry")
        self.assertNotIn("SKILL.md`", allowlist)
        frontmatter = agent.split("---\n", 2)[1]
        preloads = re.findall(r"^  - ([a-z0-9-]+)$", frontmatter, re.M)
        self.assertEqual(set(preloads), folders)
        self.assertEqual(len(preloads), len(folders), "duplicate native preload")
        for name in folders:
            self.assertTrue((PLUGIN / "skills" / name / "SKILL.md").is_file(), name)

    def test_agent_has_no_plugin_path_binding_or_manual_skill_loading(self):
        agent = (PLUGIN / "agents/daily-briefing.agent.md").read_text(encoding="utf-8")
        self.assertNotIn("PLUGIN_ROOT", agent)
        self.assertNotIn("SKILL.md", agent)
        self.assertNotIn("plugin root", agent.lower())

    def test_extension_activation_manifest_matches_declared_canvas(self):
        root = PLUGIN / "extensions/daily-briefing-config"
        manifest = json.loads((root / "extension.json").read_text(encoding="utf-8"))
        self.assertEqual(set(manifest), {"version", "initialization", "canvases"})
        self.assertEqual([c["id"] for c in manifest["canvases"]], ["daily-briefing-config"])
        self.assertEqual({a["name"] for a in manifest["canvases"][0]["actions"]}, {"status", "validate"})
        self.assertTrue((root / "extension.mjs").is_file())
        self.assertTrue((root / "server/data-location.mjs").is_file())
        package = json.loads((root / "package.json").read_text(encoding="utf-8"))
        self.assertTrue(package["private"])
        self.assertIn("@fluentui/react-components", package["dependencies"])
        self.assertNotIn("@microsoft/copilot-sdk", package["dependencies"])
        self.assertTrue((root / "package-lock.json").is_file())
        self.assertTrue((root / "assets/app.js").is_file())
        self.assertTrue((root / "assets/THIRD-PARTY-NOTICES.txt").is_file())



class DocumentationTests(unittest.TestCase):
    def test_all_skills_resolve_data_from_their_own_base_directory(self):
        resolver = PLUGIN / "skills/daily-briefing/scripts/resolve-data.ps1"
        self.assertTrue(resolver.is_file())
        for name in SKILLS:
            with self.subTest(skill=name):
                base = PLUGIN / "skills" / name
                text = (base / "SKILL.md").read_text(encoding="utf-8")
                calls = re.findall(r'`& "<SKILL>\\([^"]*resolve-data\.ps1)"( -RequireConfig)?`', text)
                self.assertEqual(len(calls), 1)
                relative, required = calls[0]
                self.assertEqual(base.joinpath(*relative.split("\\")).resolve(), resolver)
                self.assertEqual(bool(required), name in {"daily-briefing", "daily-briefing-podcast"})

    def test_research_uses_optional_config_only_for_standalone_requests(self):
        research = (PLUGIN / "skills/briefing-source-research/SKILL.md").read_text(encoding="utf-8")
        contract = " ".join(research.split("## Request contract")[1].split("## Coverage states")[0].split())
        standalone, delegated = contract.split("**Research for `daily-briefing` or `daily-agenda`:**")
        self.assertIn("resolve-data.ps1", standalone)
        self.assertIn("<DATA>\\config.json", standalone)
        self.assertIn("continue without config", standalone)
        self.assertIn("Do not resolve DATA or reload config", delegated)
        self.assertNotIn("When DATA is supplied", contract)

    def test_agenda_links_both_chat_templates_without_preloading_them(self):
        root = PLUGIN / "skills/daily-agenda"
        skill = (root / "SKILL.md").read_text(encoding="utf-8")
        self.assertIn("references/agenda-templates.md#daily", skill)
        self.assertIn("references/agenda-templates.md#weekly", skill)
        templates = (root / "references/agenda-templates.md").read_text(encoding="utf-8")
        daily, weekly = templates.split("## Weekly\n")
        self.assertIn("Agenda for {Weekday", daily)
        self.assertIn("Week of {DD", weekly)
        self.assertIn("{Coverage notes", daily)
        self.assertIn("{Coverage notes", weekly)
        self.assertNotIn("{Coverage notes", skill)

    def test_todo_ui_prefers_desktop_and_keeps_safe_browser_fallback(self):
        rules = PLUGIN / "skills/daily-briefing/references"
        contract = " ".join((rules / "todo-browser.md").read_text(encoding="utf-8").split())
        self.assertIn("Prefer the installed Microsoft To Do desktop app", contract)
        for guard in (
            "supported computer-use tools",
            "No shell launch",
            "use the browser route below before any task mutation",
            "Never switch surface/provider after a permission denial, an authentication failure, or an uncertain task mutation",
            "An account mismatch is not a reason to try another surface",
        ):
            self.assertIn(guard, contract)
        baseline = next(json.loads(block) for block in re.findall(
            r"```json\n(.*?)\n```",
            (rules / "todo-browser.md").read_text(encoding="utf-8"), re.S))
        self.assertEqual(baseline["ui_surface"], "desktop")
        for name in ("phase-1-collect.md", "phase-3-persist-tasks.md"):
            self.assertIn("ui_surface", (rules / name).read_text(encoding="utf-8"))
        persist = " ".join((rules / "phase-3-persist-tasks.md").read_text(encoding="utf-8").split())
        self.assertIn("never reuse persisted handles or switch surface in phase 3", persist)

    def test_todo_account_selection_requires_unique_exact_match_and_recheck(self):
        contract = " ".join((PLUGIN / "skills/daily-briefing/references/todo-browser.md")
                            .read_text(encoding="utf-8").split())
        for guard in (
            "before reading any task lists",
            "automatically select exactly one existing account entry",
            "an existing account in Microsoft's sign-in account chooser",
            "Never choose the first/default/recent account",
            "an ambiguous duplicate",
            "choose only the work/school entry",
            "Reopen the To Do account menu after selection or any redirect",
            "Never enter passwords, codes or tokens, or submit a credential form",
            "an account change stops the run",
            "An unattended run records the missing prerequisite",
            "Phase 1, research, agenda and all `dry_run` work are read-only",
        ):
            self.assertIn(guard, contract)

    def test_browser_attempts_workiq_sign_in_then_requests_user_help(self):
        contract = " ".join((PLUGIN / "skills/daily-briefing/references/todo-browser.md")
                            .read_text(encoding="utf-8").split())
        for guard in (
            "try to authenticate the browser as the exact WorkIQ work account",
            "enter only the known WorkIQ UPN/email",
            "Attempt this flow once, not a retry loop",
            "or authentication fails, request user help",
            "use the host's user-question tool",
            "Never request passwords, codes or tokens in chat",
            "User confirmation alone is not account proof",
            "a user-action request in the outcome instead of waiting",
            "do not sign in again to continue the pending write plan",
        ):
            self.assertIn(guard, contract)
        agenda = (PLUGIN / "skills/daily-agenda/SKILL.md").read_text(encoding="utf-8")
        self.assertNotIn("never asks the user to sign in", agenda)
        self.assertIn("request user help", agenda)

    def test_workiq_entry_points_allow_missing_tenant_metadata(self):
        rules = PLUGIN / "skills/daily-briefing/references"
        entry_points = [
            PLUGIN / "skills/briefing-source-research/SKILL.md",
            PLUGIN / "skills/daily-agenda/SKILL.md",
            *(rules / name for name in (
                "shared-rules.md", "run-local.md", "todo-browser.md",
            )),
        ]
        instructions = {str(p.relative_to(PLUGIN)): p.read_text(encoding="utf-8") for p in entry_points}
        for name, text in instructions.items():
            with self.subTest(entry=name):
                normalized = " ".join(text.lower().split())
                self.assertRegex(normalized, r"missing (?:connection )?tenant metadata (?:alone )?(?:does not|never) block")

        removed_gates = re.compile(
            r"identity_unverified|tenant-verified|verified tenant|"
            r"verify the (?:microsoft|signed-in) tenant before collect|"
            r"reverify tenant/account|unverifiable tenant stops|"
            r'"tenant_verified"\s*:\s*true',
            re.I,
        )
        for path in files({".md", ".json"}):
            with self.subTest(path=path.relative_to(PLUGIN)):
                self.assertIsNone(removed_gates.search(" ".join(path.read_text(encoding="utf-8").split())))

    def test_research_and_collection_evidence_record_user_managed_trust(self):
        research = PLUGIN / "skills/briefing-source-research/SKILL.md"
        collect = PLUGIN / "skills/daily-briefing/references/phase-1-collect.md"
        identities = []
        for path in (research, collect):
            documents = [json.loads(block) for block in re.findall(
                r"```json\n(.*?)\n```", path.read_text(encoding="utf-8"), re.S)]
            identity = next(doc["identity"] for doc in documents if "identity" in doc)
            self.assertEqual(identity["connection_trust"], "user_managed")
            self.assertEqual(set(identity), {"connection_trust", "account"})
            self.assertNotIn("display", identity["account"].lower())
            identities.append(identity)
        self.assertEqual(identities[0], identities[1])

    def test_connection_trust_keeps_account_source_and_authentication_guards(self):
        rules = PLUGIN / "skills/daily-briefing/references"
        browser = " ".join((rules / "todo-browser.md").read_text(encoding="utf-8").split())
        self.assertIn("exact WorkIQ account is unavailable or the UI account does not match it, block To Do", browser)
        self.assertIn("after this exact account match", browser)
        shared = (rules / "shared-rules.md").read_text(encoding="utf-8")
        for guard in ("Actual authentication failures and access denials", "config.scope.blocked_domains",
                      "config.scope.excluded_senders", "config.microsoft_tenant_id", "tenantId"):
            self.assertIn(guard, shared)
        provider = PLUGIN / "skills/briefing-source-research/references/providers/microsoft-365.md"
        provider_text = " ".join(provider.read_text(encoding="utf-8").split())
        self.assertIn("including `originTenantInfo`, does not block reads", provider_text)
        self.assertIn("unsupported `tenantId` field", provider_text)
        self.assertIn("not authentication proof", provider_text)

    def test_all_json_files_parse(self):
        for path in files({".json"}):
            with self.subTest(path=path.relative_to(PLUGIN)):
                json.loads(path.read_text(encoding="utf-8-sig"))

    def test_relative_markdown_links_resolve_inside_the_plugin(self):
        for source in files({".md"}):
            text = re.sub(r"```.*?```", "", source.read_text(encoding="utf-8"), flags=re.S)
            text = re.sub(r"`[^`\n]*`", "", text)
            for link in re.findall(r"\[[^\]]+\]\(([^)\s]+)\)", text):
                if "://" in link or link.startswith("mailto:"):
                    continue
                with self.subTest(source=source.relative_to(PLUGIN), link=link):
                    path, _, anchor = link.partition("#")
                    target = (source.parent / path).resolve() if path else source
                    self.assertTrue(target.is_relative_to(PLUGIN), "escapes the plugin")
                    self.assertTrue(target.exists(), "missing target")
                    if anchor and target.suffix == ".md":
                        self.assertIn(anchor, anchors(target))

    def test_no_personal_paths_customer_names_or_source_layout(self):
        forbidden = re.compile(
            r"chrisho|siemens|healthineers|C:\\Users|/Users/|personal-copilot|"
            r"Prompts[\\/]Daily|automations[\\/]daily-briefing|MCAPS|\bISD\b|07:45",
            re.I,
        )
        for path in files(include_self=False):
            with self.subTest(path=path.relative_to(PLUGIN)):
                match = forbidden.search(path.read_text(encoding="utf-8-sig"))
                self.assertIsNone(match, match and match.group(0))

    def test_superseded_ssml_generator_is_gone_and_not_referenced(self):
        for name in ("prepare-podcast.ps1", "New-BriefingSsml.ps1"):
            self.assertEqual(list(PLUGIN.rglob(name)), [])
        for path in files(include_self=False):
            with self.subTest(path=path.relative_to(PLUGIN)):
                text = path.read_text(encoding="utf-8-sig")
                self.assertNotIn("prepare-podcast", text)
                self.assertNotIn("New-BriefingSsml", text)

    def test_podcast_flow_uses_model_ssml_and_guardrail(self):
        podcast_root = PLUGIN / "skills/daily-briefing-podcast"
        podcast = (podcast_root / "SKILL.md").read_text(encoding="utf-8")
        self.assertIn("references/ssml-generation.md", podcast)
        self.assertIn("attempt-1", podcast)
        self.assertIn("attempt-2", podcast)
        ssml = (podcast_root / "references/ssml-generation.md").read_text(encoding="utf-8")
        self.assertFalse(ssml.startswith("---"), "SSML guidance must not be a separately discovered skill")
        self.assertIn("Test-BriefingSsmlFile.ps1", ssml)
        for script in ("ssml-tools.ps1", "Test-BriefingSsmlFile.ps1"):
            self.assertTrue((podcast_root / "scripts" / script).is_file(), script)
        publish = (PLUGIN / "skills/daily-briefing/references/phase-4-publish-briefing.md").read_text(encoding="utf-8")
        self.assertIn("../../daily-briefing-podcast/SKILL.md", publish)
        self.assertIn("content from context", publish)
        for path in files(include_self=False):
            with self.subTest(path=path.relative_to(PLUGIN)):
                self.assertNotIn("skills/ssml-generation", path.read_text(encoding="utf-8-sig").replace("\\", "/"))

    def test_podcast_deferred_procedures_keep_run_data_out_of_standalone_audio(self):
        root = PLUGIN / "skills/daily-briefing-podcast"
        skill = (root / "SKILL.md").read_text(encoding="utf-8")
        for section in ("spoken-german", "automation", "standalone"):
            self.assertIn(f"references/ssml-generation.md#{section}", skill)
        self.assertNotIn("-SpeechApproved", skill)
        guide = (root / "references/ssml-generation.md").read_text(encoding="utf-8")
        automation, standalone = guide.split("## Automation\n")[1].split("## Standalone\n")
        guardrail = automation.split("```powershell\n")[1].split("```")[0]
        self.assertIn("Test-BriefingSsmlFile.ps1", guardrail)
        self.assertIn("-DataPath $DATA", guardrail)
        self.assertIn("publish-podcast.ps1", automation)
        self.assertNotIn("synthesize.ps1", automation)
        self.assertIn("Test-BriefingSsmlFile.ps1", standalone)
        self.assertNotIn("-DataPath", standalone)
        self.assertIn("synthesize.ps1", standalone)
        self.assertIn("-SpeechApproved", standalone)

    def test_local_hosts_use_harness_paths_without_adapter_bindings(self):
        skill_root = PLUGIN / "skills/daily-briefing"
        skill = (skill_root / "SKILL.md").read_text(encoding="utf-8")
        self.assertIn(r"SKILL\references", skill)
        validator = re.search(r'python "<SKILL>\\([^"]+)" "<DATA>\\config.json"', skill)
        self.assertIsNotNone(validator)
        self.assertEqual((skill_root / validator[1].replace("\\", "/")).resolve(),
                         PLUGIN / "configuration/validate_config.py")
        self.assertEqual({p.name for p in (PLUGIN / "docs/hosts").glob("*.md")},
                         {"README.md", "local.md"})
        self.assertFalse(any(p.is_file() for p in (PLUGIN / "adapters").rglob("*")))
        for path in files({".md", ".json"}):
            with self.subTest(path=path.relative_to(PLUGIN)):
                text = path.read_text(encoding="utf-8")
                self.assertNotIn("PLUGIN_ROOT", text)
                self.assertNotIn("HOST_TEAMS_RELAY", text)
                self.assertNotIn("teamsNotify", text)

    def test_local_delivery_keeps_single_owner_and_write_guards(self):
        rules = PLUGIN / "skills/daily-briefing/references"
        delivery = (rules / "teams-delivery.md").read_text(encoding="utf-8")
        for guard in ("duplicate_owner", "self_chat_unverified", "intent",
                      "config.delivery.teams.enabled", "Effective mode is `persist`",
                      "uncertain", "Never re-send an earlier"):
            self.assertIn(guard, delivery)
        runner = (rules / "run-local.md").read_text(encoding="utf-8")
        self.assertIn("The only permitted Teams post is the opt-in self-chat delivery", runner)

    def test_text_files_have_no_trailing_whitespace_and_end_with_newline(self):
        for path in files():
            with self.subTest(path=path.relative_to(PLUGIN)):
                text = path.read_text(encoding="utf-8-sig")
                self.assertTrue(text.endswith("\n"))
                self.assertTrue(all(line == line.rstrip() for line in text.splitlines()))


class ValidatorCliTests(unittest.TestCase):
    def run_validator(self, *args):
        return subprocess.run(
            [sys.executable, "-B", str(PLUGIN / "configuration/validate_config.py"), *args],
            capture_output=True, text=True, timeout=30,
        )

    def test_example_is_valid_and_invalid_values_are_not_echoed(self):
        self.assertEqual(self.run_validator(str(PLUGIN / "configuration/config.example.json")).returncode, 0)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "config.json"
            example = json.loads((PLUGIN / "configuration/config.example.json").read_text(encoding="utf-8"))
            example["mode"] = "secret-marker-value"
            path.write_text(json.dumps(example), encoding="utf-8")
            result = self.run_validator(str(path))
            self.assertEqual(result.returncode, 2)
            self.assertNotIn("secret-marker-value", result.stdout + result.stderr)
            path.write_text("{not json", encoding="utf-8")
            self.assertEqual(self.run_validator(str(path)).returncode, 2)
        self.assertEqual(self.run_validator().returncode, 64)

    def test_optional_alias_map_accepts_legacy_configs_and_rejects_malformed_entries(self):
        example = json.loads((PLUGIN / "configuration/config.example.json").read_text(encoding="utf-8"))
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "config.json"
            del example["todo"]["evidence_list_aliases"]
            path.write_text(json.dumps(example), encoding="utf-8")
            self.assertEqual(self.run_validator(str(path)).returncode, 0)
            for value in (None, [], "bad", {" ": ["alias"]}, {"List": "alias"},
                          {"List": [1]}, {"List": [" "]}, {"List": ["secret-alias-value", False]}):
                with self.subTest(value=value):
                    example["todo"]["evidence_list_aliases"] = value
                    path.write_text(json.dumps(example), encoding="utf-8")
                    result = self.run_validator(str(path))
                    self.assertEqual(result.returncode, 2)
                    self.assertIn("/todo/evidence_list_aliases", result.stdout)
                    self.assertNotIn("secret-alias-value", result.stdout + result.stderr)


class DeliveryRecordTests(unittest.TestCase):
    WEB = "https://contoso-my.sharepoint.com/personal/synthetic/Documents/DailyBriefing"

    def summary(self, **overrides):
        value = {"headline": "Daily Briefing 2026-12-08", "report_url": f"{self.WEB}/Briefings/2026-12-08/2026-12-08.md",
                 "podcast_url": f"{self.WEB}/Briefings/2026-12-08/2026-12-08.podcast.mp3", "podcast_status": "ready",
                 "todo": "2 filed"}
        value.update(overrides)
        return value

    def test_verified_links_build_a_short_message_with_intent_hash(self):
        built = delivery_record.build_message(self.summary(), self.WEB)
        self.assertEqual(built["status"], "pending")
        self.assertRegex(built["intent_hash"], r"^[0-9a-f]{64}$")
        self.assertLessEqual(len(built["message"]), delivery_record.MAX_CHARS)
        self.assertEqual(built["links"]["podcast"], f"{self.WEB}/Briefings/2026-12-08/2026-12-08.podcast.mp3")

    def test_local_or_foreign_links_block_or_drop(self):
        for report in (r"D:\Data\Briefings\2026-12-08.md", "file:///d:/x.md", "https://elsewhere.example/x.md"):
            with self.subTest(report=report):
                built = delivery_record.build_message(self.summary(report_url=report), self.WEB)
                self.assertEqual((built["status"], built["reason"]), ("blocked", "link_unverified"))
        built = delivery_record.build_message(self.summary(podcast_url=r"D:\x.mp3"), self.WEB)
        self.assertIsNone(built["links"]["podcast"])
        self.assertIn("podcast link unverified", built["message"])

    def test_send_requires_durable_intent_and_evidence(self):
        record = {"run_id": "r1", "status": "pending", "chat_id": "c", "intent_hash": "a" * 64,
                  "intent_written": True, "links": {"report": f"{self.WEB}/r.md", "podcast": None}}
        self.assertEqual(delivery_record.validate(record), [])
        self.assertIn("intent_written required before send",
                      delivery_record.validate({**record, "intent_written": False}))
        self.assertIn("sent requires verified_by", delivery_record.validate({**record, "status": "sent"}))
        delivery_record.check_transition("pending", "uncertain")
        delivery_record.check_transition("uncertain", "sent")
        for current, new in (("uncertain", "failed"), ("sent", "pending"), ("dry_run", "pending")):
            with self.subTest(transition=(current, new)), self.assertRaises(delivery_record.RecordError):
                delivery_record.check_transition(current, new)


if __name__ == "__main__":
    unittest.main()
