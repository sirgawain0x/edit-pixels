import { z } from 'zod'
import { getVertexProject } from '../_vertex-auth.js'
import { google } from './store.js'

const criteria = { A: 'First clip', B: 'Second clip', tie: 'Tied or insufficient evidence' }
export function decisionRequest(brief: string, clips: [string, string]) {
  const question = (instructions: string) => ({ type: 'choice', instructions, criteria })
  return {
    model: 'gemini-decision-2',
    input: [
      { type: 'text', text: 'Brief: ' + brief },
      ...clips.map((uri) => ({ type: 'video', mime_type: 'video/mp4', uri })),
    ],
    questions: {
      alignment: question('Which clip follows the brief more closely?'),
      defects: question('Which clip has fewer visible artifacts?'),
      motion: question('Which clip has more natural motion?'),
      overall: question(
        'Which clip would you select for the brief, considering continuity, motion and defects?',
      ),
    },
  }
}
export async function score(brief: string, clips: [string, string]) {
  const started = Date.now()
  const response = await google(
    'https://aiplatform.googleapis.com/v1/projects/' +
      getVertexProject() +
      '/locations/global/decisions',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(decisionRequest(brief, clips)),
    },
  )
  const result = await response.json()
  const answers = z
    .record(
      z.string(),
      z.object({ choice: z.enum(['A', 'B', 'tie']), confidence: z.number().min(0).max(1) }),
    )
    .parse(result.answers)
  if (!answers.overall) throw new Error('No overall score')
  return {
    answers,
    choice: answers.overall.choice,
    ms: Date.now() - started,
    usage: result.usage ?? result.usage_metadata,
  }
}
