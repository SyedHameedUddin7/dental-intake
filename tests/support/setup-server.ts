/**
 * Runs before any test module is imported, which is the whole point: the
 * handlers reach `server/db`, and that module reads DATABASE_URL *at import
 * time* and throws if it is missing. Pointing it at the disposable container
 * has to happen first.
 */
import {
  createError, defineEventHandler, getQuery, getRouterParam,
  readBody, readMultipartFormData, setResponseHeader, setResponseStatus,
} from 'h3'
import { assertDisposable } from './db-guard'

// Unit tests touch no database and must keep running without Docker, so an
// absent TEST_DATABASE_URL is not an error here. The integration tests import
// tests/support/db, which does refuse to run without it.
if (process.env.TEST_DATABASE_URL) {
  // Overwrite rather than default: if a developer has a real DATABASE_URL in
  // their shell, the handlers must still never see it.
  process.env.DATABASE_URL = assertDisposable(process.env.TEST_DATABASE_URL)
} else {
  delete process.env.DATABASE_URL
}

// Nuxt/Nitro auto-imports h3's helpers as globals. Tests import the handler
// files directly, with no Nitro around them, so the same helpers are provided
// here — the real ones from h3, not reimplementations.
Object.assign(globalThis, {
  createError, defineEventHandler, getQuery, getRouterParam,
  readBody, readMultipartFormData, setResponseHeader, setResponseStatus,
})
