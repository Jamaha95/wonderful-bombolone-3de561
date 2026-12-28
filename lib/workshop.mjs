import nodemailer from 'nodemailer';
import {token,digest,seal,open} from './lock.mjs';

const statuses=['Requested','Confirmed','Awaiting parts','In progress','Ready for collection','Completed','Cancelled'];
const images=['hero','portrait','garage'];
const caps={title:60,accent:60,intro:1800,hours:220,areas:800,away:220,review:550,credit:95};
const idPattern=/^[a-f0-9]{32}$/;
const codePattern=/^HC-[0-9A-F]{16}$/;
const key='workshop-v2';
const read=(db,k)=>db.get(k,{type:'json'});
function want(ok,message='Please check the details.',status=400){
 if(!ok)throw Object.assign(new Error(message),{publicStatus:status});
}
function str(value,max,required=false){
 const s=(value??'');
 want(typeof s==='string'&&s.length<=max&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(s));
 want(!required||s.trim());
 return s.trim();
}
const amount=v=>{want(typeof v==='number'&&v>=0&&v<=100000);return Math.round(v*100)/100};
const dateOK=d=>typeof d==='string'&&/^\d{4}-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().startsWith(d);
export const ukNow=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date()).replace(' ','T');
const slotOK=t=>typeof t==='string'&&dateOK(t.slice(0,10))&&/^.{10}T([01]\d|2[0-3]):[0-5]\d$/.test(t);
const busy=(state,t,other)=>state.jobs.some(j=>j.code!==other&&j.slot===t&&!['Completed','Cancelled'].includes(j.status));
const towns=cfg=>cfg.areas.split('\n').map(s=>s.split('|').map(x=>x.trim()));
export const workshopOnly=id=>['gold','platinum','repair2','repair6','repair7','repair19','repair21','viewing'].includes(id);

