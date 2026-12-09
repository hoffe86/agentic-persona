"""Offline repository contracts: plugin index, package layout and isolation."""

import json
from pathlib import Path
import re
import unittest


ROOT = Path(__file__).resolve().parents[1]
PLUGINS = ROOT / "plugins"
EXPECTED = {"agentic-persona", "daily-briefing"}
ROOT_MANIFEST = ROOT / ".github/plugin/plugin.json"
PERSONA_MANIFEST = PLUGINS / "agentic-persona/.github/plugin/plugin.json"
EXCLUDED = {".git", ".worktrees", "__pycache__", ".probe", "node_modules", ".impeccable"}


def repository_files():
    return [
        p for p in ROOT.rglob("*")
        if p.is_file() and not (set(p.relative_to(ROOT).parts) & EXCLUDED)
    ]


def manifests():
    return {p.parents[2].name: p for p in PLUGINS.glob("*/.github/plugin/plugin.json")}


class RepositoryContractTests(unittest.TestCase):
    def test_every_plugin_is_a_separate_package_under_plugins(self):
        found = manifests()
        self.assertEqual(set(found), EXPECTED)
        self.assertEqual(
            {p.relative_to(ROOT).as_posix() for p in repository_files() if p.name == "plugin.json"},
            {".github/plugin/plugin.json"}
            | {f"plugins/{name}/.github/plugin/plugin.json" for name in EXPECTED},
        )
        self.assertFalse(any(p.name == "marketplace.json" for p in repository_files()))

    def test_packages_are_isolated_and_named_after_their_directory(self):
        for name, path in manifests().items():
            with self.subTest(plugin=name):
                package = path.parents[2]
                manifest = json.loads(path.read_text(encoding="utf-8"))
                self.assertEqual(manifest["name"], name)
                self.assertEqual(manifest["repository"], "https://github.com/hoffe86/agentic-persona")
                for key in ("agents", "skills", "extensions"):
                    for entry in manifest.get(key, []):
                        self.assertTrue((package / entry).resolve().is_relative_to(package))
                self.assertFalse(set(manifest) & {"hooks", "mcpServers", "lspServers", "commands"})
                files = {p.name for p in package.rglob("*") if p.is_file()}
                self.assertFalse(files & {".mcp.json", "mcp.json", "hooks.json", "lsp.json"})
                self.assertTrue((package / "README.md").is_file())
                self.assertTrue(list((package / "tests").glob("test_*.py")))

    def test_root_manifest_is_an_aligned_alternate_entry_to_the_persona_package(self):
        # Compatibility entry for installs from the repository root; same plugin, same skills.
        root = json.loads(ROOT_MANIFEST.read_text(encoding="utf-8"))
        package = json.loads(PERSONA_MANIFEST.read_text(encoding="utf-8"))
        self.assertEqual(root["skills"], ["plugins/agentic-persona/skills/"])
        self.assertEqual(package["skills"], ["skills/"])
        self.assertEqual({k: v for k, v in root.items() if k != "skills"},
                         {k: v for k, v in package.items() if k != "skills"})
        self.assertEqual((ROOT / root["skills"][0]).resolve(),
                         (PERSONA_MANIFEST.parents[2] / package["skills"][0]).resolve())
        self.assertNotIn("daily-briefing", ROOT_MANIFEST.read_text(encoding="utf-8"))
        self.assertFalse(set(root) & {"agents", "extensions", "hooks", "mcpServers", "lspServers", "commands"})

    def test_root_holds_no_plugin_components_or_native_instructions(self):
        for name in ("skills", "native", "agents", "extensions", "copilot-instructions.md",
                     ".github/copilot-instructions.md"):
            with self.subTest(path=name):
                self.assertFalse((ROOT / name).exists())

    def test_root_readme_indexes_every_plugin_and_links_resolve(self):
        source = ROOT / "README.md"
        text = source.read_text(encoding="utf-8")
        for name in EXPECTED:
            with self.subTest(plugin=name):
                self.assertIn(f"| `{name}` | `plugins/{name}` |", text)
                self.assertIn(f"](plugins/{name}/README.md)", text)
        for link in re.findall(r"\[[^\]]+\]\(([^)]+)\)", text):
            if "://" in link:
                continue
            path, _, anchor = link.partition("#")
            target = (ROOT / path).resolve()
            with self.subTest(link=link):
                self.assertTrue(target.is_relative_to(ROOT))
                self.assertTrue(target.is_file())
                if anchor:
                    headings = re.findall(r"^#+ (.+)$", target.read_text(encoding="utf-8"), re.M)
                    anchors = {re.sub(r"[^\w -]", "", h.lower()).replace(" ", "-") for h in headings}
                    self.assertIn(anchor, anchors)
        self.assertIn("does not activate", text)
        self.assertNotIn("/Users/", text)
        self.assertNotIn("/home/hoffe", text)

    def test_root_text_artifacts_have_no_trailing_whitespace_and_end_with_newline(self):
        for path in [ROOT / "README.md", *(ROOT / "tests").glob("*.py")]:
            with self.subTest(path=path.relative_to(ROOT)):
                text = path.read_text(encoding="utf-8")
                self.assertTrue(text.endswith("\n"))
                self.assertNotIn("\r", text)
                self.assertTrue(all(line == line.rstrip() for line in text.splitlines()))


if __name__ == "__main__":
    unittest.main()
