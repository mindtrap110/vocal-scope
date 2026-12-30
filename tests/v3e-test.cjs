'use strict';
const assert=require('node:assert/strict');
const {IDBFactory}=require('fake-indexeddb');
const {fixture}=require('./training-fixture.cjs');
const options={indexedDB:new IDBFactory()};
const date='2026-12-29';
let f;
const $=id=>f.$(id),day=()=>f.w.VocalV3e.load(date);
const click=()=>$('measureBtn').click();
const wait=async predicate=>{
  for(let i=0;i<2000;i++){
    await f.flush();
    if(predicate())return;
    await new Promise(resolve=>setImmediate(resolve));
  }
  throw Error([day()?.step,$('judgementActionError').textContent,$('judgementInstruction').textContent,f.errors].join(' '));
};
const read=file=>new Promise((resolve,reject)=>{
  const r=new f.w.FileReader();r.onload=()=>resolve(Buffer.from(r.result));r.onerror=reject;r.readAsArrayBuffer(file);
});
async function reload(){
  const seed=f.seed(),now=f.w.Date.now();await f.close();f=await fixture(seed,options);
  await f.advance(now-f.w.Date.now()+100);
}
async function checkTone(){
  await f.flush();
  if(f.w.qaMicDelay)await f.advance(f.w.qaMicDelay);
  const start=f.w.performance.now();
  const events=f.audioEvents;
  const tones=events.filter(e=>e.type==='toneStart').slice(-12);
  const stops=events.filter(e=>e.type==='toneStop').slice(-12);
  const midi=day().rounds[day().cursor].targetMidi;
  assert.equal(tones.length,12);
  tones.forEach((t,i)=>{
    assert.equal(t.hz,440*2**((midi-69)/12)*(i+1));
    assert.ok(Math.abs(stops[i].when-t.when-2)<1e-8);
  });
  const track=events.findLast(e=>e.type==='mic').track;
  const n=events.filter(e=>e.type==='inputConnect').length;
  await f.advance(1999);
  assert.equal(track.enabled,false);
  assert.equal(events.filter(e=>e.type==='inputConnect').length,n);
  assert.equal(f.w.VocalScope.state.measuring,false);
  await f.advance(1);
  assert.equal(track.enabled,true);
  assert.equal(events.findLast(e=>e.type==='inputConnect').at,start+2000);
  assert.equal(f.w.VocalScope.state.measuring,true);
}
async function run(fail){
  f=await fixture({}, {indexedDB:new IDBFactory()});
  options.indexedDB=f.w.indexedDB;
  f.training(true);f.change('judgementProtocol','v3e');f.change('judgementDate',date);
  $('judgementTargets').value='A2 D#3 F3 D#3 G3 D3 B2 C3 C#3 C3 A2 A#2';
  for(let i=0;i<12;i++){
    f.w.qaMicDelay=310;
    click();await checkTone();
    f.w.qaMicDelay=0;
    assert.equal(day().step,'capturing');
    assert.equal($('v3eCondition').textContent,'');
    await f.advance(500);
    if(fail&&i===0){
      click();await f.advance(1);assert.equal(day().step,'firstFailed');
      click();await checkTone();
    }
    await f.advance(3450);
    await wait(()=>day().step==='live');
    if(i===0)await reload();
    f.change('judgementDirection','match');f.change('judgementConfidence','3');
    await wait(()=>!$('measureBtn').disabled);
    assert.equal($('v3eCondition').textContent,'');
    assert.equal($('judgementResult').textContent,'');
    assert.equal(f.w.getComputedStyle(f.w.document.querySelector('.graph-card')).display,'none');
    const playback=day().order[i]==='playback';
    click();await f.advance(4490);
    assert.equal(day().step,'reviewPlaying');
    assert.ok($('measureBtn').classList.contains('hidden'));
    const media=f.audioEvents.findLast(e=>e.type==='mediaPlay');
    const wav=await read(media.blob);
    assert.equal(wav.length,44+48000*9);
    const voice=wav.subarray(44+48000*3);
    assert.ok(!wav.subarray(44+48000*2,44+48000*3).some(x=>x));
    assert.equal(voice.some(x=>x!==0),playback);
    if(playback){
      const original=await f.w.VocalV3e.get(day().row.firstId);
      const a=await f.w.VocalScopeReferenceTone.prepareTrainingRecording(day().rounds[i].targetMidi,original,{voiceGain:4});
      assert.deepEqual(wav,await read(a.blob));
    }
    await f.advance(20);
    assert.equal(day().step,'reviewAnswer');
    assert.equal($('v3eReviewFields').classList.contains('hidden'),!playback);
    assert.ok(!$('v3eReviewFields').querySelector('[value=match]'));
    if(playback){f.change('v3eDirection','high');f.change('v3eConfidence','2');}
    else assert.equal($('measureBtn').textContent,'다음');
    click();await f.flush();
    if(i===0){
      const saved=day();await reload();
      assert.equal(day().step,'secondReady');
      assert.deepEqual([...day().order],[...saved.order]);
      assert.deepEqual({...day().row.live},{...saved.row.live});
      assert.ok(await f.w.VocalV3e.get(saved.row.firstId));
      click();await f.flush();
    }
    await checkTone();
    assert.equal($('judgementResult').textContent,'');
    if(fail&&i===0){
      await f.advance(500);click();await f.flush();
      assert.equal(day().step,'secondTone');
      assert.equal($('judgementInstruction').textContent,'다시 불러 주세요');
      await checkTone();await f.advance(500);click();await f.advance(1);
    }else await f.advance(3500);
    await wait(()=>day().step==='eResult');
    assert.match($('judgementResult').textContent,fail&&!i?/2차 측정 실패/:/1차 .*¢ → 2차 .*¢/);
    click();
  }
  assert.equal(day().step,'done');
  const files=[];
  f.w.navigator.canShare=()=>true;f.w.navigator.share=async({files:[file]})=>files.push(file);
  for(const id of ['v3eCsvBtn','v3eWavBtn','trainingExportBtn']){
    const n=files.length;$(id).click();await wait(()=>files.length>n);
  }
  const [header,...rows]=(await read(files[0])).toString().trim().split(/\r?\n/).map(s=>s.split(','));
  assert.equal(header.length,28);assert.equal(rows.length,12);
  assert.equal(rows.filter(r=>r[3]==='playback').length,6);
  for(const [i,r] of rows.entries()){
    assert.equal(r.length,28);
    assert.equal(header[4],'first_reference_ended_at_iso');
    const times=r.slice(4,12).map(Date.parse);
    assert.ok(Math.abs((times[1]-times[0])-(times[7]-times[6]))<=100);
    assert.ok(times.every((t,k)=>Number.isFinite(t)&&(!k||t>=times[k-1])));
    assert.equal(r[20],r[3]==='playback'?'high':'');
    assert.equal(r[13]==='',fail&&i===0);
    assert.equal(r[14],fail&&!i?'failed':'ok');
    assert.deepEqual(r.slice(22,24),fail&&!i?['2','2']:['1','1']);
  }
  const zip=await read(files[1]);assert.equal(zip.readUInt16LE(zip.length-12),fail?23:24);
  const json=JSON.parse(await read(files[2]));
  assert.equal(json.sessions.filter(s=>s.training.stage==='discarded').length,fail?3:0);
  for(const s of json.sessions){
    assert.equal(s.training.protocol,'v3e');
    assert.equal(s.training.condition,day().order[s.training.trial-1]);
    if(s.training.stage==='second')assert.equal(s.training.initialSessionId,day().results[s.training.trial-1].firstId);
  }
  let previous=day().order;
  for(let i=0;i<100;i++){
    const next=f.w.VocalV3e.shuffle();
    assert.notEqual(next.join(),previous.join());
    assert.equal(next.filter(c=>c==='reference').length,6);
    previous=next;
  }
  assert.deepEqual(f.errors,[]);await f.close();
  console.log('v3e 12 trials passed; failed case:',fail);
}
run(false).then(()=>run(true)).catch(e=>{console.error(e);process.exitCode=1;});
