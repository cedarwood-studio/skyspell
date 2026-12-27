// Microphone to 16-bit mono PCM at 24 kHz, posted in chunks of 100 ms.
class Down extends AudioWorkletProcessor {
  constructor() { super(); this.ratio = sampleRate / 24000; this.pos = 0; this.out = [] }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0]; if (!ch) return true
    while (this.pos < ch.length) {
      const i = Math.floor(this.pos), f = this.pos - i
      const a = ch[i], b = i + 1 < ch.length ? ch[i + 1] : a
      const s = Math.max(-1, Math.min(1, a + (b - a) * f))
      this.out.push(s < 0 ? s * 0x8000 : s * 0x7fff)
      this.pos += this.ratio
    }
    this.pos -= ch.length
    if (this.out.length >= 2400) { this.port.postMessage(Int16Array.from(this.out).buffer, []); this.out = [] }
    return true
  }
}
registerProcessor('down24k', Down)
