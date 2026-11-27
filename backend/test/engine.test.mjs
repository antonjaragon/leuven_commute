import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluate,searchStops,feasible,refreshJourney,dateParts,validateJourney,inferProgress} from '../src/engine.mjs';
const t=s=>Date.parse(`2026-11-24T${s}:00+01:00`)/1000;
const stop=(name,time,delay=0,extra={})=>({station:name,stationinfo:{id:name},scheduledArrivalTime:String(t(time)),scheduledDepartureTime:String(t(time)+60),arrivalDelay:String(delay),departureDelay:String(delay),arrivalCanceled:'0',departureCanceled:'0',left:'0',arrived:'0',platform:'4',platforminfo:{normal:'1'},...extra});
const point=(name,time,vehicle='BE.NMBS.IC1')=>({station:name,stationinfo:{id:name},time:String(t(time)),delay:'0',vehicle,platform:'4',canceled:'0'});
function fixture(){
  // Synthetic replay: original arrival 08:55, delayed train reaches Zuid 09:28.
  const j={departure:point('Gent','07:55'),arrival:point('Leuven','08:55')};
  const stops=[stop('Gent','07:54',3600,{scheduledDepartureTime:String(t('07:55')),left:'1'}),stop('Zuid','08:28',3600),stop('Leuven','08:55',3600)];
  const alt={departure:point('Zuid','09:36','BE.NMBS.IC2'),arrival:point('Leuven','10:00','BE.NMBS.IC2')};
  // Current train actually expected 10:15 at destination: extra downstream delay.
  stops[2].arrivalDelay='4800';
  const state={journey:j,boarded:0,transferMinutes:5,savingMinutes:5,sent:{}};
  const api=async endpoint=>endpoint==='vehicle'?{stops:{stop:stops}}:endpoint==='connections'?{connection:[alt]}:{departures:{departure:[]}};
  return {j,stops,alt,state,api};
}
test('09:36 Zuid alternative found before the stop, even after original 08:55 arrival',async()=>{
  const f=fixture(),result=await evaluate(f.state,f.api,t('09:20'));
  assert.equal(result.alternatives.length,1);assert.equal(result.alternatives[0].saving,15);
  assert.match(result.alerts.find(a=>a.key.startsWith('alternative:')).body,/09:36/);
  assert.equal(result.arrived,false);
});
test('no recommendation when five-minute platform transfer is impossible',async()=>{
  const f=fixture();f.stops[1].arrivalDelay=67*60;f.alt.departure.platform='9';
  const result=await evaluate(f.state,f.api,t('09:20'));assert.equal(result.alternatives.length,0);
});
test('already passed Zuid is not offered',async()=>{
  const f=fixture();f.stops[1].left='1';
  assert.equal((await evaluate(f.state,f.api,t('09:20'))).alternatives.length,0);
});
test('cancelled alternative excluded',async()=>{
  const f=fixture();f.alt.departure.canceled='1';assert.equal((await evaluate(f.state,f.api,t('09:20'))).alternatives.length,0);
});
test('following automatically tracks departed first train without boarding confirmation',async()=>{
  const f=fixture();f.state.boarded=null;assert.equal((await evaluate(f.state,f.api,t('09:20'))).alternatives.length,1);
});
test('same alternative does not repeatedly notify',async()=>{
  const f=fixture(),first=await evaluate(f.state,f.api,t('09:20'));
  first.sent=Object.fromEntries(first.alerts.map(a=>[a.key,t('09:20')]));
  const next=await evaluate(first,f.api,t('09:21'));assert.equal(next.alerts.filter(a=>a.key.startsWith('alternative:')).length,0);
});
test('expired last-minute recommendation suppressed',async()=>{
  const f=fixture();assert.equal((await evaluate(f.state,f.api,t('09:35'))).alternatives.length,0);
});
test('missing followed stop fails explicitly instead of guessing delays',async()=>{
  const f=fixture();f.stops.pop();await assert.rejects(()=>refreshJourney(f.j,f.api),/stop missing/);
});
test('confirmed destination arrival completes monitoring',async()=>{
  const f=fixture();f.stops[2].arrived='1';assert.equal((await evaluate(f.state,f.api,t('10:15'))).arrived,true);
});
test('tight transfer within an alternative is rejected',()=>{
  const f=fixture();f.alt.vias={via:[{station:'Noord',arrival:point('Noord','09:40','BE.NMBS.IC2'),departure:point('Noord','09:42','BE.NMBS.IC3')}]};
  assert.equal(feasible(f.alt,{available:t('09:25'),ready:t('09:30'),onboard:true},'BE.NMBS.IC1',t('09:20')),false);
});
test('Brussels times use winter and summer offsets',()=>{
  assert.equal(dateParts(Date.parse('2026-11-24T08:36:00Z')/1000).clock,'09:36');
  assert.equal(dateParts(Date.parse('2026-07-24T07:36:00Z')/1000).clock,'09:36');
});
test('invalid dates and walking legs rejected',()=>{
  const f=fixture();validateJourney(f.j,t('09:20'));
  f.j.departure.walking='1';assert.throws(()=>validateJourney(f.j,t('09:20')),/Unsupported/);
});
function zuidCase(){
  const pFrom=point('Gent','07:40','BE.NMBS.P7013'), pTo=point('Zuid','08:32','BE.NMBS.P7013');
  const icFrom=point('Zuid','08:36','BE.NMBS.IC1507'),icTo=point('Leuven','09:04','BE.NMBS.IC1507');
  const j={departure:pFrom,arrival:icTo,vias:{via:[{station:'Zuid',arrival:pTo,departure:icFrom}]}};
  const vehicles={
    'BE.NMBS.P7013':[stop('Gent','07:40',0,{left:'1'}),stop('Zuid','08:32',0,{arrived:'1',left:'1'})],
    'BE.NMBS.IC1507':[stop('Zuid','08:35',16*60,{scheduledDepartureTime:String(t('08:36'))}),stop('Leuven','09:04',28*60)],
    'BE.NMBS.IC407':[stop('Zuid','08:27',9*60,{scheduledDepartureTime:String(t('08:28'))}),stop('Leuven','08:55',9*60)],
  };
  const api=async(endpoint,args)=>{
    if(endpoint==='vehicle')return {stops:{stop:vehicles[args.id]}};
    if(endpoint==='liveboard')return {departures:{departure:[{vehicle:'BE.NMBS.IC407',time:String(t('08:28')),delay:'540',left:'0',platform:'4'}]}};
    // Simulate planner omitting the earlier scheduled IC407 entirely.
    return {connection:[]};
  };
  return {api,vehicles,state:{journey:j,boarded:1,transferMinutes:5,savingMinutes:5,sent:{}}};
}
test('P7013 → IC1507: finds 08:28 IC407 delayed to 08:37 while seated on IC1507 at Zuid',async()=>{
  const f=zuidCase(),result=await evaluate(f.state,f.api,t('08:33'));
  const a=result.alternatives[0];assert.equal(a.journey.departure.vehicle,'BE.NMBS.IC407');
  assert.equal(dateParts(Number(a.journey.departure.time)+Number(a.journey.departure.delay)).clock,'08:37');
  assert.equal(a.saving,28);assert.ok(result.alerts.some(a=>a.key.startsWith('alternative:')));
});
test('same case is found while waiting after confirmed P7013 arrival, before boarding IC1507',async()=>{
  const f=zuidCase();f.state.boarded=0;
  assert.equal((await evaluate(f.state,f.api,t('08:33'))).alternatives[0].journey.departure.vehicle,'BE.NMBS.IC407');
});
test('unknown platform never earns the shorter same-platform allowance',async()=>{
  const f=zuidCase();f.vehicles['BE.NMBS.IC407'][0].platform='?';
  assert.equal((await evaluate(f.state,f.api,t('08:33'))).alternatives.length,0);
});
test('no alert for IC407 once its 08:37 departure has passed',async()=>{
  const f=zuidCase();assert.equal((await evaluate(f.state,f.api,t('08:38'))).alternatives.length,0);
});
test('platform alert reaches urgent callback before failing alternative search',async()=>{
 const f=fixture();f.j.arrival.platform='2';let delivered=false;
 const api=async(endpoint,args)=>{
  if(endpoint==='connections'){assert.equal(delivered,true);throw Error('connections HTTP 503');}
  return f.api(endpoint,args);
 };
 const result=await evaluate(f.state,api,t('09:20'),async core=>{
  assert.ok(core.alerts.some(a=>a.title==='Platform changed'));delivered=true;
 });
 assert.equal(delivered,true);assert.match(result.error,/HTTP 503/);
});
test('unsent platform change survives updating the live snapshot',async()=>{
 const f=fixture();f.j.arrival.platform='2';
 const first=await evaluate(f.state,f.api,t('09:20'));
 const second=await evaluate({...first,alerts:[]},f.api,t('09:21'));
 assert.ok(second.alerts.some(a=>a.title==='Platform changed'));
});
test('platform returning to a previously used number generates a new event',async()=>{
 const f=fixture();f.state.platformNotified={1:'2'};f.state.platformVersion={1:2};f.state.sent={'platform:1:4:0':t('09:10')};
 const result=await evaluate(f.state,f.api,t('09:20'));
 assert.ok(result.alerts.some(a=>a.key==='platform:1:4:2'));
});
test('already flagged changed platform is announced on first monitoring check',async()=>{
 const f=fixture();f.stops[2].platforminfo={normal:'0'};
 assert.ok((await evaluate(f.state,f.api,t('09:20'))).alerts.some(a=>a.title==='Platform changed'));
});

