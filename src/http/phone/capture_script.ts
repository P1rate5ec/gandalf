/** The microphone's audio worklet: 16 kHz mono frames, posted to the page as they arrive. */
export const CAPTURE_JS = `
class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.hold = []; this.held = 0; }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) {
      this.hold.push(channel.slice(0)); this.held += channel.length;
      if (this.held >= 512) {
        const out = new Float32Array(this.held); let at = 0;
        for (const part of this.hold) { out.set(part, at); at += part.length; }
        this.hold = []; this.held = 0;
        this.port.postMessage(out, [out.buffer]);
      }
    }
    return true;
  }
}
registerProcessor("capture", Capture);
`;
