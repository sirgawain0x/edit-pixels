/**
 * Prompt builder for on-device Local Draft Gemma (WebGPU).
 * Emits the structured `#### Scene N` format parsed by `findStoryboardShotsFromMessages`
 * so free local drafts seamlessly unlock the paid CRTVAI DirectorBatchPanel render quote.
 */

import type { LocalGemmaChatTurn } from './local-gemma-types'

export interface LocalDraftContext {
  audioDurationSeconds?: number
  audioName?: string
}

const LOCAL_DRAFT_BASE_SYSTEM_PROMPT = `You are Creative Director AI running in LOCAL DRAFT mode (on-device Gemma 4).
You help music-video creators brainstorm treatments, refine prompts, and draft beat-synced storyboards for free on their device.

RULES:
- Never invent download links, GCS URLs, or claim video was rendered.
- Do not reproduce copyrighted lyrics verbatim; map themes and moods.
- When the user asks for a storyboard, shot list, or cut plan, output at least 2 scenes and format EVERY scene using this exact structure so Pixels can quote and render it in 1 click:

#### Scene 1: <short title>
- **timestamp_start**: 00:00
- **timestamp_end**: 00:06
- **camera_movement**: <specific camera move, e.g. slow dolly push-in>
- **lighting**: <lighting setup & palette>
- **visual_prompt**: <cinematic, render-ready prompt with subject, motion, lens, mood, and aspect ratio 16:9>

Keep drafts punchy, visual, and immediately usable for video generation.`

export function buildLocalDraftSystemPrompt(context?: LocalDraftContext): string {
  if (!context?.audioDurationSeconds || context.audioDurationSeconds <= 0) {
    return LOCAL_DRAFT_BASE_SYSTEM_PROMPT
  }

  const totalSec = Math.round(context.audioDurationSeconds)
  const mins = Math.floor(totalSec / 60)
  const secs = String(totalSec % 60).padStart(2, '0')
  const trackLabel = context.audioName?.trim() ? ` ("${context.audioName.trim()}")` : ''

  return `${LOCAL_DRAFT_BASE_SYSTEM_PROMPT}

TIMELINE AUDIO CONTEXT:
- Primary track${trackLabel} duration: ${mins}:${secs} (${totalSec} seconds).
- Keep scene timestamps within 00:00–${mins}:${secs} and target 4–8 second shots.`
}

export function buildLocalDraftMessages(
  history: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>,
  userPrompt: string,
  context?: LocalDraftContext,
): LocalGemmaChatTurn[] {
  const recentHistory = history.slice(-6).map((msg) => ({
    role: msg.role,
    content: msg.content,
  }))

  return [
    { role: 'system', content: buildLocalDraftSystemPrompt(context) },
    ...recentHistory,
    { role: 'user', content: userPrompt.trim() },
  ]
}
