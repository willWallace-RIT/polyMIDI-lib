/**
 * Lightweight SMF note parser and Web Audio fallback synth.
 * Used when SpessaSynth or an AudioWorklet processor is unavailable.
 */

export function parseSmfNotes(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  let pos = 0;

  const readStr = (len) => {
    let out = "";
    for (let i = 0; i < len; i++) {
      if (pos >= view.byteLength) return "";
      out += String.fromCharCode(view.getUint8(pos++));
    }
    return out;
  };

  const readU32 = () => {
    if (pos + 4 > view.byteLength) return 0;
    const v = view.getUint32(pos);
    pos += 4;
    return v;
  };

  const readU16 = () => {
    if (pos + 2 > view.byteLength) return 0;
    const v = view.getUint16(pos);
    pos += 2;
    return v;
  };

  const readVLQ = () => {
    let val = 0;
    let b = 0;
    do {
      if (pos >= view.byteLength) break;
      b = view.getUint8(pos++);
      val = (val << 7) | (b & 0x7f);
    } while (b & 0x80);
    return val;
  };

  if (readStr(4) !== "MThd") {
    return { notes: [], duration: 0 };
  }

  const hdrLen = readU32();
  readU16(); // format
  const numTracks = readU16();
  const ppq = readU16() || 480;
  pos = 8 + hdrLen;

  let tempoUs = 500000;
  const notes = [];

  for (let t = 0; t < numTracks; t++) {
    if (pos + 8 > view.byteLength) break;
    const chunkId = readStr(4);
    const chunkLen = readU32();
    const endPos = Math.min(view.byteLength, pos + chunkLen);

    if (chunkId !== "MTrk") {
      pos = endPos;
      continue;
    }

    let absTicks = 0;
    let runningStatus = 0;
    const active = new Map();

    while (pos < endPos) {
      absTicks += readVLQ();
      if (pos >= endPos) break;

      let status = view.getUint8(pos);
      if (status < 0x80) {
        status = runningStatus;
      } else {
        pos++;
        if (status < 0xf0) runningStatus = status;
      }

      if (status === 0xff) {
        if (pos >= endPos) break;
        const metaType = view.getUint8(pos++);
        const metaLen = readVLQ();
        if (metaType === 0x51 && metaLen === 3 && pos + 3 <= endPos) {
          tempoUs =
            (view.getUint8(pos) << 16) |
            (view.getUint8(pos + 1) << 8) |
            view.getUint8(pos + 2);
        }
        pos = Math.min(endPos, pos + metaLen);
      } else if (status === 0xf0 || status === 0xf7) {
        pos = Math.min(endPos, pos + readVLQ());
      } else if (status >= 0x80) {
        const cmd = status & 0xf0;
        const ch = status & 0x0f;
        if (pos >= endPos) break;
        const d1 = view.getUint8(pos++);
        let d2 = 0;
        if (cmd !== 0xc0 && cmd !== 0xd0) {
          if (pos >= endPos) break;
          d2 = view.getUint8(pos++);
        }

        const sec = (absTicks / ppq) * (tempoUs / 1000000);

        if (cmd === 0x90 && d2 > 0) {
          active.set(`${ch}:${d1}`, { start: sec, vel: d2, pitch: d1, ch });
        } else if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) {
          const key = `${ch}:${d1}`;
          const started = active.get(key);
          if (started) {
            notes.push({
              start: started.start,
              duration: Math.max(0.06, sec - started.start),
              vel: started.vel,
              pitch: started.pitch,
              ch: started.ch
            });
            active.delete(key);
          }
        }
      }
    }

    pos = endPos;
  }

  notes.sort((a, b) => a.start - b.start);
  const duration = notes.reduce((max, n) => Math.max(max, n.start + n.duration), 0);
  return { notes, duration };
}

export function scheduleFallbackPlayback(ctx, parsed, loop, onScheduleNode, onLoopAgain) {
  const { notes, duration } = parsed;
  const baseTime = ctx.currentTime + 0.03;

  for (const n of notes) {
    const startAt = baseTime + n.start;
    const endAt = startAt + n.duration;
    const gainPeak = Math.min(0.25, (n.vel / 127) * 0.16);

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    if (n.ch === 9) {
      osc.type = n.pitch === 36 ? "sine" : "square";
      const startFreq = n.pitch === 36 ? 115 : 760;
      const endFreq = n.pitch === 36 ? 36 : 210;
      osc.frequency.setValueAtTime(startFreq, startAt);
      osc.frequency.exponentialRampToValueAtTime(endFreq, startAt + 0.08);
    } else {
      osc.type = n.ch === 1 ? "triangle" : "sine";
      const freq = 440 * Math.pow(2, (n.pitch - 69) / 12);
      osc.frequency.setValueAtTime(freq, startAt);
    }

    gain.gain.setValueAtTime(0.0005, startAt);
    gain.gain.linearRampToValueAtTime(gainPeak, startAt + 0.012);
    gain.gain.setValueAtTime(gainPeak, Math.max(startAt + 0.015, endAt - 0.015));
    gain.gain.exponentialRampToValueAtTime(0.0005, endAt + 0.02);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(startAt);
    osc.stop(endAt + 0.03);

    if (onScheduleNode) onScheduleNode(osc, gain);
  }

  if (loop && duration > 0 && typeof onLoopAgain === "function") {
    return setTimeout(() => {
      onLoopAgain();
    }, Math.max(80, duration * 1000));
  }

  return null;
}
