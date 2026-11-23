'use strict';
const assert=require('node:assert/strict');
const {fixture}=require('./training-fixture.cjs');

const KEY='vocalScopeIntegratedRecordingAPrime',RATE=48000;
const day=f=>JSON.parse(f.w.localStorage.getItem(KEY));
const record=f=>f.records().find(r=>r.training?.protocol==='a-prime'&&r.training.stage==='initial');
const pcm=value=>Math.round(value*(value<0?32768:32767))||0;
async function bytes(f,blob){
  return Buffer.from(await new Promise((resolve,reject)=>{
    const reader=new f.w.FileReader();
    reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsArrayBuffer(blob);
  }));
}
function zipWav(zip){
  assert.equal(zip.readUInt32LE(0),0x04034b50);
  const start=30+zip.readUInt16LE(26)+zip.readUInt16LE(28);
  return zip.subarray(start,start+zip.readUInt32LE(18));
}

(async()=>{
  const f=await fixture();
  const T=f.w.VocalScopeReferenceTone;
  // Check every sample against a fixed gain, including loud peaks. This must
  // neither normalize a quieter take nor change the source Float32Array.
  for(const amplitude of [0.01,0.1,0.4,0.9]){
    const samples=new Float32Array([-amplitude,0,amplitude/3,amplitude]);
    const original=Array.from(samples),clip={samples,sampleRate:RATE};
    const raw=await bytes(f,(await T.prepareTrainingRecording(45,clip)).blob);
    const replay=await T.prepareTrainingRecording(45,clip,{voiceGain:4});
    const boosted=await bytes(f,replay.blob);
    const gain=Math.max(1,Math.min(4,0.95/Math.abs(samples[0])));
    assert.equal(replay.appliedVoiceGain,gain);
    assert.deepEqual(Array.from(samples),original);
    const start=44+2*RATE*1.5;
    assert.deepEqual(boosted.subarray(0,start),raw.subarray(0,start),'reference and gap stay byte-identical');
    for(let i=0;i<samples.length;i++){
      assert.equal(raw.readInt16LE(start+2*i),pcm(samples[i]));
      const expected=Math.fround(samples[i]*gain);
      assert.equal(boosted.readInt16LE(start+2*i),pcm(expected));
      assert.ok(Math.abs(expected)<=Math.fround(0.95),'boost creates no clipped peaks');
    }
  }

  f.training(true);f.change('judgementProtocol','a-prime');
  f.change('judgementDate','2026-11-23');
  f.$('judgementTargets').value='A2 D#3 F3 D#3 G3 D3 B2 C3 C#3 C3 A2 A#2';
  const b=f.$('measureBtn'),control=f.$('aPrimeReplayGain');
  assert.equal(control.value,'4','quiet playback is increased by default');
  b.click();await f.advance(2100);b.click();await f.advance(3500);
  assert.equal(day(f).step,'aPrimeListenReady');
  assert.equal(record(f).levelDb,-30,'input RMS is unaffected by replay volume');
  assert.equal(record(f).assessment.medianCents,80);
  const measured=JSON.stringify(record(f).assessment);
  f.change('aPrimeLiveDirection','low');f.change('aPrimeLiveSize','lt_semitone');f.change('aPrimeLiveConfidence','3');
  b.click();await f.flush();
  assert.equal(control.disabled,true);
  f.change('aPrimeReplayGain','8');assert.equal(control.value,'4','volume is locked while playing');
  const first=await bytes(f,f.audioEvents.findLast(e=>e.type==='mediaPlay').blob);
  await f.advance(4510);
  assert.equal(record(f).training.preRevealPlays,1);
  f.change('aPrimeReplayGain','8');await f.flush();
  f.$('aPrimeReplayBtn').click();await f.flush();
  const second=await bytes(f,f.audioEvents.findLast(e=>e.type==='mediaPlay').blob);
  await f.advance(4510);
  assert.equal(record(f).training.preRevealPlays,2);
  assert.equal(f.audioEvents.filter(e=>e.type==='mediaPlay').length,2,'changing volume does not grant extra listens');
  f.$('aPrimeReplayBtn').click();await f.flush();
  assert.equal(f.audioEvents.filter(e=>e.type==='mediaPlay').length,2);
  assert.equal(f.$('judgementResult').textContent,'','volume setting does not reveal the result');
  f.change('aPrimePlaybackDirection','match');f.change('aPrimePlaybackConfidence','2');b.click();
  assert.equal(day(f).step,'aPrimeResult');
  assert.equal(JSON.stringify(record(f).assessment),measured);
  assert.equal(record(f).levelDb,-30);

  const files=[];
  f.w.navigator.canShare=()=>true;
  f.w.navigator.share=async({files:[file]})=>{files.push(file);};
  f.$('aPrimeWavBtn').click();await f.flush();
  const wav=zipWav(await bytes(f,files[0]));
  assert.equal(wav.readUInt32LE(40),RATE*3*2,'WAV export contains the original three-second voice only');
  const start=44+2*RATE*1.5;
  let energy=0,boostedEnergy=0;
  for(let i=0;i<RATE*3;i++){
    const hz=440*2**((45+0.8-69)/12);
    const raw=Math.fround(Math.SQRT2*10**(-30/20)*Math.sin(2*Math.PI*hz*((48+i)/RATE)));
    assert.equal(wav.readInt16LE(44+2*i),pcm(raw),'export keeps original recorded samples');
    assert.equal(first.readInt16LE(start+2*i),pcm(Math.fround(raw*4)));
    assert.equal(second.readInt16LE(start+2*i),pcm(Math.fround(raw*8)));
    energy+=wav.readInt16LE(44+2*i)**2;
    boostedEnergy+=first.readInt16LE(start+2*i)**2;
  }
  assert.ok(Math.abs(10*Math.log10(boostedEnergy/energy)-12.0412)<0.01,'default listening copy is about 12 dB louder');
  assert.deepEqual(first.subarray(0,start),second.subarray(0,start));
  const resumed=await fixture(f.seed());
  assert.equal(resumed.$('aPrimeReplayGain').value,'8');
  assert.deepEqual(resumed.errors,[]);await resumed.close();
  assert.deepEqual(f.errors,[]);await f.close();
  console.log('A′ volume: +12 dB default, fixed selectable gain, peak headroom, unchanged reference/measurement/WAV, two-listen limit and setting restore passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
