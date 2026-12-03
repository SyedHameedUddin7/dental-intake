/**
 * The two endpoints that spend money on every call.
 *
 * Deepgram bills by audio minute and Groq by token, so the interesting
 * assertions are the ones that stop a request BEFORE either is reached: an
 * oversized or wrong-format upload, and a caller who has used up their quota.
 * None of these tests needs an API key, which is the point — if any of them
 * started requiring one, a validation check would have moved too late.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import voiceHandler from '../../server/api/voice.post'
import summaryHandler from '../../server/api/summaries.post'
import { MAX_AUDIO_BYTES } from '#shared/schemas/voice'
import { SUMMARY_LIMIT, VOICE_LIMIT, _reset } from '../../server/utils/rateLimit'
import { callHandler } from '../support/api'
import { actAs } from '../support/stubs/supabase-server'
import { closeDb, makeProfile, resetTables } from '../support/db'

let frontDesk = ''
let dentist = ''

/** A buffer of `n` bytes that is not any recognisable format. */
const bytes = (n: number) => new Uint8Array(n)

/**
 * `n` bytes that begin with a real WebM/EBML header, so the upload is what it
 * claims to be. The handler sniffs the container now, so a zero-filled buffer
 * is no longer a stand-in for a recording — which is the point of the check.
 */
const webm = (n: number) => {
  const b = new Uint8Array(n)
  b.set([0x1a, 0x45, 0xdf, 0xa3], 0)
  return b
}

const postAudio = (data: Uint8Array, type: string) =>
  callHandler(voiceHandler, {
    route: '/api/voice', method: 'post',
    file: { field: 'audio', filename: 'clip.webm', type, data },
  })

beforeAll(async () => {
  await resetTables()
  frontDesk = await makeProfile('front_desk', 'Test Front Desk')
  dentist = await makeProfile('dentist', 'Dr Test')
})

beforeEach(() => {
  _reset()
  actAs(frontDesk)
})

afterAll(closeDb)

describe('POST /api/voice — upload validation', () => {
  it('400s when no audio part is present', async () => {
    const res = await callHandler(voiceHandler, { route: '/api/voice', method: 'post' })
    expect(res.status).toBe(400)
    expect(res.statusMessage).toBe('No audio uploaded')
  })

  it('413s on a recording over the size cap', async () => {
    const res = await postAudio(bytes(MAX_AUDIO_BYTES + 1), 'audio/webm')
    expect(res.status).toBe(413)
    expect(res.statusMessage).toMatch(/too large/i)
  })

  it('accepts a recording exactly at the cap (off-by-one guard)', async () => {
    // Reaches the Deepgram call and fails there for want of a key — which is
    // the proof that it got PAST validation. A 413 here would be the bug.
    const res = await postAudio(webm(MAX_AUDIO_BYTES), 'audio/webm')
    expect(res.status).not.toBe(413)
    expect(res.status).not.toBe(415)
  })

  it.each([
    ['video/mp4', 'video dressed as a recording'],
    ['application/octet-stream', 'an unlabelled blob'],
    ['text/html', 'not media at all'],
  ])('415s on %s (%s)', async (type) => {
    const res = await postAudio(bytes(1024), type)
    expect(res.status).toBe(415)
  })

  it('accepts the codecs suffix Chrome appends', async () => {
    const res = await postAudio(webm(1024), 'audio/webm;codecs=opus')
    expect(res.status).not.toBe(415)
  })

  it('415s on a payload that is labelled audio but is not', async () => {
    // The declared type is attacker-controlled. Deepgram bills per request, so
    // a blob of zeroes called audio/webm used to cost money to reject.
    const res = await postAudio(bytes(4096), 'audio/webm')
    expect(res.status).toBe(415)
    expect(res.statusMessage).toMatch(/not a recognisable audio recording/i)
  })

  it('415s when the bytes are audio but a different container than declared', async () => {
    const ogg = new Uint8Array(1024)
    ogg.set([...'OggS'].map((c) => c.charCodeAt(0)), 0)
    const res = await postAudio(ogg, 'audio/webm')
    expect(res.status).toBe(415)
    expect(res.statusMessage).toMatch(/audio\/ogg.*audio\/webm/)
  })

  it.each([
    ['Chrome', [0x1a, 0x45, 0xdf, 0xa3], 'audio/webm'],
    ['Firefox', [...'OggS'].map((c) => c.charCodeAt(0)), 'audio/ogg'],
  ])('still accepts what %s records', async (_browser, magic, type) => {
    // Guards against the content check being tightened into something that
    // breaks a real browser. Safari's MP4 has its magic at offset 4 and is
    // covered in the unit tests.
    const b = new Uint8Array(1024)
    b.set(magic, 0)
    const res = await postAudio(b, type)
    expect(res.status).not.toBe(415)
  })

  it('rejects an oversized upload before looking at its format', async () => {
    // Size is the cheaper check and the one that matters for cost; a huge
    // wrong-format upload must not be read as audio first.
    const res = await postAudio(bytes(MAX_AUDIO_BYTES + 1), 'video/mp4')
    expect(res.status).toBe(413)
  })
})

