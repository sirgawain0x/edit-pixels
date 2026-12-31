// Run in a separate, budget-limited test project. Never reads a live order.
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { score } from '../../api/_takes/benchmark.js'
import { gemini } from '../../api/_takes/providers.js'
const fixture = z.object({
  approved: z.literal(true),
  brief: z.string().max(2000),
  clips: z.tuple([z.string(), z.string()]),
  human: z.enum(['A', 'B', 'tie']),
  cleaner: z.enum(['A', 'B', 'tie']),
})

async function compare({ brief, clips, human, cleaner }: z.infer<typeof fixture>) {
  const start = Date.now()
  const [live, forward, reverse] = await Promise.all([
    gemini(
      'Compare A and B for motion, continuity, defects and alignment. Return JSON {winner:"A" or "B" or "tie",reason:"one sentence"}. Brief: ' +
        JSON.stringify(brief),
      clips,
    ).then((result) => ({ winner: result.winner, ms: Date.now() - start })),
    score(brief, clips),
    score(brief, [clips[1], clips[0]]),
  ])
  const reversed = reverse.choice === 'A' ? 'B' : reverse.choice === 'B' ? 'A' : 'tie'
  process.stdout.write(
    JSON.stringify({
      live,
      forward,
      reverse,
      orderStable: forward.choice === reversed,
      agreesWithCreator: forward.choice === human,
      geminiAgrees: live.winner === human,
      defectAgreement: forward.answers.defects?.choice === cleaner,
    }) + '\n',
  )
}
function testBucket() {
  const env = z
    .object({
      TAKES_BENCHMARK: z.literal('1'),
      TAKES_TEST_BUCKET: z.string().min(1),
      TAKES_BUCKET: z.string().min(1),
      GOOGLE_CLOUD_PROJECT: z.string().min(1),
    })
    .parse(process.env)
  const bucket = env.TAKES_TEST_BUCKET
  if (bucket === env.TAKES_BUCKET) throw new Error('Use an isolated test bucket')
  return bucket
}
async function main() {
  const bucket = testBucket()
  const fixtures = z
    .array(fixture)
    .min(1)
    .max(10)
    .parse(JSON.parse(await readFile(process.argv[2]!, 'utf8')))
  for (const { brief, clips, human, cleaner } of fixtures) {
    if (
      !clips.every(
        (x) =>
          x.startsWith('gs://' + bucket + '/approved/') && x.endsWith('.mp4') && !x.includes('..'),
      )
    )
      throw new Error('Use approved fixtures only')
    await compare({ brief, clips, human, cleaner, approved: true })
  }
}
void main()
