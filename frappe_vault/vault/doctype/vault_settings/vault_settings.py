"""Vault Settings DocType controller."""

import re

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import cint

MAX_REMINDER_DAYS = 3650


def has_outgoing_email_account() -> bool:
    """Return True if at least one outgoing Email Account is enabled."""
    return bool(frappe.db.exists("Email Account", {"enable_outgoing": 1}))


def parse_schedule_tokens(raw_schedule: str | None) -> list[int]:
    """Parse and validate comma-separated ASCII non-negative reminder day offsets (0..3650)."""
    if not raw_schedule or not isinstance(raw_schedule, str):
        return []
    milestones = []
    seen = set()
    for part in raw_schedule.split(","):
        token = part.strip()
        if not token:
            continue
        if not re.fullmatch(r"[0-9]+", token):
            frappe.throw(_("Invalid reminder schedule value: {0}").format(token))
        days = int(token)
        if days > MAX_REMINDER_DAYS:
            frappe.throw(
                _("Reminder offset {0} exceeds maximum allowed days ({1}).").format(days, MAX_REMINDER_DAYS)
            )
        if days not in seen:
            seen.add(days)
            milestones.append(days)
    return sorted(milestones, reverse=True)


class VaultSettings(Document):
    """App-wide settings for Frappe Vault."""

    def onload(self):
        """Ensure settings docstatus is 0 (Editable/Saveable)."""
        if self.docstatus != 0:
            frappe.db.set_single_value("Vault Settings", "docstatus", 0)
            self.docstatus = 0

    def validate(self):
        """Validate reminder schedule and outgoing email setup."""
        if self.expiry_reminder_schedule:
            parsed = parse_schedule_tokens(self.expiry_reminder_schedule)
            self.expiry_reminder_schedule = ", ".join(str(d) for d in parsed)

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
