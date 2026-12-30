'use strict';
window.VocalV3e = (() => {
  const prefix='vocalScopeV3e:', selectedKey='vocalScopeV3eDate';
  const key=date=>prefix+date;
  const load=date=>JSON.parse(localStorage.getItem(key(date))||'null');
  function locked(record){
    const t=record?.training;
    if(t?.protocol!=='v3e')return false;
    try{return !load(t.dayId)?.results?.[t.trial-1];}catch(_){return true;}
  }
  function shuffle(){
    const order=Array.from({length:12},(_,i)=>i<6?'playback':'reference');
    for(let i=11;i>0;i--){
      const j=Math.floor(Math.random()*(i+1));
      [order[i],order[j]]=[order[j],order[i]];
    }
    // Exclude the immediately preceding session, even across reloads.
    const lastKey=prefix+'lastOrder';
    if(order.join()===localStorage.getItem(lastKey)){
      const j=order.findIndex(value=>value!==order[0]);
      [order[0],order[j]]=[order[j],order[0]];
    }
    localStorage.setItem(lastKey,order.join());
    return order;
  }
  let connection;
  function open(){
    if(!connection)connection=new Promise((resolve,reject)=>{
      const req=indexedDB.open('vocalScopeV3eAudio',1);
      req.onupgradeneeded=()=>req.result.createObjectStore('clips');
      req.onerror=()=>reject(req.error);
      req.onsuccess=()=>resolve(req.result);
    }).catch(e=>{connection=null;throw e;});
    return connection;
  }
  async function transaction(mode,action){
    const db=await open();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('clips',mode);
      const req=action(tx.objectStore('clips'));
      tx.oncomplete=()=>resolve(req.result);
      tx.onabort=()=>reject(tx.error);
    });
  }
  const put=(id,clip)=>transaction('readwrite',s=>s.put(clip,id));
  const get=id=>transaction('readonly',s=>s.get(id));
  window.addEventListener('vs:history-cleared',()=>{
    for(const k of Object.keys(localStorage))if(k.startsWith(prefix)||k===selectedKey)localStorage.removeItem(k);
    transaction('readwrite',s=>s.clear()).catch(console.error);
  });
  window.addEventListener('vs:history-session-deleted',e=>{
    if(e.detail?.id)transaction('readwrite',s=>s.delete(e.detail.id)).catch(console.error);
  });
  const header='session_date,trial,target_note,condition,first_reference_ended_at_iso,first_started_at_iso,first_ended_at_iso,realtime_confirmed_at_iso,review_ended_at_iso,review_confirmed_at_iso,second_reference_ended_at_iso,second_started_at_iso,first_error_cents,second_error_cents,second_status,first_level_dbfs,second_level_dbfs,realtime_direction,realtime_size,realtime_confidence,playback_direction,playback_confidence,first_takes,second_takes,echo_cancellation,noise_suppression,auto_gain_control,mic_fallback';
  const iso=ms=>new Date(ms).toISOString();
  function csv(day){
    const lines=day.results.map((r,i)=>{
      const m=r.mic||{},j=r.live,p=r.playback;
      return [day.dayId,i+1,day.rounds[i].targetNote,day.order[i],Number.isFinite(r.firstToneEnd)?iso(r.firstToneEnd):null,iso(r.start),iso(r.end),
        iso(r.confirmed),iso(r.reviewEnd),iso(r.reviewConfirmed),iso(r.toneEnd),iso(r.secondStart),
        r.firstError,r.secondError,r.secondId?'ok':'failed',r.firstLevel,r.secondLevel,
        j.direction,j.size,j.confidence,p?.direction,p?.confidence,r.firstTakes,r.secondTakes,
        ...window.VocalAPrime.MIC_FIELDS.map(k=>m[k]??'unknown'),m.fallbackConstraints??'unknown'].join(',');
    });
    return '\ufeff'+[header,...lines,''].join('\r\n');
  }
  async function download(date,wav){
    const day=load(date);
    if(day?.step!=='done'||day.results.length!==12)throw new Error('해당 날짜의 12회를 먼저 완료해 주세요.');
    const options={fallbackOnShareError:true};
    if(!wav)Object.assign(options,{filename:'vocal-scope-v3e-'+date+'.csv',content:csv(day),type:'text/csv;charset=utf-8'});
    else{
      const files=[];
      for(const [i,r] of day.results.entries()){
        for(const [j,id] of [r.firstId,r.secondId].entries()){
          if(!id)continue;
          const clip=await get(id);
          if(!clip)throw new Error((i+1)+'회 녹음 원본을 찾지 못했습니다.');
          const name=[date,String(i+1).padStart(2,'0'),day.rounds[i].targetNote,j+1].join('_')+'.wav';
          files.push({name,bytes:window.VocalAPrime.encodeWav(clip)});
        }
      }
      Object.assign(options,{filename:'vocal-scope-v3e-wav-'+date+'.zip',content:window.VocalAPrime.makeZip(files),type:'application/zip'});
    }
    await window.VocalHistoryShare.shareOrDownloadFile(options);
  }
  return {key,load,selectedKey,locked,shuffle,put,get,download};
})();
