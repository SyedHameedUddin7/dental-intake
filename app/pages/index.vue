<script setup lang="ts">
const user = useSupabaseUser()
const supabase = useSupabaseClient()
const { profile, missingProfile, fetchProfile, clearProfile } = useProfile()
await fetchProfile()

// Staff land on the board rather than on a menu they would click through every
// time. Done after fetchProfile so the decision is made on the server's answer,
// not on a half-loaded client state, and during setup so SSR redirects outright
// instead of painting this page first.
//
// Anyone WITHOUT a profile falls through to the alert below, which is the whole
// reason this page still exists: they are authenticated but unprovisioned, and
// every role-gated page would bounce them straight back here.
if (profile.value) {
  // `replace` so the back button does not land on a page that redirects again.
  await navigateTo('/board', { replace: true })
}

async function signOut() {
  await supabase.auth.signOut()
  clearProfile()
  navigateTo('/login')
}

const canIntake = computed(() => profile.value?.role === 'admin' || profile.value?.role === 'front_desk')

const cards = computed(() => {
  const items = [
    {
      title: 'Status board',
      description: 'Live view of checked-in, in-progress and completed visits.',
      icon: 'i-lucide-layout-dashboard',
      to: '/board',
      show: true,
    },
    {
      title: 'New intake',
      description: 'Register a patient, capture medical history, check them in.',
      icon: 'i-lucide-clipboard-plus',
      to: '/intake',
      show: canIntake.value,
    },
    {
      title: 'Admin',
      description: 'Manage the practice.',
      icon: 'i-lucide-shield',
      to: '/admin',
      show: profile.value?.role === 'admin',
    },
  ]
  return items.filter((i) => i.show)
})
</script>

<template>
  <div>
    <div class="mb-6">
      <h1 class="text-2xl font-semibold text-highlighted">Welcome back</h1>
      <p class="text-muted">{{ user?.email }}</p>
    </div>

    <UAlert
      v-if="missingProfile"
      color="warning"
      variant="subtle"
      icon="i-lucide-user-x"
      title="This account has no staff profile"
      description="You are signed in, but no role has been assigned to this login, so none of the practice pages will open. Ask an administrator to create your staff record from Admin → Staff."
      class="mb-6"
    >
      <template #actions>
        <UButton color="neutral" variant="outline" size="sm" label="Sign out" @click="signOut" />
      </template>
    </UAlert>

    <div v-else class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
      <UCard
        v-for="card in cards"
        :key="card.to"
        class="hover:ring-primary transition cursor-pointer"
        @click="navigateTo(card.to)"
      >
        <div class="flex items-start gap-3">
          <div class="rounded-lg bg-primary/10 p-2">
            <UIcon :name="card.icon" class="size-5 text-primary" />
          </div>
          <div>
            <h2 class="font-medium text-highlighted">{{ card.title }}</h2>
            <p class="text-sm text-muted mt-1">{{ card.description }}</p>
          </div>
        </div>
      </UCard>
    </div>
  </div>
</template>
