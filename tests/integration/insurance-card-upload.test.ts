/**
 * Upload validation on the insurance-card endpoint.
 *
 * The card goes into a private bucket and is served back through a signed URL
 * with the content type the upload was stored under. That type used to be the
 * one the caller declared, which is a claim about the bytes rather than a
 * property of them.
 *
 * Every assertion here is a rejection, and every rejection happens before
 * `ensureInsuranceBucket()` is reached — so none of this needs
 * SUPABASE_SECRET_KEY or a Storage bucket. If a test here started requiring
 * one, a validation check would have moved too late.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import cardHandler from '../../server/api/patients/[id]/insurance-card.post'
import { MAX_CARD_BYTES } from '../../server/utils/storage'
import { callHandler } from '../support/api'
import { actAs } from '../support/stubs/supabase-server'
import { closeDb, makePatient, makeProfile, resetTables } from '../support/db'

let frontDesk = ''
let patientId = ''

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const JPEG_MAGIC = [0xff, 0xd8, 0xff, 0xe0]

/** `n` bytes beginning with the given signature. Synthetic — not a real card. */
const withMagic = (magic: number[], n = 1024) => {
  const b = new Uint8Array(n)
  b.set(magic, 0)
  return b
}

const postCard = (data: Uint8Array, type: string, filename = 'card.png') =>
  callHandler(cardHandler, {
    route: '/api/patients/:id/insurance-card',
    path: `/api/patients/${patientId}/insurance-card`,
    method: 'post',
    file: { field: 'file', filename, type, data },
  })

beforeAll(async () => {
  await resetTables()
  frontDesk = await makeProfile('front_desk', 'Test Front Desk')
  patientId = await makePatient('Synthetic', 'Cardholder')
})

beforeEach(() => actAs(frontDesk))

afterAll(closeDb)

describe('POST /api/patients/:id/insurance-card — upload validation', () => {
  it('400s when no file part is present', async () => {
    const res = await callHandler(cardHandler, {
      route: '/api/patients/:id/insurance-card',
      path: `/api/patients/${patientId}/insurance-card`,
      method: 'post',
    })
    expect(res.status).toBe(400)
    expect(res.statusMessage).toBe('No file uploaded')
  })

  it('413s on an image over the size cap', async () => {
    const res = await postCard(withMagic(PNG_MAGIC, MAX_CARD_BYTES + 1), 'image/png')
    expect(res.status).toBe(413)
    expect(res.statusMessage).toMatch(/under 5 MB/i)
  })

  it('checks size before format, so a huge junk upload is not sniffed first', async () => {
    const res = await postCard(new Uint8Array(MAX_CARD_BYTES + 1), 'application/pdf')
    expect(res.status).toBe(413)
  })

  it.each([
    ['image/svg+xml', 'SVG can carry script'],
    ['application/pdf', 'not an image'],
    ['text/html', 'not an image'],
  ])('415s on a declared type of %s (%s)', async (type) => {
    const res = await postCard(withMagic(PNG_MAGIC), type)
    expect(res.status).toBe(415)
  })

  it('415s when the bytes are not an image at all, whatever the label says', async () => {
    // The gap this closes: an allowed type on the part header was previously
    // the whole check, so arbitrary bytes landed in the PHI bucket stored as
    // image/png.
    const res = await postCard(new Uint8Array(2048), 'image/png')
    expect(res.status).toBe(415)
    expect(res.statusMessage).toMatch(/not a PNG, JPEG or WebP image/i)
  })

  it('415s on an SVG payload smuggled under an allowed type', async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>')
    const res = await postCard(svg, 'image/png', 'card.png')
    expect(res.status).toBe(415)
  })

  it('415s when the bytes are a real image, but not the one declared', async () => {
    const res = await postCard(withMagic(JPEG_MAGIC), 'image/png')
    expect(res.status).toBe(415)
    expect(res.statusMessage).toMatch(/image\/jpeg.*image\/png/)
  })

  it('does not treat a WAV as a WebP, though both are RIFF containers', async () => {
    const wav = new Uint8Array(1024)
    wav.set([...'RIFF'].map((c) => c.charCodeAt(0)), 0)
    wav.set([...'WAVE'].map((c) => c.charCodeAt(0)), 8)
    const res = await postCard(wav, 'image/webp', 'card.webp')
    expect(res.status).toBe(415)
  })

  it.each([
    ['PNG', PNG_MAGIC, 'image/png'],
    ['JPEG', JPEG_MAGIC, 'image/jpeg'],
  ])('lets a genuine %s through validation', async (_name, magic, type) => {
    // Gets past every check and fails later for want of Storage credentials,
    // which is the proof it was not rejected as invalid.
    const res = await postCard(withMagic(magic), type)
    expect(res.status).not.toBe(400)
    expect(res.status).not.toBe(413)
    expect(res.status).not.toBe(415)
  })
})
