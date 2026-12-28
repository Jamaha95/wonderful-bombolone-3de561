'use strict';
const element=id=>document.getElementById(id);
const login=element('login'),password=element('secret'),button=element('enter'),error=element('problem');
element('privacy').onclick=()=>element('notice').showModal();
element('owner').onclick=()=>{login.showModal();password.focus();};
document.querySelectorAll('dialog .close').forEach(b=>b.onclick=()=>b.closest('dialog').close());
const visibility=visible=>{password.type=visible?'text':'password';element('show').textContent=visible?'Hide':'Show';};
element('show').onclick=()=>{visibility(password.type==='password');password.focus();};
login.onclose=()=>{password.value='';visibility(false);error.textContent='';};
element('sign-in').onsubmit=async e=>{
  e.preventDefault();
  if(button.disabled)return;
  button.disabled=true;
  button.textContent='Signing in…';
  error.textContent='';
  const body=JSON.stringify({password:password.value});
  password.value='';
  try{
    const res=await fetch('/private/login',{method:'POST',headers:{'Content-Type':'application/json','X-Hartshorn':'1'},body,redirect:'error'});
    if(res.status===204){
      const target=location.hash;
      if(/^#bike-[a-f0-9]{16}$/.test(target))location.replace('/refurbished-bikes/'+target.slice(6));
      else if(/^#HC-[0-9A-F]{16}$/.test(target))location.replace('/track'+target);
      else location.replace('/');
      return;
    }
    error.textContent=res.status===429?'Please wait 15 minutes before trying again.':res.status===401?'Please check your password and try again.':'Sign-in is temporarily unavailable.';
  }catch{error.textContent='Cannot reach the website. Check your connection.';}
  button.disabled=false;button.textContent='Unlock website';password.focus();
};
window.addEventListener('pageshow',()=>{button.disabled=false;button.textContent='Unlock website';password.value='';});
