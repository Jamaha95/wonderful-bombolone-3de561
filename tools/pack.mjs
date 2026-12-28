import {readFileSync,existsSync,mkdirSync,writeFileSync,readdirSync} from 'node:fs';
import {token,seal,digest,passwordHash} from '../lib/lock.mjs';
const configPath='.local/owner.json';
mkdirSync('.local',{recursive:true});
let config;
if(existsSync(configPath))config=JSON.parse(readFileSync(configPath,'utf8'));
else{
 const pass=readFileSync(0,'utf8').trim();
 if(!pass)throw Error('Specify the owner password on stdin');
 const salt=token();
 config={salt,hash:await passwordHash(pass,salt),key:token()};
 writeFileSync(configPath,JSON.stringify(config),{mode:0o600,flag:'wx'});
}
const files={};
for(const item of readdirSync('private',{recursive:true,withFileTypes:true})){
 if(!item.isFile())continue;
 const name=(item.parentPath+'/'+item.name).replaceAll('\\','/').replace(/^private\//,'');
 if(name==='assets/images/rider.webp'||name==='thankyou.html')continue;
 if(!/^(assets\/[\w./-]+|[a-z]+\.(?:html|js|css|json))$/.test(name))throw Error(name);
 files[name]=readFileSync('private/'+name).toString('base64');
}
const encrypted=seal(files,config.key);
const header={proof:digest(config.key),envelope:encrypted};
writeFileSync('lib/packed.mjs','export default '+JSON.stringify(header)+';\n');
console.log('Encrypted',Object.keys(files).length,'private files');
