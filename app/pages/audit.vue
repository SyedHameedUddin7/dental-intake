<script setup lang="ts">
import type { AuditEntry, AuditActionType, AuditPage } from '#shared/schemas/audit'
import { PRACTICE_TIME_ZONE } from '#shared/dates'

definePageMeta({ roles: ['admin'] })

// 'all' sentinels — reka-ui's Select rejects empty-string option values.
const actionFilter = ref<'all' | AuditActionType>('all')
const entityFilter = ref<'all' | string>('all')

const actionItems = [
  { label: 'All actions', value: 'all' },
  { label: 'View', value: 'view' },
  { label: 'Create', value: 'create' },
  { label: 'Update', value: 'update' },
  { label: 'Delete', value: 'delete' },
]
const entityItems = [
  { label: 'All records', value: 'all' },
  { label: 'Patient', value: 'patient' },
  { label: 'Visit', value: 'visit' },
  { label: 'Staff', value: 'staff' },
]

const query = computed(() => ({
  action: actionFilter.value === 'all' ? '' : actionFilter.value,
  entityType: entityFilter.value === 'all' ? '' : entityFilter.value,
}))
// First page, server-rendered. Reactive `query`, so changing a filter re-runs
// this automatically — which must also discard anything already paged in.
const { data: firstPage, error, refresh } = await useFetch<AuditPage>('/api/audit', {
  query,
  headers: useRequestHeaders(['cookie']),
})

// Pages fetched by "Load more", appended to the first.
const more = ref<AuditEntry[]>([])
const cursor = ref<string | null>(null)
const loadingMore = ref(false)
const loadError = ref('')

watch(firstPage, (p) => {
  // A filter changed: the old cursor points into a different result set.
  more.value = []
  loadError.value = ''
  cursor.value = p?.nextCursor ?? null
}, { immediate: true })

const entries = computed<AuditEntry[]>(() => [...(firstPage.value?.entries ?? []), ...more.value])

async function loadMore() {
  if (!cursor.value || loadingMore.value) return
  loadingMore.value = true
  loadError.value = ''
  try {
    // Explicit generic: $fetch on a generated route map can overflow
    // TypeScript's recursion limit (TS2321).
    const next = await $fetch<AuditPage>('/api/audit', {
      query: { ...query.value, cursor: cursor.value },
    })
    more.value.push(...next.entries)
    cursor.value = next.nextCursor
  } catch {
    loadError.value = 'Could not load more entries.'
  } finally {
    loadingMore.value = false
  }
}

const actionMeta: Record<AuditActionType, { color: 'neutral' | 'success' | 'info' | 'error'; icon: string }> = {
  view: { color: 'neutral', icon: 'i-lucide-eye' },
  create: { color: 'success', icon: 'i-lucide-plus' },
  update: { color: 'info', icon: 'i-lucide-pencil' },
  delete: { color: 'error', icon: 'i-lucide-trash-2' },
}

function fmt(iso: string) {
  // Rendered during SSR too, where the process runs in UTC on Vercel. Without
  // an explicit zone the server and the browser disagree by the UTC offset.
  return new Date(iso).toLocaleString([], {
    dateStyle: 'medium', timeStyle: 'short', timeZone: PRACTICE_TIME_ZONE,
  })
}
function detail(e: AuditEntry) {
  if (!e.metadata) return ''
  return Object.entries(e.metadata)
    .map(([k, v]) => `${k}: ${v}`)
    .join(' · ')
}
</script>

<template>
  <div class="max-w-4xl mx-auto flex flex-col gap-4">
    <div class="flex flex-wrap items-center gap-3">
      <div>
        <h1 class="text-xl font-semibold text-highlighted">Audit log</h1>
        <p class="text-sm text-muted">Who viewed or changed records, and when.</p>
      </div>
      <div class="ml-auto flex items-center gap-2">
        <!--
          Toolbar filters with no visible label: sighted users read the current
          value ("All records" / "All actions"), a screen reader otherwise gets
          two unnamed comboboxes side by side.
        -->
        <USelect
          v-model="entityFilter"
          :items="entityItems"
          size="sm"
          class="w-36"
          aria-label="Filter by record type"
        />
        <USelect
          v-model="actionFilter"
          :items="actionItems"
          size="sm"
          class="w-36"
          aria-label="Filter by action"
        />
      </div>
    </div>

    <FetchFailed v-if="error" :error="error" what="the audit log" :retry="refresh" />

    <UCard v-else>
      <div class="divide-y divide-default">
        <div v-for="e in entries" :key="e.id" class="flex items-center gap-3 py-2.5 text-sm">
          <UBadge :color="actionMeta[e.action].color" :icon="actionMeta[e.action].icon" variant="subtle" size="sm" class="capitalize">
            {{ e.action }}
          </UBadge>
          <span class="text-highlighted">{{ e.entityType }}</span>
          <span class="text-muted truncate hidden sm:inline">{{ detail(e) }}</span>
          <div class="ml-auto text-right whitespace-nowrap">
            <p class="text-highlighted">{{ e.actorName ?? 'Unknown' }}</p>
            <p class="text-xs text-muted">{{ fmt(e.createdAt) }}</p>
          </div>
        </div>
        <p v-if="!entries.length" class="text-sm text-dimmed py-6 text-center">No audit entries.</p>
      </div>

      <template v-if="cursor || loadError" #footer>
        <UAlert
          v-if="loadError"
          color="error"
          variant="subtle"
          icon="i-lucide-triangle-alert"
          :description="loadError"
          class="mb-3"
        />
        <div class="flex items-center justify-between gap-3">
          <p class="text-xs text-muted">Showing {{ entries.length }} entries, newest first.</p>
          <UButton
            v-if="cursor"
            size="sm"
            variant="subtle"
            icon="i-lucide-chevron-down"
            :loading="loadingMore"
            @click="loadMore"
          >
            Load more
          </UButton>
        </div>
      </template>
    </UCard>
  </div>
</template>
