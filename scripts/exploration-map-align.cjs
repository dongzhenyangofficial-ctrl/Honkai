#!/usr/bin/env node
'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');

const GEOMETRY_TOLERANCE=1e-10;
function fail(code,message){const error=Error(code+': '+message);error.code=code;throw error;}
function coordinate(value,label){
  if(!Array.isArray(value)||value.length!==2||!Number.isFinite(value[0])||!Number.isFinite(value[1]))fail('MAP_ALIGNMENT_INVALID_COORDINATE',label+' must be two finite numbers');
  return [...value];
}
function metadata(value,label){
  if(!value||typeof value!=='object'||Array.isArray(value))fail('MAP_ALIGNMENT_METADATA_REQUIRED',label+' metadata is required');
  for(const field of ['reference','region','floor','numbering']){
    if(typeof value[field]!=='string'||!value[field].trim())fail('MAP_ALIGNMENT_METADATA_REQUIRED',label+'.'+field+' must be explicit nonempty text');
  }
  if(value.imageSize!==undefined&&(!Array.isArray(value.imageSize)||value.imageSize.length!==2||
    !value.imageSize.every(number=>Number.isSafeInteger(number)&&number>0)))fail('MAP_ALIGNMENT_INVALID_METADATA',label+'.imageSize must be two positive integers');
  return structuredClone(value);
}
function finiteResult(values){
  if(!values.every(Number.isFinite))fail('MAP_ALIGNMENT_NUMERIC_FAILURE','Coordinates exceed the finite fitting range');
}
function mapPoint(matrix,point){
  const result=[matrix[0][0]*point[0]+matrix[0][1]*point[1]+matrix[0][2],
    matrix[1][0]*point[0]+matrix[1][1]*point[1]+matrix[1][2]];
  finiteResult(result);return result;
}

