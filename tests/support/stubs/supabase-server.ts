/**
 * Stands in for `#supabase/server`, the only Nuxt-module import the handlers
 * make. It is the *auth boundary* and nothing else: the stub decides who the
 * caller is, exactly as a verified JWT would, and every line of authorisation
 * after that — the profile lookup, the role check, the SQL — is the real code
 * running against the real schema.
 *
 * Stubbing deeper would be stubbing the thing under test.
 */
export type TestClaims = { sub: string } | null

let current: TestClaims = null

/** Act as this user for subsequent requests. `null` = unauthenticated. */
export function actAs(userId: string | null) {
  current = userId ? { sub: userId } : null
}

/**
 * Signature mirrors the real `serverSupabaseUser(event)`. The event is ignored
 * — this stub decides identity directly — but the parameter has to be there,
 * or every handler that passes one fails to type-check against the stub.
 */
export async function serverSupabaseUser(_event?: unknown) {
  return current
}
