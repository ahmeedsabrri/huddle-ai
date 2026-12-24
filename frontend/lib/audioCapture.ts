/**
 * Streams the local microphone to the API as 16 kHz mono 16-bit PCM over a WebSocket.
 * An AudioWorklet downsamples on the audio thread; the main thread just batches ~100 ms
 * chunks and sends them. The server does voice activity detection and speech-to-text.
 */
const WORKLET = `
class PcmCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.carry = 0;
  }
  process(inputs) {
    const input = inputs[0][0];
    if (!input) return true;
    const out = [];
    // Downsample by averaging each window of ~ratio input samples (fine for speech).
    let pos = this.carry;
    while (pos < input.length) {
      const start = Math.floor(pos);
      const end = Math.min(Math.max(Math.floor(pos + this.ratio), start + 1), input.length);
      let sum = 0;
      for (let i = start; i < end; i++) sum += input[i];
      const sample = Math.max(-1, Math.min(1, sum / (end - start)));
      out.push(sample < 0 ? sample * 0x8000 : sample * 0x7fff);
      pos += this.ratio;
    }
    this.carry = pos - input.length;
    this.port.postMessage(Int16Array.from(out).buffer);
    return true;
  }
}
registerProcessor("pcm-capture", PcmCapture);
`;

export class AudioCapture {
  private context?: AudioContext;
  private node?: AudioWorkletNode;
  private ws?: WebSocket;
  private chunks: ArrayBuffer[] = [];
  private bytes = 0;
  private enabled = true;

  async start(track: MediaStreamTrack, url: string) {
    this.ws = new WebSocket(url);
    this.ws.binaryType = "arraybuffer";
    this.context = new AudioContext();
    const moduleUrl = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
    await this.context.audioWorklet.addModule(moduleUrl);
    URL.revokeObjectURL(moduleUrl);

    const source = this.context.createMediaStreamSource(new MediaStream([track]));
    this.node = new AudioWorkletNode(this.context, "pcm-capture");
    this.node.port.onmessage = (event: MessageEvent<ArrayBuffer>) => this.push(event.data);
    source.connect(this.node);
    // The worklet must be connected to the graph to run; route it to a muted gain node.
    const sink = this.context.createGain();
    sink.gain.value = 0;
    this.node.connect(sink).connect(this.context.destination);
  }

  private push(buffer: ArrayBuffer) {
    if (!this.enabled || this.ws?.readyState !== WebSocket.OPEN) return;
    this.chunks.push(buffer);
    this.bytes += buffer.byteLength;
    if (this.bytes >= 3200) {
      // 3200 bytes = 1600 samples = 100 ms at 16 kHz
      const merged = new Uint8Array(this.bytes);
      let offset = 0;
      for (const chunk of this.chunks) {
        merged.set(new Uint8Array(chunk), offset);
        offset += chunk.byteLength;
      }
      this.ws.send(merged.buffer);
      this.chunks = [];
      this.bytes = 0;
    }
  }

  setEnabled(enabled: boolean) {
    this.enabled = enabled;
    // On mute, ask the server to finish the current utterance right away.
    if (!enabled && this.ws?.readyState === WebSocket.OPEN) this.ws.send("flush");
  }

  stop() {
    this.node?.disconnect();
    this.context?.close().catch(() => undefined);
    this.ws?.close();
  }
}