function alignMap(input){
  if(!input||typeof input!=='object'||Array.isArray(input))fail('MAP_ALIGNMENT_INVALID_INPUT','A JSON object is required');
  const source=metadata(input.source,'source'),live=metadata(input.live,'live');
  if(source.region!==live.region)fail('MAP_ALIGNMENT_REGION_MISMATCH','Source and live region must match exactly');
  if(source.floor!==live.floor)fail('MAP_ALIGNMENT_FLOOR_MISMATCH','Source and live floor must match exactly');
  if(!Array.isArray(input.landmarks)||input.landmarks.length<3)fail('MAP_ALIGNMENT_LANDMARKS_REQUIRED','At least three caller-checked landmark pairs are required');
  const seen=new Set();
  const landmarks=input.landmarks.map((landmark,index)=>{
    if(!landmark||typeof landmark!=='object'||Array.isArray(landmark))fail('MAP_ALIGNMENT_INVALID_LANDMARK','Each landmark must contain source/live coordinates');
    const id=landmark?.id??'landmark-'+(index+1);
    if(typeof id!=='string'||!id.trim()||seen.has(id))fail('MAP_ALIGNMENT_INVALID_LANDMARK','Landmark identifiers must be unique nonempty text');
    seen.add(id);
    return {id,source:coordinate(landmark.source,id+'.source'),live:coordinate(landmark.live,id+'.live')};
  });
  const count=landmarks.length;
  const center=(field,axis)=>landmarks.reduce((sum,point)=>sum+point[field][axis]/count,0);
  const sourceCenter=[center('source',0),center('source',1)],liveCenter=[center('live',0),center('live',1)];
  finiteResult([...sourceCenter,...liveCenter]);
  // Center and normalize the source coordinates before solving the two-axis
  // least-squares system, rather than fitting raw pixel offsets directly.
  const sourceScale=landmarks.reduce((maximum,point)=>Math.max(maximum,
    Math.abs(point.source[0]-sourceCenter[0]),Math.abs(point.source[1]-sourceCenter[1])),0);
  if(!Number.isFinite(sourceScale)||sourceScale===0)fail('MAP_ALIGNMENT_DEGENERATE_SOURCE','Source landmarks have no usable two-dimensional extent');
  let xx=0,xy=0,yy=0,ux=0,vx=0,uy=0,vy=0;
  for(const point of landmarks){
    const u=(point.source[0]-sourceCenter[0])/sourceScale,v=(point.source[1]-sourceCenter[1])/sourceScale;
    const x=point.live[0]-liveCenter[0],y=point.live[1]-liveCenter[1];
    finiteResult([u,v,x,y]);
    xx+=u*u;xy+=u*v;yy+=v*v;ux+=u*x;vx+=v*x;uy+=u*y;vy+=v*y;
  }
  const determinant=xx*yy-xy*xy,spread=xx+yy;
  finiteResult([determinant,spread,ux,vx,uy,vy]);
  if(determinant<=GEOMETRY_TOLERANCE*spread*spread)fail('MAP_ALIGNMENT_DEGENERATE_SOURCE','Source landmarks are collinear or too close to collinear');
  const a=(ux*yy-vx*xy)/determinant/sourceScale,b=(vx*xx-ux*xy)/determinant/sourceScale;
  const c=(uy*yy-vy*xy)/determinant/sourceScale,d=(vy*xx-uy*xy)/determinant/sourceScale;
  const tx=liveCenter[0]-a*sourceCenter[0]-b*sourceCenter[1],ty=liveCenter[1]-c*sourceCenter[0]-d*sourceCenter[1];
  finiteResult([a,b,c,d,tx,ty]);
  const linearScale=Math.max(Math.abs(a),Math.abs(b),Math.abs(c),Math.abs(d));
  if(linearScale<=1e-12||Math.abs((a/linearScale)*(d/linearScale)-(b/linearScale)*(c/linearScale))<=GEOMETRY_TOLERANCE){
    fail('MAP_ALIGNMENT_SINGULAR_TRANSFORM','Fitted affine transform is singular or near-singular');
  }
  const linearDeterminant=a*d-b*c;finiteResult([linearDeterminant]);
  const matrix=[[a,b,tx],[c,d,ty],[0,0,1]];
  let squaredResidual=0,maxResidual=0;
  const fittedLandmarks=landmarks.map(point=>{
    const mapped=mapPoint(matrix,point.source),residual=[mapped[0]-point.live[0],mapped[1]-point.live[1]];
    const distance=Math.hypot(...residual);finiteResult([distance]);
    squaredResidual+=distance*distance;maxResidual=Math.max(maxResidual,distance);
    return {...point,mapped,residual,distance};
  });
  const rmsResidual=Math.sqrt(squaredResidual/count);finiteResult([rmsResidual]);
  if(input.points!==undefined&&!Array.isArray(input.points))fail('MAP_ALIGNMENT_INVALID_POINTS','points must be an array');
  const pointIds=new Set();
  const points=(input.points??[]).map((point,index)=>{
    if(!point||typeof point!=='object'||Array.isArray(point))fail('MAP_ALIGNMENT_INVALID_POINTS','Each candidate must contain source coordinates');
    const id=point?.id??'point-'+(index+1);
    if(typeof id!=='string'||!id.trim()||pointIds.has(id))fail('MAP_ALIGNMENT_INVALID_POINTS','Candidate identifiers must be unique nonempty text');
    pointIds.add(id);const original=coordinate(point.source,id+'.source');
    return {id,source:original,live:mapPoint(matrix,original),approximate:true,sourceNumbering:source.numbering};
  });
  return {kind:'affine-map-alignment',readOnly:true,source,live,matrix,
    method:'least-squares affine from caller-supplied pixel landmarks',landmarks:fittedLandmarks,
    residuals:{max:maxResidual,rms:rmsResidual,units:'live-image-pixels'},
    fit:{landmarkCount:count,overdetermined:count>3,sourceGeometryRatio:determinant/(spread*spread),linearDeterminant},
    points,evidenceBoundary:'Approximate 2D map estimates only; no automatic landmark, floor, passage, arrival or reward verification.',
    residualCaution:count===3?'Three pairs determine an affine exactly; small residuals do not validate landmark selection or candidate accuracy.':
      'Residuals measure consistency of the supplied landmarks, not world navigation or reward collection.'};
}

async function main(argv=process.argv.slice(2)){
  if(argv.length<1||argv.length>2)fail('MAP_ALIGNMENT_USAGE','node scripts/exploration-map-align.cjs INPUT.json|- [OUTPUT.json]');
  const [inputPath,outputPath]=argv;
  if(inputPath!=='-'&&path.extname(inputPath).toLowerCase()!=='.json')fail('MAP_ALIGNMENT_JSON_REQUIRED','Input must be JSON');
  if(outputPath&&path.extname(outputPath).toLowerCase()!=='.json')fail('MAP_ALIGNMENT_JSON_REQUIRED','Output must be JSON; image files are never written');
  if(outputPath&&inputPath!=='-'&&path.resolve(outputPath)===path.resolve(inputPath))fail('MAP_ALIGNMENT_OVERWRITE_REFUSED','Keep the original landmark input');
  let text;
  if(inputPath==='-'){text='';for await(const chunk of process.stdin)text+=chunk;}
  else text=await fs.readFile(inputPath,'utf8');
  const input=JSON.parse(text),result=alignMap(input);
  if(outputPath&&[input.source.reference,input.live.reference].some(reference=>path.resolve(reference)===path.resolve(outputPath))){
    fail('MAP_ALIGNMENT_OVERWRITE_REFUSED','Source and live references are read-only');
  }
  const output=JSON.stringify(result,null,2)+'\n';
  if(outputPath)await fs.writeFile(outputPath,output);
  process.stdout.write(output);return result;
}
if(require.main===module)main().catch(error=>{console.error(JSON.stringify({error:error.code||'MAP_ALIGNMENT_FAILED',message:error.message}));process.exitCode=1;});
module.exports={alignMap,main};
