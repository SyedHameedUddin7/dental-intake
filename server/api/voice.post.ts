import { eq } from 'drizzle-orm'
import { db } from '../db'
import { profiles } from '../db/schema'
import {
  ALLOWED_AUDIO_TYPES, MAX_AUDIO_BYTES, isAllowedAudioType,
  voiceExtractionSchema, type VoiceResult,
} from '#shared/schemas/voice'
import { getDeepgram, DEEPGRAM_MODEL } from '../utils/deepgram'
import { getGroq, GROQ_MODEL } from '../utils/groq'
import { VOICE_LIMIT, check } from '../utils/rateLimit'
import { serverSupabaseUser } from '#supabase/server'

const CAN_CREATE = ['admin', 'front_desk']

const STRUCTURE_PROMPT = `You extract structured medical intake data from a patient's spoken transcript for a dental office.

From the transcript, pull ONLY what the patient actually stated. Do not invent or infer beyond what was said.

Respond with ONLY a JSON object of this exact shape:
{
  "allergies": ["..."],
  "conditions": ["..."],
  "medications": ["..."],
  "symptoms": "<the patient's reported symptoms / reason for visit as a short sentence, or empty string>"
}
Arrays may be empty. Do not include any text outside the JSON.`

export default defineEventHandler(async (event) => {
  const claims = await serverSupabaseUser(event)
  const userId = claims?.sub
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })

  const [profile] = await db
    .select({ role: profiles.role })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1)
  if (!profile) throw createError({ statusCode: 404, statusMessage: 'Profile not found' })
  if (!CAN_CREATE.includes(profile.role)) {
    throw createError({ statusCode: 403, statusMessage: 'Forbidden' })
  }

  // Rate limit AFTER the role check, so an unauthorised caller cannot consume
  // an authorised user's quota, and keyed by user rather than IP: a practice
  // sits behind one NAT address, and limiting the whole front desk because one
  // workstation is busy would be worse than useless.
  const quota = check(`voice:${userId}`, VOICE_LIMIT)
  if (!quota.allowed) {
    setResponseHeader(event, 'Retry-After', quota.retryAfterSeconds)
    throw createError({
      statusCode: 429,
      statusMessage: `Too many recordings — wait ${quota.retryAfterSeconds}s and try again`,
    })
  }

  // Read the uploaded audio (multipart field "audio").
  const parts = await readMultipartFormData(event)
  const audio = parts?.find((p) => p.name === 'audio')
  if (!audio?.data?.length) {
    throw createError({ statusCode: 400, statusMessage: 'No audio uploaded' })
  }

  // Validate before spending anything. Everything past this point costs money
  // (Deepgram bills by audio minute, Groq by token) and holds the request
  // open, so an unchecked upload is both a bill and an availability problem.
  if (audio.data.length > MAX_AUDIO_BYTES) {
    throw createError({
      statusCode: 413,
      statusMessage: `Recording is too large (max ${Math.round(MAX_AUDIO_BYTES / 1024 / 1024)} MB)`,
    })
  }
  if (!isAllowedAudioType(audio.type)) {
    throw createError({
      statusCode: 415,
      statusMessage: `Unsupported audio format${audio.type ? ` (${audio.type})` : ''}. `
        + `Accepted: ${ALLOWED_AUDIO_TYPES.join(', ')}`,
    })
  }

  // Resolve clients outside the try so config errors surface clearly.
  const deepgram = getDeepgram()
  const groq = getGroq()

  let transcript: string
  try {
    const response = await deepgram.listen.v1.media.transcribeFile(audio.data, {
      model: DEEPGRAM_MODEL,
      smart_format: true,
      punctuate: true,
    })
    // transcribeFile returns a union: a synchronous transcription, or a bare
    // acknowledgement when a callback URL was supplied. Only the first carries
    // `results`. We never pass a callback, so the second arm is unreachable —
    // but the union still has to be narrowed before the property exists.
    transcript =
      'results' in response
        ? (response.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? '')
        : ''
  } catch (e) {
    console.error('Deepgram transcription failed:', e)
    throw createError({ statusCode: 502, statusMessage: 'Transcription failed' })
  }

  if (!transcript.trim()) {
    // Nothing recognized — return an empty structure rather than erroring.
    return { transcript: '', fields: { allergies: [], conditions: [], medications: [], symptoms: '' } } satisfies VoiceResult
  }

  let fields
  try {
    const completion = await groq.chat.completions.create({
      model: GROQ_MODEL,
      temperature: 0.1,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: STRUCTURE_PROMPT },
        { role: 'user', content: transcript },
      ],
    })
    const raw = completion.choices[0]?.message?.content ?? ''
    fields = voiceExtractionSchema.parse(JSON.parse(raw))
  } catch (e) {
    console.error('Transcript structuring failed:', e)
    // Transcription still succeeded — hand back the raw transcript so staff
    // can fill the form manually.
    return { transcript, fields: { allergies: [], conditions: [], medications: [], symptoms: '' } } satisfies VoiceResult
  }

  return { transcript, fields } satisfies VoiceResult
})
