// Only seed a remembered number on the phone-entry screen. The existing SMS
// executor owns the send latch; unconfirmed sends still require manual retry.
function apply(adapter,o,settings){
 if(adapter.rememberedPhone&&(!settings?.rememberPhone||settings.phone!==adapter.rememberedPhone)){
  if(adapter.phone===adapter.rememberedPhone&&!adapter.smsRequested)adapter.phone=null;
  adapter.rememberedPhone=null;
 }
 if(o.screens?.[0]?.name!=='login'||adapter.smsRequested||adapter.smsSent)return;
 if(settings?.rememberPhone&&/^1\d{10}$/.test(settings.phone||'')&&!adapter.phone){adapter.setPhone(settings.phone);adapter.rememberedPhone=settings.phone;}
 o.facts||={};o.facts.phoneAvailable=!!adapter.phone;
}
module.exports={apply};
