import {randomBytes,scrypt,createHash,createCipheriv,createDecipheriv,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {gzipSync,gunzipSync} from 'node:zlib';
const derive=promisify(scrypt);
export const digest=b=>createHash('sha256').update(b).digest('hex');
export const token=()=>randomBytes(32).toString('hex');
export async function passwordHash(value,salt){
 return (await derive(value,salt,32,{N:131072,r:8,p:1,maxmem:200*1024*1024})).toString('hex');
}
export async function check(value,config){
 if(typeof value!=='string'||!value||value.length>256)return false;
 return timingSafeEqual(Buffer.from(await passwordHash(value,config.salt),'hex'),Buffer.from(config.hash,'hex'));
}
export function seal(files,key){
 const iv=randomBytes(12);
 const aes=createCipheriv('aes-256-gcm',Buffer.from(key,'hex'),iv);
 const body=Buffer.concat([aes.update(gzipSync(JSON.stringify(files))),aes.final()]);
 return Buffer.concat([iv,aes.getAuthTag(),body]).toString('base64');
}
export function open(encoded,key){
 const b=Buffer.from(encoded,'base64');
 const aes=createDecipheriv('aes-256-gcm',Buffer.from(key,'hex'),b.subarray(0,12));
 aes.setAuthTag(b.subarray(12,28));
 return JSON.parse(gunzipSync(Buffer.concat([aes.update(b.subarray(28)),aes.final()])));
}
