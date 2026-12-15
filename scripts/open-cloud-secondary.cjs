#!/usr/bin/env node
'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {selectSecondaryMonitor}=require('../src/secondary-window-policy.cjs');
const {native,displayKey,initialBounds,finalBounds}=require('../src/secondary-browser-launch.cjs');
const execute=promisify(execFile);
const root=path.resolve(__dirname,'..');
const cloudUrl='https://sr.mihoyo.com/cloud/';
function isCloudHomeUrl(value){
  try{const url=new URL(value);return url.origin==='https://sr.mihoyo.com'&&url.pathname==='/cloud/'&&
    (url.hash===''||url.hash==='#/')&&!url.search;}catch{return false;}
}
function parseArgs(argv){
  const result={launch:false};
  for(let i=0;i<argv.length;i++){
    if(argv[i]==='--launch')result.launch=true;
    else if(argv[i]==='--plan')result.launch=false;
    else if(argv[i]==='--monitor'&&argv[i+1])result.monitor=argv[++i];
    else if(argv[i]==='--help')result.help=true;
    else throw Error('Unknown argument: '+argv[i]);
  }return result;
}
async function workflow(command,env=process.env,timeout=15000,expectedLaunchId){
  const argv=[path.join(__dirname,'workflow-cli.cjs'),command];
  if(expectedLaunchId)argv.push('--secondary-launch-id',expectedLaunchId);
  const {stdout}=await execute(process.execPath,argv,
    {cwd:root,env:{...env,HONKAI_HOME:root},windowsHide:true,timeout,maxBuffer:1024*1024,encoding:'utf8'});
  return JSON.parse(stdout.trim());
}
async function cleanupOwnIdleHost(id,request=workflow){
  let status;try{status=await request('status');}catch{return 'host-not-reachable';}
  if(status.secondaryLaunchId!==id)return 'other-host-left-untouched';
  // A user may have taken over this window. Never close an active or unknown page.
  if(status.active||status.last||!isCloudHomeUrl(status.url))return 'window-left-open-state-unconfirmed';
  await request('close',undefined,15000,id);return 'own-idle-homepage-closed';
}
async function main(argv=process.argv.slice(2)){
  const options=parseArgs(argv);
  if(options.help){console.log('Usage: node scripts/open-cloud-secondary.cjs [--plan | --launch] [--monitor DEVICE]\n'
    +'Default is read-only. Uses the project game profile and a NEW Chrome process with initial secondary-display bounds.\n'
    +'Verifies the first blank window before opening the cloud homepage. Does not enter a timed game.');return;}
  if(process.platform!=='win32')throw Error('WINDOWS_ONLY');
  const profile=path.join(root,'.browser-workflow');
  const before=await native('snapshot',{TargetProfilePath:profile});
  if(before.profileProcessIds.length)throw Error('SECONDARY_PROFILE_ALREADY_RUNNING');
  const monitor=selectSecondaryMonitor(before.monitors,options.monitor);
  const initial=initialBounds(monitor),target=finalBounds(monitor);
  let existing=null;try{existing=await workflow('status');}catch{}
  if(existing)throw Error('EXISTING_BROWSER_HOST_REFUSED');
  if(!options.launch){console.log(JSON.stringify({status:'plan',monitor,initialBounds:initial,targetRect:target,
    profile,cloudUrl,originalWindowIds:before.windows.map(w=>w.id)},null,2));return;}
  const directory=path.join(root,'artifacts','secondary-window');await fs.mkdir(directory,{recursive:true});
  const lockPath=path.join(directory,'launch.lock');const lock=await fs.open(lockPath,'wx');
  const id=randomUUID(),evidencePath=path.join(directory,id+'.json');
  const plan={id,startedAt:new Date().toISOString(),profile,cloudUrl,before,monitorDevice:monitor.device,
    initialBounds:initial,targetRect:target,evidencePath,status:'prepared'};
  try{
    await fs.writeFile(evidencePath,JSON.stringify(plan,null,2));
    const env={...process.env,BROWSER_CHANNEL:'chrome',HONKAI_BACKGROUND:'0',HONKAI_SECONDARY_BOUNDS:JSON.stringify(initial),
      HONKAI_SECONDARY_PLAN:evidencePath,HONKAI_SECONDARY_LAUNCH_ID:id};
    const host=await workflow('start',env,95000);
    if(host.secondaryLaunchId!==id||host.browserMode!=='headed'||host.active||!isCloudHomeUrl(host.url))
      throw Error('HOST_IDENTITY_OR_HOMEPAGE_MISMATCH');
    const checked=JSON.parse(await fs.readFile(evidencePath,'utf8'));
    if(checked.status!=='initial-window-verified')throw Error('INITIAL_WINDOW_NOT_VERIFIED');
    const after=await native('snapshot',{TargetProfilePath:profile});
    if(displayKey(after.monitors)!==displayKey(before.monitors))throw Error('DISPLAY_LAYOUT_CHANGED');
    const {verifyLayout}=require('../src/secondary-window-policy.cjs');
    checked.finalLayout=verifyLayout(before.windows,after.windows,checked.layout.windowId,target,after.monitors);
    Object.assign(checked,{status:'secondary-homepage-ready',host,finishedAt:new Date().toISOString(),final:after});
    await fs.writeFile(evidencePath,JSON.stringify(checked,null,2));
    console.log(JSON.stringify({status:checked.status,cloudUrl,hostPid:host.pid,initialLayout:checked.initialLayout,
      layout:checked.finalLayout,evidencePath},null,2));
  }catch(error){
    const current=JSON.parse(await fs.readFile(evidencePath,'utf8').catch(()=>JSON.stringify(plan)));
    current.status='launch-incomplete';current.error=error.message;
    current.cleanup=await cleanupOwnIdleHost(id).catch(error=>'cleanup-failed: '+error.message);
    await fs.writeFile(evidencePath,JSON.stringify(current,null,2));throw error;
  }finally{await lock.close();await fs.unlink(lockPath);}
}
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={main,parseArgs,isCloudHomeUrl,cleanupOwnIdleHost};
