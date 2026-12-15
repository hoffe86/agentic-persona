"""Offline publication paths. Requires the runner's existing PowerShell."""

import os
import json
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import sys


PLUGIN = Path(__file__).resolve().parents[1]
SCRIPTS = PLUGIN / "skills/daily-briefing/scripts"
PREPARE = SCRIPTS / "prepare-publication.ps1"
PODCAST = PLUGIN / "skills/daily-briefing-podcast/scripts/publish-podcast.ps1"
RUN = "2026-12-08"
sys.path.insert(0, str(SCRIPTS))
import cloud_placeholder  # noqa: E402


class CloudPlaceholderTests(unittest.TestCase):
    def test_cloud_tag_family_is_not_treated_as_a_redirect(self):
        for variant in range(16):
            with self.subTest(variant=variant), patch.object(
                    cloud_placeholder.os, "lstat",
                    return_value=SimpleNamespace(st_reparse_tag=0x9000001A | (variant << 12))):
                self.assertTrue(cloud_placeholder.is_cloud_placeholder("synthetic"))

    def test_links_junctions_and_unknown_tags_are_not_allowed(self):
        for tag in (0xA000000C, 0xA0000003, 0x8000001B, 0, 0xB000001A):
            with self.subTest(tag=tag), patch.object(
                    cloud_placeholder.os, "lstat",
                    return_value=SimpleNamespace(st_reparse_tag=tag)):
                self.assertFalse(cloud_placeholder.is_cloud_placeholder("synthetic"))

    def test_unreadable_metadata_is_not_allowed(self):
        with patch.object(cloud_placeholder.os, "lstat", side_effect=OSError):
            self.assertFalse(cloud_placeholder.is_cloud_placeholder("synthetic"))

    def test_non_windows_metadata_is_not_a_cloud_tag(self):
        with patch.object(cloud_placeholder.os, "lstat", return_value=SimpleNamespace()):
            self.assertFalse(cloud_placeholder.is_cloud_placeholder("synthetic"))

    def test_cli_rejects_an_ordinary_local_directory(self):
        result = subprocess.run(
            [sys.executable, "-B", str(SCRIPTS / "cloud_placeholder.py"), str(SCRIPTS)],
            capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout + result.stderr, "")

    @unittest.skipUnless(os.name == "nt", "Windows Cloud Files metadata branch")
    def test_powershell_uses_cloud_tag_check_before_creating_folders(self):
        with tempfile.TemporaryDirectory() as temp:
            data = Path(temp).resolve()
            result = subprocess.run(
                ["pwsh", "-NoProfile", "-Command",
                 "function Get-Item { [CmdletBinding()]param([string]$LiteralPath,[switch]$Force); "
                 "if ($LiteralPath -eq $env:TEST_DATA) { "
                 "[pscustomobject]@{ Attributes = [IO.FileAttributes]::ReparsePoint; LinkType = $null } "
                 "} else { Microsoft.PowerShell.Management\\Get-Item @PSBoundParameters } }; "
                 "function python { $global:checks++; $global:LASTEXITCODE = 0 }; "
                 "$global:checks = 0; & $env:TEST_PREPARE -DataPath $env:TEST_DATA -RunId '2026-12-08'; "
                 "if ($global:checks -eq 0) { throw 'Cloud tag was not checked' }"],
                env={**os.environ, "TEST_DATA": str(data), "TEST_PREPARE": str(PREPARE)},
                capture_output=True, text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue((data / "Briefings" / RUN).is_dir())

    @unittest.skipUnless(os.name == "nt", "Windows Cloud Files metadata branch")
    def test_powershell_rejects_unknown_reparse_tags_before_creating_folders(self):
        with tempfile.TemporaryDirectory() as temp:
            data = Path(temp).resolve()
            result = subprocess.run(
                ["pwsh", "-NoProfile", "-Command",
                 "function Get-Item { [CmdletBinding()]param([string]$LiteralPath,[switch]$Force); "
                 "if ($LiteralPath -eq $env:TEST_DATA) { "
                 "[pscustomobject]@{ Attributes = [IO.FileAttributes]::ReparsePoint; LinkType = $null } "
                 "} else { Microsoft.PowerShell.Management\\Get-Item @PSBoundParameters } }; "
                 "function python { $global:LASTEXITCODE = 1 }; "
                 "& $env:TEST_PREPARE -DataPath $env:TEST_DATA -RunId '2026-12-08'"],
                env={**os.environ, "TEST_DATA": str(data), "TEST_PREPARE": str(PREPARE)},
                capture_output=True, text=True,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse((data / "Briefings").exists())


class PublicationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        # macOS temp roots can use /var aliases. Supply the actual absolute root.
        self.root = Path(self.temp.name).resolve()
        self.data = self.root / "DATA"
        self.data.mkdir()

    def prepare(self, run_id=RUN, data=None):
        return subprocess.run(
            ["pwsh", "-NoProfile", "-File", str(PREPARE), "-DataPath",
             str(data if data is not None else self.data), "-RunId", run_id],
            capture_output=True, text=True,
        )

    def link(self, path, target):
        kind = "Junction" if os.name == "nt" else "SymbolicLink"
        result = subprocess.run(
            ["pwsh", "-NoProfile", "-Command",
             f"New-Item -ItemType {kind} -Path $env:TEST_LINK -Target $env:TEST_TARGET -ErrorAction Stop | Out-Null"],
            env={**os.environ, "TEST_LINK": str(path), "TEST_TARGET": str(target)},
            capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        # Remove links before TemporaryDirectory follows platform-specific cleanup.
        self.addCleanup(lambda: path.rmdir() if os.name == "nt" else path.unlink())

    def test_missing_publication_folders_are_created_under_existing_data(self):
        result = self.prepare()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.data / "Briefings" / RUN).is_dir())
        self.assertFalse((self.data / "runs").exists())

    def output_config(self, value):
        (self.data / "config.json").write_text(json.dumps({"local_output_folder": value}), encoding="utf-8")

    def test_separate_output_root_creates_run_folder_without_publishing_private_data(self):
        output = self.root / "OneDrive [synced]" / "Published"
        self.output_config(str(output))
        marker = self.data / "state.json"
        marker.write_bytes(b"private")
        result = self.prepare()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(Path(result.stdout.strip()), output / RUN)
        self.assertEqual({path.name for path in output.iterdir()}, {RUN})
        self.assertFalse((self.data / "Briefings").exists())
        self.assertEqual(marker.read_bytes(), b"private")
        report = output / RUN / "report.md"
        report.write_bytes(b"keep")
        self.assertEqual(self.prepare().returncode, 0)
        self.assertEqual(report.read_bytes(), b"keep")

    def test_invalid_output_root_does_not_fall_back_to_data(self):
        for value in ("relative", str(self.data / ".." / "outside"), "", None, 42):
            with self.subTest(value=value):
                self.output_config(value)
                result = self.prepare()
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout.strip(), "")
        self.assertFalse((self.data / "Briefings").exists())
        self.assertFalse((self.root / "outside").exists())

    def test_redirected_output_ancestor_is_rejected(self):
        outside = self.root / "outside"
        outside.mkdir()
        alias = self.root / "alias"
        self.link(alias, outside)
        self.output_config(str(alias / "Published"))
        self.assertNotEqual(self.prepare().returncode, 0)
        self.assertEqual(list(outside.iterdir()), [])
        self.assertFalse((self.data / "Briefings").exists())

    def test_invalid_config_does_not_fall_back_to_data(self):
        for text in ("{", "", "null", "[]", '[{"local_output_folder": "relative"}]'):
            with self.subTest(text=text):
                (self.data / "config.json").write_text(text, encoding="utf-8")
                self.assertNotEqual(self.prepare().returncode, 0)
        self.assertFalse((self.data / "Briefings").exists())

    def test_existing_folder_and_files_are_reused_without_changes(self):
        folder = self.data / "Briefings" / RUN
        folder.mkdir(parents=True)
        report = folder / "report.md"
        report.write_bytes(b"old report")
        result = self.prepare()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(report.read_bytes(), b"old report")

    def test_existing_briefings_parent_accepts_a_missing_run_folder(self):
        parent = self.data / "Briefings"
        parent.mkdir()
        marker = parent / "existing.md"
        marker.write_bytes(b"old flat report")
        result = self.prepare()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((parent / RUN).is_dir())
        self.assertEqual(marker.read_bytes(), b"old flat report")

    def test_spaces_and_brackets_in_data_are_literal(self):
        data = self.root / "private data [local]"
        data.mkdir()
        result = self.prepare(data=data)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((data / "Briefings" / RUN).is_dir())

    def test_separate_run_ids_have_separate_folders(self):
        self.assertEqual(self.prepare().returncode, 0)
        second = "2026-12-08-094501"
        self.assertEqual(self.prepare(second).returncode, 0)
        self.assertEqual({p.name for p in (self.data / "Briefings").iterdir()}, {RUN, second})

    def test_missing_data_is_not_created(self):
        missing = self.root / "missing"
        result = self.prepare(data=missing)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(missing.exists())
        self.assertEqual(result.stdout.strip(), "")

    def test_invalid_run_ids_create_nothing(self):
        for value in ("../escape", "2026-12-08/escape", r"..\escape", "2026-02-30",
                      "2026-12-08-250000", "2026-12-08\n", "2026-12-08-extra"):
            with self.subTest(run_id=value):
                self.assertNotEqual(self.prepare(value).returncode, 0)
        self.assertFalse((self.data / "Briefings").exists())

    def test_relative_or_traversing_data_is_rejected(self):
        for value in ("relative", str(self.data / ".." / "DATA")):
            with self.subTest(data=value):
                self.assertNotEqual(self.prepare(data=value).returncode, 0)
        self.assertFalse((self.data / "Briefings").exists())

    def test_nonlocal_and_drive_relative_roots_reject_before_filesystem_or_speech(self):
        # All filesystem cmdlets are tripwires. Never inspect a synthetic network root.
        command = r"""
$ErrorActionPreference = 'Stop'
$global:inspections = 0
$global:externalCalls = 0
function Get-Item { $global:inspections++; throw 'Unexpected filesystem inspection' }
function Test-Path { $global:inspections++; throw 'Unexpected filesystem inspection' }
function Get-Content { $global:inspections++; throw 'Unexpected filesystem inspection' }
function New-Item { $global:inspections++; throw 'Unexpected filesystem mutation' }
function az { $global:externalCalls++; throw 'Unexpected token request' }
function Invoke-RestMethod { $global:externalCalls++; throw 'Unexpected Speech request' }
$invalid = @('\\server.invalid\share\DATA', '//server.invalid/share/DATA',
    '\\?\C:\DATA', '\\?\UNC\server.invalid\share', '\\.\C:\DATA',
    '\??\C:\DATA', '//?/C:/DATA', 'C:', 'C:DATA', 'C:DATA\child')
foreach ($script in @($env:TEST_PREPARE, $env:TEST_PODCAST)) {
    foreach ($data in $invalid) {
        $params = @{ DataPath = $data }
        if ($script -eq $env:TEST_PREPARE) { $params.RunId = '2026-12-08' }
        else { $params.BriefingPath = $env:TEST_BRIEFING }
        $failure = $null
        try { & $script @params | Out-Null } catch { $failure = $_ }
        if (-not $failure -or $failure.Exception.Message -notmatch 'Expected an absolute local path') {
            throw "Root was not rejected by the lexical guard: $data"
        }
    }
}
if ($global:inspections -ne 0 -or $global:externalCalls -ne 0) { throw 'Rejected roots caused I/O' }
'All 20 caller/root cases rejected before filesystem, token or Speech access.'
"""
        result = subprocess.run(
            ["pwsh", "-NoProfile", "-Command", command],
            env={**os.environ, "TEST_PREPARE": str(PREPARE), "TEST_PODCAST": str(PODCAST),
                 "TEST_BRIEFING": str(self.data / "Briefings" / RUN / "report.md")},
            capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("All 20 caller/root cases", result.stdout)
        self.assertEqual(list(self.data.iterdir()), [])

    def test_file_in_place_of_folder_fails_without_success_output(self):
        (self.data / "Briefings").write_bytes(b"keep")
        result = self.prepare()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout.strip(), "")
        self.assertEqual((self.data / "Briefings").read_bytes(), b"keep")

    def test_file_in_place_of_run_folder_is_preserved(self):
        (self.data / "Briefings").mkdir()
        collision = self.data / "Briefings" / RUN
        collision.write_bytes(b"keep run file")
        result = self.prepare()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout.strip(), "")
        self.assertEqual(collision.read_bytes(), b"keep run file")

    def test_mkdir_failure_stops_explicitly(self):
        result = subprocess.run(
            ["pwsh", "-NoProfile", "-Command",
             "function New-Item { throw 'Synthetic mkdir failure' }; "
             "& $env:TEST_PREPARE -DataPath $env:TEST_DATA -RunId '2026-12-08'"],
            env={**os.environ, "TEST_PREPARE": str(PREPARE), "TEST_DATA": str(self.data)},
            capture_output=True, text=True,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Synthetic mkdir failure", result.stderr)
        self.assertEqual(result.stdout.strip(), "")
        self.assertFalse((self.data / "Briefings").exists())

    def test_redirected_briefings_cannot_escape_data(self):
        outside = self.root / "outside"
        outside.mkdir()
        self.link(self.data / "Briefings", outside)
        self.assertNotEqual(self.prepare().returncode, 0)
        self.assertEqual(list(outside.iterdir()), [])

    def test_redirected_run_folder_cannot_escape_data(self):
        outside = self.root / "outside"
        outside.mkdir()
        (self.data / "Briefings").mkdir()
        self.link(self.data / "Briefings" / RUN, outside)
        self.assertNotEqual(self.prepare().returncode, 0)
        self.assertEqual(list(outside.iterdir()), [])

    def test_redirected_data_ancestor_is_rejected(self):
        alias = self.root / "alias"
        self.link(alias, self.data)
        nested = self.data / "nested"
        nested.mkdir()
        self.assertNotEqual(self.prepare(data=alias / "nested").returncode, 0)
        self.assertFalse((nested / "Briefings").exists())


class PublicationGuidanceTests(unittest.TestCase):
    def test_phase_four_prepares_run_folder_and_uses_matching_web_path(self):
        rules = PLUGIN / "skills/daily-briefing/references"
        phase = (rules / "phase-4-publish-briefing.md").read_text(encoding="utf-8")
        self.assertIn("prepare-publication.ps1", phase)
        self.assertIn("/Briefings/<run_id>/<file name>", phase)
        self.assertIn("Briefings/<run_id>/<YYYY-MM-DD>.md", phase)
        self.assertIn("Briefings/<run_id>/<file name>", (rules / "teams-delivery.md").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
