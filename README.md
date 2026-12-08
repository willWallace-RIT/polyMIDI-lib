# polyMIDI-lib
library for midi synth JavaScript library
# polymidi-lib

Minimal MIDI + SF2 sound playback helper with one-shot `play()`, continuous `playLoop()`, instant re-trigger `stop()`-and-restart behavior, and a zero-dependency Web Audio fallback.

## Usage

```js
import { PolyMidiLib } from "./src/index.js";

const sfx = await PolyMidiLib.load({
  midi: "./assets/sfx.mid",
  sf2: "./assets/synth.sf2"
});

const bgm = await PolyMidiLib.load({
  midi: "./assets/bgm.mid",
  sf2: "./assets/synth.sf2"
});

bgm.playLoop();
sfx.play(); // Calling play() again stops and restarts immediately
// sfx.stop();
// bgm.stop();
```
API

`​PolyMidiLib.load({ midi, sf2?, libUrl?, workletUrl? })`-> Returns a SoundHandle.

`​handle.play()` -> Stops any active playback of this sound and plays once.

`​handle.playLoop()` -> Stops any active playback of this sound and plays on a loop.

`​handle.stop()` -> Stops active playback and clears scheduled timers/nodes.

​License
​MIT

