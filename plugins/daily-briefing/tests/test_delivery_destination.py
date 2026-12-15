"""Synthetic, offline contracts for selected Teams destinations and records."""

import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

PLUGIN = Path(__file__).resolve().parents[1]
SCRIPTS = PLUGIN / "skills/daily-briefing/scripts"
sys.path.insert(0, str(SCRIPTS))
import delivery_record as delivery  # noqa: E402

spec = importlib.util.spec_from_file_location("destination_config_validator", PLUGIN / "configuration/validate_config.py")
config_validator = importlib.util.module_from_spec(spec)
spec.loader.exec_module(config_validator)

TENANT = "tenant-synthetic"
ACCOUNT = "account-synthetic"
CHAT = {"type": "chat", "chat_id": "chat-synthetic", "tenant_id": TENANT}
CHANNEL = {"type": "channel", "team_id": "team-synthetic", "channel_id": "channel-synthetic", "tenant_id": TENANT}


class DestinationVerificationTests(unittest.TestCase):
    def proof(self, **overrides):
        return {"configured_tenant": TENANT, "expected_account": ACCOUNT, "actual_account": ACCOUNT, **overrides}

    def test_selected_chat_uses_exact_id_and_fresh_tenant_not_label(self):
        verified = delivery.verify_destination(
            {**CHAT, "display_name": "Old label"},
            **self.proof(chat={"id": CHAT["chat_id"], "tenantId": TENANT, "topic": "New label"}))
        self.assertEqual(verified, CHAT)
        self.assertEqual(delivery.message_path(verified), "/chats/chat-synthetic/messages")

    def test_selected_channel_uses_exact_team_and_channel_and_fresh_team_tenant(self):
        verified = delivery.verify_destination(
            CHANNEL, **self.proof(team={"id": CHANNEL["team_id"], "tenantId": TENANT},
                                  channel={"id": CHANNEL["channel_id"], "displayName": "Renamed"}))
        self.assertEqual(verified, CHANNEL)
        self.assertEqual(delivery.message_path(verified), "/teams/team-synthetic/channels/channel-synthetic/messages")

    def test_missing_optional_saved_tenant_still_requires_fresh_configured_tenant(self):
        verified = delivery.verify_destination(
            {"type": "chat", "chat_id": CHAT["chat_id"]},
            **self.proof(chat={"id": CHAT["chat_id"], "tenantId": TENANT}))
        self.assertEqual(verified, CHAT)

    def test_self_chat_default_requires_exact_single_member_and_tenant(self):
        verified = delivery.verify_destination(None, **self.proof(chat={
            "id": "self-chat", "chatType": "oneOnOne", "members": [{"userId": ACCOUNT}],
            "webUrl": f"https://teams.microsoft.com/l/chat/self-chat/0?tenantId={TENANT}",
        }))
        self.assertEqual(verified, {"type": "chat", "chat_id": "self-chat", "tenant_id": TENANT})

    def test_default_cannot_resolve_to_another_person(self):
        with self.assertRaisesRegex(delivery.RecordError, "self_chat_unverified"):
            delivery.verify_destination(None, **self.proof(chat={
                "id": "not-self", "tenantId": TENANT, "chatType": "oneOnOne",
                "members": [{"userId": "other-account"}],
            }))

    def test_default_cannot_resolve_from_partial_member_expansion(self):
        with self.assertRaisesRegex(delivery.RecordError, "self_chat_unverified"):
            delivery.verify_destination(None, **self.proof(chat={
                "id": "self", "tenantId": TENANT, "chatType": "oneOnOne",
                "members": [{"userId": ACCOUNT}], "members@odata.nextLink": "/more",
            }))

    def test_account_mismatch_blocks_even_when_destination_metadata_matches(self):
        with self.assertRaisesRegex(delivery.RecordError, "account_mismatch"):
            delivery.verify_destination(CHAT, **self.proof(actual_account="other-account",
                                                         chat={"id": CHAT["chat_id"], "tenantId": TENANT}))

    def test_missing_delivery_account_blocks(self):
        with self.assertRaisesRegex(delivery.RecordError, "account_unverified"):
            delivery.verify_destination(CHAT, **self.proof(actual_account=None,
                                                         chat={"id": CHAT["chat_id"], "tenantId": TENANT}))

    def test_missing_fresh_chat_read_cannot_use_picker_cache_or_fallback(self):
        with self.assertRaisesRegex(delivery.RecordError, "destination_unverified"):
            delivery.verify_destination(CHAT, **self.proof())

    def test_wrong_chat_id_cannot_be_substituted_by_same_label(self):
        with self.assertRaisesRegex(delivery.RecordError, "destination_unverified"):
            delivery.verify_destination(CHAT, **self.proof(chat={"id": "different", "tenantId": TENANT}))

    def test_foreign_chat_tenant_blocks(self):
        with self.assertRaisesRegex(delivery.RecordError, "destination_tenant_mismatch"):
            delivery.verify_destination(CHAT, **self.proof(chat={"id": CHAT["chat_id"], "tenantId": "other-tenant"}))

    def test_missing_chat_tenant_blocks(self):
        with self.assertRaisesRegex(delivery.RecordError, "destination_tenant_mismatch"):
            delivery.verify_destination(CHAT, **self.proof(chat={"id": CHAT["chat_id"]}))

    def test_conflicting_chat_tenant_and_web_url_blocks(self):
        with self.assertRaisesRegex(delivery.RecordError, "destination_unverified"):
            delivery.verify_destination(CHAT, **self.proof(chat={"id": CHAT["chat_id"], "tenantId": TENANT,
                "webUrl": "https://teams.microsoft.com/l/chat/chat/0?tenantId=foreign"}))

    def test_saved_tenant_mismatch_blocks_before_read_proof_can_override_it(self):
        with self.assertRaisesRegex(delivery.RecordError, "destination_tenant_mismatch"):
            delivery.verify_destination({**CHAT, "tenant_id": "foreign"}, **self.proof(
                chat={"id": CHAT["chat_id"], "tenantId": TENANT}))

    def test_wrong_team_blocks_channel_selection(self):
        with self.assertRaisesRegex(delivery.RecordError, "destination_unverified"):
            delivery.verify_destination(CHANNEL, **self.proof(team={"id": "different", "tenantId": TENANT},
                                                             channel={"id": CHANNEL["channel_id"]}))

    def test_wrong_channel_blocks_even_in_correct_team(self):
        with self.assertRaisesRegex(delivery.RecordError, "destination_unverified"):
            delivery.verify_destination(CHANNEL, **self.proof(team={"id": CHANNEL["team_id"], "tenantId": TENANT},
                                                             channel={"id": "different"}))

    def test_team_read_without_channel_access_blocks(self):
        with self.assertRaisesRegex(delivery.RecordError, "destination_unverified"):
            delivery.verify_destination(CHANNEL, **self.proof(team={"id": CHANNEL["team_id"], "tenantId": TENANT}))

    def test_foreign_team_tenant_blocks(self):
        with self.assertRaisesRegex(delivery.RecordError, "destination_tenant_mismatch"):
            delivery.verify_destination(CHANNEL, **self.proof(
                team={"id": CHANNEL["team_id"], "tenantId": "foreign"}, channel={"id": CHANNEL["channel_id"]}))

    def test_missing_team_tenant_blocks(self):
        with self.assertRaisesRegex(delivery.RecordError, "destination_tenant_mismatch"):
            delivery.verify_destination(CHANNEL, **self.proof(
                team={"id": CHANNEL["team_id"]}, channel={"id": CHANNEL["channel_id"]}))

    def test_mixed_destination_ids_are_invalid(self):
        with self.assertRaisesRegex(delivery.RecordError, "destination_invalid"):
            delivery.verify_destination({**CHAT, "channel_id": "injected"}, **self.proof())

    def test_untrusted_type_and_tenant_values_fail_closed(self):
        self.assertEqual(delivery.destination_errors({"type": [], "chat_id": "a"}), ["destination type invalid"])
        with self.assertRaisesRegex(delivery.RecordError, "destination_unverified"):
            delivery.verify_destination(CHAT, **self.proof(chat={"id": CHAT["chat_id"], "tenantId": []}))

    def test_message_paths_encode_ids_as_segments_not_resource_urls(self):
        self.assertEqual(
            delivery.message_path({"type": "channel", "team_id": "team/a", "channel_id": "channel?x=#"}),
            "/teams/team%2Fa/channels/channel%3Fx%3D%23/messages")

    def test_offline_cli_verifies_local_proof_without_printing_metadata(self):
        proof = self.proof(destination=CHANNEL, team={"id": CHANNEL["team_id"], "tenantId": TENANT},
                           channel={"id": CHANNEL["channel_id"], "displayName": "Private synthetic label"})
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / "proof.json"
            file.write_text(json.dumps(proof), encoding="utf-8")
            result = subprocess.run([sys.executable, "-B", str(SCRIPTS / "delivery_record.py"),
                                     "verify-destination", str(file)], capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stdout.strip(), "OK")


