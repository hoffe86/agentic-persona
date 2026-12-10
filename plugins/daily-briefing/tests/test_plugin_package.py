"""Offline package, discovery, documentation and helper contracts for the plugin."""

import json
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
TEXT_SUFFIXES = {".md", ".json", ".py", ".ps1", ".mjs", ".js", ".html", ".css"}
sys.path.insert(0, str(PLUGIN / "skills" / "daily-briefing" / "scripts"))
import delivery_record  # noqa: E402


def files(suffixes=TEXT_SUFFIXES, include_self=True):
    return sorted(p for p in PLUGIN.rglob("*")
                  if p.is_file() and p.suffix in suffixes and "__pycache__" not in p.parts
                  and (include_self or p.resolve() != Path(__file__).resolve()))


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
        self.assertFalse((root / "package.json").exists())



class DocumentationTests(unittest.TestCase):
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
        scout = json.loads((PLUGIN / "adapters/scout/automation.json").read_text(encoding="utf-8-sig"))
        self.assertIn(r"daily-briefing-podcast\references\ssml-generation.md", scout["steps"][3]["prompt"])
        for path in files(include_self=False):
            with self.subTest(path=path.relative_to(PLUGIN)):
                self.assertNotIn("skills/ssml-generation", path.read_text(encoding="utf-8-sig").replace("\\", "/"))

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


class DeliveryRecordTests(unittest.TestCase):
    WEB = "https://contoso-my.sharepoint.com/personal/synthetic/Documents/Briefings"

    def summary(self, **overrides):
        value = {"headline": "Daily Briefing 2026-12-08", "report_url": f"{self.WEB}/2026-12-08.md",
                 "podcast_url": f"{self.WEB}/2026-12-08.podcast.mp3", "podcast_status": "ready",
                 "todo": "2 filed"}
        value.update(overrides)
        return value

    def test_verified_links_build_a_short_message_with_intent_hash(self):
        built = delivery_record.build_message(self.summary(), self.WEB)
        self.assertEqual(built["status"], "pending")
        self.assertRegex(built["intent_hash"], r"^[0-9a-f]{64}$")
        self.assertLessEqual(len(built["message"]), delivery_record.MAX_CHARS)
        self.assertEqual(built["links"]["podcast"], f"{self.WEB}/2026-12-08.podcast.mp3")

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
