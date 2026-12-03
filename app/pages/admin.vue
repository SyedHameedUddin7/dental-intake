<script setup lang="ts">
import { z } from 'zod'
import { createStaffSchema, type StaffMember, type StaffRole } from '#shared/schemas/staff'
import {
  WEEKDAYS,
  WEEKDAY_LABEL,
  minuteOptions,
  type ProviderHours,
} from '#shared/schemas/providerHours'
import { CLINIC_CLOSE_HOUR, CLINIC_OPEN_HOUR, clinicHoursLabel } from '#shared/schemas/appointment'

definePageMeta({ roles: ['admin'] })

const { data: staff, refresh } = await useFetch<StaffMember[]>('/api/staff')

const roleOptions: { label: string; value: StaffRole }[] = [
  { label: 'Dentist', value: 'dentist' },
  { label: 'Front desk', value: 'front_desk' },
  { label: 'Admin', value: 'admin' },
]
const roleColor: Record<StaffRole, 'primary' | 'info' | 'success'> = {
  admin: 'primary',
  front_desk: 'info',
  dentist: 'success',
}
const roleLabel: Record<StaffRole, string> = {
  admin: 'Admin',
  front_desk: 'Front desk',
  dentist: 'Dentist',
}

const form = reactive<{ fullName: string; email: string; role: StaffRole; password: string }>({
  fullName: '',
  email: '',
  role: 'dentist',
  password: '',
})
const errors = ref<Record<string, string[] | undefined>>({})
const submitError = ref('')
const submitting = ref(false)
// The temp password we just created, shown once so the admin can share it.
const created = ref<{ email: string; password: string } | null>(null)

// Two-click delete: first click arms, second click confirms.
const pendingDeleteId = ref<string | null>(null)
const deletingId = ref<string | null>(null)

async function deleteStaff(id: string) {
  deletingId.value = id
  submitError.value = ''
  try {
    await $fetch(`/api/staff/${id}`, { method: 'DELETE' })
    await refresh()
  } catch (e: any) {
    submitError.value = e?.data?.statusMessage || e?.statusMessage || 'Could not delete staff'
  } finally {
    deletingId.value = null
    pendingDeleteId.value = null
  }
}

function generatePassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'
  let out = ''
  for (let i = 0; i < 10; i++) out += chars[Math.floor(Math.random() * chars.length)]
  form.password = `${out}!`
}

// --- Per-dentist working hours ---
const { data: hours, refresh: refreshHours } = await useFetch<ProviderHours[]>('/api/provider-hours')

const timeItems = minuteOptions()
type DayDraft = { enabled: boolean; startMinute: number; endMinute: number }

// Seeded for all seven days up front so every v-model below has a real target
// from the first render.
const week = reactive<Record<number, DayDraft>>(
  Object.fromEntries(
    WEEKDAYS.map((d) => [
      d.value,
      { enabled: false, startMinute: CLINIC_OPEN_HOUR * 60, endMinute: CLINIC_CLOSE_HOUR * 60 },
    ]),
  ),
)

const selectedProvider = ref<string>('')
const providerItems = computed(() =>
  (hours.value ?? []).map((h) => ({ label: h.fullName, value: h.providerId })),
)
const selectedHours = computed(
  () => (hours.value ?? []).find((h) => h.providerId === selectedProvider.value) ?? null,
)
const isConfigured = computed(() => (selectedHours.value?.days.length ?? 0) > 0)

const savingHours = ref(false)
const hoursError = ref('')
const hoursSaved = ref(false)

// Pull the selected dentist's stored week into the editable draft. A weekday
// with no stored row is simply a day they do not work.
function loadWeek() {
  const h = selectedHours.value
  for (const d of WEEKDAYS) {
    const row = h?.days.find((x) => x.weekday === d.value)
    const draft = week[d.value]!
    draft.enabled = !!row
    draft.startMinute = row?.startMinute ?? CLINIC_OPEN_HOUR * 60
    draft.endMinute = row?.endMinute ?? CLINIC_CLOSE_HOUR * 60
  }
}

watch(
  [hours, selectedProvider],
  () => {
    if (!selectedProvider.value && hours.value?.length) {
      selectedProvider.value = hours.value[0]!.providerId
      return
    }
    loadWeek()
  },
  { immediate: true },
)

// Clearing the banners belongs to switching dentist, not to reloading the
// draft — saving refreshes the list, and that must not wipe its own success
// message on the way back through loadWeek().
watch(selectedProvider, () => {
  hoursSaved.value = false
  hoursError.value = ''
})

