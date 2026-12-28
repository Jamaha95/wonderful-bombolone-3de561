import {token} from './lock.mjs';
const VALID_ID=/^[a-z][a-z0-9]+$/;
const escapeHTML=v=>v.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const money=v=>new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP',minimumFractionDigits:v%1?2:0}).format(v);
function clean(str,max){
 if(typeof str!=='string'||!str.trim()||str.length>max||/[\u0000-\u001f]/.test(str))throw Error('Invalid text');
 return str.trim();
}
function normalise(original,input){
 const price=input.price;
 if(!Number.isFinite(price)||price<.01||price>100000||Math.abs(price*100-Math.round(price*100))>1e-7)throw Error('Invalid price');
 const item={...original,price:Math.round(price*100)/100,description:clean(input.description,original.group==='packages'?360:240)};
 if(original.group==='packages'){
  item.label=clean(input.label,64);
  item.duration=clean(input.duration,32);
  if(!Array.isArray(input.includes)||!input.includes.length||input.includes.length>30)throw Error('Invalid checklist');
  item.includes=input.includes.map(line=>clean(line,400));
 }else{
  item.name=clean(input.name,90);
 }
 return item;
}
const toList=(defaults,data)=>defaults.map(row=>data?.changes?.[row.id]??row);
export async function serviceAPI(req,store,defaults,send){
 const row=await store.getWithMetadata('workshop-prices',{type:'json'});
 const current=row?.data??{revision:'initial',changes:{}};
 const items=toList(defaults,current);
 if(req.method==='GET')return send({items,revision:current.revision});
 if(req.method!=='PUT')return send({error:'Method not allowed'},405);
 const text=await req.text();
 if(text.length>60000)return send({error:'Please shorten the text.'},413);
 let item,input;
 try{
  input=JSON.parse(text);
  if(input.revision!==current.revision)return send({error:'The prices changed in another window. Reload this page before saving.'},409);
  const original=defaults.find(d=>d.id===input.item?.id);
  if(!original||!VALID_ID.test(original.id))throw Error();
  item=normalise(original,input.item);
 }catch{return send({error:'Check the price, description and any checklist items.'},400);}
 const taken=items.some(d=>d.id!==item.id&&(d.group==='packages'?d.name+' Service':d.name).toLowerCase()===item.name.toLowerCase());
 if(taken)return send({error:'Use a different repair name. This one is already in use.'},400);
 const next={revision:token(),changes:{...current.changes,[item.id]:item}};
 const result=await store.setJSON('workshop-prices',next,row?{onlyIfMatch:row.etag}:{onlyIfNew:true});
 if(!result.modified)return send({error:'Another update was saved first. Reload before editing.'},409);
 return send({items:toList(defaults,next),revision:next.revision});
}
export function renderPage(html,defaults,changes){
 const items=toList(defaults,changes);
 const fields=new Map();
 for(const group of ['packages','repairs','brakes','gears','wheels']){
  const subset=items.filter(x=>group==='repairs'?x.group!=='packages':x.group===group);
  fields.set('minimum.'+group,money(Math.min(...subset.map(x=>x.price))));
 }
 for(const entry of items){
  const prefix=entry.id+'.';
  fields.set(prefix+'price',money(entry.price));
  for(const key of ['name','description','duration','label']){
   if(entry[key])fields.set(prefix+key,escapeHTML(entry[key]));
  }
  if(entry.includes)fields.set(prefix+'includes',entry.includes.map(s=>'<li>'+escapeHTML(s)+'</li>').join(''));
 }
 return html.replace(/\{\{([a-z0-9]+\.[a-z]+)\}\}/g,(_,key)=>{
  if(!fields.has(key))throw Error('Missing service field');
  return fields.get(key);
 });
}
