// All internal times are Unix seconds; service dates and display use Brussels.
export const list = x => Array.isArray(x) ? x : x ? [x] : [];
export const flag = x => x === true || String(x) === '1';
export const n = x => Number.isFinite(Number(x)) ? Number(x) : 0;
export const expected = p => n(p.time) + n(p.delay);
export const station = p => p.stationinfo?.id || p.station;
export function dateParts(t) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {timeZone:'Europe/Brussels', year:'2-digit', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23'}).formatToParts(new Date(t*1000)).map(x=>[x.type,x.value]));
  return {date:p.day+p.month+p.year, time:p.hour+p.minute, clock:p.hour+':'+p.minute};
}
export function legs(j) {
  let from = j.departure; const out = [];
  for (const v of list(j.vias?.via)) {
    const common = {station:v.station, stationinfo:v.stationinfo};
    out.push({from, to:{...common,...v.arrival}}); from={...common,...v.departure};
  }
  out.push({from,to:j.arrival}); return out;
}
export const parts = j => legs(j).flatMap(l=>[l.from,l.to]);
export const cancelled = j => parts(j).some(p=>flag(p.canceled));
export const identity = j => legs(j).map(l=>[l.from.vehicle,n(l.from.time),station(l.from),station(l.to)].join('|')).join(';');
export function validateJourney(j, now) {
  if (!j || !j.departure || !j.arrival) throw Error('Journey missing');
  const ls=legs(j);
  if(ls.length>6 || ls.some(l=>!station(l.from)||!station(l.to)||!/^BE\.NMBS\./.test(l.from.vehicle||'')||flag(l.from.walking)||n(l.from.time)<=0||n(l.to.time)<n(l.from.time))) throw Error('Unsupported or invalid journey');
  if(n(j.departure.time)<now-86400 || n(j.departure.time)>now+7*86400 || n(j.arrival.time)-n(j.departure.time)>86400) throw Error('Journey date out of range');
}
function findStop(stops, point, side) {
  return stops.find(s=>station(s)===station(point) && Math.abs(n(s[side==='from'?'scheduledDepartureTime':'scheduledArrivalTime'])-n(point.time))<180);
}
function updatePoint(p,s,arrival) {
  if (!s) throw Error('Followed train stop missing');
  const delay=arrival?s.arrivalDelay:s.departureDelay;
  if(delay==null) throw Error('Live delay unavailable');
  return {...p, delay, canceled:arrival?s.arrivalCanceled:s.departureCanceled, platform:s.platform, platforminfo:s.platforminfo, left:s.left, arrived:s.arrived};
}
export async function refreshJourney(j, api) {
  const ls=legs(j), vehicles=[];
  for(const l of ls) {
    const result=await api('vehicle',{id:l.from.vehicle,date:dateParts(n(l.from.time)).date});
    const stops=list(result.stops?.stop);
    vehicles.push(stops);
    l.from=updatePoint(l.from,findStop(stops,l.from,'from'),false);
    l.to=updatePoint(l.to,findStop(stops,l.to,'to'),true);
  }
  return {journey:{...j,departure:ls[0].from,arrival:ls.at(-1).to,vias:{via:ls.slice(1).map((l,i)=>({station:l.from.station,stationinfo:l.from.stationinfo,arrival:ls[i].to,departure:l.from}))}},vehicles};
}
// Following opts into the assumption that the passenger follows this itinerary.
// Actual arrival/departure flags advance the journey; the clock alone does not.
export function inferProgress(j,state,now) {
  const ls=legs(j);
  if(state.trackingMode==='missed') {
    const index=Math.min(ls.length-1,Math.max(0,n(state.missedLeg)));
    return {legIndex:index,phase:'missed',station:station(ls[index].from),stationName:ls[index].from.station,
      message:`Looking for another train from ${ls[index].from.station}.`};
  }
  for(let i=0;i<ls.length;i++) {
    const l=ls[i];
    if(i===ls.length-1 && flag(l.to.arrived))return {legIndex:i,phase:'arrived',message:'Arrived · Monitoring complete'};
    if(flag(l.from.canceled))return {legIndex:i,phase:'cancelled',station:station(l.from),stationName:l.from.station,
      message:`Train cancelled. Looking for alternatives from ${l.from.station}.`};
    if(i<ls.length-1) {
      const next=ls[i+1];
      const minimum=transferBuffer({onboard:true,platform:l.to.platform},next.from,state.transferMinutes*60);
      const impossible=expected(next.from)<expected(l.to);
      const tight=expected(next.from)-expected(l.to)<minimum;
      if(flag(next.from.left) && (!flag(l.to.arrived)||impossible))return {legIndex:i,phase:'connection_missed',
        message:`Connection at ${l.to.station} may have been missed. Check alternatives.`};
      if(flag(l.to.arrived)) {
        if(flag(next.from.canceled)||(tight&&!flag(next.from.left)))return {legIndex:i,phase:'transfer_at_risk',
          message:`Connection at ${l.to.station} needs checking. Looking for alternatives.`};
        continue;
      }
    }
    return {legIndex:i,phase:flag(l.from.left)?'travelling':'waiting',
      message:`Following ${String(l.from.vehicle).replace('BE.NMBS.','')} automatically${flag(l.from.left)?'':` · ${l.from.station}`}.`};
  }
}
export function searchStops(j, vehicles, boarded, now, transferSeconds=300) {
  const ls=legs(j);
  if(boarded==null) {
    if(flag(j.departure.left)||expected(j.departure)<now) return [];
    return [{station:station(j.departure),name:j.departure.station,available:now,ready:now+120,deadline:expected(j.departure),onboard:false,platform:null}];
  }
  const l=ls[boarded]; if(!l) return [];
  const stops=vehicles[boarded];
  const start=stops.indexOf(findStop(stops,l.from,'from')), end=stops.indexOf(findStop(stops,l.to,'to'));
  if(start<0||end<0) return [];
  const out=[];
  // Sitting on a delayed train still at its boarding station must not hide alternatives.
  if(!flag(l.from.left) && expected(l.from)>=now) out.push({station:station(l.from),name:l.from.station,
    available:now,ready:now+transferSeconds,deadline:expected(l.from),onboard:true,platform:l.from.platform});
  for(let i=start+1;i<=end;i++) {
    const s=stops[i];
    const waitingAtTransfer=i===end && boarded<ls.length-1 && flag(s.arrived);
    if((flag(s.left)&&!waitingAtTransfer)||flag(s.arrivalCanceled)||station(s)===station(j.arrival))continue;
    const available=Math.max(now,n(s.scheduledArrivalTime)+n(s.arrivalDelay));
    const deadline=waitingAtTransfer?Math.max(now+600,expected(ls[boarded+1].from)):n(s.scheduledDepartureTime)+n(s.departureDelay);
    if(deadline>=now && available<=now+3600)out.push({station:station(s),name:s.station,available,ready:available+transferSeconds,deadline,onboard:true,platform:s.platform});
  }
  return out.slice(0,6);
}
export function transferBuffer(stop, departure, fallback=300) {
  // Only exact known platform equality enables the shorter allowance; '?' never matches.
  return stop.onboard && stop.platform && stop.platform!=='?' && String(stop.platform)===String(departure.platform) ? 120 : (stop.onboard?fallback:120);
}
// Station boards recover trains whose scheduled departure is already in the past.
export async function delayedDirects(stop,destination,api,now,onError=()=>{}) {
  const departures=new Map();
  for(const offset of [-1800,0]) {
    const q=dateParts(now+offset);
    let response;
    try { response=await api('liveboard',{...(String(stop.station).startsWith('BE.')?{id:stop.station}:{station:stop.station}),date:q.date,time:q.time,arrdep:'departure'}); } catch(e) {onError(e);continue;}
    for(const d of list(response.departures?.departure)) if(!flag(d.left)&&!flag(d.canceled)&&n(d.time)<now&&expected(d)>=now+120&&expected(d)<=now+3600)departures.set(d.vehicle+'|'+d.time,d);
  }
  const out=[];
  for(const d of [...departures.values()].sort((a,b)=>expected(a)-expected(b)).slice(0,4)) {
    let response;
    try { response=await api('vehicle',{id:d.vehicle,date:dateParts(n(d.time)).date}); } catch(e) {onError(e);continue;}
    const stops=list(response.stops?.stop);
    const from=stops.findIndex(s=>station(s)===stop.station&&Math.abs(n(s.scheduledDepartureTime)-n(d.time))<180);
    const to=stops.findIndex((s,i)=>i>from&&station(s)===destination);
    if(from<0||to<0)continue;
    const point=(s,arrival)=>({station:s.station,stationinfo:s.stationinfo,vehicle:d.vehicle,vehicleinfo:response.vehicleinfo,
      time:arrival?s.scheduledArrivalTime:s.scheduledDepartureTime,delay:arrival?s.arrivalDelay:s.departureDelay,
      canceled:arrival?s.arrivalCanceled:s.departureCanceled,platform:s.platform,platforminfo:s.platforminfo,left:s.left,arrived:s.arrived});
    out.push({departure:point(stops[from],false),arrival:point(stops[to],true)});
  }
  return out;
}
export function feasible(j, stop, current, now, minimumTransfer=300) {
  if(cancelled(j)||parts(j).some(p=>p.delay==null)||expected(j.departure)<Math.max(stop.available+transferBuffer(stop,j.departure,minimumTransfer),now+120)||flag(j.departure.left)) return false;
  if(stop.onboard && j.departure.vehicle===current) return false;
  const ls=legs(j);
  return !ls.some(l=>flag(l.from.walking)) && ls.slice(1).every((l,i)=>expected(l.from)-expected(ls[i].to)>=minimumTransfer);
}
export async function evaluate(state, api, now, onCore) {
  const {journey:j,vehicles}=await refreshJourney(state.journey,api);
  const progress=inferProgress(j,state,now);
  Object.assign(state,{progress,boarded:progress.legIndex,trackingMode:state.trackingMode??'auto'});
  const alerts=[], minimumTransfer=state.transferMinutes*60;
  const ls=legs(j);
  const atRisk=ls.slice(1).some((l,i)=>i>=(state.boarded??0)&&expected(l.from)-expected(ls[i].to)<minimumTransfer);
  const broken=cancelled(j)||atRisk||['missed','connection_missed','transfer_at_risk','cancelled'].includes(progress.phase);
  const event=(key,title,body,expires=now+300)=>{if(!state.sent?.[key]) alerts.push({key,title,body,expires});};
  if(cancelled(j)) event('cancel:'+parts(j).map(p=>flag(p.canceled)?1:0).join(''),'Train cancelled','Open your followed journey to check alternatives.');
  if(progress.phase==='connection_missed')event(`missed-transfer:${progress.legIndex}`,'Connection may be missed',progress.message);
  if(atRisk) event('risk:'+Math.floor(expected(j.arrival)/300),'Connection at risk','Your transfer may be too tight. Open the app for alternatives.');
  const lastDelay=state.notifiedArrival??expected(state.journey.arrival);
  if(expected(j.arrival)-lastDelay>=300) event('delay:'+expected(j.arrival),'Arrival delayed',`Expected arrival ${dateParts(expected(j.arrival)).clock} (originally ${dateParts(n(j.arrival.time)).clock}).`);
  parts(j).forEach((p,i)=>{
    if(Math.floor(i/2)<(state.boarded??0))return;
    const platform=String(p.platform??'').trim();
    const acknowledged=state.platformNotified?.[i];
    const baseline=String(acknowledged??parts(state.journey)[i]?.platform??'').trim();
    const changed=platform!==baseline || (acknowledged==null && String(p.platforminfo?.normal)==='0');
    const passed=i%2===0?flag(p.left):flag(p.arrived);
    if(platform && platform!=='?' && changed && expected(p)>=now-300 && !passed) {
      const key=`platform:${i}:${platform}:${state.platformVersion?.[i]??0}`;
      if(!state.sent?.[key])alerts.push({key,title:'Platform changed',body:`${p.station}: platform ${platform}. Check station displays.`,
        expires:now+300,platformIndex:i,platformValue:platform});
    }
  });
  // Urgent updates are delivered before any alternative-search network requests.
  alerts.sort((a,b)=>Number(b.key.startsWith('platform:'))-Number(a.key.startsWith('platform:')));
  const arrived=progress.phase==='arrived';
  if(onCore)await onCore({...state,live:j,checkedAt:now,error:null,journeyError:null,alternativeError:null,arrived,alternatives:[],alerts:arrived?[]:alerts});
  const candidates=[];
  let alternativeError=null;
  let stopIndex=0;
  const stops=['missed','cancelled'].includes(progress.phase)
    ? [{station:progress.station,name:progress.stationName,available:now,ready:now+minimumTransfer,
        deadline:now+3600,onboard:true,platform:ls[progress.legIndex].from.platform}]
    : searchStops(j,vehicles,state.boarded,now,minimumTransfer);
  if(!arrived) for(const stop of stops) {
    const query=dateParts(stop.ready);
    let response;
    try { response=await api('connections',{from:stop.station,to:station(j.arrival),...{date:query.date,time:query.time},timesel:'departure',results:'6',alerts:'true',typeOfTransport:'trains'}); } catch (e) { alternativeError=`Train updated; alternative search unavailable (${e.message}).`; response={connection:[]}; }
    const options=list(response.connection);
    try {
      const earlier=dateParts(stop.ready-1800);
      const previous=await api('connections',{from:stop.station,to:station(j.arrival),date:earlier.date,time:earlier.time,timesel:'departure',results:'6',alerts:'true',typeOfTransport:'trains'});
      options.push(...list(previous.connection));
    } catch (e) { alternativeError=`Some alternatives could not be checked (${e.message}).`; }
    if(stopIndex++<2)options.push(...await delayedDirects(stop,station(j.arrival),api,now,e=>{alternativeError=`Some alternatives could not be checked (${e.message}).`;}));
    for(const alt of options) {
      if(!feasible(alt,stop,ls[state.boarded??0].from.vehicle,now,minimumTransfer)) continue;
      const saving=Math.floor((expected(j.arrival)-expected(alt.arrival))/60);
      if(!broken && saving<state.savingMinutes) continue;
      const expires=Math.min(expected(alt.departure)-transferBuffer(stop,alt.departure,minimumTransfer),stop.onboard?stop.deadline-60:expected(alt.departure)-120);
      if(expires<=now) continue;
      candidates.push({id:identity(alt),journey:alt,station:stop.name,stationId:stop.station,saving,expires,checkedAt:now});
    }
  }
  candidates.sort((a,b)=>expected(a.journey.arrival)-expected(b.journey.arrival));
  const alternatives=candidates.filter((a,i,all)=>all.findIndex(b=>b.id===a.id)===i).slice(0,3);
  if(alternatives.length) {
    const a=alternatives[0], key='alternative:'+a.id;
    event(key, broken?'Alternative connection available':`Save ${a.saving} minutes via ${a.station}`,
      `${a.journey.departure.vehicle.replace('BE.NMBS.','')} from ${a.station} ${dateParts(expected(a.journey.departure)).clock}, platform ${a.journey.departure.platform||'?'} → ${j.arrival.station} ${dateParts(expected(a.journey.arrival)).clock}. Open to review.`,a.expires);
  }
  return {...state,live:j,alternatives,checkedAt:now,error:alternativeError,alternativeError,journeyError:null,arrived,alerts};
}
