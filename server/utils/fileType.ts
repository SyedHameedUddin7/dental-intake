/**
 * Magic-number sniffing for uploads.
 *
 * Both upload endpoints used to accept the `Content-Type` the client put on the
 * multipart part and nothing else. That value is attacker-controlled: it is a
 * claim about the bytes, not a property of them. Curl can send anything.
 *
 * What that was worth per endpoint, stated honestly:
 *
 *  - `/api/voice` forwards the bytes to Deepgram, which bills per request. A
 *    10 MB file of zeroes labelled `audio/webm` passed validation and cost
 *    money to find out it was not audio.
 *  - `insurance-card.post.ts` writes the *declared* type as the object's stored
 *    `contentType`, which is then what the signed URL serves it as. The
 *    allow-list already kept that to three raster image types, so this was not
 *    an XSS hole — `text/html` and `image/svg+xml` were never reachable. What
 *    it did allow was storing arbitrary bytes in the PHI bucket under an image
 *    content type, and serving a broken image to staff later.
 *
 * So: check the bytes, and store the sniffed type rather than the claimed one.
 *
 * This deliberately only understands container signatures. It is a gate, not a
 * parser — nothing here decodes attacker-controlled data.
 */

const ascii = (buf: Uint8Array, start: number, text: string) => {
  if (buf.length < start + text.length) return false
  for (let i = 0; i < text.length; i++) {
    if (buf[start + i] !== text.charCodeAt(i)) return false
  }
  return true
}

const bytes = (buf: Uint8Array, start: number, sig: number[]) => {
  if (buf.length < start + sig.length) return false
  return sig.every((b, i) => buf[start + i] === b)
}

/**
 * The image types the insurance-card bucket accepts, identified from content.
 * Returns null for anything else — including SVG, which is a script-bearing
 * format and is intentionally not supported.
 */
export function sniffImageType(buf: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  // PNG signature, fixed 8 bytes.
  if (bytes(buf, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  // JPEG SOI + first marker. Covers JFIF, Exif and raw JPEG alike.
  if (bytes(buf, 0, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  // WebP is a RIFF container; the form type at offset 8 is what distinguishes
  // it from WAV, which is also RIFF.
  if (ascii(buf, 0, 'RIFF') && ascii(buf, 8, 'WEBP')) return 'image/webp'
  return null
}

/**
 * Audio containers the voice endpoint accepts.
 *
 * Generous on purpose: this runs on whatever `MediaRecorder` produced, and the
 * three browsers disagree — Chrome gives WebM, Firefox Ogg, Safari MP4. Each
 * has an unambiguous container signature, so recognising the container is
 * enough. It does not verify the codec inside; Deepgram does that, and a file
 * that is genuinely a container of the right kind is a legitimate request even
 * if its contents turn out to be unusable.
 */
export function sniffAudioType(buf: Uint8Array): string | null {
  // Matroska/WebM: EBML header.
  if (bytes(buf, 0, [0x1a, 0x45, 0xdf, 0xa3])) return 'audio/webm'
  // Ogg (Opus/Vorbis).
  if (ascii(buf, 0, 'OggS')) return 'audio/ogg'
  // ISO base media (MP4/M4A): `ftyp` box at offset 4.
  if (ascii(buf, 4, 'ftyp')) return 'audio/mp4'
  // RIFF/WAVE — same container family as WebP, distinguished at offset 8.
  if (ascii(buf, 0, 'RIFF') && ascii(buf, 8, 'WAVE')) return 'audio/wav'
  if (ascii(buf, 0, 'fLaC')) return 'audio/flac'
  // MP3: either an ID3v2 tag, or a bare frame sync (11 set bits).
  if (ascii(buf, 0, 'ID3')) return 'audio/mpeg'
  if (buf.length >= 2 && buf[0] === 0xff && (buf[1]! & 0xe0) === 0xe0) return 'audio/mpeg'
  return null
}

/**
 * True when a sniffed type and a declared type describe the same thing.
 *
 * Needed because the two disagree harmlessly all the time: a browser labels a
 * WAV `audio/x-wav` or `audio/wave`, and an MP4 audio recording may arrive as
 * `audio/mp4`, `audio/x-m4a` or even `video/mp4` from the same container. The
 * check that matters is "the bytes are a format we accept" — this only stops a
 * caller claiming PNG while sending a JPEG, which is worth a clear error rather
 * than silently storing it under the wrong type.
 */
export function typesAgree(sniffed: string, declared: string | undefined | null): boolean {
  if (!declared) return true
  const d = declared.split(';')[0]!.trim().toLowerCase()
  const family = (t: string) => {
    if (t === 'audio/x-wav' || t === 'audio/wave' || t === 'audio/wav') return 'wav'
    if (t === 'audio/mp4' || t === 'audio/x-m4a' || t === 'video/mp4' || t === 'audio/aac') return 'mp4'
    if (t === 'audio/mpeg' || t === 'audio/mp3') return 'mpeg'
    return t
  }
  return family(d) === family(sniffed)
}
