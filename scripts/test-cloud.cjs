// Explicit offline allowlist: no browser, Electron, OCR, account or game actions.
const {spawnSync}=require('node:child_process'),path=require('node:path');
const tests=['visible-browser','host-startup-failure.test','host-close-restart','game-control.test','verify','commission','activity','activity-partial','reward-popup','daily-recovery','daily','daily-improvements','daily-main','daily-cli-offline','daily-clock','schedule-settings','product','catalog','catalog-update','dev-reload','poll-policy','saved-phone','login-queue','runtime-guard','relic','relic-support','battle-speed','dungeon-search','live-relic-settings','relic-persistence','relic-login','relic-result','relic-recovery-guards'];
for(const name of tests){
 console.log(`\n[offline] ${name}`);
 const result=spawnSync(process.execPath,[path.join(__dirname,'../tests',name+'.cjs')],{cwd:path.resolve(__dirname,'..'),stdio:'inherit',windowsHide:true});
 if(result.error)throw result.error;
 if(result.status!==0){process.exitCode=result.status||1;break;}
}
