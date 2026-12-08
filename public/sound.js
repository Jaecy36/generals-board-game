/* Sound effects synthesised with the Web Audio API: no audio files, nothing to license.
   Sound.play('move'), Sound.setMuted(true). Browsers only allow audio after a click or key press. */
const Sound = (() => {
  const KEY = 'generals:muted';
  let muted = localStorage.getItem(KEY) === '1';
  let ctx = null;
  let master = null;
  let noiseBuf = null;

  function ensure() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.ratio.value = 4;
      master = ctx.createGain();
      master.gain.value = 0.55;
      master.connect(comp);
      comp.connect(ctx.destination);
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }
  ['pointerdown', 'keydown'].forEach((ev) => addEventListener(ev, ensure, { passive: true }));

  function envelope(gain, t, vol, attack, dur) {
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(vol, t + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  }

  function tone(t, { freq, to, type = 'sine', dur = 0.15, vol = 0.2, attack = 0.005, lowpass }) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
    envelope(g, t, vol, attack, dur);
    let node = o;
    if (lowpass) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = lowpass;
      o.connect(f);
      node = f;
    }
    node.connect(g);
    g.connect(master);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  function noise(t, { dur = 0.1, vol = 0.2, type = 'bandpass', freq = 1000, to, q = 1, attack = 0.003 }) {
    const s = ctx.createBufferSource();
    s.buffer = noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (to) f.frequency.exponentialRampToValueAtTime(to, t + dur);
    f.Q.value = q;
    const g = ctx.createGain();
    envelope(g, t, vol, attack, dur);
    s.connect(f);
    f.connect(g);
    g.connect(master);
    s.start(t, Math.random() * 0.5);
    s.stop(t + dur + 0.05);
  }

  const knock = (t, vol = 1) => {
    noise(t, { dur: 0.05, vol: 0.32 * vol, type: 'lowpass', freq: 1400 });
    tone(t, { freq: 190, to: 95, dur: 0.11, vol: 0.32 * vol });
  };

  const SFX = {
    select(t) {
      noise(t, { dur: 0.025, vol: 0.14, type: 'highpass', freq: 3500 });
      tone(t, { freq: 720, to: 900, type: 'triangle', dur: 0.06, vol: 0.07 });
    },
    place(t) { knock(t, 0.9); },
    shuffle(t) { for (let i = 0; i < 6; i++) knock(t + i * 0.045 + Math.random() * 0.02, 0.45 + Math.random() * 0.3); },
    move(t) {
      noise(t, { dur: 0.14, vol: 0.07, freq: 500, to: 900, q: 0.8 });
      knock(t + 0.11);
    },
    clash(t) {
      noise(t, { dur: 0.3, vol: 0.45, freq: 2600, to: 1200, q: 1.5 });
      tone(t, { freq: 1245, type: 'square', dur: 0.2, vol: 0.05 });
      tone(t, { freq: 1870, type: 'triangle', dur: 0.45, vol: 0.06 });
      tone(t, { freq: 2490, type: 'sine', dur: 0.6, vol: 0.03 });
      tone(t, { freq: 110, to: 38, dur: 0.45, vol: 0.5 });
    },
    won(t) {
      tone(t, { freq: 523, type: 'triangle', dur: 0.16, vol: 0.16 });
      tone(t + 0.11, { freq: 784, type: 'triangle', dur: 0.3, vol: 0.16 });
    },
    lost(t) {
      tone(t, { freq: 220, to: 92, type: 'sawtooth', dur: 0.42, vol: 0.14, lowpass: 700 });
      tone(t, { freq: 80, to: 45, dur: 0.4, vol: 0.3 });
    },
    tie(t) {
      SFX.clash(t + 0.12);
      tone(t + 0.2, { freq: 392, type: 'triangle', dur: 0.3, vol: 0.1 });
    },
    turn(t) {
      tone(t, { freq: 988, dur: 0.7, vol: 0.12, attack: 0.01 });
      tone(t, { freq: 1976, dur: 0.4, vol: 0.035 });
      tone(t + 0.09, { freq: 1319, dur: 0.6, vol: 0.06, attack: 0.01 });
    },
    start(t) {
      for (let i = 0; i < 10; i++) noise(t + i * 0.055, { dur: 0.05, vol: 0.06 + i * 0.022, type: 'bandpass', freq: 1800, q: 0.7 });
      [196, 247, 294, 392].forEach((f) => tone(t + 0.6, { freq: f, type: 'sawtooth', dur: 0.85, vol: 0.06, attack: 0.04, lowpass: 1500 }));
      tone(t + 0.6, { freq: 98, to: 60, dur: 0.6, vol: 0.4 });
    },
    victory(t) {
      [523, 659, 784, 1047].forEach((f, i) => tone(t + i * 0.12, { freq: f, type: 'square', dur: 0.2, vol: 0.06, lowpass: 2600 }));
      [523, 659, 784, 1047].forEach((f) => tone(t + 0.5, { freq: f, type: 'sawtooth', dur: 1.1, vol: 0.05, attack: 0.03, lowpass: 2200 }));
      tone(t + 0.5, { freq: 131, dur: 0.9, vol: 0.25 });
    },
    defeat(t) {
      [392, 311, 262].forEach((f, i) => tone(t + i * 0.3, { freq: f, type: 'sawtooth', dur: 0.5, vol: 0.08, attack: 0.02, lowpass: 900 }));
      tone(t + 0.6, { freq: 65, to: 40, dur: 1, vol: 0.35 });
    },
    draw(t) {
      tone(t, { freq: 440, type: 'triangle', dur: 0.3, vol: 0.12 });
      tone(t + 0.22, { freq: 440, type: 'triangle', dur: 0.5, vol: 0.1 });
    },
    chat(t) { tone(t, { freq: 1100, to: 1500, dur: 0.08, vol: 0.09 }); },
    // clock running low: a dry wooden tick
    tick(t) {
      noise(t, { dur: 0.02, vol: 0.12, type: 'highpass', freq: 2500 });
      tone(t, { freq: 1600, type: 'square', dur: 0.03, vol: 0.03, lowpass: 3000 });
    },
    alert(t) {
      tone(t, { freq: 880, type: 'triangle', dur: 0.14, vol: 0.12 });
      tone(t + 0.16, { freq: 660, type: 'triangle', dur: 0.22, vol: 0.12 });
    },
    error(t) {
      tone(t, { freq: 140, type: 'square', dur: 0.12, vol: 0.06, lowpass: 900 });
      tone(t + 0.14, { freq: 120, type: 'square', dur: 0.14, vol: 0.06, lowpass: 900 });
    }
  };

  function play(name, delay = 0) {
    if (muted) return;
    const c = ensure();
    if (!c || !SFX[name]) return;
    SFX[name](c.currentTime + 0.01 + delay);
  }

  function setMuted(m) {
    muted = m;
    localStorage.setItem(KEY, m ? '1' : '0');
  }

  return { play, setMuted, isMuted: () => muted };
})();
