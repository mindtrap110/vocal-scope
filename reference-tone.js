'use strict';

(() => {
  let toneContext = null;
  let playingUntil = 0;
  let activeNodes = [];
  let continuous = false;
  let allowPitchDuringTone = false;
  let toneToken = 0;
  let buttonTimer = null;
  let trainingMaster = null;
  let activeReplay = null;

  function ensureStyles() {
    if (document.getElementById('referenceToneStyles')) return;
    const style = document.createElement('style');
    style.id = 'referenceToneStyles';
    style.textContent = `
      .reference-tone-row{display:flex;gap:8px;margin-top:12px}
      .reference-tone-btn{flex:1;min-height:46px;border:1px solid rgba(124,156,255,.28);border-radius:14px;background:rgba(124,156,255,.08);color:#e8efff;font:inherit;font-weight:750}
      .reference-tone-btn:active{transform:scale(.985)}
      .reference-tone-btn[disabled]{opacity:.45}
      .reference-tone-hint{margin-top:7px;color:var(--muted,#9aa7c3);font-size:11px;line-height:1.45}
      .reference-tone-status{margin-top:5px;font-size:11px;line-height:1.4;color:#8ee8d3}
      .reference-tone-status.error{color:#ffb4b4}
    `;
    document.head.appendChild(style);
  }

  function setStatus(text, error=false) {
    const el = document.getElementById('referenceToneStatus');
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('error', !!error);
  }

  async function ensureAudioContext() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) throw new Error('이 브라우저는 기준음 재생을 지원하지 않습니다.');

    if (!toneContext || toneContext.state === 'closed') {
      try {
        toneContext = new AudioCtx({ latencyHint:'interactive' });
      } catch (_) {
        toneContext = new AudioCtx();
      }
    }

    if (toneContext.state === 'suspended' || toneContext.state === 'interrupted') {
      await toneContext.resume();
    }

    // iOS sometimes needs one silent buffer started directly from the tap gesture.
    if (toneContext.state !== 'running') {
      try {
        const buffer = toneContext.createBuffer(1, 1, toneContext.sampleRate || 44100);
        const source = toneContext.createBufferSource();
        source.buffer = buffer;
        source.connect(toneContext.destination);
        source.start(0);
        await toneContext.resume();
      } catch (_) {}
    }

    if (toneContext.state !== 'running') {
      throw new Error('오디오가 시작되지 않았습니다. iPhone 음량을 확인한 뒤 다시 눌러 주세요.');
    }
    return toneContext;
  }

  function stopActiveTone() {
    toneToken += 1;
    finishReplay(false);
    clearTimeout(buttonTimer);
    const nodes = activeNodes;
    if (trainingMaster && toneContext?.state === 'running') {
      const now = toneContext.currentTime;
      trainingMaster.gain.cancelScheduledValues(now);
      trainingMaster.gain.setValueAtTime(trainingMaster.gain.value, now);
      trainingMaster.gain.linearRampToValueAtTime(0, now + 0.02);
      for (const node of nodes) { try { node.stop?.(now + 0.02); } catch (_) {} }
      setTimeout(() => nodes.forEach(node => { try { node.disconnect?.(); } catch (_) {} }), 25);
    } else for (const node of nodes) {
      try { node.stop?.(); } catch (_) {}
      try { node.disconnect?.(); } catch (_) {}
    }
    trainingMaster = null;
    activeNodes = [];
    playingUntil = 0;
    continuous = false;
    allowPitchDuringTone = false;
    const button = document.getElementById('referenceToneBtn');
    if (button) { button.textContent = button.dataset.idleText || '🔊 기준음 듣기'; button.disabled = !Number.isFinite(state?.targetMidi); }
  }

  function midiFrequency(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  function finishReplay(completed) {
    const replay = activeReplay;
    if (!replay) return;
    activeReplay = null;
    clearTimeout(replay.timer);
    const { audio, url } = replay;
    audio.ontimeupdate = null;
    audio.onended = audio.onerror = audio.onpause = null;
    audio.pause();
    audio.removeAttribute('src');
    URL.revokeObjectURL(url);
    playingUntil = 0;
    replay.resolve(completed);
  }

  function scheduleTrainingTone(ctx, midi, durationMs, now) {
    const master = ctx.createGain();
    master.gain.setValueAtTime(0, now);
    master.gain.linearRampToValueAtTime(0.2, now + 0.02);
    if (Number.isFinite(durationMs)) {
      const end = now + durationMs / 1000;
      master.gain.setValueAtTime(0.2, end - 0.02);
      master.gain.linearRampToValueAtTime(0, end);
    }
    master.connect(ctx.destination);
    const nodes = [master];
    for (let n = 1; n <= 12; n++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(midiFrequency(midi) * n, now);
      gain.gain.setValueAtTime(1 / n, now);
      osc.connect(gain); gain.connect(master); osc.start(now);
      if (Number.isFinite(durationMs)) osc.stop(now + durationMs / 1000);
      nodes.push(osc, gain);
    }
    return { nodes, master };
  }

  async function trainingTone(midi, durationMs, { allowPitch = false, onEnd } = {}) {
    if (!Number.isFinite(midi)) throw new Error('목표음을 확인해 주세요.');
    stopActiveTone();
    const token = toneToken;
    const ctx = await ensureAudioContext();
    if (token !== toneToken) return;
    const { nodes, master } = scheduleTrainingTone(ctx, midi, durationMs, ctx.currentTime);
    activeNodes = nodes; trainingMaster = master;
    // All harmonics share one stop time. Wait for the audio clock, not a wall timer.
    if (onEnd) nodes[1].onended = () => {
      if (token !== toneToken || activeNodes !== nodes) return;
      nodes.forEach(node => node.disconnect());
      activeNodes = [];
      trainingMaster = null;
      playingUntil = 0;
      onEnd();
    };
    continuous = !Number.isFinite(durationMs); allowPitchDuringTone = allowPitch;
    playingUntil = continuous ? Infinity : performance.now() + durationMs;
  }

  async function prepareTrainingRecording(midi, { samples, sampleRate }, { voiceGain = 1, silentVoice = false } = {}) {
    if (!samples.some(sample => Number.isFinite(sample) && Math.round(sample * (sample < 0 ? 32768 : 32767)) !== 0)) {
      throw new Error('재생할 녹음에 소리가 들어 있지 않습니다.');
    }
    const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OfflineCtx) throw new Error('이 브라우저는 A′ 녹음 재생 준비를 지원하지 않습니다.');
    const ctx = new OfflineCtx(1, sampleRate, sampleRate);
    scheduleTrainingTone(ctx, midi, 1000, 0);
    let timeout;
    try {
      const limit = new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('재생 준비 시간이 초과되었습니다.')), 4000);
      });
      const tone = await Promise.race([ctx.startRendering(), limit]);
      const voiceStart = sampleRate + Math.round(sampleRate * 0.5);
      const combined = new Float32Array(voiceStart + samples.length);
      combined.set(tone.getChannelData(0));
      // Amplify only the listening copy. A single gain preserves the shape;
      // limit that gain to leave peak headroom without adding compression.
      const requestedGain = Number.isFinite(voiceGain) ? Math.max(1, Math.min(8, voiceGain)) : 1;
      let peak = 0;
      for (const sample of samples) if (Number.isFinite(sample)) peak = Math.max(peak, Math.abs(sample));
      const appliedVoiceGain = Math.max(1, Math.min(requestedGain, 0.95 / peak));
      if (!silentVoice) for (let i = 0; i < samples.length; i++) combined[voiceStart + i] = samples[i] * appliedVoiceGain;
      return {
        blob: new Blob([window.VocalAPrime.encodeWav({ samples: combined, sampleRate })], { type: 'audio/wav' }),
        durationMs: combined.length / sampleRate * 1000,
        appliedVoiceGain
      };
    } finally { clearTimeout(timeout); }
  }

  async function playTrainingWithRecording({ blob, durationMs }, { offset = 0, progress } = {}) {
    stopActiveTone();
    const audio = new Audio();
    const url = URL.createObjectURL(blob);
    let resolve;
    const ended = new Promise(done => { resolve = done; });
    const replay = { audio, url, resolve, timer: null };
    activeReplay = replay;
    const finish = completed => { if (activeReplay === replay) finishReplay(completed); };
    audio.onended = () => finish(true);
    audio.onerror = () => finish(false);
    audio.onpause = () => finish(audio.ended);
    try {
      audio.src = url;
      if (offset > 0) audio.currentTime = offset;
      if (progress) audio.ontimeupdate = () => progress(audio.currentTime);
      replay.timer = setTimeout(() => finish(false), 5000);
      // Prepare the WAV before the tap so play() runs during the user's gesture.
      await Promise.race([audio.play(), ended.then(() => { throw new Error('재생 시작 중단'); })]);
      if (activeReplay !== replay) throw new Error('재생 시작 중단');
      clearTimeout(replay.timer);
      replay.timer = setTimeout(() => finish(false), durationMs + 5000);
      playingUntil = Infinity;
      return { ended };
    } catch (_) {
      finish(false);
      throw new Error('재생을 시작하지 못했습니다. 재생 버튼을 다시 눌러 주세요.');
    }
  }

  async function playMidi(midi, durationMs=1100) {
    if (!Number.isFinite(midi)) {
      setStatus('먼저 목표음을 선택해 주세요.', true);
      return;
    }

    stopActiveTone();
    const token = toneToken;
    const ctx = await ensureAudioContext();
    if (token !== toneToken) return;

    const f0 = midiFrequency(midi);
    const now = ctx.currentTime + 0.015;
    const end = now + durationMs / 1000;

    // A2/G2 같은 저음 순수 사인파는 iPhone 스피커에서 매우 작게 들릴 수 있다.
    // 기본 주파수에 2·3·4배 고조파를 섞어 음높이는 유지하면서 휴대폰에서도 잘 들리게 한다.
    const master = ctx.createGain();
    master.gain.setValueAtTime(0.0001, now);
    master.gain.exponentialRampToValueAtTime(0.32, now + 0.035);
    master.gain.setValueAtTime(0.32, Math.max(now + 0.05, end - 0.12));
    master.gain.exponentialRampToValueAtTime(0.0001, end);
    master.connect(ctx.destination);

    const partials = [
      { multiple:1, gain:0.78 },
      { multiple:2, gain:0.32 },
      { multiple:3, gain:0.18 },
      { multiple:4, gain:0.10 }
    ];

    const nodes = [master];
    for (const part of partials) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f0 * part.multiple, now);
      gain.gain.setValueAtTime(part.gain, now);
      osc.connect(gain);
      gain.connect(master);
      osc.start(now);
      osc.stop(end + 0.03);
      nodes.push(osc, gain);
    }
    activeNodes = nodes;

    playingUntil = performance.now() + durationMs + 300;

    const note = typeof noteFromMidi === 'function' ? noteFromMidi(midi) : { name:'기준음' };
    setStatus(`${note.name} · ${f0.toFixed(1)} Hz 재생 중`);

    const button = document.getElementById('referenceToneBtn');
    if (button) {
      const old = button.dataset.idleText || button.textContent || '🔊 기준음 듣기';
      button.dataset.idleText = old;
      button.textContent = '🔊 재생 중…';
      button.disabled = true;
      buttonTimer = setTimeout(() => {
        if (token !== toneToken) return;
        button.textContent = old;
        button.disabled = !Number.isFinite(state?.targetMidi);
        setStatus('재생 완료');
      }, durationMs + 120);
    }
  }

  async function startContinuous(midi, { allowPitch = false } = {}) {
    if (!Number.isFinite(midi)) throw new Error('목표음을 먼저 선택해 주세요.');
    stopActiveTone();
    const token = toneToken;
    const ctx = await ensureAudioContext();
    if (token !== toneToken) return;
    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.setValueAtTime(0.0001, now);
    master.gain.exponentialRampToValueAtTime(0.22, now + 0.04);
    master.connect(ctx.destination);
    const nodes = [master];
    for (const [multiple, amplitude] of [[1, 0.78], [2, 0.32], [3, 0.18], [4, 0.10]]) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(midiFrequency(midi) * multiple, now);
      gain.gain.setValueAtTime(amplitude, now);
      osc.connect(gain);
      gain.connect(master);
      osc.start(now);
      nodes.push(osc, gain);
    }
    activeNodes = nodes;
    continuous = true;
    allowPitchDuringTone = allowPitch;
    playingUntil = Infinity;
    setStatus(`${window.VocalScope.noteFromMidi(midi).name} 지속 재생 중`);
  }

  function refreshButton() {
    const button = document.getElementById('referenceToneBtn');
    const label = document.getElementById('referenceToneHint');
    if (!button) return;

    const midi = state?.targetMidi;
    const enabled = Number.isFinite(midi);
    button.disabled = !enabled;

    if (label) {
      if (enabled) {
        const note = noteFromMidi(midi);
        const hz = midiFrequency(midi).toFixed(1);
        label.textContent = `${note.name} · ${note.korean} · ${hz} Hz — 버튼을 누르면 약 1.1초 재생됩니다.`;
      } else {
        label.textContent = '먼저 위의 측정 기준에서 목표음을 선택하세요.';
      }
    }
    setStatus('');
  }

  function installUi() {
    ensureStyles();
    const panel = document.getElementById('targetPanel');
    if (!panel || document.getElementById('referenceToneBtn')) return;

    const row = document.createElement('div');
    row.className = 'reference-tone-row';
    row.innerHTML = '<button id="referenceToneBtn" type="button" class="reference-tone-btn">🔊 기준음 듣기</button>';

    const hint = document.createElement('div');
    hint.id = 'referenceToneHint';
    hint.className = 'reference-tone-hint';

    const status = document.createElement('div');
    status.id = 'referenceToneStatus';
    status.className = 'reference-tone-status';
    status.setAttribute('aria-live', 'polite');

    panel.appendChild(row);
    panel.appendChild(hint);
    panel.appendChild(status);

    document.getElementById('referenceToneBtn').addEventListener('click', async () => {
      const midi = state?.targetMidi;
      try {
        await playMidi(midi);
      } catch (error) {
        console.error('reference tone', error);
        setStatus(String(error?.message || error), true);
      }
    });

    refreshButton();
  }

  // 스피커의 기준음을 사용자의 발성으로 저장하지 않는다.
  if (typeof onPitchResult === 'function') {
    const originalPitchResult = onPitchResult;
    onPitchResult = function(result) {
      if (!allowPitchDuringTone && performance.now() < playingUntil) {
        state.workerBusy = false;
        return;
      }
      return originalPitchResult.call(this, result);
    };
  }

  if (typeof setTarget === 'function') {
    const originalSetTarget = setTarget;
    setTarget = function(midi, options={}) {
      const result = originalSetTarget.call(this, midi, options);
      refreshButton();
      return result;
    };
    if (window.VocalScope) window.VocalScope.setTarget = setTarget;
  }

  window.VocalScopeReferenceTone = {
    prepareTrainingAudio: ensureAudioContext,
    play: playMidi,
    stop: stopActiveTone,
    startContinuous,
    playTraining: (midi, ms = 2000, onEnd) => trainingTone(midi, ms, { onEnd }),
    prepareTrainingRecording,
    playTrainingWithRecording,
    startTrainingContinuous: (midi, options = {}) => trainingTone(midi, Infinity, options),
    get contextState() { return toneContext?.state || 'not-created'; },
    get isPlaying() { return performance.now() < playingUntil; },
    get isContinuous() { return continuous; }
  };

  document.addEventListener('visibilitychange', () => { if (document.hidden) stopActiveTone(); });
  window.addEventListener('pagehide', stopActiveTone);
  window.addEventListener('vs:measurement-start', () => { if (continuous && !allowPitchDuringTone) stopActiveTone(); });

  document.addEventListener('DOMContentLoaded', () => {
    installUi();
    refreshButton();
  });
})();
