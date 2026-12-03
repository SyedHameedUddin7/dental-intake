import { describe, expect, it } from 'vitest'
import { sniffAudioType, sniffImageType, typesAgree } from '../../server/utils/fileType'

/** Build a buffer from a byte prefix, padded so length checks are not what passes. */
const withPrefix = (prefix: number[], total = 64) => {
  const b = new Uint8Array(total)
  b.set(prefix, 0)
  return b
}
const fromAscii = (text: string, total = 64) =>
  withPrefix([...text].map((c) => c.charCodeAt(0)), total)

// Minimal real container headers. Synthetic bytes — nothing here is a real
// recording or a real card image.
const PNG = withPrefix([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const JPEG = withPrefix([0xff, 0xd8, 0xff, 0xe0])
const WEBP = (() => {
  const b = fromAscii('RIFF')
  b.set([...'WEBP'].map((c) => c.charCodeAt(0)), 8)
  return b
})()
const WAV = (() => {
  const b = fromAscii('RIFF')
  b.set([...'WAVE'].map((c) => c.charCodeAt(0)), 8)
  return b
})()
const WEBM = withPrefix([0x1a, 0x45, 0xdf, 0xa3])
const OGG = fromAscii('OggS')
const MP4 = (() => {
  const b = new Uint8Array(64)
  b.set([...'ftyp'].map((c) => c.charCodeAt(0)), 4)
  return b
})()
const FLAC = fromAscii('fLaC')
const MP3_ID3 = fromAscii('ID3')
const MP3_SYNC = withPrefix([0xff, 0xfb])

describe('sniffImageType', () => {
  it.each([
    ['PNG', PNG, 'image/png'],
    ['JPEG', JPEG, 'image/jpeg'],
    ['WebP', WEBP, 'image/webp'],
  ])('recognises %s', (_name, buf, expected) => {
    expect(sniffImageType(buf)).toBe(expected)
  })

  it('rejects SVG, which is a script-bearing format', () => {
    expect(sniffImageType(fromAscii('<svg xmlns="http://www.w3.org/2000/svg">'))).toBeNull()
  })

  it('rejects HTML dressed up as an image', () => {
    expect(sniffImageType(fromAscii('<!DOCTYPE html><script>alert(1)</script>'))).toBeNull()
  })

  it('rejects a PDF, a ZIP and plain zeroes', () => {
    expect(sniffImageType(fromAscii('%PDF-1.7'))).toBeNull()
    expect(sniffImageType(withPrefix([0x50, 0x4b, 0x03, 0x04]))).toBeNull()
    expect(sniffImageType(new Uint8Array(64))).toBeNull()
  })

  it('does not confuse a WAV with a WebP — both are RIFF', () => {
    // The two differ only at offset 8. Checking the first four bytes alone
    // would accept an audio file as a card image.
    expect(sniffImageType(WAV)).toBeNull()
    expect(sniffImageType(WEBP)).toBe('image/webp')
  })

  it('does not read past the end of a short buffer', () => {
    for (const n of [0, 1, 2, 3, 4, 7, 8, 11]) {
      expect(() => sniffImageType(new Uint8Array(n))).not.toThrow()
      expect(() => sniffImageType(PNG.slice(0, n))).not.toThrow()
    }
    // A truncated PNG signature is not a PNG.
    expect(sniffImageType(PNG.slice(0, 7))).toBeNull()
  })
})

describe('sniffAudioType', () => {
  it.each([
    ['WebM (Chrome)', WEBM, 'audio/webm'],
    ['Ogg (Firefox)', OGG, 'audio/ogg'],
    ['MP4 (Safari)', MP4, 'audio/mp4'],
    ['WAV', WAV, 'audio/wav'],
    ['FLAC', FLAC, 'audio/flac'],
    ['MP3 with ID3 tag', MP3_ID3, 'audio/mpeg'],
    ['MP3 bare frame sync', MP3_SYNC, 'audio/mpeg'],
  ])('recognises %s', (_name, buf, expected) => {
    expect(sniffAudioType(buf)).toBe(expected)
  })

  it('covers what every browser MediaRecorder actually produces', () => {
    // intake.vue constructs `new MediaRecorder(stream)` with no options, so the
    // container is whatever the browser picks. If any of these stopped being
    // recognised, the voice demo would break on that browser.
    expect(sniffAudioType(WEBM)).not.toBeNull() // Chrome / Edge
    expect(sniffAudioType(OGG)).not.toBeNull() // Firefox
    expect(sniffAudioType(MP4)).not.toBeNull() // Safari
  })

  it('rejects a payload that is not audio', () => {
    expect(sniffAudioType(new Uint8Array(64))).toBeNull()
    expect(sniffAudioType(fromAscii('%PDF-1.7'))).toBeNull()
    expect(sniffAudioType(PNG)).toBeNull()
  })

  it('does not confuse a WebP with a WAV', () => {
    expect(sniffAudioType(WEBP)).toBeNull()
  })

  it('does not read past the end of a short buffer', () => {
    for (const n of [0, 1, 2, 3, 4, 7, 8, 11]) {
      expect(() => sniffAudioType(new Uint8Array(n))).not.toThrow()
    }
  })
})

describe('typesAgree', () => {
  it('accepts an absent declared type rather than guessing', () => {
    expect(typesAgree('image/png', undefined)).toBe(true)
    expect(typesAgree('image/png', null)).toBe(true)
  })

  it('ignores parameters and case on the declared type', () => {
    expect(typesAgree('audio/webm', 'audio/webm;codecs=opus')).toBe(true)
    expect(typesAgree('image/png', 'IMAGE/PNG')).toBe(true)
  })

  it.each([
    ['audio/wav', 'audio/x-wav'],
    ['audio/wav', 'audio/wave'],
    ['audio/mp4', 'audio/x-m4a'],
    ['audio/mp4', 'video/mp4'],
    ['audio/mpeg', 'audio/mp3'],
  ])('treats %s and %s as the same container', (sniffed, declared) => {
    expect(typesAgree(sniffed, declared)).toBe(true)
  })

  it('catches a genuine mismatch', () => {
    expect(typesAgree('image/jpeg', 'image/png')).toBe(false)
    expect(typesAgree('audio/webm', 'audio/ogg')).toBe(false)
  })
})
