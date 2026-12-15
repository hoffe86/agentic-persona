"""Offline paired-folder configuration contract; no tenant or user DATA."""
import importlib.util
import json
from pathlib import Path
import unittest

CONFIG = Path(__file__).resolve().parents[1] / "configuration"
SPEC = importlib.util.spec_from_file_location("onedrive_config_validator", CONFIG / "validate_config.py")
VALIDATOR = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(VALIDATOR)


class OneDriveConfigTests(unittest.TestCase):
    def setUp(self):
        self.value = json.loads((CONFIG / "config.example.json").read_text(encoding="utf-8"))

    def test_paired_example_and_legacy_url_are_valid(self):
        self.assertEqual(VALIDATOR.validate(self.value), ([], []))
        del self.value["onedrive_folder"]
        self.assertEqual(VALIDATOR.validate(self.value), ([], []))

    def test_folder_requires_both_ids_and_web_url(self):
        del self.value["onedrive_web_folder"]
        self.value["onedrive_folder"] = {"drive_id": ""}
        errors, _ = VALIDATOR.validate(self.value)
        self.assertIn("/onedrive_web_folder: required", errors)
        self.assertIn("/onedrive_folder/item_id: required", errors)
        self.assertIn("/onedrive_folder/drive_id: must not be empty", errors)

    def test_local_paths_and_credential_urls_are_value_free_errors(self):
        self.value["onedrive_web_folder"] = "https://private:secret@example.invalid/folder"
        errors, _ = VALIDATOR.validate(self.value)
        self.assertTrue(errors)
        self.assertNotIn("secret", str(errors))
        self.value["onedrive_web_folder"] = "/Volumes/Private/DATA"
        self.assertTrue(VALIDATOR.validate(self.value)[0])

    def test_unknown_folder_properties_are_preserved_with_warning(self):
        self.value["onedrive_folder"]["future"] = {"keep": True}
        errors, warnings = VALIDATOR.validate(self.value)
        self.assertEqual(errors, [])
        self.assertEqual(warnings, ["/onedrive_folder/future: unknown property (preserved, not supported)"])
        self.assertEqual(self.value["onedrive_folder"]["future"], {"keep": True})