test('P7013 to waiting IC1507 advances automatically with no boarding input',async()=>{
 const f=zuidCase();delete f.state.boarded;
 const result=await evaluate(f.state,f.api,t('08:33'));
 assert.equal(result.progress.legIndex,1);assert.equal(result.progress.phase,'waiting');
 assert.equal(result.alternatives[0].journey.departure.vehicle,'BE.NMBS.IC407');
});
test('clock alone does not advance past an unreported arrival',()=>{
 const f=zuidCase();
 const j=structuredClone(f.state.journey);j.departure.left='1';j.vias.via[0].arrival.arrived='0';
 assert.equal(inferProgress(j,f.state,t('10:00')).legIndex,0);
});
test('departed connection before incoming arrival is flagged, not assumed boarded',async()=>{
 const f=zuidCase();f.vehicles['BE.NMBS.P7013'][1].arrived='0';
 f.vehicles['BE.NMBS.P7013'][1].arrivalDelay='1800';
 f.vehicles['BE.NMBS.IC1507'][0].left='1';
 const result=await evaluate(f.state,f.api,t('08:55'));
 assert.equal(result.progress.legIndex,0);assert.equal(result.progress.phase,'connection_missed');
 assert.equal(result.arrived,false);
});
test('reported missed train remains pinned at its departure station after it leaves',async()=>{
 const f=fixture();f.state.trackingMode='missed';f.state.missedLeg=0;
 const result=await evaluate(f.state,f.api,t('09:20'));
 assert.equal(result.progress.phase,'missed');assert.equal(result.progress.station,'Gent');assert.equal(result.arrived,false);
});
test('new journey completes automatically without a boarding confirmation',async()=>{
 const f=fixture();delete f.state.boarded;f.stops[2].arrived='1';
 assert.equal((await evaluate(f.state,f.api,t('10:15'))).progress.phase,'arrived');
});
test('cancelled connecting train does not advance the inferred passenger',async()=>{
 const f=zuidCase();f.vehicles['BE.NMBS.IC1507'][0].departureCanceled='1';
 const result=await evaluate(f.state,f.api,t('08:33'));
 assert.equal(result.progress.legIndex,0);assert.equal(result.progress.phase,'transfer_at_risk');
});
test('liveboard can recover IC407 when connection planner fails',async()=>{
 const f=zuidCase();
 const api=(endpoint,args)=>{if(endpoint==='connections')throw Error('connections HTTP 503');return f.api(endpoint,args);};
 const result=await evaluate(f.state,api,t('08:33'));
 assert.equal(result.alternatives[0].journey.departure.vehicle,'BE.NMBS.IC407');
 assert.match(result.alternativeError,/HTTP 503/);assert.equal(result.journeyError,null);
});
test('successful alternatives remain available when one liveboard query fails',async()=>{
 const f=zuidCase();let boards=0;
 const api=(endpoint,args)=>{if(endpoint==='liveboard'&&boards++===0)throw Error('liveboard HTTP 503');return f.api(endpoint,args);};
 const result=await evaluate(f.state,api,t('08:33'));
 assert.equal(result.alternatives[0].journey.departure.vehicle,'BE.NMBS.IC407');
});
