// Boss difficulty (World Boss / PvE bosses). The server owns the levels and
// their parameters; this page only picks one per boss.
const $=id=>document.getElementById(id);
const state={csrf:'',bosses:[],picked:{},busy:false};
const node=(tag,text,className)=>{const el=document.createElement(tag);if(text!=null)el.textContent=text;if(className)el.className=className;return el;};
const say=(text,kind='',target='message')=>{const el=$(target);el.textContent=text||'';el.classList.toggle('is-error',kind==='error');el.classList.toggle('is-ok',kind==='ok');};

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

function apply(data){
  state.bosses=data.bosses;state.picked=Object.fromEntries(data.bosses.map(b=>[b.key,b.level]));
  render();renderChanges(data.changes);
}
async function load(){
  try{apply(await api('boss'));}catch(error){say(error.message,'error');}
}

const pct=v=>`${Math.round(v*100)}%`;
const secs=ms=>`${(ms/1000).toLocaleString('vi-VN')} giây`;
function facts(boss,level){
  if(boss.key==='pve')return [
    ['Tốc độ di chuyển',pct(level.speed)],
    ['Phản ứng mỗi',`${level.notice} ms`],
    ['Tầm nhìn',`${level.sight} px`],
    ['Tốc độ bắn',pct(1/level.attack)],
    ['Đoán hướng né',level.lead?pct(level.lead):'Không'],
    ['Báo trước chiêu lớn',pct(level.telegraph)],
    ['Hồi chiêu lớn',pct(level.cycle)],
  ];
  return [
    ['Tốc độ di chuyển',pct(level.speed)],
    ['Phản ứng mỗi',`${level.notice} ms`],
    ['Chiêu đặc biệt mỗi',secs(level.cycle)],
    ['Thời gian báo trước',pct(level.telegraph)],
    ['Đoán hướng né',level.lead?pct(level.lead):'Không'],
    ['Đuổi theo người chơi',level.hunt?pct(level.hunt):'Không (tuần tra)'],
    ['Chọn mục tiêu',level.focus==='weakest'?'Yếu máu nhất':'Gần nhất'],
  ];
}
function render(){
  const host=$('bosses');host.replaceChildren();
  for(const boss of state.bosses){
    const panel=node('section',null,'panel tb-panel'),bar=node('div',null,'tb-toolbar'),title=node('div');
    const heading=node('h3',boss.label);heading.id=`title-${boss.key}`;panel.setAttribute('aria-labelledby',heading.id);
    const live=boss.levels.find(l=>l.key===boss.level);
    title.append(heading,node('span',`· Đang dùng: ${live?.label||boss.level}`+(boss.updated_at?` · đổi lúc ${new Date(boss.updated_at*1000).toLocaleString('vi-VN')}`:''),'muted small'));
    const actions=node('div',null,'tb-actions'),save=node('button','Lưu','primary');save.type='button';save.dataset.boss=boss.key;
    save.disabled=state.busy||state.picked[boss.key]===boss.level;
    save.addEventListener('click',()=>submit(boss));
    actions.append(save);bar.append(title,actions);
    const form=node('form',null,'bd-levels');form.setAttribute('role','radiogroup');form.setAttribute('aria-labelledby',heading.id);
    form.addEventListener('submit',event=>event.preventDefault());
    boss.levels.forEach((level,index)=>{
      const card=node('label',null,`bd-level bd-${level.key}${level.key===boss.level?' is-live':''}`);
      const input=node('input');input.type='radio';input.name=`level-${boss.key}`;input.value=level.key;input.checked=level.key===state.picked[boss.key];
      input.addEventListener('change',()=>{state.picked[boss.key]=level.key;save.disabled=state.busy||level.key===boss.level;});
      const head=node('div',null,'bd-head');
      head.append(node('span',level.label,'bd-name'),node('span',level.key===boss.level?'Đang dùng':`Mức ${index+1}`,'bd-tag'));
      const meter=node('div',null,'bd-meter');meter.setAttribute('aria-hidden','true');
      boss.levels.forEach((_,i)=>meter.append(node('i',null,i<=index?'on':'')));
      const list=node('dl',null,'bd-facts');
      for(const [k,v] of facts(boss,level))list.append(node('dt',k),node('dd',v));
      card.append(input,head,meter,node('p',level.summary,'bd-summary'),list);
      form.append(card);
    });
    panel.append(bar,form);host.append(panel);
  }
}

async function submit(boss){
  const level=state.picked[boss.key];
  if(state.busy||level===boss.level)return;
  state.busy=true;render();
  try{
    const data=await api('boss/save',{method:'POST',body:{boss:boss.key,level}});
    state.busy=false;apply(data);
    const saved=data.bosses.find(b=>b.key===boss.key);
    say(`Đã đặt độ khó cho ${saved.label}: ${saved.levels.find(l=>l.key===saved.level)?.label}. Áp dụng từ lượt vào tiếp theo.`,'ok');
  }catch(error){state.busy=false;render();say(error.message,'error');}
}

function renderChanges(changes){
  const list=$('changes');list.replaceChildren();
  if(!changes?.length){list.append(node('li','Chưa có thay đổi.','muted'));return;}
  const label=key=>state.bosses[0]?.levels.find(l=>l.key===key)?.label||key;
  for(const c of changes){
    const li=node('li'),time=node('time',new Date(c.changed_at*1000).toLocaleString('vi-VN'));
    time.dateTime=new Date(c.changed_at*1000).toISOString();
    li.append(time,node('span',`${c.label}: ${label(c.before)} → ${label(c.after)}`));
    list.append(li);
  }
}
start();