async function saveHours() {
  if (!selectedProvider.value) return
  hoursError.value = ''
  hoursSaved.value = false

  const days = WEEKDAYS.filter((d) => week[d.value]!.enabled).map((d) => ({
    weekday: d.value,
    startMinute: week[d.value]!.startMinute,
    endMinute: week[d.value]!.endMinute,
  }))
  const bad = days.find((d) => d.endMinute <= d.startMinute)
  if (bad) {
    hoursError.value = `${WEEKDAY_LABEL[bad.weekday]}: the end time must be after the start time`
    return
  }

  savingHours.value = true
  try {
    await $fetch(`/api/provider-hours/${selectedProvider.value}`, { method: 'PUT', body: { days } })
    await refreshHours()
    hoursSaved.value = true
  } catch (e: any) {
    hoursError.value = e?.data?.statusMessage || e?.statusMessage || 'Could not save working hours'
  } finally {
    savingHours.value = false
  }
}

// Clearing every day removes the dentist's hours entirely, which puts them back
// on the practice-wide window rather than making them unbookable.
function clearWeek() {
  for (const d of WEEKDAYS) week[d.value]!.enabled = false
}

async function submit() {
  submitError.value = ''
  const parsed = createStaffSchema.safeParse({ ...form })
  if (!parsed.success) {
    errors.value = z.flattenError(parsed.error).fieldErrors
    return
  }
  errors.value = {}
  submitting.value = true
  try {
    await $fetch('/api/staff', { method: 'POST', body: parsed.data })
    created.value = { email: form.email, password: form.password }
    Object.assign(form, { fullName: '', email: '', role: 'dentist', password: '' })
    await refresh()
  } catch (e: any) {
    errors.value = e?.data?.data?.fieldErrors ?? {}
    submitError.value = e?.data?.statusMessage || e?.statusMessage || 'Could not create staff'
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <div class="max-w-3xl mx-auto flex flex-col gap-4">
    <div class="flex items-center gap-3">
      <div>
        <h1 class="text-xl font-semibold text-highlighted">Staff</h1>
        <p class="text-sm text-muted">Create logins for dentists, front desk and admins.</p>
      </div>
      <UButton to="/audit" icon="i-lucide-scroll-text" label="Audit log" color="neutral" variant="subtle" size="sm" class="ml-auto" />
    </div>

    <!-- Just-created credentials, shown once -->
    <UAlert
      v-if="created"
      color="success"
      variant="subtle"
      icon="i-lucide-check-circle-2"
      title="Login created"
      :close="{ onClick: () => (created = null) }"
    >
      <template #description>
        Share these credentials with the new staff member — the password won't be shown again.
        <div class="mt-2 flex flex-col gap-1 font-mono text-sm">
          <span>Email: <strong>{{ created.email }}</strong></span>
          <span>Password: <strong>{{ created.password }}</strong></span>
        </div>
      </template>
    </UAlert>

    <!-- Add staff -->
    <UCard>
      <h2 class="font-medium text-highlighted mb-3">Add staff</h2>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <UFormField label="Full name" :error="errors.fullName?.[0]">
          <UInput v-model="form.fullName" placeholder="Dr. Sam Patel" class="w-full" />
        </UFormField>
        <UFormField label="Email" :error="errors.email?.[0]">
          <UInput v-model="form.email" type="email" placeholder="sam@clinic.test" class="w-full" />
        </UFormField>
        <UFormField label="Role" :error="errors.role?.[0]">
          <USelect v-model="form.role" :items="roleOptions" class="w-full" />
        </UFormField>
        <UFormField label="Temporary password" :error="errors.password?.[0]">
          <div class="flex gap-2">
            <UInput v-model="form.password" class="flex-1" placeholder="At least 8 characters" />
            <UButton
              icon="i-lucide-dice-5"
              color="neutral"
              variant="subtle"
              aria-label="Generate password"
              @click="generatePassword"
            />
          </div>
        </UFormField>
      </div>

      <UAlert v-if="submitError" class="mt-3" color="error" variant="subtle" icon="i-lucide-triangle-alert" :title="submitError" />

      <div class="flex justify-end mt-4">
        <UButton icon="i-lucide-user-plus" :loading="submitting" label="Create login" @click="submit" />
      </div>
    </UCard>

    <!-- Existing staff -->
    <UCard>
      <h2 class="font-medium text-highlighted mb-3">Existing staff ({{ staff?.length ?? 0 }})</h2>
      <div class="divide-y divide-default">
        <div v-for="s in staff" :key="s.id" class="flex items-center gap-3 py-2">
          <UAvatar :text="s.fullName.slice(0, 2).toUpperCase()" size="sm" :color="roleColor[s.role]" />
          <div class="min-w-0">
            <p class="font-medium text-highlighted truncate">{{ s.fullName }}</p>
            <p class="text-sm text-muted truncate">{{ s.email }}</p>
          </div>
          <UBadge :color="roleColor[s.role]" variant="subtle" class="ml-auto">{{ roleLabel[s.role] }}</UBadge>

          <!-- Admin accounts are protected; only dentists and front desk can be removed. -->
          <div v-if="s.role !== 'admin'" class="w-24 flex justify-end">
            <template v-if="pendingDeleteId === s.id">
              <UButton
                label="Delete"
                color="error"
                variant="soft"
                size="xs"
                :loading="deletingId === s.id"
                @click="deleteStaff(s.id)"
              />
              <UButton
                icon="i-lucide-x"
                color="neutral"
                variant="ghost"
                size="xs"
                aria-label="Cancel"
                @click="pendingDeleteId = null"
              />
            </template>
            <UButton
              v-else
              icon="i-lucide-trash-2"
              color="error"
              variant="ghost"
              size="xs"
              aria-label="Delete staff member"
              @click="pendingDeleteId = s.id"
            />
          </div>
          <div v-else class="w-24" />
        </div>
        <p v-if="!staff?.length" class="text-sm text-dimmed py-3">No staff yet.</p>
      </div>
    </UCard>

    <!-- Per-dentist working hours -->
    <UCard>
      <h2 class="font-medium text-highlighted">Working hours</h2>
      <p class="text-sm text-muted mb-3">
        When each dentist can be booked. A dentist with nothing set here stays bookable across the
        practice-wide window ({{ clinicHoursLabel() }}), every day.
      </p>

      <div v-if="providerItems.length">
        <UFormField label="Dentist">
          <USelect
            v-model="selectedProvider"
            :items="providerItems"
            class="w-full sm:w-64"
            aria-label="Dentist whose working hours to edit"
          />
        </UFormField>

        <UAlert
          v-if="!isConfigured"
          class="mt-3"
          color="info"
          variant="subtle"
          icon="i-lucide-info"
          :title="`No hours set — bookable ${clinicHoursLabel()}, any day`"
        />

        <div class="mt-3 divide-y divide-default">
          <div v-for="d in WEEKDAYS" :key="d.value" class="flex flex-wrap items-center gap-3 py-2">
            <USwitch v-model="week[d.value]!.enabled" :aria-label="`Works ${d.label}`" />
            <span
              class="w-24 text-sm"
              :class="week[d.value]!.enabled ? 'text-highlighted' : 'text-dimmed'"
            >{{ d.label }}</span>

            <!--
              Labelled per day, like the switch above. Visually the weekday is
              read from the text beside them, but a screen reader moving
              control to control gets no such context: without these, seven
              rows produce fourteen unnamed comboboxes with no way to tell
              Monday's start from Friday's end.
            -->
            <template v-if="week[d.value]!.enabled">
              <USelect
                v-model="week[d.value]!.startMinute"
                :items="timeItems"
                size="sm"
                class="w-28"
                :aria-label="`${d.label} start time`"
              />
              <span class="text-sm text-muted" aria-hidden="true">to</span>
              <USelect
                v-model="week[d.value]!.endMinute"
                :items="timeItems"
                size="sm"
                class="w-28"
                :aria-label="`${d.label} end time`"
              />
            </template>
            <span v-else class="text-sm text-dimmed">Not working</span>
          </div>
        </div>

        <UAlert
          v-if="hoursError"
          class="mt-3"
          color="error"
          variant="subtle"
          icon="i-lucide-triangle-alert"
          :title="hoursError"
        />
        <UAlert
          v-if="hoursSaved"
          class="mt-3"
          color="success"
          variant="subtle"
          icon="i-lucide-check-circle-2"
          title="Working hours saved"
        />

        <div class="flex justify-end gap-2 mt-4">
          <UButton label="Clear all days" color="neutral" variant="ghost" size="sm" @click="clearWeek" />
          <UButton icon="i-lucide-save" label="Save hours" :loading="savingHours" @click="saveHours" />
        </div>
      </div>
      <p v-else class="text-sm text-dimmed">No dentists yet — create one above first.</p>
    </UCard>
  </div>
</template>
