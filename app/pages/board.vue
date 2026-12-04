<script setup lang="ts">
import type { BoardVisit, VisitStatus } from '#shared/schemas/visit'
import { PRACTICE_TIME_ZONE, practiceDateStr } from '#shared/dates'

definePageMeta({ roles: ['admin', 'front_desk', 'dentist'] })

const supabase = useSupabaseClient()
const { profile } = useProfile()

// "Today" on the practice's calendar, so SSR (UTC on Vercel) and the browser
// agree — see the practice-timezone helpers in #shared/dates.
const today = practiceDateStr()
const selectedDate = ref(today)

// useFetch re-runs automatically when the `date` query ref changes.
// Forward the session cookie so the authed endpoint resolves during SSR (plain
// useFetch doesn't), giving a populated board on first paint rather than only
// after the first realtime refresh.
const { data: visits, error, refresh } = await useFetch<BoardVisit[]>('/api/visits', {
  query: { date: selectedDate },
  headers: useRequestHeaders(['cookie']),
})

const live = ref(false)
const isToday = computed(() => selectedDate.value === today)
const isDentist = computed(() => profile.value?.role === 'dentist')
// Checking an expected patient in is a front-desk action, same as on the
// schedule page — a dentist works the board once people have arrived.
const canCheckIn = computed(() => ['admin', 'front_desk'].includes(profile.value?.role ?? ''))

const columns: {
  key: VisitStatus
  label: string
  icon: string
  color: 'info' | 'warning' | 'success' | 'neutral'
  iconClass: string
}[] = [
  { key: 'scheduled', label: 'Expected', icon: 'i-lucide-clock', color: 'neutral', iconClass: 'text-muted' },
  { key: 'checked_in', label: 'Checked in', icon: 'i-lucide-user-check', color: 'info', iconClass: 'text-info' },
  { key: 'in_progress', label: 'In progress', icon: 'i-lucide-loader', color: 'warning', iconClass: 'text-warning' },
  { key: 'done', label: 'Done', icon: 'i-lucide-check-circle-2', color: 'success', iconClass: 'text-success' },
]

function byStatus(status: VisitStatus) {
  const rows = (visits.value ?? []).filter((v) => v.status === status)
  // Arrivals read newest-first, as they did before. People still expected read
  // in appointment order, so the next one through the door is at the top.
  if (status !== 'scheduled') return rows
  return [...rows].sort((a, b) => (a.scheduledAt ?? '').localeCompare(b.scheduledAt ?? ''))
}

// Expected patients are placed by appointment time; everyone else by arrival.
function cardTime(v: BoardVisit) {
  return v.status === 'scheduled' ? fmtTime(v.scheduledAt) : fmtTime(v.checkedInAt)
}

function initials(v: BoardVisit) {
  return `${v.patientFirstName[0] ?? ''}${v.patientLastName[0] ?? ''}`.toUpperCase()
}

function fmtTime(iso: string | null) {
  if (!iso) return ''
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: PRACTICE_TIME_ZONE })
}

async function setStatus(id: string, status: VisitStatus) {
  await $fetch(`/api/visits/${id}`, { method: 'PATCH', body: { status } })
  // The realtime event will trigger a refresh across all screens; refresh
  // locally too so this screen updates instantly even if the event is slow.
  await refresh()
}

// Subscribe to visit changes and refresh the board live (client only).
let channel: ReturnType<typeof supabase.channel> | null = null
onMounted(() => {
  channel = supabase
    .channel('visits-board')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'visits' }, () => {
      refresh()
    })
    .subscribe((status) => {
      live.value = status === 'SUBSCRIBED'
    })
})
onUnmounted(() => {
  if (channel) supabase.removeChannel(channel)
})
</script>

