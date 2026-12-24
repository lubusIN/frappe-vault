<template>
  <div class="flex flex-col h-full p-4 rounded-r-lg">
    <div class="px-4 py-3">
      <h2 class="text-xl font-semibold text-ink-gray-9 mb-1">Expiry Reminders</h2>
      <p class="text-sm text-ink-gray-5">
        Control in-app and email notifications for secrets with an expiry date.
      </p>
    </div>

    <div v-if="!loaded && settingsResource.loading" class="px-4 py-8 text-sm text-ink-gray-5">
      Loading settings...
    </div>

    <div v-else-if="!loaded && loadError" class="px-4 py-8 space-y-3">
      <p class="text-sm text-ink-red-3">{{ loadError }}</p>
      <Button
        variant="outline"
        size="sm"
        label="Retry"
        @click="settingsResource.fetch()"
      />
    </div>

    <div v-else-if="loaded" class="flex-1 overflow-y-auto px-4 mt-4 space-y-6">
      <!-- Outgoing Email Status -->
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-3 border-b border-outline-gray-1">
        <div class="space-y-1">
          <div class="flex items-center gap-2">
            <span class="text-sm font-medium text-ink-gray-9">Outgoing Email</span>
            <Badge
              variant="subtle"
              size="sm"
              :theme="form.has_outgoing_email ? 'green' : 'orange'"
            >
              {{ form.has_outgoing_email ? 'Configured' : 'Not Configured' }}
            </Badge>
          </div>
          <p class="text-xs text-ink-gray-5">
            {{
              form.has_outgoing_email
                ? 'An enabled outgoing Email Account is available for expiry reminder emails.'
                : 'Configure and enable an outgoing Email Account before turning on email reminders.'
            }}
          </p>
        </div>
        <Button
          v-if="!form.has_outgoing_email"
          variant="outline"
          size="sm"
          label="Configure Email"
          @click="emit('navigateTo', 'Accounts')"
        />
      </div>

      <!-- In-App Reminders Toggle -->
      <div class="flex items-center justify-between gap-4 py-2">
        <div class="space-y-0.5">
          <label class="text-sm font-medium text-ink-gray-9">In-App Expiry Reminders</label>
          <p class="text-xs text-ink-gray-5">
            Create Vault notifications for owners and shared users as secrets approach expiry.
          </p>
        </div>
        <Switch v-model="inAppEnabled" aria-label="In-App Expiry Reminders" :disabled="saveResource.loading" />
      </div>

      <!-- Email Reminders Toggle -->
      <div class="flex items-center justify-between gap-4 py-2 border-t border-outline-gray-1 pt-5">
        <div class="space-y-0.5">
          <label class="text-sm font-medium text-ink-gray-9">Email Expiry Reminders</label>
          <p class="text-xs text-ink-gray-5">
            Off by default. Sends reminder emails alongside in-app alerts when an outgoing account is enabled.
          </p>
        </div>
        <Switch
          v-model="emailEnabled"
          aria-label="Email Expiry Reminders"
          :disabled="saveResource.loading || !inAppEnabled || (!form.has_outgoing_email && !emailEnabled)"
        />
      </div>

      <!-- Reminder Schedule -->
      <div class="border-t border-outline-gray-1 pt-5 max-w-sm">
        <FormControl
          v-model="form.expiry_reminder_schedule"
          label="Reminder Schedule (days before expiry)"
          type="text"
          placeholder="30, 7, 1, 0"
          description="Comma-separated days before expiry (e.g. 30, 7, 1, 0 for 1 month, 1 week, 1 day, and expiry day)."
          :disabled="saveResource.loading || !inAppEnabled"
        />
      </div>

      <div class="pt-2">
        <Button
          variant="solid"
          label="Save Changes"
          :loading="saveResource.loading"
          @click="handleSave"
        />
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, computed, onMounted } from 'vue'
import { createResource, Button, Badge, Switch, FormControl, toast } from 'frappe-ui'

const emit = defineEmits(['navigateTo'])

const loaded = ref(false)
const loadError = ref('')
const form = reactive({
  disable_expiry_reminders: 0,
  enable_expiry_reminder_emails: 0,
  expiry_reminder_schedule: '30, 7, 1, 0',
  has_outgoing_email: false,
})

const inAppEnabled = computed({
  get: () => !form.disable_expiry_reminders,
  set: (val) => {
    form.disable_expiry_reminders = val ? 0 : 1
  },
})

const emailEnabled = computed({
  get: () => Boolean(form.enable_expiry_reminder_emails),
  set: (val) => {
    if (val && !form.has_outgoing_email) {
      toast.error('Please configure an outgoing Email Account first.')
      return
    }
    form.enable_expiry_reminder_emails = val ? 1 : 0
  },
})

function applyResponse(data) {
  if (!data) return
  form.disable_expiry_reminders = data.disable_expiry_reminders ? 1 : 0
  form.enable_expiry_reminder_emails = data.enable_expiry_reminder_emails ? 1 : 0
  form.expiry_reminder_schedule = data.expiry_reminder_schedule || '30, 7, 1, 0'
  form.has_outgoing_email = Boolean(data.has_outgoing_email)
  loadError.value = ''
  loaded.value = true
}

const settingsResource = createResource({
  url: 'frappe_vault.api.settings.get_expiry_reminder_settings',
  onSuccess: applyResponse,
  onError: (err) => {
    const msg = err.messages?.[0] || err.message || 'Failed to load expiry reminder settings'
    loadError.value = msg
    toast.error(msg)
  },
})

const saveResource = createResource({
  url: 'frappe_vault.api.settings.update_expiry_reminder_settings',
  onSuccess: (data) => {
    applyResponse(data)
    toast.success('Expiry reminder settings saved')
  },
  onError: (err) => {
    toast.error(err.messages?.[0] || err.message || 'Failed to save expiry reminder settings')
  },
})

function handleSave() {
  if (!loaded.value) {
    toast.error('Please wait until settings finish loading before saving.')
    return
  }
  if (!form.disable_expiry_reminders && form.enable_expiry_reminder_emails && !form.has_outgoing_email) {
    toast.error('Please configure an outgoing Email Account before enabling email reminders.')
    return
  }
  saveResource.submit({
    disable_expiry_reminders: form.disable_expiry_reminders,
    enable_expiry_reminder_emails: form.enable_expiry_reminder_emails,
    expiry_reminder_schedule: form.expiry_reminder_schedule,
  })
}

onMounted(() => {
  settingsResource.fetch()
})
</script>