class DestinationRecordTests(unittest.TestCase):
    def record(self, **overrides):
        return {"run_id": "synthetic-run", "status": "pending", "destination": CHANNEL,
                "intent_hash": "a" * 64, "intent_written": "2026-12-15T12:00:00Z",
                "links": {"report": "https://example.invalid/report.md", "podcast": None}, **overrides}

    def test_channel_pending_record_needs_no_chat_id(self):
        self.assertEqual(delivery.validate(self.record()), [])

    def test_channel_still_requires_intent_before_send(self):
        self.assertIn("intent_written required before send", delivery.validate(self.record(intent_written=None)))

    def test_channel_still_requires_verified_report_link(self):
        self.assertIn("verified report link required before send",
                      delivery.validate(self.record(links={"report": None})))

    def test_legacy_chat_only_pending_and_sent_records_remain_valid(self):
        record = self.record(chat_id="legacy-self-chat")
        del record["destination"]
        self.assertEqual(delivery.validate(record), [])
        self.assertEqual(delivery.validate({**record, "status": "sent", "sent_message_id": "sent",
                                          "verified_by": "returned_id"}), [])

    def test_chat_id_conflicting_with_channel_is_rejected(self):
        self.assertIn("chat_id conflicts with destination", delivery.validate(self.record(chat_id="legacy-self-chat")))

    def test_chat_id_must_match_chat_destination(self):
        self.assertIn("chat_id conflicts with destination",
                      delivery.validate(self.record(destination=CHAT, chat_id="different")))

    def test_missing_channel_id_cannot_be_pending(self):
        self.assertIn("destination IDs required",
                      delivery.validate(self.record(destination={"type": "channel", "team_id": "team"})))

    def test_uncertain_channel_record_retains_exact_destination(self):
        hold = self.record(status="uncertain")
        self.assertEqual(delivery.validate(hold), [])
        delivery.check_transition("uncertain", "sent")
        with self.assertRaises(delivery.RecordError):
            delivery.check_transition("uncertain", "pending")
        self.assertEqual(hold["destination"], CHANNEL)

    def test_channel_sent_status_requires_evidence(self):
        self.assertIn("sent requires verified_by", delivery.validate(self.record(status="sent")))
        self.assertEqual(delivery.validate(self.record(status="sent", verified_by="read_back")), [])


class DestinationConfigTests(unittest.TestCase):
    def config(self, destination):
        config = json.loads((PLUGIN / "configuration/config.example.json").read_text(encoding="utf-8"))
        config.setdefault("delivery", {}).setdefault("teams", {})["destination"] = destination
        return config

    def test_chat_and_channel_schema_variants(self):
        self.assertEqual(config_validator.validate(self.config(CHAT))[0], [])
        self.assertEqual(config_validator.validate(self.config(CHANNEL))[0], [])

    def test_python_schema_rejects_mixed_ids_missing_ids_and_null(self):
        self.assertTrue(config_validator.validate(self.config({**CHAT, "team_id": "team"}))[0])
        self.assertTrue(config_validator.validate(self.config({"type": "channel", "team_id": "team"}))[0])
        self.assertTrue(config_validator.validate(self.config(None))[0])


if __name__ == "__main__":
    unittest.main()
