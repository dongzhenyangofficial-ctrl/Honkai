// Installed before navigation. Keep only aggregate diagnostics, never SDP, IPs or media.
function install(){
 const Original=window.RTCPeerConnection;if(!Original)return;
 const peers=new Set();window.RTCPeerConnection=new Proxy(Original,{construct(target,args){const p=new target(...args);peers.add(p);p.addEventListener('connectionstatechange',()=>{if(p.connectionState==='closed')peers.delete(p);});return p;}});
 window.__honkaiVideoMetrics=async()=>{
  const rows=[];for(const p of peers){try{const stats=await p.getStats();stats.forEach(s=>{if(s.type==='inbound-rtp'&&(s.kind==='video'||s.mediaType==='video'))rows.push({packetsLost:s.packetsLost,packetsReceived:s.packetsReceived,framesDecoded:s.framesDecoded,framesDropped:s.framesDropped,totalDecodeTime:s.totalDecodeTime,jitter:s.jitter,freezeCount:s.freezeCount,frameWidth:s.frameWidth,frameHeight:s.frameHeight});});}catch{}}
  return {available:rows.length>0,streams:rows};
 };
}
module.exports={install};
