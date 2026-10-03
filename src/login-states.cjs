// Both entry points use these states, the same ACTIONS contracts and BrowserAdapter.execute.
const LOGIN_ACTIONS={guest:'open_login',login:'request_sms',sms_wait:'submit_code',code_rejected:'submit_code',authenticated:'enter_cloud',agreement:'accept_agreement',title:'enter_world',notice:'dismiss_notice',compatibility_error:'switch_compatibility',disconnected:'exit_disconnected'};
module.exports={LOGIN_ACTIONS};
