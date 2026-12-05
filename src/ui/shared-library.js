import { nasMode,nasRequest,publicStory,downloadStory,subscribeJob } from '../api/nas.js';
import { getDrafts } from '../storage/database.js';
import { startStory } from '../core/engine.js';
import { showToast } from './toast.js';
let interval, busy=false;
function el(tag,content,className){const node=document.createElement(tag);if(content!==undefined)node.textContent=content;if(className)node.className=className;return node;}
function action(label,fn,cls='secondary-button'){
 const b=el('button',label,cls);b.type='button';b.onclick=async()=>{b.disabled=true;try{await fn(b);}catch(e){showToast(e.message);}finally{b.disabled=false;}};return b;
}
export async function renderSharedLibrary(){
 if(!nasMode()||busy)return;
 const root=document.getElementById('shared-library');if(!root)return;
 busy=true;
 try{
  const [{stories},{jobs},local]=await Promise.all([nasRequest('stories'),nasRequest('jobs'),getDrafts()]);
  const localIds=new Map(local.map(s=>[s.id,s.revision]));
  const ready=el('section',undefined,'shared-shelf');ready.append(el('h2','Bibliothèque collaborative'));
  if(!stories.length)ready.append(el('p','Les premières créations publiques apparaîtront ici.','supporting'));
  for(const s of stories){
    const card=el('article',undefined,'shared-story card');
    if(/^\/media\/[a-f0-9]{64}\.jpg$/.test(s.coverImage||'')){const img=el('img');img.src=s.coverImage;img.alt='';img.loading='lazy';card.append(img);}
    const main=el('div',undefined,'shared-story-main');
    main.append(el('h3',s.title),el('p',s.ageRange+' · '+s.durationMinutes+' min'+(s.baseId?' · variante':''),'supporting'));
    const controls=el('div',undefined,'draft-actions');
    controls.append(action('Lire',async()=>startStory(await publicStory(s.id)),'primary-button'),
      action(Number(localIds.get(s.id))===Number(s.revision)?'Hors ligne ✓':localIds.has(s.id)?'Actualiser hors ligne':'Télécharger',async b=>{b.textContent='Téléchargement…';const result=await downloadStory(s.id);b.textContent='Hors ligne ✓';showToast('Histoire, voix et illustrations enregistrées.');document.dispatchEvent(new Event('histoire:local-changed'));}),
      action('Signaler',async()=>{const reason=prompt('Pourquoi faut-il vérifier cette histoire ?','Contenu à vérifier');if(reason)await nasRequest('stories/'+s.id+'/report',{method:'POST',body:{reason}});},'text-button'));
    main.append(controls);card.append(main);ready.append(card);
  }
  const queue=el('section',undefined,'shared-shelf');queue.append(el('h2','Fabrications en cours'));
  const current=jobs.filter(j=>['queued','running','waiting','failed'].includes(j.status)).slice(0,12);
  if(!current.length)queue.append(el('p','Aucune fabrication en attente.','supporting'));
  for(const job of current){
   const item=el('article',undefined,'card shared-job');
   item.append(el('strong',job.kind==='branch'?'Nouvelle idée':'Nouvelle histoire'),el('p',job.stage+' · '+job.progress+' %','supporting'));
   const progress=el('progress');progress.max=100;progress.value=job.progress;item.append(progress);
   if(job.status!=='failed')item.append(action('Me prévenir',async b=>{await subscribeJob(job.id);b.textContent='Notification activée';}));
   queue.append(item);
  }
  root.replaceChildren(queue,ready);
 }catch(e){if(!root.children.length)root.append(el('p','Serveur indisponible. Les histoires téléchargées restent accessibles ci-dessous.','supporting'));}
 finally{busy=false;}
}
export function initSharedLibrary(){
 if(!nasMode())return;
 const refresh=()=>{if(document.body.dataset.view==='view-library')void renderSharedLibrary();};
 window.addEventListener('app:viewChanged',refresh);
 window.addEventListener('online',refresh);
 document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')refresh();});
 interval=setInterval(refresh,7000);
}
