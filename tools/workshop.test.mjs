import test from 'node:test';
import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {digest,seal,token} from '../lib/lock.mjs';
import {workflow,shopData,visibleBikes,reminders} from '../lib/workshop.mjs';

class MemoryStore{
 data=new Map();
 async get(k){return structuredClone(this.data.get(k)??null)}
 async getWithMetadata(k){const data=await this.get(k);return data?{data,etag:digest(JSON.stringify(data))}:null}
 async setJSON(k,value,opts={}){
  const current=this.data.get(k);
  if(opts.onlyIfNew&&current||opts.onlyIfMatch&&(!current||digest(JSON.stringify(current))!==opts.onlyIfMatch))return {modified:false};
  this.data.set(k,value);return {modified:true}
 }
 async delete(k){this.data.delete(k)}
}
test('Customer catalogue excludes drafts and costs',()=>{
 const result=visibleBikes({bikes:[{status:'Draft'},{id:'0123456789abcdef',name:'Example',purchase:25,parts:10,sale:100,extra:12,status:'Reserved'}]});
 assert.deepEqual(result,[{id:'0123456789abcdef',name:'Example',status:'Reserved'}]);
});
test('Booking, messages, consent and reminder deduplication',async t=>{
 const db=new MemoryStore(),secret=token();
 const defaults={sender:'sender@example.com',slots:['2099-01-04T10:00'],areas:'Example | AA1 1',holiday:false};
 const sent=[];
 t.mock.method(nodemailer,'createTransport',()=>({sendMail:async m=>{sent.push(m)}}));
 await db.setJSON('work-mail',seal({app:token()},secret));
 const call=(path,method,value,admin=false)=>workflow({
   path,db,secret,defaults,admin,rates:[],ip:'test',local:true,
   req:new Request('http://localhost/',{method,body:value instanceof FormData?value:JSON.stringify(value)}),
   send:(data,status=200)=>({data,status}),respond:status=>({status})
 });
 const form=new FormData(),email='example@example.com';
 for(const [k,v] of Object.entries({email,name:'Test',service:'unsure',requestId:token().slice(0,32),remind:'yes',visit:'Mobile visit',town:'Example',slot:defaults.slots[0]}))form.set(k,v);
 const result=await call('book','POST',form);
 assert.equal(result.status,201);
 const code=result.data.code;
 assert.equal(sent.length,1);
 assert.ok(sent[0].text.includes(code));
 assert.equal((await call('book','POST',form)).data.code,code);
 assert.equal(sent.length,1);
 form.set('requestId',token().slice(0,32));
 assert.equal((await call('book','POST',form)).status,409);
 const pub=await shopData(db,secret,defaults,[],()=>[]);
 assert.equal(pub.config.slots.length,0);
 assert(!JSON.stringify(pub).includes(email));
 assert.equal((await call('desk','GET')).status,403);
 const job=(await call('desk','GET',undefined,true)).data.jobs[0];
 const update={...job,notes:'private-note',update:'Your bike is ready.',status:'Completed',due:'2023-01-01',notify:true};
 assert.equal((await call('job','PUT',update,true)).status,200);
 assert.equal((await call('job','PUT',update,true)).status,409);
 assert.equal(sent.length,2);
 assert.ok(sent[1].text.includes(update.update));
 assert(!sent[1].text.includes(update.notes));
 assert.equal((await call('track','POST',{code,email:'different@example.com'})).status,404);
 const tracking=await call('track','POST',{code,email});
 assert.equal(tracking.data.status,'Completed');
 assert(!JSON.stringify(tracking).includes(update.notes));
 await reminders(db,secret,defaults);await reminders(db,secret,defaults);
 assert.equal(sent.length,3);
 assert.equal((await call('track','POST',{code,email,stop:true})).data.consent,false);
 assert.equal((await call('desk','GET',undefined,true)).data.jobs[0].due,'');
});
test('Login returns only to the selected listing, repair tracker or home',async()=>{
 const source=readFileSync('public/access.js','utf8');
 for(const [hash,expected] of [['#bike-abcdef0123456789','/refurbished-bikes/abcdef0123456789'],['#HC-0123456789ABCDEF','/track#HC-0123456789ABCDEF'],['#https://example.com','/'],['','/']]){
  const nodes={};let destination;
  runInNewContext(source,{
   document:{getElementById:id=>nodes[id]??={},querySelectorAll:()=>[]},
   window:{addEventListener(){}},location:{hash,replace:u=>{destination=u}},
   fetch:async()=>({status:204})
  });
  await nodes['sign-in'].onsubmit({preventDefault(){}});
  assert.equal(destination,expected);
 }
});
