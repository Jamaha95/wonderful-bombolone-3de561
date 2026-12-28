import {createServer} from 'node:http';
import {mkdirSync,readFileSync,writeFileSync,readdirSync,rmSync,existsSync} from 'node:fs';
import {digest} from '../lib/lock.mjs';
import {serve} from '../lib/server.mjs';
import {join} from 'node:path';
const dir='.local/data';
mkdirSync(dir,{recursive:true});
export class LocalStore{
 file(key){return join(dir,digest(key));}
 get(key,opts={}){
   const path=this.file(key);
   if(!existsSync(path))return null;
   const data=readFileSync(path);
   if(opts.type==='arrayBuffer')return data;
   return opts.type==='json'?JSON.parse(data.toString()):data.toString();
 }
 getMetadata(key){const d=this.get(key,{type:'arrayBuffer'});return d?{etag:digest(d)}:null;}
 getWithMetadata(key,opts){const m=this.getMetadata(key);return m?{...m,data:this.get(key,opts)}:null;}
 set(key,value,opts={}){
   const meta=this.getMetadata(key);
   if((opts.onlyIfNew&&meta)||(opts.onlyIfMatch&&meta?.etag!==opts.onlyIfMatch))return {modified:false};
   writeFileSync(this.file(key),Buffer.from(value));return {modified:true};
 }
 setJSON(key,value,opts){return this.set(key,JSON.stringify(value),opts);}
 delete(key){rmSync(this.file(key),{force:true});}
}
const mimes={html:'text/html; charset=utf-8',js:'text/javascript',woff2:'font/woff2',webp:'image/webp',svg:'image/svg+xml',txt:'text/plain'};
const assets=readdirSync('public');
const db=new LocalStore();
db.set('settings',readFileSync('.local/owner.json'));
const port=Number(process.env.PORT||4819);
createServer(async(req,res)=>{
 try{
  const origin='http://127.0.0.1:'+port;
  if(req.headers.host!=='127.0.0.1:'+port)throw Error('Wrong host');
  const addr=new URL(req.url,origin);
  if(addr.origin!==origin)throw Error('Wrong origin');
  if(!addr.pathname.startsWith('/private/')&&addr.pathname!=='/admin'&&!addr.pathname.startsWith('/admin/')){
    const filename=addr.pathname.slice(1)||'index.html';
    if(req.method==='POST')return res.writeHead(405).end();
    if(filename==='intake.html'||!assets.includes(filename)||filename.startsWith('_'))return res.writeHead(302,{Location:'/'}).end();
    return res.writeHead(200,{'Content-Type':mimes[filename.split('.').pop()],'Cache-Control':'no-store'}).end(readFileSync('public/'+filename));
  }
  const parts=[];for await (const chunk of req)parts.push(chunk);
  const request=new Request(addr,{method:req.method,headers:req.headers,body:parts.length?Buffer.concat(parts):undefined});
  const result=await serve(request,db,{ip:'local',local:true});
  res.writeHead(result.status,Object.fromEntries(result.headers)).end(Buffer.from(await result.arrayBuffer()));
 }catch(err){res.writeHead(400).end();}
}).listen(port,'127.0.0.1',()=>console.log('Local preview on port',port));
