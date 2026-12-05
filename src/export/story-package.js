import { prepareSpeech, portableAudioId } from '../audio/tts.js';
import { buildSpokenChoicePrompt } from '../audio/choice-prompt.js';
import { buildReviewPackage, storyToPortable } from '../core/story-model.js';
import { putAudioCacheEntry } from '../storage/audio_cache.js';
import { saveDraft } from '../storage/database.js';
import { pickDisplayChoices, choiceViews, questionTrackId } from '../core/choices.js';
import { createZip, decodeZipText, readZip } from './zip.js';

function json(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function narrationJobs(story) {
  const common = { storyId: story.id, heroVoice: story.heroVoice, ageBand: story.ageBand };
  const jobs = [{
    ...common,
    nodeId: 'intro',
    kind: 'intro',
    text: `${story.title}. ${story.intro}`,
    narration: { mood: 'wonder', pace: 'slow', intensity: 2 }
  }];
  for (const node of Object.values(story.nodes)) {
    jobs.push({ ...common, nodeId: node.id, kind: 'scene', text: node.text, narration: node.narration });
    if (node.question) for(const [index,choices] of (node.sharedChoices?choiceViews(node):[pickDisplayChoices(node)]).entries())jobs.push({ ...common, nodeId: questionTrackId(node,index), kind: 'question', text: buildSpokenChoicePrompt(node.question, choices, {ageBand:story.ageBand}), narration: { ...node.narration, pace: 'slow' } });
  }
  return jobs.filter(job => job.text);
}

function filenameFor(job, blob) {
  const format = blob.type === 'audio/wav' ? 'wav' : 'mp3';
  return `audio/${format}/${job.storyId}/${job.nodeId}.${format}`;
}

function dataUrlFromBytes(bytes, type = 'audio/mpeg') {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return `data:${type};base64,${btoa(binary)}`;
}

export async function createStoryPackage(story, { onProgress = () => {} } = {}) {
  const portable = storyToPortable(story);
  const jobs = narrationJobs(story);
  const tracks = {};
  const audioFiles = [];
  const missingTracks = [];
  for (let index = 0; index < jobs.length; index += 1) {
    const job = jobs[index];
    onProgress({ current: index + 1, total: jobs.length, label: job.kind === 'question' ? 'question' : 'passage' });
    const prepared = await prepareSpeech(job.text, job);
    if (!prepared?.blob) {
      missingTracks.push({ nodeId: job.nodeId, kind: job.kind, text: job.text });
      continue;
    }
    const file = filenameFor(job, prepared.blob);
    audioFiles.push({ name: file, data: prepared.blob });
    tracks[`${story.id}:${job.nodeId}`] = {
      file: file.replace(/^audio\//, ''),
      textHash: prepared.textHash,
      voice: prepared.voice || story.heroVoice,
      provider: prepared.source,
      format: prepared.blob.type === 'audio/wav' ? 'wav' : 'mp3',
      kind: job.kind,
      narration: job.narration
    };
  }
  const images=[];const imageFiles=[];
  const urls=new Set([story.coverImage,...Object.values(story.nodes).flatMap(n=>[n.image,...n.choices.map(c=>c.illustration)])].filter(v=>/^\/media\/[a-f0-9]{64}\.jpg$/.test(v||'')));
  for(const url of urls){try{const response=await fetch(url);if(!response.ok)continue;const file='images/'+url.split('/').pop();images.push({url,file});imageFiles.push({name:file,data:await response.blob()});}catch{}}
  const manifest = { schemaVersion: 2, packageVersion: 2, storyId: story.id, generatedAt: new Date().toISOString(), tracks, missingTracks, images };
  const review = buildReviewPackage(story, {
    creationContext: story.creationContext || null,
    playedPath: story.playedPath || []
  });
  const audioNote = missingTracks.length
    ? `\n⚠️ ${missingTracks.length} piste(s) n'ont pas pu être fabriquées sur cet appareil. Le récit reste complet et réimportable ; les voix manquantes sont listées dans audio/manifest.json.\n`
    : '\nToutes les narrations et questions sont incluses dans audio/.\n';
  const readme = `# ${story.title}\n\nArchive autonome Histoires à choisir.\n\n- story.json : histoire réimportable\n- review.json : dossier de relecture et de consolidation\n- audio/manifest.json : index des voix et pistes manquantes\n- audio/ : narrations disponibles en MP3 ou WAV\n${audioNote}\nAvant une publication GitHub, un parent doit relire le texte et retirer toute information personnelle.\n`;
  const blob = await createZip([
    { name: 'story.json', data: json(portable) },
    { name: 'review.json', data: json(review) },
    { name: 'audio/manifest.json', data: json(manifest) },
    { name: 'README.md', data: readme },
    ...audioFiles,...imageFiles
  ]);
  return { blob, audioCount: audioFiles.length, missingCount: missingTracks.length };
}

export async function importStoryPackage(file) {
  const files = await readZip(file);
  const storyBytes = files.get('story.json');
  const manifestBytes = files.get('audio/manifest.json');
  if (!storyBytes || !manifestBytes) throw new Error('Ce ZIP ne contient pas une histoire complète.');
  const story = JSON.parse(decodeZipText(storyBytes));
  const manifest = JSON.parse(decodeZipText(manifestBytes));
  if(manifest.images?.length){if(!('caches' in globalThis))throw Error('Le stockage des illustrations hors ligne nécessite HTTPS.');const cache=await caches.open('histoires-media-v3');for(const image of manifest.images){if(!/^\/media\/[a-f0-9]{64}\.jpg$/.test(image.url||''))continue;const bytes=files.get(image.file);if(!bytes)throw Error('Illustration absente du ZIP.');await cache.put(image.url,new Response(bytes,{headers:{'Content-Type':'image/jpeg'}}));}}
  let audioCount = 0;
  for (const [trackKey, track] of Object.entries(manifest.tracks || {})) {
    const bytes = files.get(`audio/${track.file}`);
    const [, nodeId] = trackKey.split(':');
    if (!bytes || !nodeId || !track.textHash) continue;
    await putAudioCacheEntry({
      id: portableAudioId({ storyId: story.id, nodeId, textHash: track.textHash }),
      dataUrl: dataUrlFromBytes(bytes, track.format === 'wav' || /\.wav$/i.test(track.file) ? 'audio/wav' : 'audio/mpeg'),
      createdAt: Date.now(),
      textHash: track.textHash,
      storyId: story.id,
      nodeId,
      voice: track.voice,
      provider: 'imported-package',
      narration: track.narration
    });
    audioCount += 1;
  }
  const draft = await saveDraft(story, story.creationContext || null);
  return { story: draft, audioCount };
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: filename });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
