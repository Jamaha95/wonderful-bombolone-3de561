import {getStore} from '@netlify/blobs';
import {reminders} from '../lib/workshop.mjs';
import packed from '../lib/packed.mjs';
import {open} from '../lib/lock.mjs';
export const config={schedule:'17 * * * *'};
export default async function run(){
 const store=getStore({name:'hc-owner-v1',consistency:'strong'});
 const settings=await store.get('settings',{type:'json'});
 if(!settings)return;
 const files=open(packed.envelope,settings.key);
 const defaults=JSON.parse(Buffer.from(files['defaults.json'],'base64').toString());
 await reminders(store,settings.key,defaults);
}
