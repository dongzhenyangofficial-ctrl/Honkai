const $=id=>document.getElementById(id);let loaded=false,busy=false,last;
for(let i=1;i<=60;i++){const o=document.createElement('option');o.value=i;o.textContent=`${i} 次挑战（最多消耗 ${i*40} 体力）`;$('runs').append(o);}
function toast(s){$('toast').textContent=s;$('toast').style.display='block';setTimeout(()=>$('toast').style.display='none',6500);}
async function action(fn){try{await fn();await refresh();}catch(e){toast(e.message.replace(/^Error invoking remote method '[^']+': Error: /,''));}}
function note(){const n=+$('runs').value;$('quantity-note').textContent=n>0?`目标为 ${n} 次挑战；体力不足时按实际可用数量执行。${n<3?'不足 120 点体力可能无法解锁全部每日活跃奖励，届时会提示未完成。':'每批最多 6 次，不补充体力。'}`:'按实际体力计算，每批最多 6 次。保留当前出战队伍，不补充体力。';}
let saveQueue=Promise.resolve(),saveRevision=0,lastAttention=null;
function panelSettings(){return {dungeon:$('dungeon').value.trim(),runs:+$('runs').value,time:$('time').value,enabled:$('enabled').checked,autoLaunch:$('autoLaunch').checked,rememberPhone:$('remember-phone').checked,phone:$('phone').value.trim()};}
function plan(){const selected=$('dungeon').value;const active=last?.running&&last?.record?.relic?.settingsLocked?last.record.relic.dungeon:null;$('plan-summary').textContent=`体力计划：遗器刷取 · ${selected}${active&&active!==selected?`（当前副本：${active}；新设置用于下次任务）`:''}`;}
function applySettings(value){
 for(const k of ['runs','time'])$(k).value=value[k];for(const k of ['enabled','autoLaunch'])$(k).checked=value[k];
 $('remember-phone').checked=!!value.rememberPhone;$('phone').value=value.phone||'';
 if(![...$('dungeon').options].some(o=>o.value===value.dungeon)){const o=document.createElement('option');o.value=value.dungeon;o.textContent=value.dungeon;$('dungeon').append(o);}
 $('dungeon').value=value.dungeon;note();showDrops();plan();
}
function savePanel(){
 const value=panelSettings(),revision=++saveRevision;plan();$('settings-status').textContent='正在保存…';$('retry-save').hidden=true;
 const pending=saveQueue.catch(()=>{}).then(()=>window.dailyApp.save(value));saveQueue=pending;
 pending.then(saved=>{if(revision===saveRevision){const phone=$('phone').value;applySettings(saved);if(!saved.rememberPhone)$('phone').value=phone;$('settings-status').textContent='已自动保存';}},async error=>{
  if(revision!==saveRevision)return;
  $('settings-status').textContent='保存失败，当前修改未生效';$('retry-save').hidden=false;toast(error.message.replace(/^Error invoking remote method '[^']+': Error: /,''));
  try{const current=await window.dailyApp.snapshot();if(revision!==saveRevision)return;applySettings(current.settings);$('settings-status').textContent='保存失败，已恢复实际生效设置';$('retry-save').hidden=true;}catch{/* Keep the explicit unsaved state and retry action. */}
 });return pending;
}
$('retry-save').onclick=()=>action(()=>savePanel());
for(const id of ['runs','time','enabled','autoLaunch','remember-phone','dungeon','phone'])$(id).addEventListener('input',()=>{if(id==='phone'&&!$('remember-phone').checked)return;++saveRevision;$('settings-status').textContent='有修改尚未保存';$('retry-save').hidden=false;});
for(const id of ['runs','time','enabled','autoLaunch'])$(id).onchange=()=>{note();savePanel();};
$('start').onclick=()=>action(async()=>{await savePanel();await window.dailyApp.start();});$('stop').onclick=()=>action(()=>window.dailyApp.stop());
$('pause-day').onclick=()=>action(()=>window.dailyApp.pauseDay());$('resume-day').onclick=()=>action(()=>window.dailyApp.resumeDay());$('repeat-relic').onclick=()=>action(async()=>{await savePanel();await window.dailyApp.repeatRelic();});
$('remember-phone').onchange=()=>savePanel();
$('phone').onchange=()=>{if($('remember-phone').checked)savePanel();};
$('send').onclick=()=>action(async()=>{$('send').disabled=true;try{const result=await window.dailyApp.login({kind:'phone',value:$('phone').value});if(result.status==='sent'&&!$('remember-phone').checked)$('phone').value='';toast(result.message||'手机号已提交，等待发送确认');}finally{$('send').disabled=false;}});
$('submit').onclick=()=>action(async()=>{await window.dailyApp.login({kind:'code',value:$('code').value});$('code').value='';toast('验证码已提交');});
$('open-logs').onclick=()=>action(()=>window.dailyApp.logs());$('update').onclick=()=>action(()=>window.dailyApp.update());$('close-viewer').onclick=()=>$('viewer').close();
for(const card of document.querySelectorAll('article'))card.querySelector('button').onclick=()=>{const src=last?.evidence[card.dataset.task];if(src){$('viewer').querySelector('img').src=src;$('viewer').showModal();}};
function statusText(s){return ({blocked:'受阻',partial:'本次已结束',completed:'已完成',running:'进行中',needs_attention:'需要处理',failed:'未完成',timed_out:'已超时',paused:'已暂停'})[s]||'待完成';}
function describe(line){try{const x=JSON.parse(line);if(x.message)return x.message;const task={login:'登录游戏',commission:'每日委托',relic:'遗器刷取',activity:'每日活跃'}[x.task],phase={world:'人物场景',phone_menu:'打开菜单',commission:'领取并确认奖励',guide:'打开指南',guide_index:'检查体力并定位副本',details:'设置挑战次数',team:'沿用当前队伍',battle:'战斗中',result:'退出结算',activity:'领取活跃奖励',reward:'确认奖励',monthly:'领取月卡奖励',queue:'排队中',loading:'加载中',sms_wait:'等待验证码',login:'等待登录',code_rejected:'验证码错误，请重新输入',quality_wait:'等待清晰画面'}[x.phase]||'识别当前画面';return `${task||'每日任务'} · ${phase}${x.status==='LOGIN_INPUT_REQUIRED'?'，请使用下方登录协助':''}${x.task==='relic'&&Number.isInteger(x.stamina)?` · 体力 ${x.stamina}`:''}${x.task==='relic'&&x.phase==='battle'?` · 自动战斗${x.auto==='on'||x.auto===true?'已开启':x.auto==='off'?'已关闭':'状态未知'}`:''}`;}catch{return line;}}
function duration(ms){const seconds=Math.floor(Math.max(0,ms)/1000);return `${Math.floor(seconds/3600)?Math.floor(seconds/3600)+' 小时 ':''}${Math.floor(seconds/60)%60} 分 ${seconds%60} 秒`;}
function dateTime(at){return new Date(at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});}
function stagesText(stages){return Object.entries({login:'登录 / 排队',commission:'委托',relic:'遗器刷取',activity:'活跃领奖',closing:'收尾'}).map(([key,label])=>`${label} ${stages[key]==null?'未执行':duration(stages[key])}`).join(' · ');}
function renderTiming(t){
 if(!t){$('timing-summary').textContent='用时未记录（旧记录不补算）';for(const id of ['timing-stages','timing-total-stages','timing-wait'])$(id).textContent='';return;}
 const a=t.last,outcome=({running:'运行中',completed:'完成',blocked:'遗器背包已满',partial:'活跃不足',failed:'失败',timed_out:'超时',stopped:'已停止',interrupted:'异常中断'})[a.status]||a.status;
 $('timing-summary').textContent=`本次 ${a.incomplete?'至少 ':''}${duration(a.durationMs)} · ${outcome} · 今日累计${t.incomplete?'已记录 ':''}${duration(t.totalMs)} · ${t.count} 次尝试`;
 $('timing-stages').textContent=`本次：${stagesText(a.stages)}`;$('timing-total-stages').textContent=`今日累计：${stagesText(t.stages)}`;
 $('timing-wait').textContent=`开始 ${dateTime(a.startedAt)} · ${a.incomplete?'结束时间未记录':a.endedAt!=null?'结束 '+dateTime(a.endedAt):'尚未结束'} · 重试间隔${t.waitIncomplete?'已记录 ':''}${duration(t.waitMs)}（不计入运行用时${t.waitIncomplete?'；中断后的部分间隔未知':''}）`;
}
async function refresh(){if(busy)return;busy=true;try{const s=await window.dailyApp.snapshot();last=s;if(!loaded){for(const k of ['runs','time'])$(k).value=s.settings[k];for(const k of ['enabled','autoLaunch'])$(k).checked=s.settings[k];$('remember-phone').checked=!!s.settings.rememberPhone;if(s.settings.rememberPhone)$('phone').value=s.settings.phone||'';loaded=true;note();await loadCatalog(s.settings.dungeon);}
 plan();
 $('version').textContent=`v${s.version}${s.preview?' · 预览模式':s.development?' · 开发模式':''}`;$('date').textContent=`${(s.recordDay||s.day).replaceAll('-',' / ')}${s.recordDay&&s.recordDay!==s.day?' · 正在结束上个游戏日任务':''} · 游戏日（上海时间 04:00 重置）`;$('badge').textContent=s.running?'正在执行':statusText(s.record?.status);$('current').textContent=describe(s.lastLine);
 const paused=s.attempt?.pausedDay===s.day,terminal=['completed','partial'].includes(s.record?.status);
 if(!s.running){if(paused)$('current').textContent='今日安排已暂停，可点击恢复今日安排';else if(s.record?.status==='partial')$('current').textContent='本次计划已结束，活跃不足；本日不自动补刷';else if(s.record?.status==='completed')$('current').textContent='今日计划已完成';else if(s.record?.failure&&s.lastLine==='等待开始')$('current').textContent='上次未完成：'+s.record.failure.error+'；可恢复未完成任务';}
 if(!s.running&&s.record?.status==='blocked')$('current').textContent='遗器背包已满，未清理资产；本日不自动重试';
 $('start').disabled=s.running||s.preview||paused||terminal;$('start').textContent=s.record&&!terminal?'恢复未完成任务':'立即执行';$('stop').disabled=!s.running||s.preview;
 $('pause-day').hidden=paused;$('pause-day').disabled=s.preview;$('resume-day').hidden=!paused;$('resume-day').disabled=s.preview;$('repeat-relic').hidden=s.record?.relic?.status!=='completed';$('repeat-relic').disabled=s.running||s.preview||paused;renderTiming(s.timing);
 $('logs').textContent=s.logs||'暂无日志';
 for(const card of document.querySelectorAll('article')){const task=card.dataset.task,c=s.record?.[task],done=c?.status==='completed',show=done||c?.status==='blocked'||task==='activity'&&c?.status==='partial',img=card.querySelector('img'),e=s.evidence[task];card.querySelector('b').textContent=task==='activity'&&Number.isFinite(c?.value)?`${c.value}/500`:statusText(c?.status);card.querySelector('b').className=done?'done':task==='activity'&&c?.status==='partial'?'partial':'';img.hidden=!(show&&e);card.querySelector('.image>span').hidden=!!(show&&e);if(show&&e&&img.src!==e)img.src=e;if(!show)img.removeAttribute('src');if(c?.error==='RELIC_INVENTORY_FULL')card.querySelector('small').textContent='遗器背包已满 · 未处理资产';else if(done&&!e)card.querySelector('small').textContent='已确认完成 · 无可用截图';else if(!done)card.querySelector('small').textContent='等待任务完成';}
 const r=s.record?.relic;$('stamina-evidence').textContent=r?.status==='completed'?`实测体力 ${r.stamina} < 停止阈值 ${r.threshold||40}`:'体力低于本次停止阈值';
 if(r?.error==='RELIC_INVENTORY_FULL')$('stamina-evidence').textContent='遗器背包已满，刷取受阻；未分解或消耗遗器';
 const next=s.nextAt?`下次检查：${dateTime(s.nextAt)}（上海时间）`:'';
 $('next').textContent=s.preview?'预览模式 · 不运行定时任务或修改 Windows 自启动':paused?`今日已暂停，${dateTime(s.resetAt)} 重置后恢复。${next}`:s.record?.status==='partial'?`本次计划已结束，活跃不足；本日不自动补刷。${next}`:s.record?.status==='completed'?`今日计划已完成。${next}`:!s.settings.enabled?'定时未启用 · 可手动恢复未完成任务':`${s.attempt?.day===s.day?s.attempt.reason||'':''} ${next}`;
 if(!s.preview&&!paused&&s.record?.status==='blocked')$('next').textContent=`遗器背包已满，本日不自动重试；处理后可手动恢复。${next}`;
 if(s.wakeError)$('next').textContent+=' · '+s.wakeError;
 if(s.attention&&s.attention.id!==lastAttention){lastAttention=s.attention.id;if(s.attention.kind==='login'){$('login-panel').open=true;$('login-panel').scrollIntoView({block:'center'});}else{$('logs').closest('details').open=true;$('logs').scrollIntoView({block:'center'});}}
 if(/LOGIN_INPUT_REQUIRED|sms_wait|code_rejected/.test(s.lastLine))$('login-panel').open=true;
 }finally{busy=false;}}
refresh().catch(e=>toast(e.message));setInterval(()=>refresh().catch(()=>{}),2000);

for(const action of ['minimize','maximize','close'])$('window-'+action).onclick=()=>window.dailyApp.window(action);

let dungeonCatalog=[];
function showDrops(){const entry=dungeonCatalog.find(d=>d.name===$('dungeon').value);$('dungeon-drops').textContent=entry?'可获得：'+entry.relicSets.join(' / '):'当前副本未在候选配置中，保留原设置';}
async function loadCatalog(selected){const result=await window.dailyApp.catalog();selected??=$('dungeon').value;dungeonCatalog=result.dungeons.filter(d=>d.enabled);const options=dungeonCatalog.map(d=>{const option=document.createElement('option');option.value=d.name;option.textContent=d.name+' · '+d.relicSets.join(' / ');return option;});if(selected&&!options.some(o=>o.value===selected)){const option=document.createElement('option');option.value=selected;option.textContent=selected+'（已保存，未列入候选）';options.unshift(option);}$('dungeon').replaceChildren(...options);if(selected)$('dungeon').value=selected;showDrops();return result;}
$('dungeon').onchange=()=>{showDrops();savePanel();};
$('reload-catalog').onclick=()=>action(async()=>{await loadCatalog();toast('已从配置文件刷新副本列表');});
$('open-catalog').onclick=()=>action(()=>window.dailyApp.openCatalog());

setInterval(()=>{if(loaded)loadCatalog().catch(e=>toast(e.message));},60000);
