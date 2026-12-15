'use strict';

// Use the dedicated profile with the desktop's normal window placement and DPI.
// Inherited background flags and display calibration cannot override this mode.
module.exports=function browserOptions(env=process.env){
  return {channel:env.BROWSER_CHANNEL||'chrome',headless:false,chromiumSandbox:true,viewport:null};
};
