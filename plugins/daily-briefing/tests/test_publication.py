"""Offline publication paths. Requires the runner's existing PowerShell."""

import ctypes
import os
import json
from pathlib import Path
import stat
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import call, Mock, patch
import sys


PLUGIN = Path(__file__).resolve().parents[1]
SCRIPTS = PLUGIN / "skills/daily-briefing/scripts"
PREPARE = SCRIPTS / "prepare-publication.ps1"
RESOLVE = SCRIPTS / "resolve-data.ps1"
PODCAST = PLUGIN / "skills/daily-briefing-podcast/scripts/publish-podcast.ps1"
RUN = "2026-12-08"
LIVE_CLOUD_PLACEHOLDER = os.environ.get("DAILY_BRIEFING_TEST_CLOUD_PLACEHOLDER")
sys.path.insert(0, str(SCRIPTS))
import cloud_placeholder  # noqa: E402


def synthetic_data(temp):
    """Return an existing DATA folder whose config publishes to a sibling output root."""
    root = Path(temp).resolve()
    data, output = root / "DATA", root / "Sync" / "Output"
    data.mkdir()
    output.parent.mkdir()
    (data / "config.json").write_text(json.dumps({"local_output_folder": str(output)}), encoding="utf-8")
    return data, output


class CloudPlaceholderTests(unittest.TestCase):
    path = r"C:\Sync"

    def native_query(self, tag, attributes=stat.FILE_ATTRIBUTE_REPARSE_POINT, handle=123):
        def find(_, pointer):
            data = ctypes.cast(pointer, ctypes.POINTER(cloud_placeholder._FindData)).contents
            data.dwFileAttributes = attributes
            data.dwReserved0 = tag
            return handle

        return SimpleNamespace(FindFirstFileW=Mock(side_effect=find),
                               FindClose=Mock(return_value=True),
                               RtlSetThreadPlaceholderCompatibilityMode=Mock(return_value=1))

    def inspect(self, native, path=path, platform="win32"):
        with patch.object(cloud_placeholder.sys, "platform", platform), patch.object(
                cloud_placeholder.ctypes, "WinDLL", return_value=native, create=True):
            return cloud_placeholder.is_cloud_placeholder(path)

    def test_cloud_tag_family_is_not_treated_as_a_redirect(self):
        for variant in range(16):
            with self.subTest(variant=variant):
                native = self.native_query(0x9000001A | (variant << 12))
                self.assertTrue(self.inspect(native))
                native.FindClose.assert_called_once_with(123)

    def test_cloud_7_is_accepted_in_both_availability_states(self):
        for availability in (0, stat.FILE_ATTRIBUTE_OFFLINE | 0x00400000):
            with self.subTest(availability=availability):
                attrs = stat.FILE_ATTRIBUTE_REPARSE_POINT | stat.FILE_ATTRIBUTE_DIRECTORY | availability
                native = self.native_query(0x9000701A, attrs)

                def find_exposed(path, pointer):
                    native.RtlSetThreadPlaceholderCompatibilityMode.assert_called_once_with(2)
                    self.assertEqual(path, self.path)
                    data = ctypes.cast(pointer, ctypes.POINTER(cloud_placeholder._FindData)).contents
                    data.dwFileAttributes = attrs
                    data.dwReserved0 = 0x9000701A
                    return 123

                native.FindFirstFileW.side_effect = find_exposed
                self.assertTrue(self.inspect(native, "C:\\Sync\\"))
                self.assertEqual(native.RtlSetThreadPlaceholderCompatibilityMode.call_args_list,
                                 [call(2), call(1)])

    def test_links_junctions_and_unknown_tags_are_not_allowed(self):
        for tag in (0xA000000C, 0xA0000003, 0x8000001B, 0, 0xB000001A):
            with self.subTest(tag=tag):
                native = self.native_query(tag)
                self.assertFalse(self.inspect(native))
                native.FindClose.assert_called_once_with(123)

    def test_unreadable_metadata_is_not_allowed(self):
        native = self.native_query(0x9000701A, handle=ctypes.c_void_p(-1).value)
        self.assertFalse(self.inspect(native))
        native.FindClose.assert_not_called()
        self.assertEqual(native.RtlSetThreadPlaceholderCompatibilityMode.call_args_list,
                         [call(2), call(1)])

    def test_metadata_is_not_trusted_when_placeholders_cannot_be_exposed(self):
        native = self.native_query(0x9000701A)
        native.RtlSetThreadPlaceholderCompatibilityMode.return_value = -1
        self.assertFalse(self.inspect(native))
        native.FindFirstFileW.assert_not_called()

    def test_close_failure_rejects_placeholder_but_restores_mode(self):
        native = self.native_query(0x9000701A)
        native.FindClose.return_value = False
        self.assertFalse(self.inspect(native))
        self.assertEqual(native.RtlSetThreadPlaceholderCompatibilityMode.call_args_list,
                         [call(2), call(1)])

    def test_restore_failure_rejects_placeholder(self):
        native = self.native_query(0x9000701A)
        native.RtlSetThreadPlaceholderCompatibilityMode.side_effect = (1, -1)
        self.assertFalse(self.inspect(native))
        native.FindClose.assert_called_once_with(123)

    def test_tag_without_reparse_attribute_is_not_used(self):
        self.assertFalse(self.inspect(self.native_query(0x9000701A, stat.FILE_ATTRIBUTE_DIRECTORY)))

    def test_wildcards_are_not_sent_to_the_native_lookup(self):
        native = self.native_query(0x9000701A)
        self.assertFalse(self.inspect(native, r"C:\Sync*"))
        native.FindFirstFileW.assert_not_called()

    def test_non_windows_metadata_is_not_a_cloud_tag(self):
        with patch.object(cloud_placeholder.sys, "platform", "darwin"), patch.object(
                cloud_placeholder.ctypes, "WinDLL", create=True) as load_library:
            self.assertFalse(cloud_placeholder.is_cloud_placeholder("/Library/CloudStorage/Sync"))
            load_library.assert_not_called()

    def test_cli_rejects_an_ordinary_local_directory(self):
        result = subprocess.run(
            [sys.executable, "-B", str(SCRIPTS / "cloud_placeholder.py"), str(SCRIPTS)],
            capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout + result.stderr, "")

    @unittest.skipUnless(os.name == "nt" and LIVE_CLOUD_PLACEHOLDER,
                         "requires DAILY_BRIEFING_TEST_CLOUD_PLACEHOLDER on Windows")
    def test_cli_accepts_a_real_cloud_placeholder_without_changing_attributes(self):
        result = subprocess.run(
            ["pwsh", "-NoProfile", "-Command",
             "$ErrorActionPreference = 'Stop'; "
             "$path = $env:DAILY_BRIEFING_TEST_CLOUD_PLACEHOLDER; "
             "$before = (Get-Item -LiteralPath $path -Force).Attributes; "
             "& $env:TEST_PYTHON -B $env:TEST_CLOUD_HELPER $path; "
             "if ($LASTEXITCODE -ne 0) { throw 'Cloud Files placeholder rejected' }; "
             "$after = (Get-Item -LiteralPath $path -Force).Attributes; "
             "if ($before -ne $after) { throw 'Placeholder attributes changed' }"],
            env={**os.environ, "TEST_PYTHON": sys.executable,
                 "TEST_CLOUD_HELPER": str(SCRIPTS / "cloud_placeholder.py")},
            capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    @unittest.skipUnless(os.name == "nt", "Windows Cloud Files metadata branch")
    def test_powershell_uses_cloud_tag_check_before_creating_folders(self):
        with tempfile.TemporaryDirectory() as temp:
            data, output = synthetic_data(temp)
            result = subprocess.run(
                ["pwsh", "-NoProfile", "-Command",
                 "function Get-Item { [CmdletBinding()]param([string]$LiteralPath,[switch]$Force); "
                 "if ($LiteralPath -eq $env:TEST_SYNC) { "
                 "[pscustomobject]@{ Attributes = [IO.FileAttributes]::ReparsePoint; LinkType = $null } "
                 "} else { Microsoft.PowerShell.Management\\Get-Item @PSBoundParameters } }; "
                 "function python { if ($args[-1] -cne $env:TEST_SYNC) { throw 'Wrong ancestor' }; "
                 "$global:checks++; $global:LASTEXITCODE = 0 }; "
                 "$global:checks = 0; & $env:TEST_PREPARE -DataPath $env:TEST_DATA -RunId '2026-12-08'; "
                 "if ($global:checks -eq 0) { throw 'Cloud tag was not checked' }"],
                env={**os.environ, "TEST_DATA": str(data), "TEST_SYNC": str(output.parent),
                     "TEST_PREPARE": str(PREPARE)},
                capture_output=True, text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue((output / RUN).is_dir())

    @unittest.skipUnless(os.name == "nt", "Windows Cloud Files metadata branch")
    def test_powershell_rejects_unknown_reparse_tags_before_creating_folders(self):
        with tempfile.TemporaryDirectory() as temp:
            data, output = synthetic_data(temp)
            result = subprocess.run(
                ["pwsh", "-NoProfile", "-Command",
                 "function Get-Item { [CmdletBinding()]param([string]$LiteralPath,[switch]$Force); "
                 "if ($LiteralPath -eq $env:TEST_SYNC) { "
                 "[pscustomobject]@{ Attributes = [IO.FileAttributes]::ReparsePoint; LinkType = $null } "
                 "} else { Microsoft.PowerShell.Management\\Get-Item @PSBoundParameters } }; "
                 "function python { if ($args[-1] -cne $env:TEST_SYNC) { throw 'Wrong ancestor' }; "
                 "$global:LASTEXITCODE = 1 }; "
                 "& $env:TEST_PREPARE -DataPath $env:TEST_DATA -RunId '2026-12-08'"],
                env={**os.environ, "TEST_DATA": str(data), "TEST_SYNC": str(output.parent),
                     "TEST_PREPARE": str(PREPARE)},
                capture_output=True, text=True,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Unsupported or redirected publication path.", result.stderr)
            self.assertFalse(output.exists())


class PublicationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        # macOS temp roots can use /var aliases. Supply the actual absolute root.
        self.root = Path(self.temp.name).resolve()
        self.data = self.root / "DATA"
        self.data.mkdir()
        self.output = self.root / "Output"
        self.output_config(str(self.output))

    def output_config(self, value, data=None):
        (data or self.data).joinpath("config.json").write_text(
            json.dumps({"local_output_folder": value}), encoding="utf-8")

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

    def test_missing_publication_folders_are_created_in_the_output_root(self):
        result = self.prepare()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(Path(result.stdout.strip()), self.output / RUN)
        self.assertTrue((self.output / RUN).is_dir())
        self.assertEqual({path.name for path in self.data.iterdir()}, {"config.json"})

    def test_missing_output_setting_never_publishes_to_data(self):
        (self.data / "config.json").write_text("{}", encoding="utf-8")
        result = self.prepare()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("local_output_folder is not set", result.stderr)
        self.assertEqual(result.stdout.strip(), "")
        (self.data / "config.json").unlink()
        self.assertNotEqual(self.prepare().returncode, 0)
        self.assertEqual(list(self.data.iterdir()), [])

    def test_output_root_inside_data_is_rejected(self):
        for value in (self.data, self.data / "Briefings", self.data / "runs" / "Published"):
            with self.subTest(value=value):
                self.output_config(str(value))
                result = self.prepare()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("outside DATA", result.stderr)
                self.assertEqual(result.stdout.strip(), "")
        self.assertEqual({path.name for path in self.data.iterdir()}, {"config.json"})

    def test_separate_output_root_creates_run_folder_without_publishing_private_data(self):
        output = self.root / "OneDrive [synced]" / "Published"
        self.output_config(str(output))
        marker = self.data / "state.json"
        marker.write_bytes(b"private")
        result = self.prepare()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(Path(result.stdout.strip()), output / RUN)
        self.assertEqual({path.name for path in output.iterdir()}, {RUN})
        self.assertFalse((self.output).exists())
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
        self.assertFalse((self.output).exists())
        self.assertFalse((self.root / "outside").exists())

    def test_redirected_output_ancestor_is_rejected(self):
        outside = self.root / "outside"
        outside.mkdir()
        alias = self.root / "alias"
        self.link(alias, outside)
        self.output_config(str(alias / "Published"))
        self.assertNotEqual(self.prepare().returncode, 0)
        self.assertEqual(list(outside.iterdir()), [])
        self.assertFalse((self.output).exists())

    def test_invalid_config_does_not_fall_back_to_data(self):
        for text in ("{", "", "null", "[]", '[{"local_output_folder": "relative"}]'):
            with self.subTest(text=text):
                (self.data / "config.json").write_text(text, encoding="utf-8")
                self.assertNotEqual(self.prepare().returncode, 0)
        self.assertFalse((self.output).exists())

    def test_existing_folder_and_files_are_reused_without_changes(self):
        folder = self.output / RUN
        folder.mkdir(parents=True)
        report = folder / "report.md"
        report.write_bytes(b"old report")
        result = self.prepare()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(report.read_bytes(), b"old report")

    def test_existing_output_root_accepts_a_missing_run_folder(self):
        parent = self.output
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
        self.output_config(str(self.output), data=data)
        result = self.prepare(data=data)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.output / RUN).is_dir())

    def test_separate_run_ids_have_separate_folders(self):
        self.assertEqual(self.prepare().returncode, 0)
        second = "2026-12-08-094501"
        self.assertEqual(self.prepare(second).returncode, 0)
        self.assertEqual({p.name for p in (self.output).iterdir()}, {RUN, second})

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
        self.assertFalse((self.output).exists())

    def test_relative_or_traversing_data_is_rejected(self):
        for value in ("relative", str(self.data / ".." / "DATA")):
            with self.subTest(data=value):
                self.assertNotEqual(self.prepare(data=value).returncode, 0)
        self.assertFalse((self.output).exists())

    def test_data_inside_the_plugin_is_rejected(self):
        result = self.prepare(data=PLUGIN / "configuration" / "Daily Briefing")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("DATA must live outside the plugin", result.stderr)
        self.assertEqual(result.stdout.strip(), "")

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
                 "TEST_BRIEFING": str(self.output / RUN / "report.md")},
            capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("All 20 caller/root cases", result.stdout)
        self.assertEqual({path.name for path in self.data.iterdir()}, {"config.json"})

    def test_file_in_place_of_folder_fails_without_success_output(self):
        (self.output).write_bytes(b"keep")
        result = self.prepare()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout.strip(), "")
        self.assertEqual((self.output).read_bytes(), b"keep")

    def test_file_in_place_of_run_folder_is_preserved(self):
        (self.output).mkdir()
        collision = self.output / RUN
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
        self.assertFalse((self.output).exists())

    def test_redirected_output_root_is_rejected(self):
        outside = self.root / "outside"
        outside.mkdir()
        self.link(self.output, outside)
        self.assertNotEqual(self.prepare().returncode, 0)
        self.assertEqual(list(outside.iterdir()), [])

    def test_redirected_run_folder_is_rejected(self):
        outside = self.root / "outside"
        outside.mkdir()
        (self.output).mkdir()
        self.link(self.output / RUN, outside)
        self.assertNotEqual(self.prepare().returncode, 0)
        self.assertEqual(list(outside.iterdir()), [])

    def test_redirected_data_ancestor_is_rejected(self):
        alias = self.root / "alias"
        self.link(alias, self.data)
        nested = self.data / "nested"
        nested.mkdir()
        self.output_config(str(self.output), data=nested)
        self.assertNotEqual(self.prepare(data=alias / "nested").returncode, 0)
        self.assertFalse(self.output.exists())


