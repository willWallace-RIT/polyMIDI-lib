/**
 * polymidi-core.js
 * Minimal MIDI + SF2 sound controller with clean play / playLoop / stop
 * and automatic fallback when SpessaSynth / worklet assets aren't present.
 */
import { parseSmfNotes, scheduleFallbackPlayback } from "./fallback-synth.js";

const state = {
  ctx: null,
  workletReady: false,
  bankCache: new Map(),
  spessaMod: null
};

async function resolveBuffer(input) {
  if (!input) return null;
  if (input instanceof ArrayBuffer) return input;
  if (ArrayBuffer.isView(input)) {
    return input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength);
  }
  if (typeof input === "string") {
    const res = await fetch(input);
    if (!res.ok) {
      throw new Error(`Failed to fetch asset (${res.status}): ${input}`);
    }
    return await res.arrayBuffer();
  }
  if (typeof Blob !== "undefined" && input instanceof Blob) {
    return await input.arrayBuffer();
  }
  throw new Error("Unsupported MIDI or SF2 input type.");
}

async function ensureAudioContext() {
  const globalObj = typeof window !== "undefined" ? window : globalThis;
  if (!state.ctx) {
    const AudioCtx = globalObj.AudioContext || globalObj.webkitAudioContext;
    if (!AudioCtx) {
      throw new Error("Web Audio API is not available in this environment.");
    }
    state.ctx = new AudioCtx();
  }
  if (state.ctx.state === "suspended") {
    await state.ctx.resume();
  }
  return state.ctx;
}

async function resolveSpessaModule(libUrl) {
  const globalObj = typeof window !== "undefined" ? window : globalThis;
  if (state.spessaMod) return state.spessaMod;

  if (globalObj.WorkletSynthesizer && globalObj.Sequencer) {
    state.spessaMod = {
      WorkletSynthesizer: globalObj.WorkletSynthesizer,
      Sequencer: globalObj.Sequencer
    };
    return state.spessaMod;
  }

  if (libUrl) {
    const mod = await import(libUrl);
    if (mod.WorkletSynthesizer && mod.Sequencer) {
      state.spessaMod = {
        WorkletSynthesizer: mod.WorkletSynthesizer,
        Sequencer: mod.Sequencer
      };
      return state.spessaMod;
    }
  }

  return null;
}

async function tryInitSpessa(ctx, sf2Input, asset) {
  if (!sf2Input || !asset.workletUrl) return null;

  const spessa = await resolveSpessaModule(asset.libUrl);
  if (!spessa) return null;

  if (!state.workletReady) {
    await ctx.audioWorklet.addModule(asset.workletUrl);
    state.workletReady = true;
  }

  const cacheKey = typeof sf2Input === "string" ? sf2Input : sf2Input;
  if (state.bankCache.has(cacheKey)) {
    const cached = state.bankCache.get(cacheKey);
    await cached.readyPromise;
    return { synth: cached.synth, Sequencer: spessa.Sequencer };
  }

  const readyPromise = (async () => {
    const sfBuffer = await resolveBuffer(sf2Input);
    const synth = new spessa.WorkletSynthesizer(ctx);
    synth.connect(ctx.destination);
    await synth.soundBankManager.addSoundBank(sfBuffer, "bank-" + state.bankCache.size);
    if (synth.isReady) {
      await synth.isReady;
    }
    return synth;
  })();

  const entry = { synth: null, readyPromise };
  state.bankCache.set(cacheKey, entry);
  entry.synth = await readyPromise;

  return { synth: entry.synth, Sequencer: spessa.Sequencer };
}

export class SoundHandle {
  constructor(mode, payload) {
    this._mode = mode; // "spessa" | "fallback"
    this._payload = payload;
    this._seq = null;
    this._nodes = [];
    this._loopTimer = null;
  }

  stop() {
    if (this._loopTimer) {
      clearTimeout(this._loopTimer);
      this._loopTimer = null;
    }

    if (this._seq) {
      try {
        if (typeof this._seq.stop === "function") this._seq.stop();
        else if (typeof this._seq.pause === "function") this._seq.pause();
      } catch (_) {}
      this._seq = null;
    }

    if (this._nodes.length) {
      for (const item of this._nodes) {
        const osc = Array.isArray(item) ? item[0] : item;
        const gain = Array.isArray(item) ? item[1] : null;
        try { osc.stop(); } catch (_) {}
        try { osc.disconnect(); } catch (_) {}
        if (gain) {
          try { gain.disconnect(); } catch (_) {}
        }
      }
      this._nodes = [];
    }

    return this;
  }

  async _start(loop) {
    // Always stop current playback first so rapid play/playLoop restarts cleanly
    this.stop();
    const ctx = await ensureAudioContext();

    if (this._mode === "spessa") {
      const seq = new this._payload.Sequencer(
        [{ binary: this._payload.midiBuffer }],
        this._payload.synth
      );
      seq.loop = Boolean(loop);
      if (typeof seq.play === "function") {
        seq.play();
      }
      this._seq = seq;
      return this;
    }

    this._loopTimer = scheduleFallbackPlayback(
      ctx,
      this._payload.parsed,
      Boolean(loop),
      (osc, gain) => this._nodes.push([osc, gain]),
      () => this._start(true)
    );

    return this;
  }

  play() {
    return this._start(false);
  }

  playLoop() {
    return this._start(true);
  }
}

export const PolyMidiLib = {
  /**
   * Load a MIDI + optional SF2 sound object.
   * @param {{ midi: string|ArrayBuffer|Blob, sf2?: string|ArrayBuffer|Blob, libUrl?: string, workletUrl?: string }} asset
   * @returns {Promise<SoundHandle>}
   */
  async load(asset) {
    if (!asset || !asset.midi) {
      throw new Error("PolyMidiLib.load({ midi, sf2? }) requires 'midi'.");
    }

    const midiBuffer = await resolveBuffer(asset.midi);
    const ctx = await ensureAudioContext();

    try {
      const spessa = await tryInitSpessa(ctx, asset.sf2, asset);
      if (spessa) {
        return new SoundHandle("spessa", {
          midiBuffer,
          synth: spessa.synth,
          Sequencer: spessa.Sequencer
        });
      }
    } catch (err) {
      console.warn("[polymidi-lib] Falling back to built-in synth:", err.message || err);
    }

    return new SoundHandle("fallback", {
      parsed: parseSmfNotes(midiBuffer)
    });
  }
};

const globalObj = typeof window !== "undefined" ? window : globalThis;
globalObj.PolyMidiLib = PolyMidiLib;
