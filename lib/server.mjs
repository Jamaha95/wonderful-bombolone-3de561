import {workflow,shopData,visibleBikes} from './workshop.mjs';
import {readFileSync} from 'node:fs';
import {serviceAPI,renderPage} from './services.mjs';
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
const keys={name:90,price:0,category:30,size:32,wheels:30,colour:50,description:1600,work:1400,status:14,height:64,grade:45,marks:500,partsList:500,checks:500,purchase:12,parts:12,extra:12,sale:12};
const checkCatalogue=data=>{
 if(typeof data.examples!=='boolean'||!Array.isArray(data.bikes)||data.bikes.length>300)throw Error('invalid');
 const seen=new Set();
 const bikes=data.bikes.map(input=>{
   const bike={};
   bike.id=input.id||digest(input.photos[0]).slice(0,16);
   if(!/^[a-f0-9]{16}$/.test(bike.id)||seen.has(bike.id))throw Error('invalid');
   seen.add(bike.id);
   for(const [k,len] of Object.entries(keys)){
     if(k==='price')continue;
     input[k]??='';
     if(['purchase','parts','extra','sale'].includes(k)&&input[k]&&!/^\d{1,7}(?:\.\d{1,2})?$/.test(input[k]))throw Error('cost');
     if(typeof input[k]!=='string'||input[k].length>len)throw Error('invalid');
     bike[k]=input[k].trim();
   }
   if(!bike.name||!['Draft','Available','Reserved','Sold'].includes(bike.status)||!['Road','Mountain','Hybrid','Gravel','City','Kids','Electric','Other'].includes(bike.category))throw Error('invalid');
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
 if(req.method==='GET')return json({...current,bikes:current.bikes.map(b=>({...b,id:b.id||digest(b.photos[0]).slice(0,16)})),samples:sample(),local});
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

const content=name=>Buffer.from(files[name],'base64').toString('utf8');
const pages=new Map([['/','index.html'],['/refurbished-bikes','refurbished.html'],['/privacy','privacy.html'],['/repairs','repairs.html'],['/book','book.html'],['/track','track.html'],['/how-it-works','how.html'],['/about','about.html'],['/guides','guides.html']]);
const pageURLs=new Map([...pages].map(([url,file])=>[file,url]));
const staticFiles=new Set(['style.css','script.js','session.js','inventory.js']);
const redirectTo=url=>respond(302,null,'text/plain',{Location:url});
export function isCustomerPath(path){
 return /^\/refurbished-bikes\/[a-f0-9]{16}\/?$/.test(path)||pages.has(path)||pages.has(path.replace(/\/$/,''))||
   staticFiles.has(path.slice(1))||path.startsWith('/assets/')||path.startsWith('/api/photos/');
}
const adminPages=new Set(['desk.js','desk.css','manager.js','session.js','rates.js','admin.css']);
function asset(path){
 if(!Object.hasOwn(files,path))return respond(404);
 return respond(200,Buffer.from(files[path],'base64'),extensions[path.split('.').pop()]);
}
let rates,identity,defaults;
export async function serve(req,store,{ip,local=false}={}){
 try{
   const url=new URL(req.url),method=req.method,now=Date.now();
   const admin=url.pathname==='/admin'||url.pathname.startsWith('/admin/');
   const legacy=url.pathname.startsWith('/private/');
   if(!admin&&!legacy&&!isCustomerPath(url.pathname))return locked();
   if(!admin&&!legacy&&url.pathname!=='/'&&url.pathname.endsWith('/')&&pages.has(url.pathname.slice(0,-1))){
     return redirectTo(url.pathname.slice(0,-1)+url.search);
   }
   const path=admin?url.pathname.slice('/admin/'.length):
     legacy?(url.pathname.slice('/private/'.length)||'index.html'):
     (pages.get(url.pathname)||url.pathname.slice(1));
   if(legacy&&method==='GET'){
     const dest=pageURLs.get(path)||(path==='index'?'/':null);
     if(dest)return redirectTo(dest+url.search);
   }
   const cookieName=local?'hc_local':'__Host-hc';
   const cookie=(value,age)=>({'Set-Cookie':cookieName+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+age+(local?'':'; Secure')});
   if(method!=='GET'&&(req.headers.get('X-Hartshorn')!=='1'||req.headers.get('Origin')!==url.origin))return respond(403);
   const sid=req.headers.get('cookie')?.split(/;\s*/).find(c=>c.startsWith(cookieName+'='))?.slice(cookieName.length+1);
   const sessionKey=sid&&/^[a-f0-9]{64}$/.test(sid)?'session/'+digest(sid):null;
   if(path==='logout'&&method==='POST'){
     if(sessionKey)await store.delete(sessionKey);
     return respond(204,null,'text/plain',cookie('',0));
   }
   const login=path==='login'&&method==='POST';
   const session=sessionKey?await get(store,sessionKey):null;
   const valid=session&&now<session.until&&now-session.created<=12*3600000;
   const isAdmin=valid&&session.role==='admin';
   if(session&&!valid)await store.delete(sessionKey);
   const adminEntry=admin&&method==='GET'&&(path===''||path==='signin.js');
   if(url.pathname==='/'&&method==='GET'&&!valid){
     return respond(200,readFileSync('public/index.html'),extensions.html);
   }
   if(!login&&!adminEntry&&(!valid||(admin&&!isAdmin))){
     if(admin&&path==='workshop'&&method==='GET')return redirectTo('/admin#workshop');
     if(!admin&&method==='GET'&&/^refurbished-bikes\/[a-f0-9]{16}\/?$/.test(path)){
       return redirectTo('/#bike-'+path.split('/')[1]);
     }
     if(path.startsWith('shop/'))return respond(valid?403:401);
     if(method==='GET'&&!path.startsWith('api/'))return locked();
     return respond(valid?403:401);
   }
   settings??=await get(store,'settings');
   if(!settings||digest(settings.key)!==packed.proof)return respond(503);
   files??=open(packed.envelope,settings.key);
   rates??=JSON.parse(content('services.json'));
   identity??=JSON.parse(content('account.json'));
   defaults??=JSON.parse(content('defaults.json'));
   if(login){
     if(!await allowLogin(store,ip,now))return respond(429);
     const body=await req.text();
     if(body.length>2048)return respond(400);
     let payload;
     try{payload=JSON.parse(body);}catch{return respond(400);}
     const passOK=await check(payload?.password,settings);
     if(!passOK||(admin&&payload?.username!==identity.username))return respond(401);
     const fresh=token();
     await write(store,'session/'+digest(fresh),{role:admin?'admin':'preview',until:now+TTL,created:now});
     if(valid)await store.delete(sessionKey);
     await store.delete('attempts/'+digest(ip||'unknown').slice(0,12));
     return respond(204,null,'text/plain',cookie(fresh,900));
   }
   if(adminEntry){
     if(path==='signin.js')return asset(path);
     return asset(isAdmin?'manage.html':'signin.html');
   }
   if(path==='ping'&&method==='POST'){
     const row=await store.getWithMetadata(sessionKey,{type:'json'});
     if(!row||!(await write(store,sessionKey,{...session,until:now+TTL},match(row))).modified)return respond(401);
     return respond(204,null,'text/plain',cookie(sid,900));
   }
   if(path.startsWith('shop/'))return await workflow({req,db:store,secret:settings.key,defaults,rates,sample,admin,path:path.slice(5),ip,send:json,respond,local});
   if(admin&&path==='workshop'&&method==='GET')return asset('desk.html');
   if(admin&&path==='api/services')return await serviceAPI(req,store,rates,json);
   if(admin&&path==='api/catalogue')return await catalogue(req,store,local);
   if(!admin&&(method!=='GET'||(path.startsWith('api/')&&!filePath.test(path))))return respond(403);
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
     if(!admin){
       const catalog=await get(store,'catalogue');
       if(!catalog?.bikes.some(b=>b.status!=='Draft'&&b.photos.includes(path)))return respond(404);
     }
     const bytes=await store.get(path,{type:'arrayBuffer'});
     return bytes?respond(200,bytes,'image/webp'):respond(404);
   }
   if(admin)return adminPages.has(path)||path.startsWith('assets/')?asset(path):respond(404);
   if(path==='inventory.js'){
     const catalog=await get(store,'catalogue')??fallback();
     const list=visibleBikes(catalog,sample);
     return respond(200,'window.hartshornBikes = '+JSON.stringify(!list.length&&catalog.examples?sample():list)+';',extensions.js);
   }
   const bikeRoute=/^refurbished-bikes\/[a-f0-9]{16}\/?$/.test(path);
   if(pageURLs.has(path)||bikeRoute){
     const info=await shopData(store,settings.key,defaults,rates,sample,bikeRoute||['refurbished.html','book.html','index.html'].includes(path));
     const missing=bikeRoute&&!info.bikes.some(b=>b.id===path.split('/')[1]);
     const data=JSON.stringify(info).replaceAll('<','\\u003c');
     return respond(missing?404:200,content(bikeRoute?'refurbished.html':path).replace('@@SHOP@@',()=>data),extensions.html);
   }
   if(staticFiles.has(path)||path.startsWith('assets/'))return asset(path);
   return respond(404);
 }catch(err){
   console.error('Request failed',err.name,err.status||'');
   return respond(503);
 }
}
