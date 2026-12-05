import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,mkdir,writeFile,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { graphFor,normalizeInput,wordTarget,checkScene,assembleStory,measuredRoutes } from '../server/graph.mjs';
import { createStore } from '../server/store.mjs';
import { voiceProfile,spokenText,hashText } from '../server/providers.mjs';
import { createJobRunner,narrationJobs } from '../server/jobs.mjs';
import { choiceViews,questionTrackId,pickDisplayChoices,advanceChoiceView } from '../src/core/choices.js';
import { readZip,decodeZipText } from '../src/export/zip.js';
import { normalizeStory,validateStory,storyToPortable } from '../src/core/story-model.js';
const input=normalizeInput({age:7,duration:8,hero:'un petit renard',heroVoice:'female',theme:'aventure',place:'forêt',name:'Lila',wish:''});
const plan={title:'La forêt magique',intro:'Il était une fois une petite aventure.',coverEmoji:'🌿',visual:'Un renard roux avec un foulard bleu',storyBible:{premise:'Une quête en forêt',theme:'amitié',values:['entraide'],heroGoal:'trouver un ami',stakes:'aider les animaux',recurringObjects:['une carte']},beats:Object.fromEntries(graphFor(input).map(n=>[n.id,'Une étape '+n.id]))};
const narration={mood:'wonder',pace:'normal',intensity:2};
function mockScene(node,target){return {headline:'Une aventure',coverEmoji:'🌿',text:Array(target).fill('Bonjour,').join(' ')+'.',question:'Que faire ?',narration,choices:node.targets.map((_,i)=>({label:'Choisir la piste '+(i+1),emoji:'🌿',consequenceHint:'Suite '+i}))};}
test('arbre déterministe, trois fins et durée mesurable',()=>{
 const layout=graphFor(input),scenes=Object.fromEntries(layout.map(n=>[n.id,checkScene(mockScene(n,wordTarget(input,n.role)),n,wordTarget(input,n.role))]));
 const story=assembleStory(plan,scenes,input,'histoire-test');assert.equal(validateStory(story).ok,true);
 assert.equal(Object.values(story.nodes).filter(n=>n.isEnding).length,3);
 const tracks=Object.fromEntries(narrationJobs(story).map(j=>[j.nodeId,{duration:10}]));
 const duration=measuredRoutes(story,tracks);assert.equal(duration.minSeconds,130);assert.equal(duration.maxSeconds,130);
});
test('direction vocale, salutation française et cache variant par profil',()=>{
 assert.equal(voiceProfile({ageBand:'2-5'}).voice,'fr-FR-VivienneMultilingualNeural');
 assert.equal(voiceProfile({heroVoice:'male'}).voice,'fr-FR-RemyMultilingualNeural');
 assert.notEqual(voiceProfile({narration:{mood:'joy'}}).rate,voiceProfile({narration:{mood:'calm'}}).rate);
 assert.equal(spokenText('Bonsoir ! Il était une fois.'),'Bonsoir, Il était une fois.');
});
test('SQLite persiste le checkpoint et borne les budgets',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'histoire-db-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'test.sqlite');let s=createStore(file);
 const j=s.enqueue('story',input,'client-test');s.markRunning(j.id);s.checkpoint(j.id,{checkpoint:{plan},stage:'Plan',progress:5});
 assert.equal(s.consume('budget',3,2),true);assert.equal(s.consume('budget',3,2),false);assert.equal(s.consume('budget',3),true);assert.equal(s.consume('budget',3),false);
 s.markRunning(j.id);s.db.close();s=createStore(file);
 assert.equal(s.job(j.id).status,'queued');assert.deepEqual(s.job(j.id).checkpoint.plan,plan);s.db.close();
});
test('toutes les idées accumulées restent accessibles et ont une piste question stable',()=>{
 const node={id:'d1',sharedChoices:true,choices:[{id:'a'},{id:'b'},{id:'c'},{id:'d',learned:true},{id:'e',learned:true}]};
 assert.equal(choiceViews(node).length,3);assert.ok(choiceViews(node).flat().some(c=>c.id==='d'));assert.equal(pickDisplayChoices(node).at(-1).id,'e');
 assert.equal(questionTrackId(node),'d1-question');advanceChoiceView(node);assert.equal(questionTrackId(node),'d1-question-v1');assert.equal(pickDisplayChoices(node).at(-1).id,'d');
});
test('pipeline complet simulé, reprise après chaque étape et ZIP avec voix et illustrations',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'histoire-job-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const media=join(dir,'media'),packages=join(dir,'packages');await mkdir(media);let published,counter=0;
 const provider={
  jsonAI:async(system,u)=>{if(system.includes('Prépare uniquement un plan'))return plan;if(system.includes('Rédige une seule scène')){const node={targets:Array.from({length:u.choiceCount},(_,i)=>'n'+i)};return mockScene(node,u.targetWords);}if(system.includes('Vérifie cette scène'))return {safe:true,text:u.scene,narration:u.narration};return {safe:true};},
  image:async()=>{const f=(++counter).toString(16).padStart(64,'0')+'.jpg';await writeFile(join(media,f),Buffer.from('mock-jpeg'));return f;},
  voice:async(text,ctx)=>{const f=(++counter).toString(16).padStart(64,'0')+'.mp3';await writeFile(join(media,f),Buffer.from('mock-mp3'));return {file:f,duration:10,textHash:hashText(text),voice:voiceProfile(ctx).voice};},
  reuseVoice:async()=>null
 };
 const runner=createJobRunner({providers:provider,mediaDir:media,packageDir:packages,loadStory:async()=>null,publish:async p=>{published=p;}});
 let job={id:'00000000-0000-0000-0000-000000000001',kind:'story',input,checkpoint:{},attempts:0},result;
 for(let i=0;i<200;i++){result=await runner(job);if(result.done)break;job.checkpoint=JSON.parse(JSON.stringify(result.checkpoint));}
 assert.equal(result.done,true);assert.ok(published);assert.equal(published.story.serverPublished,true);
 assert.ok(published.manifest.images.length>20);assert.equal(published.manifest.missingTracks.length,0);
 const archive=await readZip(new Blob([await readFile(join(packages,published.packageFile))]));
 const raw=JSON.parse(decodeZipText(archive.get('story.json')));assert.equal(validateStory(raw).ok,true);
 for(const a of Object.values(published.manifest.tracks))assert.ok(archive.has('audio/'+a.file));
 for(const a of published.manifest.images)assert.ok(archive.has(a.file));
});