describe('POST /api/voice — rate limiting', () => {
  it('429s once the quota is spent, with a Retry-After the client can use', async () => {
    for (let i = 0; i < VOICE_LIMIT.limit; i++) {
      const res = await postAudio(bytes(64), 'audio/webm')
      expect(res.status).not.toBe(429)
    }
    const blocked = await postAudio(bytes(64), 'audio/webm')
    expect(blocked.status).toBe(429)
    expect(blocked.statusMessage).toMatch(/wait \d+s/)
  })

  it('limits per user, not globally — one busy workstation cannot block the practice', async () => {
    const other = await makeProfile('front_desk', 'Second Desk')
    for (let i = 0; i < VOICE_LIMIT.limit + 1; i++) await postAudio(bytes(64), 'audio/webm')
    expect((await postAudio(bytes(64), 'audio/webm')).status).toBe(429)

    actAs(other)
    expect((await postAudio(bytes(64), 'audio/webm')).status).not.toBe(429)
  })

  it('does not let an unauthorised caller consume a real user\'s quota', async () => {
    actAs(dentist) // dentists cannot record intake
    for (let i = 0; i < VOICE_LIMIT.limit + 5; i++) {
      expect((await postAudio(bytes(64), 'audio/webm')).status).toBe(403)
    }
    // The front desk's allowance is untouched.
    actAs(frontDesk)
    expect((await postAudio(bytes(64), 'audio/webm')).status).not.toBe(429)
  })
})

describe('POST /api/summaries — rate limiting', () => {
  const summarize = () =>
    callHandler(summaryHandler, {
      route: '/api/summaries', method: 'post',
      body: { intakeId: '00000000-0000-4000-8000-00000000beef' },
    })

  it('429s once the quota is spent', async () => {
    actAs(dentist)
    for (let i = 0; i < SUMMARY_LIMIT.limit; i++) {
      // 404 — the intake does not exist. What matters is that it is not a 429.
      expect((await summarize()).status).not.toBe(429)
    }
    expect((await summarize()).status).toBe(429)
  })

  it('keeps the voice and summary quotas separate', async () => {
    actAs(dentist)
    for (let i = 0; i < SUMMARY_LIMIT.limit + 1; i++) await summarize()
    expect((await summarize()).status).toBe(429)

    // An admin can do both; spending one allowance must not spend the other.
    const admin = await makeProfile('admin', 'Test Admin')
    actAs(admin)
    for (let i = 0; i < SUMMARY_LIMIT.limit + 1; i++) await summarize()
    expect((await summarize()).status).toBe(429)
    expect((await postAudio(bytes(64), 'audio/webm')).status).not.toBe(429)
  })
})
