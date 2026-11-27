import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker,{apiClient,scheduled} from '../src/worker.mjs';
const now=()=>Math.floor(Date.now()/1000);
function environment(){
  const db=new DatabaseSync(':memory:');db.exec(readFileSync(new URL('../schema.sql',import.meta.url),'utf8'));
  return {API_TOKEN:'x'.repeat(64),IRAIL_USER_AGENT:'test', DB:{prepare(sql){let values=[];return{bind(...v){values=v;return this},async first(){return db.prepare(sql).get(...values)??null},async run(){const r=db.prepare(sql).run(...values);return {meta:{changes:r.changes}}}}}}};
}
const request=(env,path,method='GET',body)=>worker.fetch(new Request('https://test.invalid'+path,{method,headers:{Authorization:'Bearer '+env.API_TOKEN},...(body?{body:JSON.stringify(body)}:{})}),env);
function journey(){return {departure:{station:'Gent',vehicle:'BE.NMBS.IC1',time:now()+600,delay:'0'},arrival:{station:'Leuven',vehicle:'BE.NMBS.IC1',time:now()+3600,delay:'0'}}}
test('API rejects missing authentication',async()=>{
 const r=await worker.fetch(new Request('https://test.invalid/journey'),environment());assert.equal(r.status,401);
});
test('follow, restore, confirm boarding, rotate token and stop',async()=>{
 const env=environment();let r=await request(env,'/journey','PUT',{journey:journey(),token:'t'.repeat(50)});assert.equal(r.status,200);
 const first=await r.json();assert.equal(first.boarded,null);assert.equal(first.token,undefined);assert.ok(first.expiresAt>now()+86400);
 r=await request(env,'/boarding','PUT',{index:0});assert.equal((await r.json()).boarded,0);
 r=await request(env,'/token','PUT',{token:'z'.repeat(60)});assert.equal(r.status,200);
 r=await request(env,'/journey');assert.equal((await r.json()).id,first.id);
 await request(env,'/journey','DELETE');r=await request(env,'/journey');assert.equal(await r.json(),null);
});
test('invalid boarding index rejected',async()=>{
 const env=environment();await request(env,'/journey','PUT',{journey:journey(),token:'t'.repeat(50)});
 assert.equal((await request(env,'/boarding','PUT',{index:8})).status,400);
});
test('stale API timestamps rejected and backoff persisted',async()=>{
 const env=environment(),original=globalThis.fetch;
 try{
  globalThis.fetch=async()=>Response.json({timestamp:now()-400,stops:{stop:[]}});
  await assert.rejects(()=>apiClient(env)('vehicle',{id:'a'}),/stale/);
  globalThis.fetch=async()=>new Response('',{status:429,headers:{'Retry-After':'180'}});
  await assert.rejects(()=>apiClient(env)('vehicle',{id:'b'}),/pause/);
  let called=false;globalThis.fetch=async()=>{called=true;return Response.json({timestamp:now()})};
  await assert.rejects(()=>apiClient(env)('vehicle',{id:'c'}),/pause/);assert.equal(called,false);
 }finally{globalThis.fetch=original;}
});
test('cached response reused without extra requests',async()=>{
 const env=environment(),original=globalThis.fetch;let count=0;
 try{globalThis.fetch=async()=>{count++;return Response.json({timestamp:now(),stops:{stop:[]}},{headers:{'Cache-Control':'max-age=90'}})};
 await apiClient(env)('vehicle',{id:'a'});await apiClient(env)('vehicle',{id:'a'});assert.equal(count,1);
 }finally{globalThis.fetch=original;}
});
test('expired journeys removed by scheduled monitor',async()=>{
 const env=environment();await request(env,'/journey','PUT',{journey:journey(),token:'t'.repeat(50)});
 const r=await env.DB.prepare('SELECT data FROM monitor WHERE id=1').first();const s=JSON.parse(r.data);s.expiresAt=now()-1;
 await env.DB.prepare('UPDATE monitor SET data=? WHERE id=1').bind(JSON.stringify(s)).run();
 await scheduled(env);assert.equal(await (await request(env,'/journey')).json(),null);
});
test('push endpoint signs OAuth and sends visible high-priority expiring notification',async()=>{
 const env=environment(),original=globalThis.fetch;
 const keys=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
 const bytes=await crypto.subtle.exportKey('pkcs8',keys.privateKey);
 env.FIREBASE_SERVICE_ACCOUNT=JSON.stringify({project_id:'test-project',client_email:'test@example.invalid',private_key:'-----BEGIN PRIVATE KEY-----\n'+Buffer.from(bytes).toString('base64')+'\n-----END PRIVATE KEY-----'});
 let message;
 try{
  globalThis.fetch=async(url,options)=>{
   if(String(url).includes('oauth2')){assert.match(options.body.get('assertion'),/^[^.]+\.[^.]+\.[^.]+$/);return Response.json({access_token:'test-oauth',expires_in:3600});}
   message=JSON.parse(options.body).message;return Response.json({name:'test-message'});
  };
  const response=await request(env,'/test-push','POST',{token:'t'.repeat(50)});
  assert.equal(response.status,200);assert.equal(message.android.priority,'HIGH');
  assert.equal(message.android.notification.channel_id,'journey_alerts');
  assert.ok(parseInt(message.android.ttl)<=60);assert.equal(message.notification.title,'Journey alerts are ready');
 }finally{globalThis.fetch=original;}
});
test('connection-search HTTP 404 is an empty result, not a failed search',async()=>{
 const env=environment(),original=globalThis.fetch;
 try{globalThis.fetch=async()=>new Response('',{status:404});
 assert.deepEqual((await apiClient(env)('connections',{from:'a',to:'b'})).connection,[]);
 await assert.rejects(()=>apiClient(env)('vehicle',{id:'a'}),/vehicle HTTP 404/);
 }finally{globalThis.fetch=original;}
});
test('scheduled platform push is sent before search failure and not repeated next cycle',async()=>{
 const env=environment(),original=globalThis.fetch,j=journey();j.departure.platform='2';j.arrival.platform='4';
 await request(env,'/journey','PUT',{journey:j,token:'t'.repeat(50)});
 env.FIREBASE_SERVICE_ACCOUNT=JSON.stringify({project_id:'test-project'}); // Prior push test populated cached OAuth.
 let pushes=0,searches=0;
 try {
  globalThis.fetch=async(url,options)=>{
   const u=new URL(url);
   if(u.hostname==='fcm.googleapis.com'){pushes++;assert.equal(searches,0);return Response.json({name:'accepted'});}
   if(u.pathname.includes('connections')){searches++;assert.equal(pushes,1);return new Response('',{status:503});}
   return Response.json({timestamp:now(),stops:{stop:[j.departure,j.arrival].map((p,i)=>({station:p.station,
    scheduledDepartureTime:p.time,scheduledArrivalTime:p.time,departureDelay:'0',arrivalDelay:'0',departureCanceled:'0',arrivalCanceled:'0',left:'0',arrived:'0',platform:i===0?'5':'4'}))}});
  };
  await scheduled(env);
  const s=await (await request(env,'/journey')).json();
  assert.equal(pushes,1);assert.equal(s.platformNotified[0],'5');assert.ok(s.lastPushAcceptedAt);assert.match(s.error,/HTTP 503/);
  await scheduled(env);assert.equal(pushes,1);
 }finally{globalThis.fetch=original;}
});

test('new follow defaults to automatic; missed-train correction persists and can be cleared',async()=>{
 const env=environment();let r=await request(env,'/journey','PUT',{journey:journey(),token:'t'.repeat(50)});
 assert.equal((await r.json()).trackingMode,'auto');
 r=await request(env,'/progress','PUT',{mode:'missed',index:0});
 assert.equal((await r.json()).trackingMode,'missed');
 let current=await (await request(env,'/journey')).json();assert.equal(current.missedLeg,0);
 assert.equal((await request(env,'/progress','PUT',{mode:'missed',index:8})).status,400);
 r=await request(env,'/progress','PUT',{mode:'auto'});current=await r.json();
 assert.equal(current.trackingMode,'auto');assert.equal(current.missedLeg,null);
});
