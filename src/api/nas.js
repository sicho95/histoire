import { normalizeStory } from '../core/story-model.js';
import { importStoryPackage } from '../export/story-package.js';
export const nasMode=()=>typeof document!=='undefined'&&document.documentElement.dataset.backend==='nas';
export async function nasRequest(path,{method='GET',body,signal}={}){
  const res=await fetch('/api/v3/'+path,{method,signal,credentials:'same-origin',cache:'no-store',headers:method==='POST'?{'Content-Type':'application/json','X-Sicho-Request':'1'}:{},body:method==='POST'?JSON.stringify(body||{}):undefined});
  const data=await res.json().catch(()=>({}));
  if(!res.ok)throw Error(data.error||'Le serveur Histoire ne répond pas.');
  return data;
}
export async function submitStory(input){return nasRequest('jobs',{method:'POST',body:{input,public:true}});}
export async function submitBranch(storyId,nodeId,transcript,path=[]){return nasRequest('branches',{method:'POST',body:{storyId,nodeId,transcript,path:path.map(p=>p.nodeId).filter(Boolean).slice(-5),public:true}});}
export async function publicStory(id){
 const data=await nasRequest('stories/'+encodeURIComponent(id));
 return normalizeStory(data.story);
}
export async function downloadStory(id){
 const res=await fetch('/api/v3/stories/'+encodeURIComponent(id)+'/package',{cache:'no-store'});
 if(!res.ok)throw Error('Téléchargement de l’histoire impossible.');
 return importStoryPackage(await res.blob());
}
export async function waitJob(id,onProgress=()=>{},signal){
 while(!signal?.aborted){
  const j=await nasRequest('jobs/'+encodeURIComponent(id),{signal});
  onProgress(j);
  if(j.status==='done')return j.result;
  if(['failed','cancelled'].includes(j.status))throw Error(j.stage||'La création doit être vérifiée.');
  await new Promise(resolve=>setTimeout(resolve,3000));
 }
 throw Error('Lecture interrompue ; la fabrication continue sur le serveur.');
}
function decodeKey(key){return Uint8Array.from(atob(key.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(key.length/4)*4,'=')),x=>x.charCodeAt(0));}
export async function subscribeJob(id){
 if(!('serviceWorker' in navigator)||!('PushManager' in window)||!('Notification' in window))throw Error('Les notifications nécessitent une PWA installée compatible.');
 const permission=await Notification.requestPermission();
 if(permission!=='granted')throw Error('Notifications non autorisées.');
 const status=await nasRequest('status');
 const registration=await navigator.serviceWorker.ready;
 const subscription=await registration.pushManager.getSubscription()||await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:decodeKey(status.pushKey)});
 await nasRequest('jobs/'+encodeURIComponent(id)+'/subscribe',{method:'POST',body:subscription.toJSON()});
}
