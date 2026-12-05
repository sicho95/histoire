import http from 'node:http';
import { mkdir,readFile,stat,writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { resolve,join,extname,sep } from 'node:path';
import { randomBytes,createHmac,timingSafeEqual } from 'node:crypto';
import webpush from 'web-push';
import { createStore } from './store.mjs';
import { createProviders,Deferred,sha } from './providers.mjs';
import { createJobRunner } from './jobs.mjs';
import { normalizeInput } from './graph.mjs';
const E=process.env,PORT=Number(E.PORT||8080),data=resolve(E.DATA_DIR||'/data'),staticDir=resolve(E.STATIC_DIR||'.webapp-build'),mediaDir=join(data,'media'),packageDir=join(data,'packages');
const origin=String(E.PUBLIC_ORIGIN||'').replace(/\/$/,'');
const email=String(E.ADMIN_EMAIL||'').trim().toLowerCase();
if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))throw Error('ADMIN_EMAIL doit être une adresse valide.');
const adminPassword=String(E.ADMIN_PASSWORD||'');
if(adminPassword.length<16||adminPassword.startsWith('REMPLACER_'))throw Error('ADMIN_PASSWORD doit comporter au moins 16 caractères.');
if(E.FREE_ONLY!=='true')throw Error('FREE_ONLY=true obligatoire. Utiliser uniquement des comptes fournisseurs gratuits.');
if(!origin||!/^https?:\/\/[^/]+$/.test(origin))throw Error('PUBLIC_ORIGIN doit être l’adresse exacte de la PWA.');
await mkdir(mediaDir,{recursive:true});await mkdir(packageDir,{recursive:true});
const store=createStore(join(data,'histoire.sqlite'));
const providers=createProviders({mediaDir,consume:store.consume});
let pushKeys;
const pushPath=join(data,'vapid.json');
try{pushKeys=JSON.parse(await readFile(pushPath,'utf8'));}catch{
  pushKeys=webpush.generateVAPIDKeys();
  await writeFile(pushPath,JSON.stringify(pushKeys),{mode:0o600});
}
webpush.setVapidDetails('mailto:'+email,pushKeys.publicKey,pushKeys.privateKey);
const secret=randomBytes(32),sign=s=>createHmac('sha256',secret).update(s).digest('hex');
const saltPath=join(data,'client-salt');let clientSalt;try{clientSalt=await readFile(saltPath);}catch{clientSalt=randomBytes(32);await writeFile(saltPath,clientSalt,{mode:0o600});}
const eq=(a,b)=>{a=Buffer.from(String(a));b=Buffer.from(String(b));return a.length===b.length&&timingSafeEqual(a,b);};
function client(req){return createHmac('sha256',clientSalt).update(E.TRUST_CLOUDFLARE==='true'?String(req.headers['cf-connecting-ip']||req.socket.remoteAddress):String(req.socket.remoteAddress)).digest('hex').slice(0,32);}
function auth(req){
 const token=String(req.headers.cookie||'').match(/(?:^|;\s*)sh_admin=([^;]+)/)?.[1]||'';
 const [stamp,nonce,sig]=token.split('.');
 return Boolean(stamp&&nonce&&sig&&Number(stamp)>Date.now()&&eq(sig,sign(stamp+'.'+nonce)));
}
function send(res,status,value,headers={}){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers});res.end(JSON.stringify(value));}
function problem(res,status,message){send(res,status,{error:message});}
function publicJob(j){return {id:j.id,kind:j.kind,status:j.status,stage:j.stage,progress:j.progress,result:j.result,created:j.created,nextAt:j.next_at};}
async function body(req,limit=16384){
 if(!String(req.headers['content-type']||'').includes('application/json'))throw Error('JSON requis.');
 let bytes=0;const chunks=[];for await(const chunk of req){bytes+=chunk.length;if(bytes>limit)throw Error('Requête trop grande.');chunks.push(chunk);}
 return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function privateData(v){return /(?:[\w.+-]+@[\w.-]+\.[a-z]{2,}|https?:\/\/|(?:\+33|0)[1-9](?:[ .-]?\d{2}){4}|\b\d{1,4}\s+(?:rue|avenue|boulevard|impasse|allée)\b)/iu.test(v);}
function cleanIdea(v){const s=String(v||'').trim();if(!s||s.length>300||privateData(s))throw Error('Écris seulement une idée fictive sans information personnelle.');return s;}
function idOk(id){return /^[a-z0-9][a-z0-9-]{0,80}$/i.test(id);}
async function loadStory(id){
 if(!idOk(id))return null;
 const shared=store.story(id);if(shared)return shared;
 try{const catalog=JSON.parse(await readFile(join(staticDir,'stories/catalog.json'),'utf8'));const item=catalog.stories.find(s=>s.id===id);if(!item)return null;const story=JSON.parse(await readFile(join(staticDir,'stories',item.file),'utf8'));const manifest=JSON.parse(await readFile(join(staticDir,'audio/manifest.json'),'utf8'));const staticTracks=Object.fromEntries(Object.entries(manifest.tracks||{}).filter(([k])=>k.startsWith(id+':')).map(([k,t])=>[k.slice(id.length+1),{...t,absoluteFile:join(staticDir,'audio',t.file)}]));return {story,editorial:true,staticTracks};}catch{return null;}
}
const runner=createJobRunner({providers,mediaDir,packageDir,loadStory,publish:async p=>store.publish(p)});
async function enqueueEditorial(){const catalog=JSON.parse(await readFile(join(staticDir,'stories/catalog.json'),'utf8'));for(const s of catalog.stories)store.enqueueEditorial(s.id);}
if(E.REGENERATE_EDITORIAL==='true')await enqueueEditorial();
let running=false;
async function tick(){
 if(running)return;const job=store.next();if(!job)return;running=true;store.markRunning(job.id);
 try{
  const result=await runner(job);
  store.checkpoint(job.id,result);
  if(result.done){for(const sub of store.subscriptions(job.id)){try{await webpush.sendNotification(sub,JSON.stringify({title:'Ton histoire est prête !',body:'Retrouve-la dans la bibliothèque collaborative.',url:'./'}),{TTL:86400,timeout:10000});}catch(err){if([404,410].includes(err.statusCode))store.unsubscribe(sub.endpoint);}}}
 }catch(err){
  const quota=err instanceof Deferred;
  // Ne jamais inclure les secrets ni les réponses brutes des fournisseurs dans les journaux publics.
  const reason=String(err.message||'Erreur technique').replace(/gsk_[\w-]+/g,'[secret]').slice(0,250);
  if(/non adaptée|relecture de sécurité a refusé/.test(reason)){store.db.prepare("UPDATE jobs SET status='failed',stage='Demande refusée',error=?,updated=? WHERE id=?").run(reason,Date.now(),job.id);}
  else store.defer(job,reason,quota?err.delay:Math.min(300000,5000*2**job.attempts),quota);
 }finally{running=false;}
}
setInterval(()=>void tick().catch(()=>{}),1500).unref();
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.json':'application/json; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.mp3':'audio/mpeg','.wav':'audio/wav','.zip':'application/zip'};
async function file(req,res,path,{cache='no-cache',download}={}){
 let s;try{s=await stat(path);if(!s.isFile())throw Error();}catch{return problem(res,404,'Fichier absent.');}
 const headers={'Content-Type':mime[extname(path)]||'application/octet-stream','Cache-Control':cache,'Accept-Ranges':'bytes','X-Content-Type-Options':'nosniff'};
 if(download)headers['Content-Disposition']='attachment; filename="'+download+'"';
 let start=0,end=s.size-1,status=200;
 if(req.headers.range){const m=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range);if(!m){res.writeHead(416,{'Content-Range':'bytes */'+s.size});return res.end();}
 if(m[1]){start=Number(m[1]);end=m[2]?Math.min(Number(m[2]),end):end;}else{const suffix=Number(m[2]);start=Math.max(0,s.size-suffix);}
 if(start>end||start>=s.size){res.writeHead(416,{'Content-Range':'bytes */'+s.size});return res.end();}
 status=206;headers['Content-Range']='bytes '+start+'-'+end+'/'+s.size;}
 headers['Content-Length']=Math.max(0,end-start+1);res.writeHead(status,headers);
 if(req.method==='HEAD'||s.size===0)return res.end();createReadStream(path,{start,end}).on('error',()=>res.destroy()).pipe(res);
}
function safeSubscription(s){
 try{const u=new URL(s.endpoint);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&(/(^|\.)push\.apple\.com$/.test(u.hostname)||u.hostname==='fcm.googleapis.com'||/(^|\.)push\.services\.mozilla\.com$/.test(u.hostname)||/(^|\.)notify\.windows\.com$/.test(u.hostname))&&s.keys?.p256dh?.length<200&&s.keys?.auth?.length<100&&s.keys.p256dh&&s.keys.auth;}catch{return false;}
}
const server=http.createServer(async(req,res)=>{
 res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Frame-Options','DENY');res.setHeader('X-Robots-Tag','noindex, nofollow');
 res.setHeader('Permissions-Policy','camera=(),geolocation=(),microphone=(self)');
 try{
  const url=new URL(req.url,'http://localhost'),path=decodeURIComponent(url.pathname),method=req.method;
  if(method==='POST'&&(req.headers.origin!==origin||req.headers['x-sicho-request']!=='1'))return problem(res,403,'Origine non autorisée.');
  if(path==='/health'&&method==='GET')return send(res,200,{ok:true,version:'3.1.0'});
  if(path==='/api/v3/status'&&method==='GET')return send(res,200,{version:'3.1.0',generation:Boolean(E.GROQ_API_KEY&&E.CF_ACCOUNT_ID&&E.CF_API_TOKEN),public:true,pushKey:pushKeys.publicKey});
  if(path==='/api/v3/stories'&&method==='GET')return send(res,200,{stories:store.list().filter(x=>!x.editorial)});
  if(path==='/api/v3/jobs'&&method==='GET')return send(res,200,{jobs:store.jobs().filter(j=>j.kind!=='editorial').map(publicJob)});
  if(path==='/api/v3/jobs'&&method==='POST'){
    if(!E.GROQ_API_KEY||!E.CF_ACCOUNT_ID||!E.CF_API_TOKEN)return problem(res,503,'La génération n’est pas encore configurée par l’administrateur.');
    const b=await body(req);if(b.public!==true)return problem(res,400,'Confirme que cette création sera publique.');
    const input=normalizeInput(b.input||{});
    if(privateData(JSON.stringify(input))||input.name.split(/\s+/).length>1)return problem(res,400,'Utilise uniquement un prénom fictif, sans coordonnées.');
    return send(res,202,publicJob(store.enqueue('story',input,client(req))));
  }
  if(path==='/api/v3/branches'&&method==='POST'){
    if(!E.GROQ_API_KEY||!E.CF_ACCOUNT_ID||!E.CF_API_TOKEN)return problem(res,503,'La génération n’est pas configurée.');
    const b=await body(req);if(b.public!==true)return problem(res,400,'Confirme la publication de la variante.');
    const story=await loadStory(String(b.storyId||''));
    if(!story)return problem(res,404,'Histoire publique introuvable.');
    const branchKey=story.editorial?'collab-'+String(b.storyId).slice(0,56):story.story.id;
    const input={storyId:String(b.storyId),branchKey,nodeId:String(b.nodeId||'').slice(0,80),transcript:cleanIdea(b.transcript),path:Array.isArray(b.path)?b.path.filter(x=>typeof x==='string'&&idOk(x)).slice(-5):[]};
    return send(res,202,publicJob(store.enqueue('branch',input,client(req))));
  }
  let m;
  if((m=/^\/api\/v3\/jobs\/([a-f0-9-]+)$/.exec(path))&&method==='GET'){const j=store.job(m[1]);return j?send(res,200,publicJob(j)):problem(res,404,'Création inconnue.');}
  if((m=/^\/api\/v3\/jobs\/([a-f0-9-]+)\/subscribe$/.exec(path))&&method==='POST'){
    const j=store.job(m[1]),s=await body(req);
    if(!j||!safeSubscription(s))return problem(res,400,'Abonnement invalide.');
    if(!store.consume('push:'+client(req),12))return problem(res,429,'Limite de notifications.');
    store.subscribe(j.id,s);return send(res,200,{ok:true});
  }
  if((m=/^\/api\/v3\/stories\/([a-z0-9-]+)$/.exec(path))&&method==='GET'){
    const p=store.story(m[1]);return p?send(res,200,{story:p.story,manifest:p.manifest,baseId:p.baseId}):problem(res,404,'Histoire inconnue.');
  }
  if((m=/^\/api\/v3\/stories\/([a-z0-9-]+)\/package$/.exec(path))&&['GET','HEAD'].includes(method)){
    const p=store.story(m[1]);if(!p)return problem(res,404,'Histoire inconnue.');
    return file(req,res,join(packageDir,p.packageFile||m[1]+'.zip'),{download:m[1]+'.zip'});
  }
  if((m=/^\/api\/v3\/audio\/([a-z0-9-]+)\/([a-zA-Z0-9_-]+)$/.exec(path))&&['GET','HEAD'].includes(method)){
    const p=store.story(m[1]),t=p?.tracks?.[m[2]];
    if(!t||t.textHash!==url.searchParams.get('hash'))return problem(res,404,'Piste absente.');
    return file(req,res,join(mediaDir,t.file));
  }
  if((m=/^\/api\/v3\/stories\/([a-z0-9-]+)\/report$/.exec(path))&&method==='POST'){
    if(!store.story(m[1]))return problem(res,404,'Histoire inconnue.');
    if(!store.consume('report:'+client(req),5))return problem(res,429,'Limite de signalements.');
    const b=await body(req);store.report(m[1],String(b.reason||'À vérifier').slice(0,500));return send(res,200,{ok:true});
  }
  if(path==='/api/v3/admin/login'&&method==='POST'){
    if(!store.consume('login:'+client(req),10))return problem(res,429,'Trop de tentatives.');
    const b=await body(req);
    if(!eq(String(b.email||'').toLowerCase(),email)||!eq(sha(String(b.password||'')),sha(adminPassword)))return problem(res,401,'Identifiants incorrects.');
    const stamp=Date.now()+12*3600000,nonce=randomBytes(16).toString('hex'),token=stamp+'.'+nonce;
    return send(res,200,{ok:true},{'Set-Cookie':'sh_admin='+token+'.'+sign(token)+'; HttpOnly; SameSite=Strict; Path=/api/v3/admin; Max-Age=43200'+(origin.startsWith('https:')?'; Secure':'')});
  }
  if(path.startsWith('/api/v3/admin/')){
    if(!auth(req))return problem(res,401,'Connexion administrateur nécessaire.');
    if(path==='/api/v3/admin/status'&&method==='GET')return send(res,200,{jobs:store.jobs().map(j=>({...publicJob(j),error:j.error})),stories:store.list(),reports:store.reports(),usage:store.usage()});
    if(path==='/api/v3/admin/logout'&&method==='POST')return send(res,200,{ok:true},{'Set-Cookie':'sh_admin=; HttpOnly; SameSite=Strict; Path=/api/v3/admin; Max-Age=0'+(origin.startsWith('https:')?'; Secure':'')});
    if(path==='/api/v3/admin/action'&&method==='POST'){
      const b=await body(req);
      if(b.action==='regenerate-editorial'){await enqueueEditorial();}
      else if(b.action==='hide'&&idOk(String(b.id)))store.hide(b.id);
      else if(['retry','cancel'].includes(b.action)&&idOk(String(b.id)))store.action(b.id,b.action);
      else return problem(res,400,'Action inconnue.');
      return send(res,200,{ok:true});
    }
    return problem(res,404,'Route inconnue.');
  }
  if(path.startsWith('/api/'))return problem(res,404,'Route inconnue.');
  if((m=/^\/media\/([a-f0-9]{64}\.(?:jpg|mp3))$/.exec(path))&&['GET','HEAD'].includes(method)){
    // Seuls les médias référencés par une publication visible sont servis.
    const exists=store.db.prepare("SELECT 1 FROM stories WHERE visible=1 AND instr(payload,?)>0 LIMIT 1").get(m[1]);
    return exists?file(req,res,join(mediaDir,m[1]),{cache:'public, max-age=86400'}):problem(res,404,'Média inconnu.');
  }
  if(!['GET','HEAD'].includes(method))return problem(res,405,'Méthode interdite.');
  const target=resolve(staticDir,'.'+(path==='/'?'/index.html':path));
  if(!target.startsWith(staticDir+sep))return problem(res,403,'Chemin interdit.');
  return await file(req,res,target);
 }catch(err){
   if(!res.headersSent)problem(res,400,err instanceof SyntaxError?'JSON invalide.':String(err.message||'Requête invalide.').slice(0,200));
   else res.end();
 }
});
server.requestTimeout=30000;server.headersTimeout=15000;
server.listen(PORT,'0.0.0.0',()=>console.log('SichoHistoire 3.1.0 — port '+PORT));
