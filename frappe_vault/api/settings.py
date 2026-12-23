"""Admin-only settings API endpoints for Frappe Vault."""

import frappe
from frappe import _
from frappe.utils import cint

from frappe_vault.vault.doctype.vault_settings.vault_settings import has_outgoing_email_account


def _require_admin():
    frappe.only_for(["System Manager", "Vault Admin"])


@frappe.whitelist()
def get_expiry_reminder_settings() -> dict:
    """Return expiry reminder settings and outgoing email configuration status."""
    _require_admin()
    settings = frappe.get_single("Vault Settings")
    return {
        "disable_expiry_reminders": cint(settings.disable_expiry_reminders),
        "enable_expiry_reminder_emails": cint(settings.enable_expiry_reminder_emails),
        "expiry_reminder_schedule": settings.expiry_reminder_schedule or "30, 7, 1, 0",
        "has_outgoing_email": has_outgoing_email_account(),
    }


@frappe.whitelist(methods=["POST"])
def update_expiry_reminder_settings(
    disable_expiry_reminders: int = 0,
    enable_expiry_reminder_emails: int = 0,
    expiry_reminder_schedule: str = "30, 7, 1, 0",
) -> dict:
    """Update expiry reminder settings (admin only).

    Validates that an enabled outgoing Email Account exists before enabling email reminders.
    """
    _require_admin()

    if not isinstance(expiry_reminder_schedule, str):
        frappe.throw(_("Invalid reminder schedule format."))

    cleaned_parts = []
    for part in expiry_reminder_schedule.split(","):
        part = part.strip()
        if part.isdigit():
            cleaned_parts.append(str(int(part)))
    normalized_schedule = ", ".join(dict.fromkeys(cleaned_parts)) or "30, 7, 1, 0"

    disable_reminders = 1 if cint(disable_expiry_reminders) else 0
    enable_emails = 1 if cint(enable_expiry_reminder_emails) else 0
    if not disable_reminders and enable_emails and not has_outgoing_email_account():
        frappe.throw(
            _("Please configure an enabled outgoing Email Account before enabling expiry reminder emails.")
        )

    settings = frappe.get_single("Vault Settings")
    settings.disable_expiry_reminders = disable_reminders
    settings.enable_expiry_reminder_emails = enable_emails
    settings.expiry_reminder_schedule = normalized_schedule
    settings.save(ignore_permissions=True)

    return {
        "disable_expiry_reminders": cint(settings.disable_expiry_reminders),
        "enable_expiry_reminder_emails": cint(settings.enable_expiry_reminder_emails),
        "expiry_reminder_schedule": settings.expiry_reminder_schedule,
        "has_outgoing_email": has_outgoing_email_account(),
    }
