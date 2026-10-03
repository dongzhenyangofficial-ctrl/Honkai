function budget(c,stamina){
 if(c.stopThreshold==null)c.stopThreshold=c.challengeLimit?Math.max(0,stamina-40*Math.min(c.challengeLimit,Math.floor(stamina/40)))+40:40;
 return stamina<c.stopThreshold?0:Math.min(6,Math.floor((stamina-(c.stopThreshold-40))/40));
}
module.exports={budget};