<template>
  <div>
    <div class="flex flex-wrap items-center gap-3 mb-6">
      <div>
        <h1 class="text-xl font-semibold text-highlighted">Status board</h1>
        <p class="text-sm text-muted">
          {{ isDentist ? 'Your patients and the available pool' : 'Live view of the floor' }}
        </p>
      </div>

      <div class="ml-auto flex items-center gap-2">
        <!-- Icon-only control: the calendar glyph is decoration, not a name. -->
        <UInput
          v-model="selectedDate"
          type="date"
          icon="i-lucide-calendar"
          aria-label="Show the board for this date"
        />
        <UButton
          v-if="!isToday"
          label="Today"
          color="neutral"
          variant="subtle"
          size="sm"
          @click="selectedDate = today"
        />
        <UBadge
          :color="live ? 'success' : 'neutral'"
          variant="subtle"
          :icon="live ? 'i-lucide-radio' : 'i-lucide-loader-circle'"
        >
          {{ live ? 'Live' : 'Connecting…' }}
        </UBadge>
      </div>
    </div>

    <FetchFailed
      v-if="error"
      :error="error"
      what="the board"
      :retry="refresh"
      class="mb-4"
    />

    <!--
      Columns are hidden entirely on a failed fetch rather than shown empty.
      Four columns reading "No patients" is indistinguishable from a quiet
      morning, and on a status board that distinction is the whole point.
    -->
    <div v-else class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
      <section v-for="col in columns" :key="col.key" class="flex flex-col">
        <div class="flex items-center gap-2 mb-3">
          <UIcon :name="col.icon" class="size-4" :class="col.iconClass" />
          <h2 class="font-medium text-highlighted">{{ col.label }}</h2>
          <UBadge :color="col.color" variant="subtle" size="sm">{{ byStatus(col.key).length }}</UBadge>
        </div>

        <div class="flex flex-col gap-3">
          <p
            v-if="!byStatus(col.key).length"
            class="text-sm text-dimmed border border-dashed border-default rounded-lg p-4 text-center"
          >
            No patients
          </p>

          <UCard
            v-for="v in byStatus(col.key)"
            :key="v.id"
            variant="subtle"
            :ui="{ body: 'p-3 sm:p-3' }"
          >
            <div class="flex items-start gap-3">
              <UAvatar :text="initials(v)" size="sm" :color="col.color" />
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2">
                  <NuxtLink
                    :to="`/patients/${v.patientId}`"
                    class="font-medium text-highlighted truncate hover:text-primary hover:underline"
                  >
                    {{ v.patientFirstName }} {{ v.patientLastName }}
                  </NuxtLink>
                  <span class="ml-auto text-xs text-muted whitespace-nowrap">{{ cardTime(v) }}</span>
                </div>
                <p v-if="v.status === 'scheduled'" class="text-xs text-dimmed mt-0.5">{{ v.durationMinutes }} min</p>
                <p v-if="v.reason" class="text-sm text-muted line-clamp-2 mt-0.5">{{ v.reason }}</p>
                <UBadge
                  v-if="v.providerName"
                  color="neutral"
                  variant="subtle"
                  size="sm"
                  icon="i-lucide-stethoscope"
                  class="mt-2"
                >
                  {{ v.providerName }}
                </UBadge>
              </div>
            </div>

            <div class="flex gap-2 mt-3">
              <UButton
                v-if="v.status === 'scheduled' && canCheckIn"
                label="Check in"
                icon="i-lucide-user-check"
                color="primary"
                variant="soft"
                size="xs"
                @click="setStatus(v.id, 'checked_in')"
              />
              <UButton
                v-if="v.status === 'checked_in'"
                label="Start"
                icon="i-lucide-play"
                color="primary"
                variant="soft"
                size="xs"
                @click="setStatus(v.id, 'in_progress')"
              />
              <UButton
                v-if="v.status === 'in_progress'"
                label="Complete"
                icon="i-lucide-check"
                color="success"
                variant="soft"
                size="xs"
                @click="setStatus(v.id, 'done')"
              />
              <UButton
                v-if="v.status !== 'done'"
                label="No show"
                icon="i-lucide-user-x"
                color="error"
                variant="ghost"
                size="xs"
                @click="setStatus(v.id, 'no_show')"
              />
            </div>
          </UCard>
        </div>
      </section>
    </div>
  </div>
</template>
