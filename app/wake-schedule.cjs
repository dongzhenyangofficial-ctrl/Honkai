const {execFile}=require('node:child_process');
const {createHash}=require('node:crypto');
const product=require('./product.cjs');
const quote=value=>"'"+String(value).replace(/'/g,"''")+"'";
// Start-Process accepts a command-line string, unlike Electron's raw argv API.
const windowsArg=value=>'"'+String(value).replace(/(\\*)"/g,'$1$1\\"').replace(/(\\+)$/,'$1$1')+'"';
function plan({root,executable,args,settings,attempt,now=new Date()}){
 const name='StarRailDaily-Wake-'+createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0,16);
 const retry=attempt?.day===product.gameDay(now)&&attempt.pausedDay!==product.gameDay(now)&&attempt.nextAt>+now?new Date(attempt.nextAt).toISOString():null;
 return {name,enabled:settings.enabled,time:settings.time,executable,args,retry};
}
function script(p){
 const header=`$ErrorActionPreference='Stop'\n$ProgressPreference='SilentlyContinue'\n$service=New-Object -ComObject 'Schedule.Service'\n$service.Connect()\n$folder=$service.GetFolder('\\')\n$name=${quote(p.name)}\n`;
 if(!p.enabled)return header+`try { $null=$folder.GetTask($name) } catch { if ($_.Exception.HResult -eq -2147024894) { exit 0 }; throw }\n$folder.DeleteTask($name,0)`;
 // Detach the tray app: a long-lived task with IgnoreNew would suppress later wakes.
 const launch=`$ErrorActionPreference='Stop'; Start-Process -FilePath ${quote(p.executable)} -ArgumentList ${quote(p.args.map(windowsArg).join(' '))} -WindowStyle Hidden`;
 const launchArgs='-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand '+Buffer.from(launch,'utf16le').toString('base64');
 return header+`$task=$service.NewTask(0)
$task.RegistrationInfo.Description='星轨日课：按上海时间唤醒并检查每日安排'
$task.Principal.UserId=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$task.Principal.LogonType=3
$task.Principal.RunLevel=0
$task.Settings.Enabled=$true
$task.Settings.WakeToRun=$true
$task.Settings.StartWhenAvailable=$true
$task.Settings.DisallowStartIfOnBatteries=$false
$task.Settings.StopIfGoingOnBatteries=$false
$task.Settings.MultipleInstances=2
$task.Settings.ExecutionTimeLimit='PT2M'
$trigger=$task.Triggers.Create(2)
$trigger.StartBoundary=${quote('2026-01-01T'+p.time+':00+08:00')}
$trigger.DaysInterval=1
${p.retry?`$retry=$task.Triggers.Create(1)\n$retry.StartBoundary=${quote(p.retry)}`:''}
$action=$task.Actions.Create(0)
$action.Path=Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'
$action.Arguments=${quote(launchArgs)}
$null=$folder.RegisterTaskDefinition($name,$task,6,$null,$null,3)
$saved=$folder.GetTask($name)
if (!$saved.Definition.Settings.WakeToRun) { throw 'WakeToRun verification failed' }
`;
}
function errorText(error,stderr=''){
 if(error.killed)return 'Windows 任务注册超时（20 秒），下次检查会重试';
 return stderr.trim()||'Windows 任务注册失败：'+(error.code||error.signal||'未知错误');
}
function run(source){return new Promise((resolve,reject)=>execFile('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(source,'utf16le').toString('base64')],{windowsHide:true,timeout:20000},(error,stdout,stderr)=>error?reject(Error(errorText(error,stderr))):resolve(stdout)));}
function create({execute=run,platform=process.platform}={}){
 let previous=null,queue=Promise.resolve();
 return input=>{const p=plan(input),key=JSON.stringify(p);const pending=queue.catch(()=>{}).then(async()=>{
  if(platform!=='win32'||key===previous)return;
  await execute(script(p));previous=key;
 });queue=pending;return pending;};
}
module.exports={plan,script,create,errorText};