class DataLocationTests(unittest.TestCase):
    native_default = os.name == "nt" or sys.platform == "darwin"

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name).resolve()
        base = self.home if os.name == "nt" else self.home / "Library" / "Application Support"
        self.data = base / "Daily Briefing"

    def resolve(self, *args, **env):
        environment = dict(os.environ)
        environment.pop("DAILY_BRIEFING_DATA", None)
        environment["LOCALAPPDATA" if os.name == "nt" else "HOME"] = str(self.home)
        environment.update(env)
        return subprocess.run(
            ["pwsh", "-NoProfile", "-File", str(RESOLVE), *args],
            env=environment, capture_output=True, text=True,
        )

    def check_data_path(self):
        if self.native_default:
            return self.resolve()
        # No native DATA location here. Exercise the same publication guard directly.
        return subprocess.run(
            ["pwsh", "-NoProfile", "-Command", ". $env:TEST_PATHS; Assert-BriefingDataPath $env:TEST_DATA"],
            env={**os.environ, "TEST_PATHS": str(SCRIPTS / "publication-paths.ps1"), "TEST_DATA": str(self.data)},
            capture_output=True, text=True,
        )

    def assert_standard_location(self, result):
        if self.native_default:
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout.strip(), str(self.data))
        else:
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("no standard DATA folder", result.stderr)
            self.assertEqual(result.stdout.strip(), "")
        self.assertFalse(self.data.exists())

    def test_only_the_platform_default_is_used_without_creation(self):
        self.assert_standard_location(self.resolve())

    def test_stale_variable_cannot_select_an_existing_config(self):
        other = self.home / "Custom DATA"
        other.mkdir()
        config = other / "config.json"
        config.write_text("{}", encoding="utf-8")
        for value in (str(other), f' "{other}" ', f"'{other}'"):
            with self.subTest(value=value):
                self.assert_standard_location(self.resolve(DAILY_BRIEFING_DATA=value))
        self.assertEqual(config.read_text(encoding="utf-8"), "{}")

    def test_invalid_stale_variable_does_not_affect_resolution(self):
        for value in ("  ", "relative", '"  "', "//server.invalid/share", str(PLUGIN)):
            with self.subTest(value=value):
                self.assert_standard_location(self.resolve(DAILY_BRIEFING_DATA=value))

    def test_resolution_does_not_change_the_host_environment(self):
        result = subprocess.run(
            ["pwsh", "-NoProfile", "-Command",
             "$before = $env:DAILY_BRIEFING_DATA; try { & $env:TEST_RESOLVE } finally { "
             "if ($env:DAILY_BRIEFING_DATA -cne $before) { throw 'Host environment changed' } }"],
            env={**os.environ, "LOCALAPPDATA": str(self.home), "HOME": str(self.home),
                 "TEST_RESOLVE": str(RESOLVE), "DAILY_BRIEFING_DATA": str(self.home / "ignored")},
            capture_output=True, text=True,
        )
        self.assert_standard_location(result)

    @unittest.skipUnless(native_default, "Native DATA default")
    def test_invalid_standard_folder_fails_without_creation(self):
        file = self.home / "file"
        file.write_text("{}", encoding="utf-8")
        key = "LOCALAPPDATA" if os.name == "nt" else "HOME"
        for base in (file, file / "nested", self.home / ".."):
            with self.subTest(base=base):
                result = self.resolve(**{key: str(base)})
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout.strip(), "")
        self.assertEqual(file.read_text(encoding="utf-8"), "{}")
        self.assertFalse(self.data.exists())

    @unittest.skipUnless(os.name == "nt", "Windows standard folder")
    def test_windows_base_with_surrounding_whitespace_is_not_normalized(self):
        for base in (f" {self.home}", f"{self.home} "):
            with self.subTest(base=base):
                result = self.resolve(LOCALAPPDATA=base)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("absolute local path", result.stderr)
                self.assertEqual(result.stdout.strip(), "")
        self.assertFalse(self.data.exists())

    @unittest.skipUnless(os.name == "nt", "Windows standard folder")
    def test_drive_relative_base_cannot_become_drive_root(self):
        result = self.resolve(LOCALAPPDATA=self.home.drive)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("absolute local path", result.stderr)
        self.assertEqual(result.stdout.strip(), "")

    def test_git_directory_in_data_is_rejected(self):
        (self.data / ".git").mkdir(parents=True)
        result = self.check_data_path()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Git", result.stderr)
        self.assertEqual(result.stdout.strip(), "")

    def test_worktree_above_missing_data_is_rejected(self):
        (self.home / ".git").write_text("gitdir: elsewhere", encoding="utf-8")
        result = self.check_data_path()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Git", result.stderr)
        self.assertEqual(result.stdout.strip(), "")
        self.assertFalse(self.data.exists())

    def test_publication_rechecks_git_ancestry_after_data_resolution(self):
        data = self.data
        data.mkdir(parents=True)
        resolved = self.check_data_path()
        self.assertEqual(resolved.returncode, 0, resolved.stderr)
        self.assertEqual(resolved.stdout.strip(), str(data))
        (self.home / ".git").mkdir()

        # Empty DATA: reading current-run.json would fail before Speech is possible.
        for script, option, value in (
                (PREPARE, "-RunId", RUN),
                (PODCAST, "-BriefingPath", str(self.home / "Output" / RUN / "report.md"))):
            with self.subTest(script=script.name):
                result = subprocess.run(
                    ["pwsh", "-NoProfile", "-File", str(script), "-DataPath",
                     resolved.stdout.strip(), option, value],
                    capture_output=True, text=True,
                )
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("outside Git repositories", result.stderr)
                self.assertEqual(result.stdout.strip(), "")
                self.assertEqual(list(data.iterdir()), [])

    @unittest.skipUnless(os.name == "nt", "Windows standard folder")
    def test_missing_local_app_data_fails(self):
        for env in ({}, {"DAILY_BRIEFING_DATA": str(self.home)}):
            with self.subTest(env=env):
                result = self.resolve(LOCALAPPDATA="", **env)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("LOCALAPPDATA", result.stderr)
                self.assertNotIn("DAILY_BRIEFING_DATA", result.stderr)
                self.assertEqual(result.stdout.strip(), "")

    @unittest.skipUnless(native_default, "Native DATA default")
    def test_optional_config_must_not_be_a_directory(self):
        (self.data / "config.json").mkdir(parents=True)
        result = self.resolve()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("config.json must be a file", result.stderr)
        self.assertEqual(result.stdout.strip(), "")

    @unittest.skipUnless(native_default, "Native DATA default")
    def test_require_config_stops_until_the_canvas_saved_config(self):
        (self.home / "config.json").write_text("{}", encoding="utf-8")
        result = self.resolve("-RequireConfig", DAILY_BRIEFING_DATA=str(self.home))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("config canvas", result.stderr)
        self.assertFalse(self.data.exists())
        self.data.mkdir(parents=True)
        (self.data / "config.json").write_text("{}", encoding="utf-8")
        result = self.resolve("-RequireConfig", DAILY_BRIEFING_DATA="relative")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), str(self.data))


class PublicationGuidanceTests(unittest.TestCase):
    def test_phase_four_publishes_only_to_the_output_root(self):
        rules = PLUGIN / "skills/daily-briefing/references"
        phase = (rules / "phase-4-publish-briefing.md").read_text(encoding="utf-8")
        self.assertIn("prepare-publication.ps1", phase)
        self.assertIn("/<run_id>/<file name>", phase)
        for path in (rules / "phase-4-publish-briefing.md", rules / "teams-delivery.md",
                     rules / "shared-rules.md", rules / "run-local.md",
                     PLUGIN / "skills/daily-briefing-podcast/SKILL.md",
                     PLUGIN / "skills/daily-briefing-podcast/references/ssml-generation.md",
                     PLUGIN / "README.md", PLUGIN / "docs/configuration.md", PLUGIN / "docs/integration.md",
                     PLUGIN / "configuration/config.schema.json"):
            with self.subTest(path=path.name):
                self.assertNotIn("Briefings/<run_id>", path.read_text(encoding="utf-8"))
                self.assertNotIn("DATA/Briefings", path.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
