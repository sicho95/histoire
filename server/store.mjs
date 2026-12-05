import { DatabaseSync } from 'node:sqlite';
import { randomUUID,createHash } from 'node:crypto';
export function createStore(file) {
 const db=new DatabaseSync(file);
 db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,kind TEXT,input TEXT,checkpoint TEXT NOT NULL DEFAULT '{}',status TEXT NOT NULL,stage TEXT NOT NULL,progress REAL NOT NULL DEFAULT 0,attempts INTEGER NOT NULL DEFAULT 0,next_at INTEGER NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,result TEXT,error TEXT,client TEXT); CREATE TABLE IF NOT EXISTS stories(id TEXT PRIMARY KEY, payload TEXT NOT NULL,created INTEGER NOT NULL,visible INTEGER NOT NULL DEFAULT 1); CREATE TABLE IF NOT EXISTS budgets(day TEXT,kind TEXT,n INTEGER NOT NULL,PRIMARY KEY(day,kind)); CREATE TABLE IF NOT EXISTS reports(id TEXT PRIMARY KEY,story_id TEXT,reason TEXT,created INTEGER); CREATE TABLE IF NOT EXISTS subscriptions(endpoint TEXT PRIMARY KEY,job_id TEXT,payload TEXT NOT NULL);");
 db.exec("UPDATE jobs SET status='queued' WHERE status='running'");
 const parse=r=>r?{...r,input:JSON.parse(r.input),checkpoint:JSON.parse(r.checkpoint),result:r.result?JSON.parse(r.result):null}:null;
 const now=()=>Date.now(),day=()=>new Date().toISOString().slice(0,10);
 const store={
  db,
  consume(kind,limit){if(!Number.isFinite(limit)||limit<1)return false;const r=db.prepare("INSERT INTO budgets(day,kind,n) VALUES(?,?,1) ON CONFLICT(day,kind) DO UPDATE SET n=n+1 WHERE n<? RETURNING n").get(day(),kind,limit);return Boolean(r);},
  usage(){return db.prepare('SELECT kind,n FROM budgets WHERE day=?').all(day()).filter(x=>!x.kind.startsWith('client:'));},
  enqueue(kind,input,client){
    const max=Number(process.env.MAX_QUEUE||12);
    if(db.prepare("SELECT count(*) n FROM jobs WHERE status IN ('queued','running','waiting')").get().n>=max)throw Error('La file est pleine, reviens plus tard.');
    const active=db.prepare("SELECT * FROM jobs WHERE kind=? AND input=? AND status IN ('queued','running','waiting') LIMIT 1").get(kind,JSON.stringify(input));if(active)return parse(active);
    if(!store.consume('client:'+client,Number(process.env.MAX_CLIENT_JOBS_DAY||3)))throw Error('Limite de créations quotidienne atteinte pour cette connexion.');
    if(!store.consume('public-jobs',Number(process.env.MAX_PUBLIC_JOBS_DAY||8)))throw Error('Quota collectif de créations atteint aujourd’hui.');
    const id=randomUUID();db.prepare("INSERT INTO jobs(id,kind,input,status,stage,next_at,created,updated,client) VALUES(?,?,?,'queued','En attente',?,?,?,?)").run(id,kind,JSON.stringify(input),now(),now(),now(),client);return store.job(id);
  },
  enqueueEditorial(storyId){
    const input=JSON.stringify({storyId});const current=db.prepare("SELECT * FROM jobs WHERE kind='editorial' AND input=? ORDER BY created DESC LIMIT 1").get(input);if(current)return parse(current);
    const id=randomUUID();db.prepare("INSERT INTO jobs(id,kind,input,status,stage,next_at,created,updated,client) VALUES(?,'editorial',?,'queued','Voix éditoriales',?,?,?,'admin')").run(id,input,now(),now(),now());return store.job(id);
  },
  job(id){return parse(db.prepare('SELECT * FROM jobs WHERE id=?').get(id));},
  jobs(){return db.prepare('SELECT * FROM jobs ORDER BY created DESC LIMIT 100').all().map(parse);},
  next(){return parse(db.prepare("SELECT * FROM jobs WHERE status IN ('queued','waiting') AND next_at<=? ORDER BY CASE kind WHEN 'branch' THEN 0 WHEN 'story' THEN 1 ELSE 2 END,updated LIMIT 1").get(now()));},
  markRunning(id){db.prepare("UPDATE jobs SET status='running',updated=? WHERE id=?").run(now(),id);},
  checkpoint(id,value){db.prepare("UPDATE jobs SET checkpoint=?,progress=?,stage=?,status=?,attempts=0,next_at=?,updated=?,result=?,error=NULL WHERE id=? AND status='running'").run(JSON.stringify(value.checkpoint),Math.round(value.progress??0),value.stage||'En cours',value.done?'done':'queued',now(),now(),value.result?JSON.stringify(value.result):null,id);},
  defer(job,message,delay,isQuota=false){const attempts=isQuota?job.attempts:job.attempts+1;const terminal=attempts>=5;db.prepare("UPDATE jobs SET status=?,stage=?,attempts=?,next_at=?,updated=?,error=? WHERE id=? AND status='running'").run(terminal?'failed':'waiting',terminal?'À vérifier':isQuota?'Quota : reprise automatique':'Nouvel essai automatique',attempts,now()+Math.max(2000,delay),now(),message.slice(0,250),job.id);},
  action(id,action){if(action==='retry')db.prepare("UPDATE jobs SET status='queued',attempts=0,next_at=?,error=NULL WHERE id=? AND status IN ('failed','waiting','cancelled')").run(now(),id);else if(action==='cancel')db.prepare("UPDATE jobs SET status='cancelled',stage='Annulé' WHERE id=? AND status NOT IN ('running','done')").run(id);},
  publish(payload){db.prepare('INSERT INTO stories(id,payload,created,visible) VALUES(?,?,?,1) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(payload.story.id,JSON.stringify(payload),now());},
  story(id){const r=db.prepare('SELECT payload FROM stories WHERE id=? AND visible=1').get(id);return r?JSON.parse(r.payload):null;},
  list(){return db.prepare('SELECT payload,created FROM stories WHERE visible=1 ORDER BY created DESC LIMIT 300').all().map(r=>{const p=JSON.parse(r.payload);const {id,title,intro,coverEmoji,coverImage,ageRange,ageBand,durationMinutes,revision}=p.story;return {id,title,intro,coverEmoji,coverImage,ageRange,ageBand,durationMinutes,revision,created:r.created,baseId:p.baseId,editorial:Boolean(p.editorial)};});},
  hide(id){db.prepare('UPDATE stories SET visible=0 WHERE id=?').run(id);},
  report(id,reason){db.prepare('INSERT INTO reports VALUES(?,?,?,?)').run(randomUUID(),id,reason,now());},
  reports(){return db.prepare('SELECT * FROM reports ORDER BY created DESC LIMIT 100').all();},
  subscribe(jobId,sub){db.prepare('INSERT INTO subscriptions VALUES(?,?,?) ON CONFLICT(endpoint) DO UPDATE SET job_id=excluded.job_id,payload=excluded.payload').run(sub.endpoint,jobId,JSON.stringify(sub));},
  subscriptions(id){return db.prepare('SELECT endpoint,payload FROM subscriptions WHERE job_id=?').all(id).map(r=>JSON.parse(r.payload));},
  unsubscribe(endpoint){db.prepare('DELETE FROM subscriptions WHERE endpoint=?').run(endpoint);}
 };return store;
}
