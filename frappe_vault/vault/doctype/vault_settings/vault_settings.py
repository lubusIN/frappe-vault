"""Vault Settings DocType controller."""

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import cint


def has_outgoing_email_account() -> bool:
    """Return True if at least one outgoing Email Account is enabled."""
    return bool(frappe.db.exists("Email Account", {"enable_outgoing": 1}))


class VaultSettings(Document):
    """App-wide settings for Frappe Vault."""

    def onload(self):
        """Ensure settings docstatus is 0 (Editable/Saveable)."""
        if self.docstatus != 0:
            frappe.db.set_single_value("Vault Settings", "docstatus", 0)
            self.docstatus = 0

    def validate(self):
        """Validate outgoing email setup before enabling expiry reminder emails."""
        if (
            not cint(self.disable_expiry_reminders)
            and cint(self.enable_expiry_reminder_emails)
            and not has_outgoing_email_account()
        ):
            frappe.throw(
                _(
                    "Please configure an enabled outgoing Email Account before enabling expiry reminder emails."
                )
            )


def get_vault_settings():
    """Get cached vault settings."""
    return frappe.get_cached_doc("Vault Settings")
