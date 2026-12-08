// Per-tank stat overrides. The server validates and owns every value; this
// page edits the value each stat should have at the reference (top) level.
const $=id=>document.getElementById(id);
const state={csrf:'',rows:[],stats:[],level:6,selected:null,busy:false};
const node=(tag,text,className)=>{const el=document.createElement(tag);if(text!=null)el.textContent=text;if(className)el.className=className;return el;};
const say=(text,kind='',target='message')=>{const el=$(target);el.textContent=text||'';el.classList.toggle('is-error',kind==='error');el.classList.toggle('is-ok',kind==='ok');};
const fold=text=>String(text).normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/đ/g,'d').replace(/Đ/g,'D').toLowerCase();
const fmt=n=>Number(n).toLocaleString('vi-VN');

async function api(path,{method='GET',body}={}){
  const headers={Accept:'application/json'};
  if(method!=='GET'){headers['Content-Type']='application/json';if(state.csrf)headers['X-CSRF-Token']=state.csrf;}
  let response,data;
  try{response=await fetch(`/api/admin/${path}`,{method,headers,credentials:'same-origin',cache:'no-store',redirect:'error',
    body:body===undefined?undefined:JSON.stringify(body)});}
  catch{throw new Error('Không kết nối được tới server.');}
  try{data=await response.json();}catch{throw new Error('Server không trả về dữ liệu hợp lệ.');}
  if(!response.ok||data.ok!==true){
    if(response.status===401)showLocked('Phiên quản trị hết hạn. Mở khóa lại.');
    throw new Error(data.error?.message||`Yêu cầu bị từ chối (${response.status}).`);
  }
  return data;
}

function showLocked(text=''){
  state.csrf='';$('workspace').hidden=true;$('unlock-panel').hidden=false;
  $('session-status').textContent='Quản trị · Đã khóa';$('session-status').classList.remove('is-ready');
  say(text,text?'error':'','unlock-message');
}
async function showOpen(csrf){
  state.csrf=csrf;$('unlock-panel').hidden=true;$('workspace').hidden=false;
  $('session-status').textContent='Quản trị · Đã mở khóa';$('session-status').classList.add('is-ready');
  await load();
}
async function start(){
  try{
    const session=await api('session');
    if(!session.enabled){showLocked('Server chưa bật quản trị. Chạy server bằng trình mở web buff (cờ --enable-admin-buff).');$('unlock-form').hidden=true;return;}
    if(session.authenticated)await showOpen(session.csrf);else showLocked();
  }catch(error){showLocked(error.message);}
}
$('unlock-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const secret=$('secret').value.trim();
  try{const result=await api('session',{method:'POST',body:{secret}});$('secret').value='';await showOpen(result.csrf);}
  catch(error){say(error.message,'error','unlock-message');}
});

async function load(){
  try{
    const data=await api('tanks/stats');
    state.rows=data.rows;state.stats=data.stats;state.level=data.level;
    $('ref-level').textContent=data.level;
    renderList();renderChanges(data.changes);
    const keep=state.rows.find(r=>r.id===state.selected?.id);
    if(keep)select(keep);
  }catch(error){say(error.message,'error');}
}

function renderList(){
  const query=fold($('search').value.trim()),only=$('only-changed').checked;
  const shown=state.rows.filter(r=>(!only||r.changed)&&(!query||fold(r.name).includes(query)||String(r.id).includes(query)));
  $('count').textContent=`· ${shown.length}/${state.rows.length} · ${state.rows.filter(r=>r.changed).length} đã chỉnh`;
  const list=$('tanks');list.replaceChildren();
  if(!shown.length){list.append(node('li','Không có tank phù hợp.','muted'));return;}
  for(const row of shown){
    const li=node('li',null,row.changed?'is-changed':''),button=node('button');
    button.type='button';button.setAttribute('role','option');button.dataset.id=row.id;
    button.setAttribute('aria-selected',String(state.selected?.id===row.id));
    button.append(node('span',row.name,'tb-name'),node('span',`ID ${row.id}`,'tb-id'));
    button.addEventListener('click',()=>select(row));
    li.append(button);list.append(li);
  }
}

function current(row,key){return row.override[key]??row.base[key];}
function badgeFor(base,value){
  if(value===null||value===base)return ['Gốc','same'];
  if(!base)return [value>base?`+${fmt(value-base)}`:`−${fmt(base-value)}`,value>base?'up':'down'];
  const p=Math.round((value-base)/base*100);
  return [p>0?`+${p}%`:p<0?`−${-p}%`:'≈ Gốc',value>base?'up':'down'];
}