export function visibleBikes(catalog,sample){
 const rows=(catalog?.bikes??[]).filter(b=>b.status!=='Draft');
 return (rows.length||catalog?.examples===false?rows:sample()).map(b=>{
   const {purchase,parts,extra,sale,internal,...show}=b;
   return {...show,id:b.id||digest(b.photos[0]).slice(0,16)};
 });
}
async function stateAt(db,secret,defaults){
 const row=await db.getWithMetadata(key,{type:'json'});
 const state=row?open(row.data,secret):{config:{},jobs:[]};
 state.config={...defaults,...state.config};
 return {row,state};
}
async function change(db,secret,defaults,apply){
 for(let i=0;i<5;i++){
  const {row,state}=await stateAt(db,secret,defaults);
  const result=apply(state);
  if(result===false)return false;
  const saved=await db.setJSON(key,seal(state,secret),row?{onlyIfMatch:row.etag}:{onlyIfNew:true});
  if(saved.modified)return result;
 }
 want(false,'Someone just updated the workshop. Refresh and try again.',409);
}
function publicConfig(state){
 const {config:c}=state;
 return {...Object.fromEntries([...Object.keys(caps),...images,'holiday'].map(k=>[k,c[k]])),
   slots:c.holiday?[]:c.slots.filter(t=>t>ukNow()&&!busy(state,t))};
}
export async function shopData(db,secret,defaults,rates,sample,includeBikes=true){
 const [{state},edits,catalog]=await Promise.all([stateAt(db,secret,defaults),read(db,'workshop-prices'),includeBikes?read(db,'catalogue'):null]);
 return {config:publicConfig(state),rates:rates.map(r=>({...edits?.changes?.[r.id]??r,workshop:workshopOnly(r.id)})),bikes:includeBikes?visibleBikes(catalog,sample):[]};
}
const printDate=t=>t?t.slice(0,10).split('-').reverse().join('/')+' at '+t.slice(11)+' UK time':'To be agreed';
function letter(j,reminder=false){
 const url='https://hartshorncycles.co.uk/track#'+j.code;
 const subject=reminder?'Your requested service reminder':'Hartshorn Cycles · '+j.status+' · '+j.code;
 const line=reminder?'You asked for a reminder about your next bike service. Please reply if you’d like to arrange a time. You can stop reminders by replying to this email.':
   j.status==='Requested'?'I’ve received your request. Please wait for me to confirm the time and cost before travelling.':
   'Your request has been updated. Current status: '+j.status+'.';
 const footer=reminder?'':'\n\nReference: '+j.code+'\n'+j.service+'\n'+j.visit+(j.town?' · '+j.town:'')+'\n'+(j.status==='Requested'?'Preferred time':'Appointment')+': '+printDate(j.slot)+(j.update?'\n\n'+j.update:'')+'\n\nTrack your request with your email and reference:\n'+url;
 return {to:j.email,subject,text:'Hello,\n\n'+line+footer+'\n\nJack Hartshorn\nHartshorn Cycles'};
}
function transport(user,pass){
 return nodemailer.createTransport({host:'smtp.gmail.com',port:465,secure:true,auth:{user,pass},connectionTimeout:7000,greetingTimeout:6000,socketTimeout:12000,disableFileAccess:true,disableUrlAccess:true});
}
async function getPass(db,secret){
 const box=await read(db,'work-mail');
 return box?open(box,secret).app:null;
}
async function deliver(db,secret,defaults,code,reminder=false){
 const pass=await getPass(db,secret);
 if(!pass)return 'Awaiting Gmail';
 const field=reminder?'reminderMail':'mail';
 const job=await change(db,secret,defaults,s=>{
  const j=s.jobs.find(x=>x.code===code);
  if(!j||j[field]!=='Queued'||(reminder&&(!j.consent||j.status!=='Completed'||!j.due||j.due>ukNow().slice(0,10))))return false;
  j[field]='Sending';j.sending=Date.now();
  return j;
 });
 if(!job)return 'Skipped';
 let result='Failed';
 try{
  const tx=transport(defaults.sender,pass);
  await tx.sendMail({from:defaults.sender,...letter(job,reminder)});
  result='Sent';
 }catch{result='Failed'}
 await change(db,secret,defaults,s=>{
  const j=s.jobs.find(x=>x.code===code);
  if(!j||j[field]!=='Sending'||j.sending!==job.sending)return false;
  j[field]=result;
 });
 return result;
}
export async function reminders(db,secret,defaults){
 const {state}=await stateAt(db,secret,defaults);
 const now=ukNow().slice(0,10);
 const due=state.jobs.filter(j=>j.consent&&j.status==='Completed'&&j.due&&j.due<=now&&j.reminderMail==='Queued');
 if(!due.length||!await getPass(db,secret))return;
 await Promise.allSettled(due.slice(0,4).map(j=>deliver(db,secret,defaults,j.code,true)));
}
async function throttle(db,ip,kind,limit){
 const k='activity/'+digest(ip+'-'+kind).slice(0,28);
 for(let i=0;i<4;i++){
  const row=await db.getWithMetadata(k,{type:'json'});
  const value=row&&row.data.until>Date.now()?row.data:{until:Date.now()+900000,count:0};
  want(++value.count<=limit,'Please wait 15 minutes before trying again.',429);
  if((await db.setJSON(k,value,row?{onlyIfMatch:row.etag}:{onlyIfNew:true})).modified)return;
 }
 want(false,'Please try again later.',429);
}
function webp(buf){
 want(buf.length>=30&&buf.length<=1450000&&buf.toString('ascii',0,4)==='RIFF'&&buf.toString('ascii',8,12)==='WEBP'&&buf.readUInt32LE(4)===buf.length-8,'Use smaller photos in a supported format.');
}
function cleanSettings(input,c){
 const next={...c};
 for(const [field,len] of Object.entries(caps))next[field]=str(input[field],len,!['review','credit'].includes(field));
 want(!next.review||next.credit,'Add the source or attribution for your review.');
 want(towns(next).every(([town,prefix,...junk])=>town&&prefix&&/^[a-z]{1,2}\d[a-z\d]?\s\d$/i.test(prefix)&&!junk.length),'Use one village and postcode sector per line, e.g. Groby | LE6 0.');
 for(const [field,max] of [['retention',36],['records',12]]){
  want(Number.isInteger(input[field])&&input[field]>0&&input[field]<=max);next[field]=input[field];
 }
 want(Array.isArray(input.slots)&&input.slots.length<=600&&input.slots.every(slotOK),'Check the dates and times.');
 next.slots=[...new Set(input.slots)].filter(s=>s>ukNow()).sort();
 next.holiday=input.holiday===true;
 return next;
}
async function jobRequest(req,db,secret,defaults,rates,sample,ip,send){
 await throttle(db,ip,'book',12);
 want(Number(req.headers.get('content-length'))<=3900000,'Upload smaller photos.',413);
 let f;try{f=await req.formData()}catch{want(false)}
 const value=(k,n,required=false)=>str(f.get(k),n,required);
 want(!f.get('bot-field'));
 const email=value('email',160,true).toLowerCase();
 want(/^[a-z0-9_.+'%-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email),'Enter a valid email address.');
 const id=value('service',28,true),bikeID=value('bike',40);
 const site=await shopData(db,secret,defaults,rates,sample,!!bikeID);
 const b=site.bikes.find(x=>x.id===bikeID);
 const rate=site.rates.find(r=>r.id===id);
 const visit=value('visit',28,true),town=visit==='Mobile visit'?value('town',65,true):'';
 want(['Mobile visit','Groby drop-off','Help me choose'].includes(visit)&&(!workshopOnly(id)||visit==='Groby drop-off'),'Choose workshop drop-off for this job.');
 let service=rate?.name+(rate?.group==='packages'?' service':'');
 if(id==='viewing'||id==='similar'){
   want(b&&((id==='viewing'&&b.status==='Available')||(id==='similar'&&b.status!=='Available')),'Choose an available bike or request a similar one.',409);
   service=(id==='viewing'?'Viewing · ':'Similar to · ')+b.name;
 }else{
   want(!bikeID&&(rate||['unsure','brakes','query'].includes(id)),'Select a repair or service.');
   if(!rate)service={unsure:'Help me choose',brakes:'Brake check',query:'Bike enquiry'}[id];
 }
 const slot=value('slot',16);
 const clientId=value('requestId',32,true);
 want(idPattern.test(clientId));
 const j={code:'HC-'+token().slice(0,16).toUpperCase(),created:Date.now(),edited:Date.now(),revision:token(),name:value('name',90,true),email,phone:value('phone',36),bike:value('model',128),message:value('message',1400),town,visit,service,slot,status:'Requested',consent:f.get('remind')==='yes',rate:rate?.price??null,notes:'',update:'',labour:0,materials:0,due:'',mail:'Queued',reminderMail:'',photos:[],history:[],requestId:clientId};
 j.history.push({status:j.status,time:j.created});
 const photos=f.getAll('photos').filter(x=>x.size);
 want(photos.length<=2,'Choose up to two photos.');
 for(const photo of photos){
   want(photo.type==='image/webp');
   const buf=Buffer.from(await photo.arrayBuffer());webp(buf);
   j.photos.push({id:token().slice(0,32),buf});
 }
 const refs=j.photos.map(p=>p.id);
 const clean=()=>Promise.allSettled(refs.map(p=>db.delete('intake/'+p)));
 let saved;
 try{
   await Promise.all(j.photos.map(p=>db.setJSON('intake/'+p.id,seal(p.buf.toString('base64'),secret))));
   j.photos=refs;
   saved=await change(db,secret,defaults,s=>{
    const prior=s.jobs.find(r=>r.requestId===clientId);
    if(prior){want(prior.email===email);return prior}
    want(!s.config.holiday,s.config.away,409);
    if(town)want(towns(s.config).some(row=>row[0]===town),'Choose a covered village.');
    if(slot)want(s.config.slots.includes(slot)&&slot>ukNow()&&!busy(s,slot),'This appointment is no longer free. Refresh for the latest times.',409);
    want(s.jobs.length<4000,'Please contact Jack directly.',503);
    s.jobs.unshift(j);return j;
   });
 }catch(e){await clean();throw e}
 if(saved.code!==j.code)await clean();
 let mail=saved.mail;
 if(mail==='Queued')mail=await deliver(db,secret,defaults,saved.code).catch(()=>'Failed');
 return send({code:saved.code,status:saved.status,mail,duplicate:saved.code!==j.code},201);
}
export async function workflow({req,db,secret,defaults,rates,sample,admin,path,ip,send,respond,local}){
 try{
  const method=req.method;
  if(!admin&&method==='POST'&&path==='book')return await jobRequest(req,db,secret,defaults,rates,sample,ip,send);
  if(method==='GET'&&/^art\/[0-9a-f]{32}$/.test(path)){
    const {state}=await stateAt(db,secret,defaults);
    if(!images.some(k=>state.config[k]===path.slice(4)))return respond(404);
    const bytes=await db.get(path,{type:'arrayBuffer'});
    return bytes?respond(200,bytes,'image/webp'):respond(404);
  }
  if(!admin&&path==='track'&&method==='POST'){
    await throttle(db,ip,'track',35);
    const q=await req.json(),code=str(q.code,30).toUpperCase(),email=str(q.email,160).toLowerCase();
    const {state}=await stateAt(db,secret,defaults);
    const j=state.jobs.find(job=>job.code===code&&job.email===email);
    want(j,'Check your reference and email address.',404);
    if(q.stop===true)await change(db,secret,defaults,s=>{
      const row=s.jobs.find(x=>x.code===code&&x.email===email);
      want(row);row.consent=false;row.reminderMail='';row.due='';row.revision=token();
    });
    return send({code,status:j.status,slot:j.slot,history:j.history,update:j.update,service:j.service,consent:q.stop?false:j.consent});
  }
  if(!admin)return respond(403);
  if(path==='desk'&&method==='GET'){
   const {state}=await stateAt(db,secret,defaults);
   const {sender,...config}=state.config;
   return send({config,statuses,jobs:state.jobs.map(j=>({...j,letter:letter(j),reminder:letter(j,true)})),connected:!!await getPass(db,secret)});
  }
  if(/^intake\/[0-9a-f]{32}$/.test(path)&&method==='GET'){
    const {state}=await stateAt(db,secret,defaults);
    if(!state.jobs.some(j=>j.photos.includes(path.slice(7))))return respond(404);
    const img=await read(db,path);
    return img?respond(200,Buffer.from(open(img,secret),'base64'),'image/webp'):respond(404);
  }
  if(images.includes(path)&&['PUT','DELETE'].includes(method)){
   const id=method==='PUT'?token().slice(0,32):'';
   if(id){
    const bytes=Buffer.from(await req.arrayBuffer());webp(bytes);
    await db.set('art/'+id,bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
   }
   const old=await change(db,secret,defaults,s=>{const old=s.config[path];s.config[path]=id;return old});
   if(old)await db.delete('art/'+old);
   return send({id});
  }
  if(path==='gmail'&&method==='DELETE'){await db.delete('work-mail');return send({connected:false})}
  if(!['PUT','POST','DELETE'].includes(method))return respond(405);
  let q;
  try{const raw=await req.text();want(raw.length<48000);q=JSON.parse(raw);want(q&&typeof q==='object')}catch{want(false)}
  if(path==='gmail'&&method==='PUT'){
   want(!local,'Connect Gmail on the hosted website only.');
   await throttle(db,ip,'gmail',4);
   const app=str(q.app,32,true).replace(/\s/g,'');
   want(/^[a-z]{16}$/i.test(app),'Use the 16-letter Google app password, not your Gmail login.');
   try{await transport(defaults.sender,app).verify()}catch{want(false,'Google could not confirm the connection. Check your app password and try again.')}
   await db.setJSON('work-mail',seal({app},secret));
   return send({connected:true});
  }
  if(path==='settings'&&method==='PUT'){
   await change(db,secret,defaults,s=>{
    want(q.rev===s.config.rev,'Settings changed on another device. Refresh first.',409);
    const next=cleanSettings(q,s.config);
    want(!s.jobs.some(j=>j.slot>ukNow()&&busy(s,j.slot)&&!next.slots.includes(j.slot)),'Move the existing booking before removing its time.',409);
    s.config={...next,rev:token()};
   });
   return send({ok:true});
  }
  if(path!=='job'||!codePattern.test(q.code))return respond(404);
  const result=await change(db,secret,defaults,s=>{
   const j=s.jobs.find(row=>row.code===q.code);
   want(j&&j.revision===q.revision,'This job changed. Reload to see the latest version.',409);
   if(method==='DELETE'){s.jobs.splice(s.jobs.indexOf(j),1);return {remove:j.photos}}
   if(q.erasePhotos){const remove=j.photos;j.photos=[];j.revision=token();return {remove}}
   if(q.resend){
    want(j.mail!=='Sending'&&j.reminderMail!=='Sending','An email is already being sent.',409);
    want(q.resend==='mail'||(q.resend==='reminderMail'&&j.status==='Completed'&&j.consent&&j.due&&j.due<=ukNow().slice(0,10)));
    j[q.resend]='Queued';j.revision=token();return {mail:q.resend};
   }
   want(method==='PUT'&&statuses.includes(q.status));
   const slot=str(q.slot,16);
   want(!slot||slotOK(slot));
   want(!slot||slot===j.slot||s.config.slots.includes(slot),'Use a published time slot.');
   want(!slot||['Cancelled','Completed'].includes(q.status)||!busy(s,slot,j.code),'That time is already in use.',409);
   want(q.status!=='Confirmed'||slot||str(q.update,600),'Choose a time or write the agreed arrangements in the customer update.');
   const changed=q.status!==j.status||j.slot!==slot||j.update!==str(q.update,600);
   if(j.status!==q.status)j.history.push({status:q.status,time:Date.now()});
   if(q.stopReminders==='on')j.consent=false;
   if(q.due&&q.status==='Completed'&&j.consent){
    want(dateOK(q.due),'Check the reminder date.');
    if(j.due!==q.due)j.reminderMail='Queued';
    j.due=q.due;
   }else{j.due='';j.reminderMail=''}
   Object.assign(j,{slot,status:q.status,notes:str(q.notes,3000),update:str(q.update,600),labour:amount(q.labour),materials:amount(q.materials),revision:token(),edited:Date.now()});
   if(changed&&q.notify){j.mail='Queued';return {mail:'mail'}}
   if(changed)j.mail='Not sent';
   return {};
  });
  if(result.remove)await Promise.allSettled(result.remove.map(p=>db.delete('intake/'+p)));
  const mail=result.mail?await deliver(db,secret,defaults,q.code,result.mail==='reminderMail').catch(()=>'Failed'):'';
  return send({ok:true,mail});
 }catch(e){
  if(e.publicStatus)return send({error:e.message},e.publicStatus);
  if(e instanceof SyntaxError)return send({error:'Check the request.'},400);
  throw e;
 }
}
