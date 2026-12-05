import { normalizeStory, validateStory, wordCount } from '../src/core/story-model.js';
export function graphFor(input) {
  const count = input.duration >= 18 ? 10 : input.duration >= 10 ? 5 : 4;
  const nodes = [];
  for (let i=1;i<=count;i++) {
    const final=i===count, next='d'+(i+1);
    const targets=final?['end-a','end-b','end-c']:['c'+i+'a','c'+i+'b'];
    nodes.push({id:'d'+i, role:'decision', targets, nextNode:''});
    for(const id of targets) nodes.push({id,role:final?'ending':'consequence',targets:[],nextNode:final?'':next});
  }
  return nodes;
}
export function normalizeInput(raw) {
  const age=Number(raw.age),duration=Number(raw.duration);
  if(!Number.isInteger(age)||age<2||age>9||!Number.isInteger(duration)||duration<6||duration>24) throw Error('Âge ou durée invalide.');
  const result={age,duration,heroVoice:raw.heroVoice==='male'?'male':'female'};
  for(const key of ['hero','name','place','theme','wish']) result[key]=String(raw[key]||'').trim().slice(0,key==='wish'?1000:160);
  if(!result.hero||!result.theme) throw Error('Héros et thème requis.');
  return result;
}
export function wordTarget(input,role) {
  const n=graphFor(input).filter(x=>x.role==='decision').length;
  const total=input.duration*(input.age<=4?108:130)-35-n*22;
  const decision=Math.max(65,Math.round(total*.65/n)), consequence=Math.max(45,Math.round(total*.35/n));
  return role==='decision'?decision:consequence;
}
export function checkScene(scene, layout, target) {
  if(typeof scene?.text!=='string'||wordCount(scene.text)<Math.max(30,Math.floor(target*.78))||wordCount(scene.text)>Math.ceil(target*1.25)) throw Error('Durée de scène incorrecte.');
  if(!scene.headline||!scene.narration||!['wonder','joy','mystery','suspense','gentle_fear','sadness','calm','triumph'].includes(scene.narration.mood)) throw Error('Scène ou direction vocale incomplète.');
  if(layout.targets.length && (!scene.question||!Array.isArray(scene.choices)||scene.choices.length!==layout.targets.length||scene.choices.some(c=>!c.label||!c.consequenceHint)||new Set(scene.choices.map(c=>c.label.trim().toLowerCase())).size!==layout.targets.length)) throw Error('Choix incomplets.');
  return {...scene,id:layout.id,nextNode:layout.nextNode,isEnding:layout.role==='ending',question:layout.targets.length?scene.question:'',choices:layout.targets.map((id,i)=>({id:layout.id+'-choice-'+(i+1),label:scene.choices[i].label,emoji:scene.choices[i].emoji||'✨',illustration:'',nextNode:id,consequenceHint:scene.choices[i].consequenceHint}))};
}
export function assembleStory(plan, scenes, input, id) {
  const story=normalizeStory({id,title:plan.title,intro:plan.intro,coverEmoji:plan.coverEmoji||'📖',ageBand:input.age<=4?'2-5':'5-9',ageRange:input.age<=4?'2–5 ans':'5–9 ans',heroVoice:input.heroVoice,durationMinutes:input.duration,startNode:'d1',storyBible:plan.storyBible,nodes:scenes,source:'child-draft',status:'draft'});
  const check=validateStory(story);
  if(!check.ok) throw Error(check.errors.join(' '));
  return story;
}
export function measuredRoutes(story,tracks) {
  const memo=new Map();
  function visit(id,trail=new Set()) {
    if(trail.has(id)||!story.nodes[id]) throw Error('Cycle ou scène inconnue.');
    if(memo.has(id)) return memo.get(id);
    const n=story.nodes[id],own=(tracks[id]?.duration||0)+(tracks[id+'-question']?.duration||0);
    const children=n.nextNode?[n.nextNode]:n.choices.map(c=>c.nextNode);
    const paths=children.map(c=>visit(c,new Set(trail).add(id)));
    const out={min:own+(paths.length?Math.min(...paths.map(p=>p.min)):0),max:own+(paths.length?Math.max(...paths.map(p=>p.max)):0)};
    memo.set(id,out);return out;
  }
  const r=visit(story.startNode),intro=tracks.intro?.duration||0;
  return {minSeconds:r.min+intro,maxSeconds:r.max+intro};
}
