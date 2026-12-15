module.exports=function browserOptions(env=process.env){
  const background=env.HONKAI_BACKGROUND==='1';
  let secondaryArgs=[];
  if(env.HONKAI_SECONDARY_BOUNDS){
    if(background)throw Error('SECONDARY_WINDOW_REQUIRES_HEADED_BROWSER');
    const bounds=JSON.parse(env.HONKAI_SECONDARY_BOUNDS);
    if(!['x','y','width','height'].every(key=>Number.isSafeInteger(bounds[key])) ||
      bounds.width<640 || bounds.height<480 || bounds.width>4096 || bounds.height>2160)
      throw Error('INVALID_SECONDARY_WINDOW_BOUNDS');
    // The dedicated bootstrap must expose only its blank browser window, even
    // when the prior game process exited uncleanly. Keep startup verification.
    secondaryArgs=[`--window-position=${bounds.x},${bounds.y}`,`--window-size=${bounds.width},${bounds.height}`,
      '--hide-crash-restore-bubble'];
  }
  return {
    channel:env.BROWSER_CHANNEL||'chrome',headless:background,chromiumSandbox:true,
    // A windowless browser needs a stable viewport for game coordinates and OCR.
    // Interactive CLI sessions retain native desktop DPI and window dimensions.
    viewport:background?{width:1440,height:900}:null,
    ...(secondaryArgs.length?{args:secondaryArgs}:{}),
  };
};
