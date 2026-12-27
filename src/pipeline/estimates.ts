import { priceOf } from './models.ts'
import type { ModelSettings, VoiceSettings } from '../config/types.ts'
// What an hour of play costs, worked out from the tool's own price table (the config's prices). An estimate: an hour with
// the microphone on, about 60 changes and a few first versions. The daily stop counts by the same table.
const HOUR = { listen_min: 60, speak_min: 11, quick_changes: 56, quick_in: 6000, quick_out: 800, first_versions: 4, first_in: 15000, first_out: 5000 }
const tokens = (P: ModelSettings, i: number, o: number, now: Date) => { const p = priceOf(P, now); return (i * (p.in || 0) + o * (p.out || 0)) / 1e6 }

// dollars for an hour: `voice` is a voice's settings (or null: typing only), `fast` and `first` the edit tiers' prices
export function hourCost({ voice, fast, first }: { voice: VoiceSettings | null, fast: ModelSettings, first: ModelSettings }, now = new Date()) {
  const v = !voice ? 0 : voice.usd_per_min != null ? 60 * voice.usd_per_min : HOUR.listen_min * (voice.usd_per_min_in || 0) + HOUR.speak_min * (voice.usd_per_min_out || 0)
  const edits = HOUR.quick_changes * tokens(fast, HOUR.quick_in, HOUR.quick_out, now) + HOUR.first_versions * tokens(first, HOUR.first_in, HOUR.first_out, now)
  return Math.round((v + edits) * 100) / 100
}
export const money = (x: number) => `$${x.toFixed(2)}`
