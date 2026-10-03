// Source-mode UI, persistent isolated data; no compilation or installation.
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const root=path.resolve(__dirname,'..'),electron=path.join(root,'node_modules/electron/dist/electron.exe');
if(!fs.existsSync(electron))throw Error('请先在项目目录执行 npm ci，安装开发依赖');
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
const vision=path.join(root,'build/vision/vision-worker/vision-worker.exe');if(fs.existsSync(vision))env.OCR_EXE=vision;
const child=spawn(electron,[root,'--dev'],{cwd:root,env,detached:true,stdio:'ignore',windowsHide:true});
child.on('error',e=>{console.error(e.message);process.exitCode=1;});child.unref();
