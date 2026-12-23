import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';

export const base = join(homedir(),'.lan-agent');
export function uuid(value) {
  if(typeof value!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)) throw Error('无效的会话或文件编号');
  return value;
}
export function save(file, data) {
  const tmp=file+'.'+randomUUID()+'.tmp';
  writeFileSync(tmp, data, {flag:'wx',mode:0o600});
  renameSync(tmp,file);
}
export function config(home, name) {
  const path=join(home,name+'.json');
  return existsSync(path)?JSON.parse(readFileSync(path,'utf8')):null;
}
export function putConfig(home,name,value) {
  mkdirSync(home,{recursive:true,mode:0o700});
  save(join(home,name+'.json'),JSON.stringify(value));
}
export class Store {
  constructor(dir) {
    this.dir=dir;
    mkdirSync(dir,{recursive:true,mode:0o700});
    this.db=new DatabaseSync(join(dir,'history.sqlite'));
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY, rev INTEGER, body TEXT);');
  }
  close(){this.db.close();}
  read(id) {
    const row=this.db.prepare('SELECT body FROM chats WHERE id=?').get(uuid(id));
    return row? JSON.parse(row.body):null;
  }
  list() {
    return this.db.prepare("SELECT id,json_extract(body,'$.title') title,json_extract(body,'$.status') status,json_extract(body,'$.updated') updated FROM chats ORDER BY updated DESC LIMIT 100").all();
  }
  write(chat) {
    return this.db.prepare('INSERT INTO chats VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body,rev=excluded.rev WHERE excluded.rev>chats.rev')
      .run(uuid(chat.id),chat.rev,JSON.stringify(chat)).changes;
  }
  commit(chat) {
    chat.rev++;
    chat.updated=new Date().toISOString();
    if(!this.write(chat)) throw Error('另一个执行进程修改了会话，请重启被控端。');
  }
  transcript(id) { return join(this.dir,uuid(id)+'.md'); }
  mirror(chat) {
    if(!this.write(chat)&&existsSync(this.transcript(chat.id))) return this.read(chat.id);
    const current=this.read(chat.id);
    // Indented literal blocks keep model text and remote links inert.
    const quoted=value=>String(value).split(/\r?\n/).map(s=>'    '+s).join('\n');
    const doc=['# 远程会话',current.id+' · '+current.status+' · '+current.updated];
    for(const event of current.messages) {
      doc.push('## '+({user:'发给被控端',agent:'被控端回复',progress:'进展',error:'未完成',system:'状态'}[event.role]||'记录'),quoted(event.text));
      for(const m of event.media||[])doc.push(quoted((m.kind==='video'?'视频 · '+m.count+' 帧':'图片')+' · '+m.name));
      for(const f of event.files||[]) doc.push(quoted(f.name+' · '+f.size+' 字节 · lanagent://'+current.id+'/'+f.id));
    }
    save(this.transcript(current.id),doc.join('\n\n')+'\n');
    return current;
  }
}
