import {evaluate,validateJourney,legs,n,expected,identity} from './engine.mjs';
const seconds=()=>Math.floor(Date.now()/1000);
const json=(v,status=200)=>Response.json(v,{status,headers:{'Cache-Control':'no-store'}});
const digest=async s=>new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)));
async function authorized(req,env){
  if(!env.API_TOKEN || env.API_TOKEN.length<32) return false;
  const a=await digest(req.headers.get('Authorization')||''),b=await digest('Bearer '+env.API_TOKEN);
  return a.reduce((diff,x,i)=>diff|(x^b[i]),0)===0;
}
const row=env=>env.DB.prepare('SELECT * FROM monitor WHERE id=1').first();
const publicState=s=>{if(!s)return null;const {token,sent,alerts,...safe}=s;return safe;};
function apiClient(env){
  let last=0;
  return async(endpoint,params)=>{
    const url=new URL(`https://api.irail.be/v1/${endpoint}/`);
    url.search=new URLSearchParams({format:'json',lang:'nl',...params});
    const now=seconds();
    const cached=await env.DB.prepare('SELECT body FROM cache WHERE url=? AND until>?').bind(url.href,now).first();
    if(cached){ const data=JSON.parse(cached.body); if(now-n(data.timestamp)>180)throw Error('Timetable data is stale'); return data; }
    const control=await env.DB.prepare('SELECT blocked_until FROM control WHERE id=1').first();
    if(control?.blocked_until>now)throw Error('Timetable service requested a pause');
    const wait=400-(Date.now()-last); if(wait>0)await new Promise(r=>setTimeout(r,wait));
    last=Date.now();
    const res=await fetch(url,{headers:{'User-Agent':env.IRAIL_USER_AGENT,Accept:'application/json'},signal:AbortSignal.timeout(10000)});
    if(res.status===429){
      const value=res.headers.get('Retry-After');
      const delay=/^\d+$/.test(value||'')?Number(value):Math.ceil((Date.parse(value)-Date.now())/1000);
      await env.DB.prepare('UPDATE control SET blocked_until=? WHERE id=1').bind(now+Math.max(60,Number.isFinite(delay)?delay:300)).run();
      throw Error('Timetable service requested a pause');
    }
    if(res.status===404 && endpoint==='connections')return {timestamp:now,connection:[]};
    if(!res.ok)throw Error(`${endpoint} HTTP ${res.status}`);
    const data=await res.json(); if(data.error||data.exception)throw Error('Timetable data unavailable');
    if(!data.timestamp || now-n(data.timestamp)>180 || n(data.timestamp)>now+60)throw Error('Timetable data is stale');
    const ttl=Math.max(60,Number(/max-age=(\d+)/.exec(res.headers.get('Cache-Control')||'')?.[1]||60));
    await env.DB.prepare('INSERT OR REPLACE INTO cache(url,until,body) VALUES(?,?,?)').bind(url.href,now+ttl,JSON.stringify(data)).run();
    return data;
  };
}
let oauth;
const b64=bytes=>btoa(String.fromCharCode(...bytes)).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
const encode=s=>b64(new TextEncoder().encode(s));
async function accessToken(account){
  if(oauth?.expires>seconds()+60)return oauth.token;
  const now=seconds(), head=encode(JSON.stringify({alg:'RS256',typ:'JWT'}));
  const payload=encode(JSON.stringify({iss:account.client_email,scope:'https://www.googleapis.com/auth/firebase.messaging',aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+3600}));
  const pem=account.private_key.replace(/-----[^-]+-----|\s/g,'');
  const key=await crypto.subtle.importKey('pkcs8',Uint8Array.from(atob(pem),c=>c.charCodeAt(0)),{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
  const sig=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key,new TextEncoder().encode(head+'.'+payload));
  const res=await fetch('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:head+'.'+payload+'.'+b64(new Uint8Array(sig))}),signal:AbortSignal.timeout(10000)});
  if(!res.ok)throw Error('Push authorization failed');
  const data=await res.json();oauth={token:data.access_token,expires:now+data.expires_in};return oauth.token;
}
async function push(env,state,alert){
  const ttl=Math.min(300,alert.expires-seconds());if(ttl<=0)return;
  let account; try { account=JSON.parse(env.FIREBASE_SERVICE_ACCOUNT); } catch (_) { throw Error('Firebase server credentials are not configured'); }
  const token=await accessToken(account);
  const res=await fetch(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`,{
    method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},signal:AbortSignal.timeout(10000),
    body:JSON.stringify({message:{token:state.token,notification:{title:alert.title,body:alert.body},data:{journeyId:state.id,expires:String(alert.expires)},
      android:{priority:'HIGH',ttl:ttl+'s',notification:{channel_id:'journey_alerts',sound:'default',tag:alert.key.startsWith('alternative:')?'journey-alternative':'journey-update'}},
      apns:{headers:{'apns-priority':'10','apns-expiration':String(seconds()+ttl)},payload:{aps:{sound:'default'}}}}})});
  if(!res.ok){if(res.status===401)oauth=null;throw Error(`Push request rejected (HTTP ${res.status}); check device registration and server credentials`);}
  return true;
}
async function scheduled(env){
  const now=seconds();
  await env.DB.prepare('DELETE FROM cache WHERE until<?').bind(now-3600).run();
  const r=await env.DB.prepare('UPDATE monitor SET lease_until=? WHERE id=1 AND lease_until<? RETURNING *').bind(now+240,now).first();
  if(!r)return;
  const state=JSON.parse(r.data);
  try{
    if(state.arrived || state.expiresAt<=now){
      if(state.expiresAt<=now)await env.DB.prepare('DELETE FROM monitor WHERE id=1 AND revision=?').bind(r.revision).run();
      return;
    }
    if(n(state.journey.departure.time)-1800>now)return;
    const attempted=new Set(), pushFailures=[];
    const deliver=async snapshot=>{
      snapshot.sent={...state.sent};
      snapshot.platformNotified={...state.platformNotified};
      snapshot.platformVersion={...state.platformVersion};
      for(const alert of snapshot.alerts.filter(a=>!snapshot.sent[a.key]&&!attempted.has(a.key)).slice(0,3)){
        if((await row(env))?.revision!==r.revision)throw Error('Journey changed during check');
        attempted.add(alert.key);
        try {
          const accepted=await push(env,snapshot,alert);
          if(!accepted)continue;
          snapshot.sent[alert.key]=seconds();
          snapshot.lastPushAcceptedAt=seconds();snapshot.lastPushError=pushFailures.join(' ')||null;
          if(alert.platformIndex!=null){
            snapshot.platformNotified[alert.platformIndex]=alert.platformValue;
            snapshot.platformVersion[alert.platformIndex]=(snapshot.platformVersion[alert.platformIndex]??0)+1;
          }
          if(alert.key.startsWith('delay:'))snapshot.notifiedArrival=expected(snapshot.live.arrival);
          console.log(JSON.stringify({event:'push_accepted',kind:alert.key.split(':')[0],at:seconds()}));
        } catch(e) {
          pushFailures.push(e.message);snapshot.lastPushError=pushFailures.join(' ');
          console.log(JSON.stringify({event:'push_failed',reason:e.message,at:seconds()}));
        }
      }
      const {alerts,...saved}=snapshot;
      Object.assign(state,saved);
      saved.error=[saved.error,saved.lastPushError].filter(Boolean).join(' ')||null;
      await env.DB.prepare('UPDATE monitor SET data=? WHERE id=1 AND revision=?').bind(JSON.stringify(saved),r.revision).run();
    };
    const next=await evaluate(state,apiClient(env),now,async core=>{
      if((await row(env))?.revision!==r.revision)throw Error('Journey changed during check');
      await deliver(core);
    });
    if(next.arrived){next.alternatives=[];next.alerts=[];}
    if((await row(env))?.revision!==r.revision)return;
    if(next.error)console.log(JSON.stringify({event:'alternative_search_failed',reason:next.error,at:seconds()}));
    await deliver(next);
  }catch(e){
    state.error=e.message; state.journeyError=e.message; state.alternatives=[];
    await env.DB.prepare('UPDATE monitor SET data=? WHERE id=1 AND revision=?').bind(JSON.stringify(state),r.revision).run();
  }finally{await env.DB.prepare('UPDATE monitor SET lease_until=0 WHERE id=1 AND revision=?').bind(r.revision).run();}
}
async function handle(req,env){
  if(!await authorized(req,env))return json({error:'Unauthorized'},401);
  const path=new URL(req.url).pathname;
  if(path!=='/journey'&&path!=='/boarding'&&path!=='/token'&&path!=='/test-push'&&path!=='/progress')return json({error:'Not found'},404);
  const r=await row(env),state=r?JSON.parse(r.data):null;
  if(req.method==='GET'&&path==='/journey')return json(publicState(state));
  if(req.method==='DELETE'&&path==='/journey'){
    await env.DB.prepare('DELETE FROM monitor WHERE id=1').run();return json({ok:true});
  }
  if(req.method!=='PUT'&&req.method!=='POST')return json({error:'Method not allowed'},405);
  const raw=await req.text();if(raw.length>64000)return json({error:'Request too large'},413);
  const body=JSON.parse(raw),now=seconds();
  if(path==='/test-push'){
    if(typeof body.token!=='string'||body.token.length<20)throw Error('Device token missing');
    await push(env,{token:body.token,id:'test'},{title:'Journey alerts are ready',body:'Test notification received. Follow a journey to start monitoring.',key:'test',expires:now+60});return json({ok:true});
  }
  if(path==='/journey'){
    validateJourney(body.journey,now);
    if(typeof body.token!=='string'||body.token.length<20||body.token.length>4096)throw Error('Device token missing');
    // Alternative adoption revalidates the current suggestion and its timing.
    if(body.alternativeId){
      if(!state)throw Error('Journey is no longer followed');
      const fresh=await evaluate(state,apiClient(env),now);
      const alt=fresh.alternatives.find(a=>a.id===body.alternativeId);
      if(!alt || alt.expires<=seconds() || identity(body.journey)!==alt.id)throw Error('Alternative no longer available. Refresh the journey.');
      body.journey=alt.journey;
      if((await row(env))?.revision!==r.revision)return json({error:'Journey changed; refresh'},409);
    }
    const next={id:crypto.randomUUID(),journey:body.journey,live:body.journey,token:body.token,boarded:null,trackingMode:'auto',progress:null,
      transferMinutes:Math.min(20,Math.max(3,n(body.transferMinutes)||5)),savingMinutes:Math.min(30,Math.max(1,n(body.savingMinutes)||5)),
      createdAt:now,expiresAt:Math.max(now,n(body.journey.arrival.time))+86400,checkedAt:null,alternatives:[],sent:{},error:null,arrived:false};
    // Monotonically random revision prevents a deleted/recreated journey matching an old cron.
    await env.DB.prepare('INSERT INTO monitor(id,revision,data,lease_until) VALUES(1,?,?,0) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,data=excluded.data,lease_until=0').bind(now*1000+Math.floor(Math.random()*1000),JSON.stringify(next)).run();
    return json(publicState(next));
  }
  if(!state)return json({error:'No followed journey'},404);
  if(path==='/progress'){
    if(body.mode!=='auto'&&body.mode!=='missed')throw Error('Invalid tracking mode');
    const index=body.index??state.progress?.legIndex??state.boarded??0;
    if(!Number.isInteger(index)||index<0||index>=legs(state.journey).length)throw Error('Invalid train');
    state.trackingMode=body.mode;state.missedLeg=body.mode==='missed'?index:null;
    state.arrived=false;state.alternatives=[];
    state.progress={legIndex:index,phase:body.mode==='missed'?'missed':'waiting',message:body.mode==='missed'?'Looking for another train · Updating…':'Following your planned journey · Updating…'};
  }else if(path==='/boarding'){
    if(body.index!==null&&(!Number.isInteger(body.index)||body.index<0||body.index>=legs(state.journey).length))throw Error('Invalid train');
    state.boarded=body.index;state.alternatives=[];
  }else{
    if(typeof body.token!=='string'||body.token.length<20||body.token.length>4096)throw Error('Device token missing');
    if(state.token===body.token)return json(publicState(state));
    state.token=body.token;
  }
  const result=await env.DB.prepare('UPDATE monitor SET data=?,revision=revision+1,lease_until=0 WHERE id=1 AND revision=?').bind(JSON.stringify(state),r.revision).run();
  if(!result.meta.changes)return json({error:'Journey changed; refresh'},409);
  return json(publicState(state));
}
export {apiClient, scheduled};
export default {
  async fetch(req,env){try{return await handle(req,env);}catch(e){return json({error:e.message},400);}},
  async scheduled(controller,env,ctx){ctx.waitUntil(scheduled(env));}
};
