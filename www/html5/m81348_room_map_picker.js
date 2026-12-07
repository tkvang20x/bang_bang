// Waiting-room map card and the owner's map picker dialog. Presentation only:
// the choice still goes through client.setRoomMap(mode) and the server's
// acknowledgement; the card always shows the acknowledged room map.
import {element,setText} from './m8_ui_helpers.js';
import {battleMapName,battleObjectiveText} from './m810_modes.js';

const at=(node,x,y,w,h)=>{Object.assign(node.style,{position:'absolute',left:`${x}px`,top:`${y}px`});
  if(w!=null)node.style.width=`${w}px`;if(h!=null)node.style.height=`${h}px`;return node;};
const GROUP_KEYS={'PK':'pk','Phá trụ':'base','Chiếm cứ điểm':'occupy','Hộ tống':'escort','Sinh Tử':'death','Luyện tập':'practice'};
const groupKey=group=>GROUP_KEYS[group]||'other';

function chip(group){
  const node=element('span',group,'m81348-chip');node.dataset.group=groupKey(group);return node;
}
function preview(ui,mapId,name){
  const asset=ui.assets.m3.maps[String(mapId)]?.preview,image=document.createElement('img');
  image.className='m81348-thumb';image.alt=name;image.draggable=false;image.decoding='async';
  if(asset?.url)image.src=asset.url;return image;
}

/** Map card placed over the native start-game frame (layout x498,y424). */
export function createRoomMapCard(ui,choices,{x=503,y=429,width=180,height=112}={}){
  const root=at(element('button',null,'m81348-map-card'),x,y,width,height);root.type='button';
  root.dataset.testid='m84-room-map';
  const image=preview(ui,0,'');const badge=element('span',null,'m81348-card-badge');
  const bar=element('span',null,'m81348-card-bar'),name=element('strong','','m81348-card-name');
  const change=element('span','Đổi map','m81348-card-change');change.setAttribute('aria-hidden','true');
  bar.append(name);root.append(image,badge,change,bar);
  let current={mapId:null,canChange:false,busy:false};
  root.addEventListener('click',()=>{if(current.canChange&&!current.busy)openRoomMapPicker(ui,choices,current.mapId,root);});
  return {root,update({mapId,canChange,busy}){
    current={mapId:Number(mapId),canChange:!!canChange,busy:!!busy};
    const row=choices.find(choice=>choice.mapId===current.mapId),label=battleMapName(current.mapId);
    const asset=ui.assets.m3.maps[String(current.mapId)]?.preview;
    if(asset?.url&&image.getAttribute('src')!==asset.url)image.src=asset.url;
    image.alt=label;setText(name,label);
    badge.replaceChildren(...(row?[chip(row.group)]:[]));
    root.classList.toggle('is-owner',current.canChange);change.hidden=!current.canChange;
    root.disabled=!current.canChange||current.busy;
    root.title=current.canChange?`${label} · Bấm để đổi bản đồ`:`${label} · Chỉ chủ phòng được đổi bản đồ`;
    root.setAttribute('aria-label',current.canChange?`Bản đồ: ${label}. Đổi bản đồ`:`Bản đồ: ${label}`);
    if(ui.roomMapPicker&&!current.canChange)ui.roomMapPicker.close(false);
    ui.roomMapPicker?.mark(current.mapId,current.busy);
  }};
}

