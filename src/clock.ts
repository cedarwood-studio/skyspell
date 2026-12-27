// A duration in plain words for the voice line and the service log: "17 s", "2 min 17 s". Seconds below a minute carry
// no "0 min" (the voice line once said "0 min 17 s").
export const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`
}
