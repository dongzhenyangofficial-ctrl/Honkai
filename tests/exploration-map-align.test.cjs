'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {alignMap}=require('../scripts/exploration-map-align.cjs');
const execute=promisify(execFile);
const meta=reference=>({reference,region:'same-map',floor:'1F',numbering:'caller-reference'});
const transformed=(matrix,[x,y])=>[matrix[0][0]*x+matrix[0][1]*y+matrix[0][2],matrix[1][0]*x+matrix[1][1]*y+matrix[1][2]];
function fixture(matrix=[[0,-2,140],[2,0,80]],sourcePoints=[[0,0],[100,0],[0,100],[100,100]]){
  return {source:meta('source.png'),live:meta('live.png'),landmarks:sourcePoints.map((source,index)=>({id:'L'+index,source,live:transformed(matrix,source)})),
    points:[{id:'candidate-14',source:[25,35],status:'claimed'}]};
}
function near(actual,expected,tolerance=1e-8){assert.ok(Math.abs(actual-expected)<=tolerance,actual+' != '+expected);}

test('rotation, scale and translation fit exactly and candidate coordinates remain approximate',()=>{
  const input=fixture(),before=structuredClone(input),result=alignMap(input);
  const expected=[[0,-2,140],[2,0,80],[0,0,1]];
  result.matrix.forEach((row,y)=>row.forEach((value,x)=>near(value,expected[y][x])));
  result.points[0].live.forEach((value,index)=>near(value,[70,130][index]));
  assert.equal(result.points[0].approximate,true);assert.equal(result.points[0].status,undefined);
  near(result.residuals.max,0);near(result.residuals.rms,0);assert.equal(result.fit.overdetermined,true);
  assert.deepEqual(input,before);assert.deepEqual(result.source,input.source);
});

test('multiple noisy landmarks expose per-landmark, max and rms residuals',()=>{
  const input=fixture([[1.2,0.3,20],[-0.1,0.8,-10]]);
  input.landmarks[3].live[0]+=4;input.landmarks[3].live[1]-=2;
  const result=alignMap(input);
  assert.equal(result.landmarks.length,4);assert.ok(result.residuals.max>0);
  const distances=result.landmarks.map(point=>Math.hypot(...point.residual));
  near(result.residuals.max,Math.max(...distances));
  near(result.residuals.rms,Math.sqrt(distances.reduce((sum,distance)=>sum+distance*distance,0)/distances.length));
  near(result.residuals.max,Math.sqrt(1.25));
});

test('three manual landmark pairs cannot claim independently validated accuracy',()=>{
  const input=fixture(undefined,[[0,0],[100,0],[0,100]]),result=alignMap(input);
  assert.equal(result.fit.overdetermined,false);near(result.residuals.max,0);
  assert.match(result.residualCaution,/do not validate landmark selection/);
});

test('reference, region, floor and numbering are required and region/floor mismatches reject',()=>{
  for(const side of ['source','live'])for(const field of ['reference','region','floor','numbering']){
    const input=fixture();delete input[side][field];assert.throws(()=>alignMap(input),/METADATA_REQUIRED/);
  }
  for(const [field,error] of [['region','REGION_MISMATCH'],['floor','FLOOR_MISMATCH']]){
    const input=fixture();input.live[field]='different';assert.throws(()=>alignMap(input),new RegExp(error));
  }
  const input=fixture();input.live.numbering='unlabeled-live-map';
  assert.equal(alignMap(input).points[0].sourceNumbering,'caller-reference');
});

test('insufficient, collinear and almost-collinear source landmarks reject',()=>{
  const input=fixture();input.landmarks=input.landmarks.slice(0,2);assert.throws(()=>alignMap(input),/LANDMARKS_REQUIRED/);
  for(const points of [[[0,0],[1,1],[2,2]],[[0,0],[1,0],[2,1e-7]],[[7,7],[7,7],[7,7]]]){
    assert.throws(()=>alignMap(fixture(undefined,points)),/DEGENERATE_SOURCE/);
  }
});

test('nonfinite coordinates and singular or near-singular fitted transforms reject',()=>{
  for(const value of [Infinity,-Infinity,NaN,'10']){
    const input=fixture();input.landmarks[1].source[0]=value;assert.throws(()=>alignMap(input),/INVALID_COORDINATE/);
    const target=fixture();target.landmarks[1].live[1]=value;assert.throws(()=>alignMap(target),/INVALID_COORDINATE/);
    const point=fixture();point.points[0].source[0]=value;assert.throws(()=>alignMap(point),/INVALID_COORDINATE/);
  }
  for(const matrix of [[[1,0,0],[0,0,0]],[[1,0,0],[0,1e-12,0]],[[1e-14,0,0],[0,1e-14,0]]]){
    assert.throws(()=>alignMap(fixture(matrix)),/SINGULAR_TRANSFORM/);
  }
});

test('large translated source pixels are centered before fitting',()=>{
  const input=fixture([[0.7,0.1,10],[-0.2,0.9,20]],[[1e8,1e8],[1e8+100,1e8],[1e8,1e8+100],[1e8+100,1e8+100]]);
  input.points=[{id:'candidate',source:[1e8+50,1e8+50]}];
  const result=alignMap(input),expected=transformed([[0.7,0.1,10],[-0.2,0.9,20]],input.points[0].source);
  result.points[0].live.forEach((value,index)=>near(value,expected[index],1e-6));
});

test('JSON CLI produces an artifact without reading or modifying reference images',async()=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'honkai-map-align-'));
  try{
    const input=fixture(),file=path.join(directory,'input.json'),output=path.join(directory,'alignment.json');
    input.source.reference=path.join(directory,'source.png');input.live.reference=path.join(directory,'live.png');
    await fs.writeFile(input.source.reference,'original image bytes');await fs.writeFile(file,JSON.stringify(input));
    const script=path.resolve(__dirname,'../scripts/exploration-map-align.cjs');
    const result=await execute(process.execPath,[script,file,output]);
    assert.deepEqual(JSON.parse(result.stdout),JSON.parse(await fs.readFile(output,'utf8')));
    assert.equal(await fs.readFile(input.source.reference,'utf8'),'original image bytes');
    assert.equal(JSON.parse(result.stdout).points[0].approximate,true);
    await assert.rejects(execute(process.execPath,[script,file,input.source.reference]),/MAP_ALIGNMENT_JSON_REQUIRED/);
    await assert.rejects(execute(process.execPath,[script,file,file]),/MAP_ALIGNMENT_OVERWRITE_REFUSED/);
    assert.equal(await fs.readFile(input.source.reference,'utf8'),'original image bytes');
  }finally{await fs.rm(directory,{recursive:true,force:true});}
});
