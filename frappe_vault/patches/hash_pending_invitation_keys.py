"""One-time migration patch to hash existing pending Vault Invitation keys."""

import re

import frappe

from frappe_vault.vault.doctype.vault_invitation.vault_invitation import hash_invitation_key

_SHA256_HEX_RE = re.compile(r"^[0-9a-f]{64}$")


def execute():
    """Hash any pending Vault Invitation rows that still store plaintext keys."""
    if not frappe.db.table_exists("Vault Invitation"):
        return

    pending = frappe.get_all(
        "Vault Invitation",
        filters={"status": "Pending", "key": ["is", "set"]},
        fields=["name", "key"],
    )
    for row in pending:
        raw_key = str(row.key or "")
        if not raw_key or _SHA256_HEX_RE.fullmatch(raw_key):
            continue
        frappe.db.set_value(
            "Vault Invitation",
            row.name,
            "key",
            hash_invitation_key(raw_key),
            update_modified=False,
        )