function select(row){
  state.selected=row;
  for(const b of document.querySelectorAll('#tanks button'))b.setAttribute('aria-selected',String(Number(b.dataset.id)===row.id));
  $('editor-title').textContent=row.name;$('editor-id').textContent=`ID ${row.id} · chỉ số cấp ${state.level}`;
  const form=$('editor');form.replaceChildren();form.hidden=false;
  for(const stat of state.stats){
    const box=node('div',null,'st-stat');box.dataset.key=stat.key;
    const id=`stat-${stat.key}`,label=node('label',stat.label);label.htmlFor=id;
    const input=node('input');Object.assign(input,{id,type:'number',min:stat.min,max:stat.max,step:1,inputMode:'numeric',value:current(row,stat.key)});
    input.dataset.key=stat.key;
    const line=node('div',null,'st-row'),badge=node('span','','tb-badge');line.append(input,badge);
    const base=node('div',`Gốc: ${fmt(row.base[stat.key])}`,'st-base');
    const undo=node('button','dùng gốc');undo.type='button';
    undo.addEventListener('click',()=>{input.value=row.base[stat.key];sync();});
    base.append(undo);
    box.append(label,line,base);form.append(box);
  }
  sync();
}

function edits(){
  const row=state.selected,out={};let valid=true,dirty=false;
  for(const stat of state.stats){
    const input=$('editor').querySelector(`input[data-key="${stat.key}"]`);
    const raw=input.value.trim(),n=raw===''?row.base[stat.key]:Number(raw);
    const ok=Number.isInteger(n)&&n>=stat.min&&n<=stat.max;
    input.setAttribute('aria-invalid',String(!ok));valid&&=ok;
    const box=input.closest('.st-stat'),changedHere=ok&&n!==current(row,stat.key);
    box.classList.toggle('is-dirty',changedHere);
    const [text,kind]=badgeFor(row.base[stat.key],ok?n:null),badge=box.querySelector('.tb-badge');
    badge.textContent=text;badge.className='tb-badge '+kind;
    if(changedHere){dirty=true;out[stat.key]=n===row.base[stat.key]?null:n;}
  }
  return {out,valid,dirty};
}
function sync(){
  if(!state.selected)return;
  const {valid,dirty}=edits();
  $('save').disabled=state.busy||!valid||!dirty;
  $('reset-all').disabled=state.busy||!state.selected.changed;
}

async function submit(stats){
  const row=state.selected;if(!row||state.busy)return;
  state.busy=true;sync();
  try{
    const result=await api('tanks/stats/save',{method:'POST',body:{tank_id:row.id,stats}});
    Object.assign(row,result.row);
    say(`Đã lưu chỉ số ${row.name}. Áp dụng từ trận tiếp theo.`,'ok');
    state.busy=false;await load();
  }catch(error){say(error.message,'error');state.busy=false;sync();}
}

$('editor').addEventListener('input',sync);
$('editor').addEventListener('submit',event=>event.preventDefault());
$('editor').addEventListener('keydown',event=>{if(event.key==='Enter'&&!$('save').disabled){event.preventDefault();$('save').click();}});
$('save').addEventListener('click',()=>{const {out,valid,dirty}=edits();if(valid&&dirty)submit(out);});
$('reset-all').addEventListener('click',()=>{
  const row=state.selected;if(!row)return;
  if(!confirm(`Đưa toàn bộ chỉ số của ${row.name} về giá trị gốc?`))return;
  submit(Object.fromEntries(Object.keys(row.override).map(k=>[k,null])));
});
$('search').addEventListener('input',renderList);
$('only-changed').addEventListener('change',renderList);

function renderChanges(changes){
  const list=$('changes');list.replaceChildren();
  if(!changes?.length){list.append(node('li','Chưa có thay đổi.','muted'));return;}
  const labels=Object.fromEntries(state.stats.map(s=>[s.key,s.label]));
  for(const c of changes){
    const keys=[...new Set([...Object.keys(c.before),...Object.keys(c.after)])];
    const parts=keys.filter(k=>c.before[k]!==c.after[k]).map(k=>`${labels[k]||k} ${c.before[k]!=null?fmt(c.before[k]):'gốc'} → ${c.after[k]!=null?fmt(c.after[k]):'gốc'}`);
    const li=node('li'),time=node('time',new Date(c.changed_at*1000).toLocaleString('vi-VN'));
    time.dateTime=new Date(c.changed_at*1000).toISOString();
    li.append(time,node('span',`${c.name}: ${parts.join(', ')||'không đổi'}`));
    list.append(li);
  }
}
start();
