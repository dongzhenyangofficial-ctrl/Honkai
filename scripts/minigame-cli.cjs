const fs=require('node:fs/promises');
const path=require('node:path');
(async()=>{
 const root=process.env.HONKAI_HOME||path.join(process.env.APPDATA,'StarRailDaily','engine');
 const c=JSON.parse(await fs.readFile(path.join(root,'artifacts/host/visible-connection.json'),'utf8'));
 const argument=process.argv[2]==='--file'?await fs.readFile(process.argv[3],'utf8'):process.argv[2]||'[]';
 const parsed=JSON.parse(argument),input={...(Array.isArray(parsed)?{steps:parsed}:parsed),action:'minigame'};
 const response=await fetch(`http://127.0.0.1:${c.port}/task`,{method:'POST',headers:{authorization:`Bearer ${c.token}`,'content-type':'application/json'},body:JSON.stringify(input)});
 const result=await response.json();if(!response.ok)throw Error(JSON.stringify(result));console.log(JSON.stringify(result));if(result.ok===false)process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1;});
