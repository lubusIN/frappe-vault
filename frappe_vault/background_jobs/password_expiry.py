"""Daily password expiry and secret expiry reminder checks."""

import frappe
from frappe import _
from frappe.utils import add_days, cint, date_diff, escape_html, get_url, today


def check_password_expiry():
    """Send notifications for passwords older than policy threshold and secrets nearing expiry."""
    threshold_days = frappe.db.get_single_value("Vault Settings", "max_password_age_days") or 90

    threshold_date = add_days(today(), -int(threshold_days))
    old_passwords = frappe.get_all(
        "Vault Secret",
        filters={"secret_type": "Password", "password_last_changed": ("<", threshold_date)},
        fields=["name", "title", "owner", "password_last_changed"],
    )

    by_owner = {}
    for s in old_passwords:
        by_owner.setdefault(s.owner, []).append(s)

    for owner, secrets in by_owner.items():
        if owner == "Administrator":
            continue
        try:
            frappe.get_doc(
                {
                    "doctype": "Notification Log",
                    "subject": _("Password Update Reminder"),
                    "email_content": _("You have {0} password(s) that need rotation.").format(len(secrets)),
                    "for_user": owner,
                    "type": "Alert",
                    "document_type": "Vault Secret",
                    "document_name": secrets[0].name,
                }
            ).insert(ignore_permissions=True)
        except Exception as e:
            frappe.log_error(f"Password expiry notification failed for {owner}: {e}", "Vault")

    check_secret_expiry_reminders()


def get_expiry_recipients(secret_doc) -> list[str]:
    """Return unique enabled user emails who should receive an expiry reminder for a secret.

    Includes:
    - The secret owner
    - Users with active direct shares on the secret or its folder/ancestor folders (if cascaded)
    - Users in roles with active role shares (excluding users with a revoked role override)
    """
    recipients = set()
    if secret_doc.owner and secret_doc.owner != "Guest":
        recipients.add(secret_doc.owner)

    direct_folder = secret_doc.folder or ""
    ancestor_folders = []
    if direct_folder:
        try:
            from frappe.utils.nestedset import get_ancestors_of

            ancestor_folders = get_ancestors_of("Vault Folder", direct_folder)
        except Exception as e:
            frappe.log_error(f"Failed to resolve folder ancestors for secret {secret_doc.name}: {e}", "Vault")
            return None

    if not ancestor_folders:
        ancestor_folders = [""]

    active_shares = frappe.db.sql(
        """
        SELECT share_type, user, frappe_role, is_role_override
        FROM `tabVault Share`
        WHERE is_revoked = 0
          AND (expires_on IS NULL OR expires_on > NOW())
          AND (
              (shared_doctype = 'Vault Secret' AND shared_name = %s)
              OR (shared_doctype = 'Vault Folder' AND shared_name = %s)
              OR (shared_doctype = 'Vault Folder' AND shared_name IN %s AND cascade_permissions = 1)
          )
        """,
        (secret_doc.name, direct_folder, tuple(ancestor_folders)),
        as_dict=True,
    )

    revoked_overrides = set(
        frappe.db.sql_list(
            """
            SELECT user FROM `tabVault Share`
            WHERE share_type = 'User'
              AND is_role_override = 1
              AND is_revoked = 1
              AND (
                  (shared_doctype = 'Vault Secret' AND shared_name = %s)
                  OR (shared_doctype = 'Vault Folder' AND shared_name = %s)
                  OR (shared_doctype = 'Vault Folder' AND shared_name IN %s AND cascade_permissions = 1)
              )
            """,
            (secret_doc.name, direct_folder, tuple(ancestor_folders)),
        )
    )

    for share in active_shares:
        if share.share_type == "User" and share.user:
            recipients.add(share.user)
        elif share.share_type == "Role" and share.frappe_role:
            role_users = frappe.get_all(
                "Has Role",
                filters={"role": share.frappe_role, "parenttype": "User"},
                pluck="parent",
            )
            for u in role_users:
                if u not in revoked_overrides:
                    recipients.add(u)

    if not recipients:
        return []

    enabled_users = frappe.get_all(
        "User",
        filters={"name": ["in", list(recipients)], "enabled": 1},
        pluck="name",
    )
    return [
        u for u in enabled_users if frappe.has_permission("Vault Secret", "read", secret_doc.name, user=u)
    ]


