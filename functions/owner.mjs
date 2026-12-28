import {getStore} from '@netlify/blobs';
import {serve} from '../lib/server.mjs';
export const config={path:[
  '/private/*','/admin','/admin/*',
  '/refurbished-bikes','/refurbished-bikes/*',
  '/repairs','/repairs/','/about','/about/','/book','/book/','/guides','/guides/','/track','/track/','/how-it-works','/how-it-works/',
  '/privacy','/privacy/',
  '/assets/*','/api/photos/*','/style.css','/script.js','/session.js','/inventory.js'
]};
export default async function handler(request,context){
  const host=new URL(request.url).hostname;
  if(!['hartshorncycles.co.uk','www.hartshorncycles.co.uk','wonderful-bombolone-3de561.netlify.app'].includes(host)){
    return new Response(null,{status:302,headers:{Location:'https://hartshorncycles.co.uk/', 'Cache-Control':'no-store'}});
  }
  return serve(request,getStore({name:'hc-owner-v1',consistency:'strong'}),{ip:context.ip,local:false});
}