/** Modal grid of the room's selectable maps, grouped by mode. */
export function openRoomMapPicker(ui,choices,currentMapId,opener){
  if(ui.roomMapPicker)return ui.roomMapPicker;
  const groups=['Tất cả',...new Set(choices.map(row=>row.group))];
  const shade=at(element('div',null,'m81348-shade'),0,0,1018,618);
  shade.setAttribute('role','dialog');shade.setAttribute('aria-modal','true');shade.setAttribute('aria-labelledby','m81348-title');
  const panel=at(element('section',null,'m81348-panel'),154,56,710,506);
  const header=element('header',null,'m81348-header'),title=element('h2','Chọn bản đồ','m81348-title');title.id='m81348-title';
  const close=element('button','×','m81348-close');close.type='button';close.setAttribute('aria-label','Đóng');
  header.append(title,close);
  const tabs=element('div',null,'m81348-tabs');tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','Chế độ');
  const grid=element('div',null,'m81348-grid');grid.setAttribute('role','listbox');grid.setAttribute('aria-label','Bản đồ');
  const footer=element('footer',null,'m81348-footer'),detail=element('p','','m81348-detail');detail.setAttribute('aria-live','polite');
  footer.append(detail);panel.append(header,tabs,grid,footer);shade.append(panel);
  let filter='Tất cả',selected=Number(currentMapId);
  const tiles=[];
  const describe=row=>setText(detail,row?`${row.group} · ${row.name} — ${battleObjectiveText(row.mapId)}`:'');
  const tabButtons=groups.map(group=>{
    const count=group==='Tất cả'?choices.length:choices.filter(row=>row.group===group).length;
    const tab=element('button',null,'m81348-tab');tab.type='button';tab.setAttribute('role','tab');
    tab.dataset.group=group==='Tất cả'?'all':groupKey(group);
    tab.append(element('span',group),element('small',String(count)));
    tab.addEventListener('click',()=>{filter=group;render();});tabs.append(tab);return {tab,group};
  });
  for(const row of choices){
    const tile=element('button',null,'m81348-tile');tile.type='button';tile.setAttribute('role','option');
    tile.dataset.mapId=String(row.mapId);tile.dataset.mode=row.mode;tile.dataset.testid=`m81348-map-${row.mode}`;
    const art=element('span',null,'m81348-tile-art');art.append(preview(ui,row.mapId,row.name),chip(row.group));
    const current=element('span','Đang chọn','m81348-tile-current');
    tile.append(art,element('strong',row.name,'m81348-tile-name'),current);
    tile.title=battleObjectiveText(row.mapId);
    tile.addEventListener('pointerenter',()=>describe(row));tile.addEventListener('focus',()=>describe(row));
    tile.addEventListener('click',()=>{
      if(ui.state.play.busy)return;
      if(row.mapId===selected){picker.close();return;}
      picker.close();ui.run(()=>ui.client.setRoomMap(row.mode));
    });
    grid.append(tile);tiles.push({tile,row});
  }
  const render=()=>{
    for(const {tab,group} of tabButtons){tab.setAttribute('aria-selected',String(group===filter));tab.tabIndex=group===filter?0:-1;}
    for(const {tile,row} of tiles){
      tile.hidden=filter!=='Tất cả'&&row.group!==filter;
      const on=row.mapId===selected;tile.classList.toggle('is-current',on);tile.setAttribute('aria-selected',String(on));
    }
    describe(choices.find(row=>row.mapId===selected));
  };
  for(const child of ui.content.children)child.inert=true;
  const picker={
    root:shade,
    mark(mapId,busy=false){
      for(const {tile} of tiles)tile.disabled=busy;
      if(Number(mapId)!==selected){selected=Number(mapId);render();}
    },
    close(restore=true){
      if(ui.roomMapPicker!==picker)return;ui.roomMapPicker=null;shade.remove();
      for(const child of ui.content.children)child.inert=false;
      if(restore&&opener?.isConnected)opener.focus({preventScroll:true});
    }};
  close.addEventListener('click',()=>picker.close());
  shade.addEventListener('pointerdown',event=>{if(event.target===shade)picker.close();});
  shade.addEventListener('keydown',event=>{
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();picker.close();return;}
    if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;
    const visible=tiles.filter(({tile})=>!tile.hidden).map(({tile})=>tile),index=visible.indexOf(document.activeElement);
    if(index<0){
      const tabIndex=tabButtons.findIndex(({tab})=>tab===document.activeElement);
      if(tabIndex>=0&&(event.key==='ArrowLeft'||event.key==='ArrowRight')){
        event.preventDefault();const next=tabButtons[(tabIndex+(event.key==='ArrowRight'?1:-1)+tabButtons.length)%tabButtons.length];
        filter=next.group;render();next.tab.focus();
      }
      return;
    }
    event.preventDefault();
    const step={ArrowLeft:-1,ArrowRight:1,ArrowUp:-4,ArrowDown:4}[event.key];
    visible[Math.max(0,Math.min(visible.length-1,index+step))]?.focus();
  });
  ui.roomMapPicker=picker;ui.content.append(shade);render();
  (tiles.find(({row})=>row.mapId===selected)?.tile||tiles[0]?.tile)?.focus({preventScroll:true});
  tiles.find(({row})=>row.mapId===selected)?.tile.scrollIntoView({block:'nearest'});
  return picker;
}
