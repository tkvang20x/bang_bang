// Per-tank damage multipliers. The server validates and owns every value;
// this page edits percentages (100% = authored damage) and saves one tank at a time.
const $=id=>document.getElementById(id);
const state={csrf:'',rows:[],busy:new Set(),min:10,max:500};
const node=(tag,text,className)=>{const el=document.createElement(tag);if(text!=null)el.textContent=text;if(className)el.className=className;return el;};
const say=(text,kind='',target='message')=>{const el=$(target);el.textContent=text||'';el.classList.toggle('is-error',kind==='error');el.classList.toggle('is-ok',kind==='ok');};
const pct=value=>Math.round(Number(value)*100);
const delta=p=>p>100?`+${p-100}%`:p<100?`−${100-p}%`:'Gốc';
const fold=text=>String(text).normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/đ/g,'d').replace(/Đ/g,'D').toLowerCase();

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
    const data=await api('tanks');
    state.rows=data.rows;state.min=pct(data.min);state.max=pct(data.max);
    $('range-label').textContent=`${state.min}% – ${state.max}%`;
    render();renderChanges(data.changes);
  }catch(error){say(error.message,'error');}
}

function badge(value){
  const p=pct(value),el=node('span',delta(p),'tb-badge '+(p>100?'up':p<100?'down':'same'));return el;
}
function field(row,key,label){
  const wrap=node('label',null,'tb-field');
  const input=node('input');Object.assign(input,{type:'number',min:state.min,max:state.max,step:5,inputMode:'numeric',value:pct(row[key])});
  input.dataset.key=key;input.setAttribute('aria-label',`${label} của ${row.name} (%)`);
  wrap.append(input,node('span','%','tb-pct'),badge(row[key]));
  return wrap;
}
function values(tr){
  const out={};
  for(const input of tr.querySelectorAll('input[data-key]')){
    const n=Number(input.value),ok=input.value!==''&&Number.isFinite(n)&&n>=state.min&&n<=state.max;
    input.setAttribute('aria-invalid',String(!ok));out[input.dataset.key]=ok?n:null;
  }
  return out;
}
function syncRow(tr,row){
  const v=values(tr),dirty=v.basic!==pct(row.basic)||v.skill!==pct(row.skill),valid=v.basic!==null&&v.skill!==null;
  tr.classList.toggle('is-dirty',dirty);
  const busy=state.busy.has(row.id);
  tr.querySelector('[data-act=save]').disabled=busy||!dirty||!valid;
  tr.querySelector('[data-act=reset]').disabled=busy||(!row.changed&&v.basic===100&&v.skill===100);
  for(const [key,input] of Object.entries({basic:tr.querySelector('input[data-key=basic]'),skill:tr.querySelector('input[data-key=skill]')})){
    const b=input.parentElement.querySelector('.tb-badge'),p=v[key]??pct(row[key]);
    b.textContent=delta(p);b.className='tb-badge '+(p>100?'up':p<100?'down':'same');
  }
}
function rowNode(row){
  const tr=node('tr');tr.dataset.id=row.id;tr.classList.toggle('is-changed',row.changed);
  const name=node('td');name.append(node('span',row.name,'tb-name'),node('span',`ID ${row.id}`,'tb-id'));
  const basic=node('td'),skill=node('td'),actions=node('td');
  basic.append(field(row,'basic','Đánh thường'));skill.append(field(row,'skill','Chiêu'));
  const box=node('div',null,'tb-actions');
  const reset=node('button','Về 100%','quiet');reset.type='button';reset.dataset.act='reset';
  const save=node('button','Lưu','primary');save.type='button';save.dataset.act='save';
  box.append(reset,save);actions.append(box);
  tr.append(name,basic,skill,actions);
  tr.addEventListener('input',()=>syncRow(tr,row));
  tr.addEventListener('keydown',event=>{if(event.key==='Enter'&&!save.disabled){event.preventDefault();save.click();}});
  save.addEventListener('click',()=>{const v=values(tr);if(v.basic!==null&&v.skill!==null)submit(row,v.basic,v.skill);});
  reset.addEventListener('click',()=>submit(row,100,100));
  syncRow(tr,row);
  return tr;
}
function render(){
  const query=fold($('search').value.trim()),only=$('only-changed').checked;
  const shown=state.rows.filter(r=>(!only||r.changed)&&(!query||fold(r.name).includes(query)||String(r.id).includes(query)));
  const changed=state.rows.filter(r=>r.changed).length;
  $('count').textContent=`· ${shown.length}/${state.rows.length} tank · ${changed} đã chỉnh`;
  const body=$('rows');body.replaceChildren();
  if(!shown.length){const tr=node('tr'),td=node('td','Không có tank phù hợp.','muted');td.colSpan=4;tr.append(td);body.append(tr);return;}
  for(const row of shown)body.append(rowNode(row));
}
function renderChanges(changes){
  const list=$('changes');list.replaceChildren();
  if(!changes?.length){list.append(node('li','Chưa có thay đổi.','muted'));return;}
  for(const c of changes){
    const li=node('li'),time=node('time',new Date(c.changed_at*1000).toLocaleString('vi-VN'));
    time.dateTime=new Date(c.changed_at*1000).toISOString();
    li.append(time,node('span',`${c.name}: đánh thường ${pct(c.before.basic)}% → ${pct(c.after.basic)}%, chiêu ${pct(c.before.skill)}% → ${pct(c.after.skill)}%`));
    list.append(li);
  }
}
async function submit(row,basic,skill){
  if(state.busy.has(row.id))return;
  state.busy.add(row.id);
  const tr=document.querySelector(`tr[data-id="${row.id}"]`);if(tr)syncRow(tr,row);
  try{
    const result=await api('tanks/save',{method:'POST',body:{tank_id:row.id,basic:(basic/100).toFixed(2),skill:(skill/100).toFixed(2)}});
    Object.assign(row,result.row);
    say(`Đã lưu ${row.name}: đánh thường ${pct(row.basic)}%, chiêu ${pct(row.skill)}%. Áp dụng ngay trong trận.`,'ok');
    state.busy.delete(row.id);
    await load();
  }catch(error){say(error.message,'error');state.busy.delete(row.id);if(tr)syncRow(tr,row);}
}
$('search').addEventListener('input',render);
$('only-changed').addEventListener('change',render);
start();
