import { z } from 'zod'

// --- Upload limits ---
//
// The audio is forwarded to Deepgram, which charges by the minute and has no
// idea what the practice intended to send. Without a cap, one oversized upload
// is a bill and a tied-up request; these bound both. The browser records short
// intake clips, so a minute or two of speech is the real working range.
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024 // 10 MB — a few minutes of compressed speech

// What MediaRecorder actually produces across browsers, plus the common
// uploads. Checked case-insensitively and without the `;codecs=` suffix, which
// Chrome appends ('audio/webm;codecs=opus').
export const ALLOWED_AUDIO_TYPES = [
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/mpeg',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/flac',
]

/** True if a multipart part's Content-Type is an accepted audio format. */
export function isAllowedAudioType(contentType: string | undefined | null) {
  if (!contentType) return false
  const base = contentType.split(';')[0]!.trim().toLowerCase()
  return ALLOWED_AUDIO_TYPES.includes(base)
}

// Structured medical fields extracted from a spoken intake transcript.
// Mirrors the medical-history portion of the intake form so results can
// prefill it directly.
export const voiceExtractionSchema = z.object({
  allergies: z.array(z.string()),
  conditions: z.array(z.string()),
  medications: z.array(z.string()),
  symptoms: z.string(),
})

export const voiceResultSchema = z.object({
  transcript: z.string(),
  fields: voiceExtractionSchema,
})

export type VoiceExtraction = z.infer<typeof voiceExtractionSchema>
export type VoiceResult = z.infer<typeof voiceResultSchema>
