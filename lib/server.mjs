import packed from './packed.mjs';
import {digest,check,token,open} from './lock.mjs';
const common={
 'Cache-Control':'private, no-store, max-age=0',
 'Netlify-CDN-Cache-Control':'no-store',
 'Referrer-Policy':'no-referrer',
 'X-Content-Type-Options':'nosniff',
 'X-Frame-Options':'DENY',
 'X-Robots-Tag':'noindex, nofollow, noarchive',
 'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
};
function respond(status,body=null,mime='text/plain; charset=utf-8',headers={}){
 return new Response(body,{status,headers:{...common,'Content-Type':mime,...headers}});
}
const json=(data,status=200)=>respond(status,JSON.stringify(data),'application/json');
const locked=()=>respond(302,null,'text/plain',{Location:'/'});
const get=(store,key)=>store.get(key,{type:'json'});
const write=(store,key,value,conditions={})=>store.setJSON(key,value,conditions);
const match=row=>row?{onlyIfMatch:row.etag}:{onlyIfNew:true};
const TTL=15*60*1000;
const extensions={html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',webp:'image/webp',svg:'image/svg+xml',png:'image/png',woff2:'font/woff2',txt:'text/plain'};
const filePath=/^api\/photos\/[a-f0-9]{64}$/;
let files,settings;
const fallback=()=>({version:1,bikes:[],examples:true,revision:'initial'});
const sample=()=>JSON.parse(Buffer.from(files['inventory.js'],'base64').toString().replace(/^window\.hartshornBikes\s*=\s*/,'').replace(/;\s*$/,''));
const keys={name:90,price:0,category:30,size:32,wheels:30,colour:50,description:1600,work:1400,status:14};
const checkCatalogue=data=>{
 if(typeof data.examples!=='boolean'||!Array.isArray(data.bikes)||data.bikes.length>300)throw Error('invalid');
 const bikes=data.bikes.map(input=>{
   const bike={};
   for(const [k,len] of Object.entries(keys)){
     if(k==='price')continue;
     if(typeof input[k]!=='string'||input[k].length>len)throw Error('invalid');
     bike[k]=input[k].trim();
   }
   if(!bike.name||!['Draft','Available','Sold'].includes(bike.status)||!['Road','Mountain','Hybrid','Gravel','City','Kids','Electric','Other'].includes(bike.category))throw Error('invalid');
   if(!Number.isFinite(input.price)||input.price<.01||input.price>100000)throw Error('invalid');
   bike.price=Math.round(input.price*100)/100;
   if(!Array.isArray(input.photos)||!input.photos.length||input.photos.length>6||!input.photos.every(p=>typeof p==='string'&&filePath.test(p)))throw Error('invalid');
   bike.photos=input.photos;
   return bike;
 });
 return {version:1,revision:token(),bikes,examples:data.examples&&!bikes.some(b=>b.status!=='Draft')};
};
const photosIn=catalogue=>new Set(catalogue.bikes.flatMap(b=>b.photos));
async function catalogue(req,store,local){
 const row=await store.getWithMetadata('catalogue',{type:'json'});
 const current=row?.data??fallback();
 if(req.method==='GET')return json({...current,samples:sample(),local});
 if(req.method!=='PUT')return respond(405);
 const text=await req.text();
 if(text.length>1100000)return respond(413);
 let next;
 try{
   const data=JSON.parse(text);
   if(data.revision!==current.revision)return respond(409);
   next=checkCatalogue(data);
 }catch{return respond(400);}
 const before=photosIn(current),after=photosIn(next);
 for(const path of after){
   if(!before.has(path)&&!(await store.getMetadata(path)))return respond(400);
 }
 const {modified}=await write(store,'catalogue',next,match(row));
 if(!modified)return respond(409);
 await Promise.allSettled([...before].filter(p=>!after.has(p)).map(path=>store.delete(path)));
 return json(next);
}
async function allowLogin(store,ip,now){
 const key='attempts/'+digest(ip||'unknown').slice(0,12);
 for(let attempt=0;attempt<3;attempt++){
  const row=await store.getWithMetadata(key,{type:'json'});
  const v=row&&row.data.until>now?row.data:{until:now+TTL,count:0};
  if(v.count>=8)return false;
  const result=await write(store,key,{...v,count:v.count+1},match(row));
  if(result.modified)return true;
 }
 return false;
}
export async function serve(req,store,{ip,local=false}={}){
 try{
   const url=new URL(req.url),method=req.method,now=Date.now();
   if(!url.pathname.startsWith('/private/'))return locked();
   const path=url.pathname.slice('/private/'.length)||'index.html';
   const cookieName=local?'hc_local':'__Host-hc';
   const cookie=(value,age)=>({'Set-Cookie':cookieName+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+age+(local?'':'; Secure')});
   if(method!=='GET'&&(req.headers.get('X-Hartshorn')!=='1'||req.headers.get('Origin')!==url.origin))return respond(403);
   if(path==='activate'&&method==='POST'){
     if(await store.getMetadata('settings'))return respond(409);
     const data=await req.json();
     if(![data.key,data.hash,data.salt].every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v))||digest(data.key)!==packed.proof)return respond(403);
     open(packed.envelope,data.key);
     const activated=await write(store,'settings',{key:data.key,hash:data.hash,salt:data.salt},{onlyIfNew:true});
     return respond(activated.modified?204:409);
   }
   const sid=req.headers.get('cookie')?.split(/;\s*/).find(c=>c.startsWith(cookieName+'='))?.slice(cookieName.length+1);
   const sessionKey=sid&&/^[a-f0-9]{64}$/.test(sid)?'session/'+digest(sid):null;
   if(path==='logout'&&method==='POST'){
     if(sessionKey)await store.delete(sessionKey);
     return respond(204,null,'text/plain',cookie('',0));
   }
   if(path==='login'&&method==='POST'){
     settings??=await get(store,'settings');
     if(!settings||digest(settings.key)!==packed.proof)return respond(503);
     if(!await allowLogin(store,ip,now))return respond(429);
     const payload=await req.json();
     if(!await check(payload.password,settings))return respond(401);
     const fresh=token();
     await write(store,'session/'+digest(fresh),{until:now+TTL,created:now});
     await store.delete('attempts/'+digest(ip||'unknown').slice(0,12));
     return respond(204,null,'text/plain',cookie(fresh,900));
   }
   const session=sessionKey?await get(store,sessionKey):null;
   if(!session||now>=session.until||now-session.created>12*3600000){
     if(session)await store.delete(sessionKey);
     return method==='GET'&&!path.startsWith('api/')?locked():respond(401);
   }
   if(path==='ping'&&method==='POST'){
     const row=await store.getWithMetadata(sessionKey,{type:'json'});
     if(!row||!(await write(store,sessionKey,{...session,until:now+TTL},match(row))).modified)return respond(401);
     return respond(204,null,'text/plain',cookie(sid,900));
   }
   settings??=await get(store,'settings');
   files??=open(packed.envelope,settings.key);
   if(path==='api/catalogue')return await catalogue(req,store,local);
   if(path==='api/photos'&&method==='POST'){
     if(req.headers.get('content-type')!=='image/webp')return respond(415);
     const photo=Buffer.from(await req.arrayBuffer());
     if(photo.length>3200000||photo.length<30||photo.toString('ascii',0,4)!=='RIFF'||photo.toString('ascii',8,12)!=='WEBP'||photo.readUInt32LE(4)!==photo.length-8)return respond(400);
     const url='api/photos/'+token();
     await store.set(url,photo.buffer.slice(photo.byteOffset,photo.byteOffset+photo.length));
     return json({url},201);
   }
   if(method!=='GET')return respond(405);
   if(filePath.test(path)){
     const bytes=await store.get(path,{type:'arrayBuffer'});
     return bytes?respond(200,bytes,'image/webp'):respond(404);
   }
   if(path==='inventory.js'){
     const catalog=await get(store,'catalogue')??fallback();
     const list=catalog.bikes.filter(b=>b.status!=='Draft');
     return respond(200,'window.hartshornBikes = '+JSON.stringify(!list.length&&catalog.examples?sample():list)+';',extensions.js);
   }
   if(!Object.hasOwn(files,path))return respond(404);
   return respond(200,Buffer.from(files[path],'base64'),extensions[path.split('.').pop()]);
 }catch(err){
   console.error('Owner request failed',err.name,err.status||'');
   return respond(503);
 }
}