def _send_expiry_reminder(
    secret_doc,
    recipients: list[str],
    days_remaining: int,
    send_in_app: bool = True,
    send_email: bool = True,
    milestone: int | None = None,
) -> dict:
    """Send in-app notification and email reminder for a secret nearing expiry.

    Returns delivery status so callers can safely retry only failed channels/milestones.
    """
    if days_remaining < 0:
        status_text = _("expired {0} day(s) ago").format(abs(days_remaining))
        subject = _("Vault Secret Expired: {0}").format(secret_doc.title)
    elif days_remaining == 0:
        status_text = _("expires today")
        subject = _("Vault Secret Expires Today: {0}").format(secret_doc.title)
    else:
        status_text = _("expires in {0} day(s)").format(days_remaining)
        subject = _("Vault Secret Expiring Soon: {0}").format(secret_doc.title)

    from frappe_vault.vault.doctype.vault_invitation.vault_invitation import _strip_dev_port

    secret_url = _strip_dev_port(get_url(f"/vault/secrets/{secret_doc.name}"))

    secret_type = secret_doc.secret_type or "Secret"
    message = _(
        "<p>Your {0} <strong>{1}</strong> ({2}) {3} (expiry date: <strong>{4}</strong>).</p>"
        '<p><a href="{5}">Open in Frappe Vault</a> to rotate or update it.</p>'
    ).format(
        escape_html(str(secret_type)),
        escape_html(str(secret_doc.title or "")),
        escape_html(str(secret_doc.name or "")),
        escape_html(str(status_text)),
        escape_html(str(secret_doc.expires_on)),
        escape_html(secret_url),
    )

    dedup_marker = (
        f"<!-- expiry:{secret_doc.expires_on}:m{milestone if milestone is not None else days_remaining} -->"
    )
    notification_content = f"{message}\n{dedup_marker}"

    dedup_marker = (
        f"<!-- expiry:{secret_doc.expires_on}:m{milestone if milestone is not None else days_remaining} -->"
    )
    notification_content = f"{message}\n{dedup_marker}"

    in_app_ok = True
    if send_in_app:
        for user in recipients:
            if frappe.db.exists(
                "Notification Log",
                {
                    "document_type": "Vault Secret",
                    "document_name": secret_doc.name,
                    "for_user": user,
                    "email_content": ["like", f"%{dedup_marker}%"],
                },
            ):
                continue
            try:
                frappe.get_doc(
                    {
                        "doctype": "Notification Log",
                        "subject": subject,
                        "email_content": notification_content,
                        "for_user": user,
                        "type": "Alert",
                        "document_type": "Vault Secret",
                        "document_name": secret_doc.name,
                    }
                ).insert(ignore_permissions=True)
                frappe.publish_realtime(
                    "vault_notification",
                    {"for_user": user},
                    user=user,
                    after_commit=True,
                )
            except Exception as e:
                in_app_ok = False
                frappe.log_error(
                    f"Expiry notification log failed for {user} ({secret_doc.name}): {e}", "Vault"
                )

    email_ok = True
    if (
        in_app_ok
        and send_email
        and cint(frappe.db.get_single_value("Vault Settings", "enable_expiry_reminder_emails"))
    ):
        resolved_emails = frappe.get_all(
            "User",
            filters={"name": ["in", list(recipients)], "enabled": 1},
            pluck="email",
        )
        email_recipients = sorted({e for e in resolved_emails if e and "@" in e})
        if email_recipients:
            try:
                from frappe.utils import formataddr

                account = frappe.db.get_value(
                    "Email Account",
                    {"default_outgoing": 1, "enable_outgoing": 1},
                    ["name", "email_id"],
                    as_dict=True,
                ) or frappe.db.get_value(
                    "Email Account",
                    {"enable_outgoing": 1},
                    ["name", "email_id"],
                    as_dict=True,
                )
                sender = formataddr((account.name, account.email_id)) if account else None
                frappe.sendmail(
                    sender=sender,
                    recipients=email_recipients,
                    subject=subject,
                    message=message,
                    now=True,
                )
            except Exception as e:
                email_ok = False
                frappe.log_error(f"Expiry reminder email failed for {secret_doc.name}: {e}", "Vault")

    return {"in_app_ok": in_app_ok, "email_ok": email_ok}


