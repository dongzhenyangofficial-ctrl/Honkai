// Cloud video, browser rendering and OCR need the display/system awake together.
// In particular, allowing display-off can enter S0 Modern Standby on Windows.
// This request never unlocks the session and is held only for an active attempt.
function create(powerSaveBlocker){
 let id=null;
 return {
  start(){if(id===null)id=powerSaveBlocker.start('prevent-display-sleep');return id;},
  stop(){if(id!==null){powerSaveBlocker.stop(id);id=null;}},
  active(){return id!==null&&powerSaveBlocker.isStarted(id);},
 };
}
module.exports={create};
