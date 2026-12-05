import { createHash } from 'node:crypto';
import { mkdir,writeFile,rename,stat,unlink,readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { forceFrenchPronunciation } from '../src/audio/french-speech.js';
const run=promisify(execFile);
export const sha=s=>createHash('sha256').update(s).digest('hex');
export class Deferred extends Error { constructor(message,delay=60000){super(message);this.delay=delay;} }
function retryMs(res) {
  const s=res.headers.get('retry-after');
  if(s && Number.isFinite(Number(s))) return Math.max(1000,Number(s)*1000);
  const x=res.headers.get('x-ratelimit-reset-tokens')||'';
  const m=Number(x.match(/([\d.]+)m(?!s)/)?.[1]||0),sec=Number(x.match(/([\d.]+)s/)?.[1]||0);
  return Math.max(60000,(m*60+sec)*1000+1500);
}
export function spokenText(text){
  return forceFrenchPronunciation(String(text).replace(/^\s*(Bonsoir|Bonjour|Salut|Coucou|Oh|Ah)\s*[!.…]+\s*(?=\p{L})/iu,'$1, '));
}
export function voiceProfile(context={}) {
  const n=context.narration||{}, mood=n.mood||'wonder';
  const delta={calm:-4,wonder:0,joy:3,mystery:-2,suspense:-3,gentle_fear:-3,sadness:-4,triumph:3}[mood]||0;
  const base=context.ageBand==='2-5'?-22:-17;
  const pace=n.pace==='slow'?-3:n.pace==='lively'?4:0;
  const rate=Math.max(-28,Math.min(-8,base+delta+pace+(context.kind==='question'?-2:0)));
  const pitch=mood==='joy'||mood==='triumph'?1:mood==='sadness'||mood==='suspense'?-2:-1;
  return {voice:context.heroVoice==='male'?'fr-FR-RemyMultilingualNeural':'fr-FR-VivienneMultilingualNeural',rate:(rate>=0?'+':'')+rate+'%',pitch:(pitch>=0?'+':'')+pitch+'Hz',volume:'+0%',style:'conte-fr-v1'};
}
export function hashText(text) {
  let hash=2166136261;
  for(const char of String(text||'')){hash^=char.charCodeAt(0);hash=Math.imul(hash,16777619);}
  return (hash>>>0).toString(36);
}
export function createProviders({mediaDir,consume,env=process.env}) {
  const models=['openai/gpt-oss-120b','openai/gpt-oss-20b'];
  const groqAfter=new Map();
  const inflight=new Map();
  async function jsonAI(system,user,maxTokens=1500,attempt=0) {
    if(!env.GROQ_API_KEY) throw Error('GROQ_API_KEY absente sur le NAS.');
    const preferred=attempt>=2?[models[1],models[0]]:models;
    const userText=JSON.stringify(user),estimated=Math.ceil((Buffer.byteLength(system)+Buffer.byteLength(userText))/2.5)+maxTokens+250;
    let model;
    for(const m of preferred){if(Date.now()<(groqAfter.get(m)||0))continue;if(consume('tokens:'+m,Number(env.MAX_GROQ_TOKENS_DAY||150000),estimated)){model=m;break;}}
    if(!model){const next=Math.min(...models.map(m=>Math.max(Date.now()+60000,groqAfter.get(m)||0)));throw new Deferred('Budget ou quota Groq : reprise automatique.',Math.max(60000,next-Date.now()));}
    if(!consume('groq',Number(env.MAX_GROQ_REQUESTS_DAY||160))) throw new Deferred('Budget quotidien de requêtes Groq atteint.',3600000);
    const res=await fetch('https://api.groq.com/openai/v1/chat/completions',{method:'POST',signal:AbortSignal.timeout(90000),headers:{Authorization:'Bearer '+env.GROQ_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({model,reasoning_effort:'low',max_completion_tokens:maxTokens,response_format:{type:'json_object'},messages:[{role:'system',content:system},{role:'user',content:userText}]})});
    if(res.status===429){groqAfter.set(model,Date.now()+retryMs(res));throw new Deferred('Quota Groq : reprise automatique.',6000);}
    if(!res.ok) throw Error('Groq HTTP '+res.status);
    const remaining=Number(res.headers.get('x-ratelimit-remaining-tokens'));
    if(res.headers.has('x-ratelimit-remaining-tokens')&&remaining<2500)groqAfter.set(model,Date.now()+retryMs(res));
    const j=await res.json(),choice=j.choices?.[0];
    if(choice?.finish_reason==='length') throw Error('Réponse IA tronquée.');
    return JSON.parse(choice?.message?.content||'');
  }
  async function voice(text,context={}) {
    const profile=voiceProfile(context),spoken=spokenText(text);
    if(!spoken||spoken.length>12000) throw Error('Texte audio invalide.');
    const key=sha(JSON.stringify({profile,spoken}))+'.mp3',file=join(mediaDir,key);
    if(inflight.has(key)) return inflight.get(key);
    const task=(async()=>{
      await mkdir(mediaDir,{recursive:true});
      const tmp=file+'.tmp.mp3';
      async function probe(p){const {stdout}=await run('ffprobe',['-v','error','-show_entries','format=duration','-of','default=noprint_wrappers=1:nokey=1',p],{timeout:15000});const d=Number(stdout.trim());if(!Number.isFinite(d)||d<=0)throw Error('MP3 illisible');return d;}
      let duration;
      try{if((await stat(file)).size<1000)throw Error('MP3 vide');duration=await probe(file);}
      catch{
        if(!consume('tts',Number(env.MAX_TTS_REQUESTS_DAY||250))) throw new Deferred('Budget quotidien audio atteint.',3600000);
        await run('edge-tts',['--voice',profile.voice,'--rate='+profile.rate,'--pitch='+profile.pitch,'--volume='+profile.volume,'--text',spoken,'--write-media',tmp],{timeout:120000,maxBuffer:1024*1024});
        duration=await probe(tmp);await rename(tmp,file);
      }
      return {file:key,duration,textHash:hashText(text),voice:profile.voice,profile};
    })();
    inflight.set(key,task);try{return await task;}finally{inflight.delete(key);}
  }
  async function image(prompt,reference='') {
    if(!env.CF_ACCOUNT_ID||!env.CF_API_TOKEN) throw Error('Illustrations non configurées.');
    const useRef=/^[a-f0-9]{64}\.jpg$/.test(reference||'')&&env.IMAGE_REFERENCES!=='false';
    const model=useRef?'@cf/black-forest-labs/flux-2-klein-4b':'@cf/black-forest-labs/flux-1-schnell';
    prompt=String(prompt).slice(0,1850);
    const key=sha(model+'|'+prompt+'|'+reference)+'.jpg',file=join(mediaDir,key);
    await mkdir(mediaDir,{recursive:true});
    try{if((await stat(file)).size>1000)return key;}catch{}
    if(!consume('image',Number(env.MAX_IMAGES_DAY||80))) throw new Deferred('Budget quotidien illustrations atteint.',3600000);
    // Réservation prudente, couvre la sortie 768x768 et une référence 480px.
    if(!consume('image-neurons',Number(env.MAX_CF_NEURONS_DAY||8000),useRef?120:75))throw new Deferred('Budget Cloudflare gratuit atteint.',3600000);
    const headers={Authorization:'Bearer '+env.CF_API_TOKEN};let payload;
    if(useRef){const {stdout}=await run('ffmpeg',['-nostdin','-v','error','-i',join(mediaDir,reference),'-vf','scale=480:480:force_original_aspect_ratio=decrease','-frames:v','1','-f','image2pipe','-vcodec','mjpeg','pipe:1'],{timeout:30000,encoding:'buffer',maxBuffer:2*1024*1024});const form=new FormData();form.append('prompt','Reprends exactement le héros, ses vêtements, les couleurs et le style de image 0. Nouvelle composition : '+prompt);form.append('width','768');form.append('height','768');form.append('input_image_0',new Blob([stdout],{type:'image/jpeg'}),'hero.jpg');payload=form;}else{headers['Content-Type']='application/json';payload=JSON.stringify({prompt,steps:4});}
    const response=await fetch('https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(env.CF_ACCOUNT_ID)+'/ai/run/'+model,{method:'POST',headers,body:payload,signal:AbortSignal.timeout(120000)});
    if(response.status===429)throw new Deferred('Quota illustrations Cloudflare.',3600000);
    if(!response.ok){if(useRef&&[400,403,404,415,422].includes(response.status))return image(prompt,'');throw Error('Cloudflare images HTTP '+response.status);}
    let bytes;
    if((response.headers.get('content-type')||'').includes('json')){
      const j=await response.json();if(!j.success||!j.result?.image)throw Error('Image non renvoyée par Cloudflare.');
      bytes=Buffer.from(j.result.image,'base64');
    }else bytes=Buffer.from(await response.arrayBuffer());
    if(bytes.length<1000||bytes.length>15*1024*1024)throw Error('Image invalide.');
    const tmp=file+'.source';await writeFile(tmp,bytes);
    try{await run('ffmpeg',['-nostdin','-v','error','-y','-i',tmp,'-frames:v','1','-q:v','3',file+'.tmp.jpg'],{timeout:30000});await rename(file+'.tmp.jpg',file);}finally{await unlink(tmp).catch(()=>{});}
    return key;
  }
  async function reuseVoice(job,track,staticTrack){
    const hash=hashText(job.text);
    if(track?.textHash===hash&&/^[a-f0-9]{64}\.mp3$/.test(track.file||'')){try{if((await stat(join(mediaDir,track.file))).size>1000)return track;}catch{}}
    if(staticTrack?.textHash!==hash||!staticTrack?.absoluteFile)return null;
    try{const bytes=await readFile(staticTrack.absoluteFile),key=sha(bytes)+'.mp3',file=join(mediaDir,key);await writeFile(file,bytes);const {stdout}=await run('ffprobe',['-v','error','-show_entries','format=duration','-of','default=noprint_wrappers=1:nokey=1',file],{timeout:15000});const duration=Number(stdout.trim());if(!Number.isFinite(duration)||duration<=0)return null;return {file:key,duration,textHash:hash,voice:staticTrack.voice,profile:{style:'editorial-v4'}};}catch{return null;}
  }
  return {jsonAI,voice,image,reuseVoice};
}
