export const useProfile = () => {
  const user = useSupabaseUser()
  const profile = useState<{ id: string; role: string; fullName: string } | null>('profile', () => null)
  // An authenticated user with no profiles row (e.g. created before the
  // on_auth_user_created trigger existed). They pass auth but every role-gated
  // page bounces them, so the UI has to say so rather than loop silently.
  const missingProfile = useState<boolean>('profile-missing', () => false)
  const requestFetch = useRequestFetch()

  /**
   * Drop the cached profile.
   *
   * `useState` lives for the lifetime of the tab, not the session, so without
   * this the previous user's role is still in memory when the next one signs
   * in — and the nav renders from it before /api/me answers. Every API call is
   * still checked server-side, so this is about not showing somebody an admin
   * nav they cannot use, rather than about access.
   */
  const clearProfile = () => {
    profile.value = null
    missingProfile.value = false
  }

  const fetchProfile = async () => {
    // `useSupabaseUser()` is the JWT payload in @nuxtjs/supabase v2, so the
    // user id is `sub`. It was reading `.id`, which is always undefined here —
    // the cache check could never match and every call refetched.
    const uid = user.value?.sub
    // Cache hit: same user we already loaded. Otherwise always hit the server,
    // which is the real source of auth (the session cookie), not the client user ref.
    if (uid && profile.value?.id === uid) return profile.value
    try {
      // Explicit generic: without it TypeScript resolves the response from the
      // generated route map and the comparison blows its recursion limit
      // (TS2321), which fails a typecheck while building fine.
      profile.value = await requestFetch<{ id: string; role: string; fullName: string }>('/api/me')
      missingProfile.value = false
    } catch (e) {
      console.error('fetchProfile failed:', e)
      profile.value = null
      // 404 means authenticated but unprovisioned; anything else is a transient
      // failure and must not be reported to the user as a missing account.
      missingProfile.value = (e as { statusCode?: number })?.statusCode === 404
    }
    return profile.value
  }

  // Refetch whenever the authenticated user resolves or switches.
  watch(user, () => { fetchProfile() }, { immediate: true })

  return { profile, missingProfile, fetchProfile, clearProfile }
}