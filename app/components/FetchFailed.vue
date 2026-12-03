<script setup lang="ts">
import { fetchErrorMessage, isRetryable, type FetchErrorLike } from '#shared/fetchError'

/**
 * Shown in place of a list when its fetch failed.
 *
 * Exists because the alternative is worse than ugly: none of the list pages
 * captured `error` from `useFetch`, so a failed request left `data` as `null`
 * and the page fell through to its empty state. The recalls page announced
 * "No patients are due for recall" when the server was unreachable — a
 * reassuring message that was not merely unhelpful but the opposite of true,
 * and front-desk staff had no way to tell the difference.
 *
 * So an empty state must only ever mean "the server answered, and the answer
 * was nothing".
 */
const props = defineProps<{
  /** The `error` ref from useFetch. */
  error: unknown
  /** What could not be loaded, e.g. "the recall list". Used in the message. */
  what?: string
  /** Pass `refresh` from useFetch to offer a retry. */
  retry?: () => unknown
}>()

const retrying = ref(false)

// The wording lives in #shared/fetchError so it can be unit tested, and so a
// toast elsewhere describes the same failure the same way.
const description = computed(() => fetchErrorMessage(props.error as FetchErrorLike))
const title = computed(() => `Could not load ${props.what ?? 'this'}`)

// A 403 will not fix itself; offering "Try again" there is a lie with a button
// on it.
const canRetry = computed(() => Boolean(props.retry) && isRetryable(props.error as FetchErrorLike))

async function onRetry() {
  if (!props.retry || retrying.value) return
  retrying.value = true
  try { await props.retry() } finally { retrying.value = false }
}
</script>

<template>
  <UAlert
    color="error"
    variant="subtle"
    icon="i-lucide-triangle-alert"
    :title="title"
    :description="description"
  >
    <template v-if="canRetry" #actions>
      <UButton
        color="error"
        variant="soft"
        size="xs"
        icon="i-lucide-rotate-cw"
        :loading="retrying"
        @click="onRetry"
      >
        Try again
      </UButton>
    </template>
  </UAlert>
</template>
