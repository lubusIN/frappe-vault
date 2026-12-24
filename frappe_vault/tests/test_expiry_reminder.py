"""Tests for secret expiry date reminders (Issue #37)."""

from unittest.mock import patch

import frappe
from frappe.tests.utils import FrappeTestCase
from frappe.utils import add_days, today

from frappe_vault.background_jobs.password_expiry import (
    check_secret_expiry_reminders,
    get_expiry_recipients,
)
from frappe_vault.services.secret_service import create_secret, update_secret
from frappe_vault.services.sharing_service import share_secret


class TestExpiryReminders(FrappeTestCase):
    def setUp(self):
        frappe.set_user("Administrator")
        self.test_users = [
            "expiry_direct@example.com",
            "expiry_role_member@example.com",
            "expiry_revoked_override@example.com",
        ]
        self.test_role = "Vault Expiry Test Role"
        if not frappe.db.exists("Role", self.test_role):
            frappe.get_doc({"doctype": "Role", "role_name": self.test_role}).insert(ignore_permissions=True)

        for email in self.test_users:
            if not frappe.db.exists("User", email):
                roles = [{"role": "Vault User"}]
                if "role" in email or "override" in email:
                    roles.append({"role": self.test_role})
                frappe.get_doc(
                    {
                        "doctype": "User",
                        "email": email,
                        "first_name": email.split("@")[0],
                        "enabled": 1,
                        "roles": roles,
                    }
                ).insert(ignore_permissions=True)

        self.prev_reminder_days = frappe.db.get_single_value("Vault Settings", "expiry_reminder_days")
        self.prev_enable_emails = frappe.db.get_single_value(
            "Vault Settings", "enable_expiry_reminder_emails"
        )
        self.prev_disable_reminders = frappe.db.get_single_value("Vault Settings", "disable_expiry_reminders")
        self.prev_schedule = frappe.db.get_single_value("Vault Settings", "expiry_reminder_schedule")
        frappe.db.set_single_value("Vault Settings", "disable_expiry_reminders", 0)
        frappe.db.set_single_value("Vault Settings", "expiry_reminder_days", 30)
        frappe.db.set_single_value("Vault Settings", "expiry_reminder_schedule", "30, 7, 1, 0")
        frappe.db.set_single_value("Vault Settings", "enable_expiry_reminder_emails", 1)

        exp_date = str(add_days(today(), 10))
        self.secret = create_secret(
            {
                "title": "Expiry Test API Key",
                "secret_type": "API Key",
                "api_key": "ak_test_123",
                "api_secret": "sk_test_456",
                "expires_on": exp_date,
            }
        )
        self.exp_date = exp_date

    def tearDown(self):
        frappe.set_user("Administrator")
        frappe.db.delete("Vault Share", {"shared_name": self.secret["name"]})
        frappe.db.delete("Notification Log", {"document_name": self.secret["name"]})
        frappe.delete_doc("Vault Secret", self.secret["name"], ignore_permissions=True)
        if self.prev_reminder_days is not None:
            frappe.db.set_single_value("Vault Settings", "expiry_reminder_days", self.prev_reminder_days)
        if self.prev_enable_emails is not None:
            frappe.db.set_single_value(
                "Vault Settings", "enable_expiry_reminder_emails", self.prev_enable_emails
            )
        if self.prev_disable_reminders is not None:
            frappe.db.set_single_value(
                "Vault Settings", "disable_expiry_reminders", self.prev_disable_reminders
            )
        if self.prev_schedule is not None:
            frappe.db.set_single_value("Vault Settings", "expiry_reminder_schedule", self.prev_schedule)

    def test_recipients_include_owner_direct_and_role_excluding_revoked_override(self):
        share_secret(
            shared_name=self.secret["name"],
            shared_doctype="Vault Secret",
            share_type="User",
            user="expiry_direct@example.com",
            permission_level="View Only",
        )
        share_secret(
            shared_name=self.secret["name"],
            shared_doctype="Vault Secret",
            share_type="Role",
            frappe_role=self.test_role,
            permission_level="View Only",
        )
        # Revoked role override should exclude this member
        frappe.get_doc(
            {
                "doctype": "Vault Share",
                "shared_doctype": "Vault Secret",
                "shared_name": self.secret["name"],
                "share_type": "User",
                "user": "expiry_revoked_override@example.com",
                "permission_level": "View Only",
                "is_role_override": 1,
                "is_revoked": 1,
            }
        ).insert(ignore_permissions=True)

        doc = frappe.get_doc("Vault Secret", self.secret["name"])
        recipients = get_expiry_recipients(doc)

        self.assertIn("expiry_direct@example.com", recipients)
        self.assertIn("expiry_role_member@example.com", recipients)
        self.assertNotIn("expiry_revoked_override@example.com", recipients)

    @patch("frappe_vault.background_jobs.password_expiry.frappe.sendmail")
    def test_reminder_sent_once_per_expiry_date_and_resets_on_update(self, mock_sendmail):
        share_secret(
            shared_name=self.secret["name"],
            shared_doctype="Vault Secret",
            share_type="User",
            user="expiry_direct@example.com",
            permission_level="View Only",
        )

        def calls_for_this_secret():
            return [
                c
                for c in mock_sendmail.call_args_list
                if self.secret["name"] in (c.kwargs.get("message") or "")
            ]

        # First run sends reminder and records expiry_reminder_sent_for
        check_secret_expiry_reminders()
        self.assertEqual(len(calls_for_this_secret()), 1)
        sent_for = frappe.db.get_value("Vault Secret", self.secret["name"], "expiry_reminder_sent_for")
        self.assertEqual(str(sent_for), self.exp_date)

        # Second run does not send duplicate reminder
        check_secret_expiry_reminders()
        self.assertEqual(len(calls_for_this_secret()), 1)

        # Updating expires_on to a new upcoming date triggers a fresh reminder
        new_exp_date = str(add_days(today(), 5))
        update_secret(self.secret["name"], {"expires_on": new_exp_date})
        check_secret_expiry_reminders()
        self.assertEqual(len(calls_for_this_secret()), 2)
        sent_for_new = frappe.db.get_value("Vault Secret", self.secret["name"], "expiry_reminder_sent_for")
        self.assertEqual(str(sent_for_new), new_exp_date)

    @patch("frappe_vault.background_jobs.password_expiry.frappe.sendmail")
    def test_multi_stage_milestones_30_7_1_0(self, mock_sendmail):
        """Verify reminders progress through 30d -> 7d -> 1d -> 0d without repeating."""
        prev_schedule = frappe.db.get_single_value("Vault Settings", "expiry_reminder_schedule")
        frappe.db.set_single_value("Vault Settings", "expiry_reminder_schedule", "30, 7, 1, 0")
        share_secret(
            shared_name=self.secret["name"],
            shared_doctype="Vault Secret",
            share_type="User",
            user="expiry_direct@example.com",
            permission_level="View Only",
        )
        try:

            def calls_for_this_secret():
                return [
                    c
                    for c in mock_sendmail.call_args_list
                    if self.secret["name"] in (c.kwargs.get("message") or "")
                ]

            # Start at 28 days before expiry -> sends 30d milestone once
            exp = str(add_days(today(), 28))
            update_secret(self.secret["name"], {"expires_on": exp})
            frappe.db.set_value(
                "Vault Secret",
                self.secret["name"],
                {"expiry_reminder_sent_for": None, "expiry_reminder_milestones": None},
                update_modified=False,
            )
            check_secret_expiry_reminders()
            self.assertEqual(len(calls_for_this_secret()), 1)
            check_secret_expiry_reminders()
            self.assertEqual(len(calls_for_this_secret()), 1)

            # Advance to 6 days before expiry (same expires_on) -> sends 7d milestone
            frappe.db.set_value(
                "Vault Secret",
                self.secret["name"],
                "expires_on",
                str(add_days(today(), 6)),
                update_modified=False,
            )
            frappe.db.set_value(
                "Vault Secret",
                self.secret["name"],
                "expiry_reminder_sent_for",
                str(add_days(today(), 6)),
                update_modified=False,
            )
            check_secret_expiry_reminders()
            self.assertEqual(len(calls_for_this_secret()), 2)

            # Advance to 1 day before expiry -> sends 1d milestone
            frappe.db.set_value(
                "Vault Secret",
                self.secret["name"],
                {
                    "expires_on": str(add_days(today(), 1)),
                    "expiry_reminder_sent_for": str(add_days(today(), 1)),
                },
                update_modified=False,
            )
            check_secret_expiry_reminders()
            self.assertEqual(len(calls_for_this_secret()), 3)

            # Advance to expiry day (0 days) -> sends 0d milestone
            frappe.db.set_value(
                "Vault Secret",
                self.secret["name"],
                {"expires_on": str(today()), "expiry_reminder_sent_for": str(today())},
                update_modified=False,
            )
            check_secret_expiry_reminders()
            self.assertEqual(len(calls_for_this_secret()), 4)

            # Running again on expiry day does not duplicate
            check_secret_expiry_reminders()
            self.assertEqual(len(calls_for_this_secret()), 4)
        finally:
            frappe.db.set_single_value("Vault Settings", "expiry_reminder_schedule", prev_schedule)

    @patch("frappe_vault.background_jobs.password_expiry.frappe.sendmail")
    def test_emails_skipped_when_toggle_off_in_app_still_sent(self, mock_sendmail):
        frappe.db.set_single_value("Vault Settings", "enable_expiry_reminder_emails", 0)
        share_secret(
            shared_name=self.secret["name"],
            shared_doctype="Vault Secret",
            share_type="User",
            user="expiry_direct@example.com",
            permission_level="View Only",
        )
        check_secret_expiry_reminders()

        calls_for_this_secret = [
            c for c in mock_sendmail.call_args_list if self.secret["name"] in (c.kwargs.get("message") or "")
        ]
        self.assertEqual(len(calls_for_this_secret), 0)
        self.assertTrue(
            frappe.db.exists(
                "Notification Log",
                {
                    "document_name": self.secret["name"],
                    "for_user": "expiry_direct@example.com",
                    "type": "Alert",
                    "subject": ["like", "Vault Secret Expir%"],
                },
            )
        )

    @patch("frappe_vault.vault.doctype.vault_settings.vault_settings.has_outgoing_email_account")
    def test_enabling_emails_requires_outgoing_email_account(self, mock_has_email):
        mock_has_email.return_value = False
        settings = frappe.get_single("Vault Settings")
        settings.enable_expiry_reminder_emails = 1
        with self.assertRaises(frappe.ValidationError):
            settings.save(ignore_permissions=True)

    @patch("frappe_vault.vault.doctype.vault_settings.vault_settings.has_outgoing_email_account")
    def test_enabling_emails_succeeds_when_outgoing_email_account_exists(self, mock_has_email):
        mock_has_email.return_value = True
        settings = frappe.get_single("Vault Settings")
        settings.disable_expiry_reminders = 0
        settings.enable_expiry_reminder_emails = 1
        settings.save(ignore_permissions=True)
        self.assertEqual(
            frappe.db.get_single_value("Vault Settings", "enable_expiry_reminder_emails"),
            1,
        )

    @patch("frappe_vault.background_jobs.password_expiry.frappe.sendmail")
    def test_email_failure_retries_without_duplicate_in_app_notification(self, mock_sendmail):
        share_secret(
            shared_name=self.secret["name"],
            shared_doctype="Vault Secret",
            share_type="User",
            user="expiry_direct@example.com",
            permission_level="View Only",
        )

        # First run: email fails -> in-app created, milestone NOT marked sent
        mock_sendmail.side_effect = RuntimeError("SMTP temporarily unavailable")
        check_secret_expiry_reminders()
        self.assertIsNone(
            frappe.db.get_value("Vault Secret", self.secret["name"], "expiry_reminder_sent_for")
        )
        notif_filter = {
            "document_name": self.secret["name"],
            "for_user": "expiry_direct@example.com",
            "subject": ["like", "Vault Secret Expir%"],
        }
        notif_count_after_fail = frappe.db.count("Notification Log", notif_filter)
        self.assertEqual(notif_count_after_fail, 1)

        # Second run: email succeeds -> milestone marked sent, in-app NOT duplicated
        mock_sendmail.side_effect = None
        check_secret_expiry_reminders()
        self.assertEqual(
            str(frappe.db.get_value("Vault Secret", self.secret["name"], "expiry_reminder_sent_for")),
            self.exp_date,
        )
        notif_count_after_retry = frappe.db.count("Notification Log", notif_filter)
        self.assertEqual(notif_count_after_retry, 1)
