function assess(o){
 if(o.viewportStable===false)return {usable:false,reason:'VIEWPORT_CHANGED_DURING_CAPTURE'};
 const labels=o.targets.map(t=>t.label),network=labels.some(s=>/不稳定|网络差/.test(s));
 const meaningful=labels.filter(s=>!/^\d+ms$|不稳定|网络差|UID:|CNPROD|GNPRO/i.test(s));
 const known=o.screens?.some(s=>s.name!=='unknown');
 // Conservative evidence gate, not an image-corruption detector. A warning alone is insufficient.
 return {usable:!!known||meaningful.length>=3,networkWarning:network,meaningfulLabels:meaningful.length,reason:!known&&meaningful.length<3?'INSUFFICIENT_VISUAL_EVIDENCE':null};
}
module.exports={assess};