def parse_reminder_milestones() -> list[int]:
    """Return sorted descending list of reminder milestone days before expiry (e.g. [30, 7, 1, 0])."""
    import re

    from frappe_vault.vault.doctype.vault_settings.vault_settings import MAX_REMINDER_DAYS

    raw_schedule = frappe.db.get_single_value("Vault Settings", "expiry_reminder_schedule")
    milestones = set()

    if raw_schedule and isinstance(raw_schedule, str):
        for part in raw_schedule.split(","):
            token = part.strip()
            if not re.fullmatch(r"[0-9]+", token):
                continue
            try:
                days = int(token)
            except ValueError:
                continue
            if 0 <= days <= MAX_REMINDER_DAYS:
                milestones.add(days)

    if not milestones:
        fallback_days = frappe.db.get_single_value("Vault Settings", "expiry_reminder_days")
        if cint(fallback_days) > 0:
            cap = min(cint(fallback_days), MAX_REMINDER_DAYS)
            milestones = {cap, 7, 1, 0}
            milestones = {m for m in milestones if m <= cap}
        else:
            milestones = {30, 7, 1, 0}

    return sorted(milestones, reverse=True)


def check_secret_expiry_reminders():
    """Send multi-stage email and in-app reminders (e.g. 30d, 7d, 1d, 0d) before expires_on."""
    if cint(frappe.db.get_single_value("Vault Settings", "disable_expiry_reminders")):
        return

    milestones = parse_reminder_milestones()
    if not milestones:
        return

    max_days = max(milestones)
    current_date = today()
    cutoff_date = add_days(current_date, max_days)

    expiring_secrets = frappe.get_all(
        "Vault Secret",
        filters=[
            ["expires_on", "is", "set"],
            ["expires_on", "<=", cutoff_date],
        ],
        fields=[
            "name",
            "title",
            "secret_type",
            "owner",
            "folder",
            "expires_on",
            "expiry_reminder_sent_for",
            "expiry_reminder_milestones",
        ],
    )

    for secret in expiring_secrets:
        # Reload current expiry, folder & milestone state to avoid acting on stale snapshot data
        fresh = frappe.db.get_value(
            "Vault Secret",
            secret.name,
            ["folder", "expires_on", "expiry_reminder_sent_for", "expiry_reminder_milestones"],
            as_dict=True,
        )
        if not fresh or not fresh.expires_on:
            continue
        secret.folder = fresh.folder
        secret.expires_on = fresh.expires_on
        secret.expiry_reminder_sent_for = fresh.expiry_reminder_sent_for
        secret.expiry_reminder_milestones = fresh.expiry_reminder_milestones

        days_remaining = date_diff(secret.expires_on, current_date)
        reached = [m for m in milestones if days_remaining <= m]
        if not reached:
            continue

        # Reset sent milestones when expires_on changes to a new date
        same_date = secret.expiry_reminder_sent_for and str(secret.expiry_reminder_sent_for) == str(
            secret.expires_on
        )
        sent_milestones = set()
        if same_date and secret.expiry_reminder_milestones:
            for part in str(secret.expiry_reminder_milestones).split(","):
                part = part.strip()
                if part.isdigit():
                    sent_milestones.add(int(part))

        # Most urgent reached milestone (smallest number of days)
        target_milestone = min(reached)
        if target_milestone in sent_milestones:
            continue

        recipients = get_expiry_recipients(secret)
        if not recipients:
            continue

        delivery = _send_expiry_reminder(secret, recipients, days_remaining, milestone=target_milestone)
        if not (delivery.get("in_app_ok") and delivery.get("email_ok")):
            continue

        # Mark all reached milestones as sent only if expires_on has not changed concurrently
        updated_sent = sorted(sent_milestones | set(reached), reverse=True)
        frappe.db.sql(
            """
            UPDATE `tabVault Secret`
            SET expiry_reminder_sent_for = %s,
                expiry_reminder_milestones = %s
            WHERE name = %s AND expires_on = %s
            """,
            (
                secret.expires_on,
                ",".join(str(m) for m in updated_sent),
                secret.name,
                secret.expires_on,
            ),
        )
