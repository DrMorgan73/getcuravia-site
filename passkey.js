/* CURAVIA passkey helper — IEC MFA standard (DrMorgan, Dec 13 2026).
   Face / fingerprint via navigator.credentials against the staff API.
   Password + forgot-password remains the fallback. $0: WebAuthn only. */
(function () {
  function b64urlToBuffer(v){var b=String(v).replace(/-/g,"+").replace(/_/g,"/");var p=b.length%4?"=".repeat(4-(b.length%4)):"";var bin=atob(b+p);var bytes=new Uint8Array(bin.length);for(var i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);return bytes.buffer;}
  function bufferToB64url(buf){if(!buf)return null;var bytes=new Uint8Array(buf);var bin="";for(var i=0;i<bytes.length;i++)bin+=String.fromCharCode(bytes[i]);return btoa(bin).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");}
  function supported(){return Boolean(window.PublicKeyCredential&&navigator.credentials&&navigator.credentials.get);}
  async function postJson(url,body,token){var h={"Content-Type":"application/json"};if(token)h.Authorization="Bearer "+token;var r=await fetch(url,{method:"POST",headers:h,body:JSON.stringify(body||{})});var d=await r.json().catch(function(){return{};});if(r.status<200||r.status>=300)throw new Error(d.message||d.error||"Passkey request failed.");return d;}
  function friendly(e){if(e&&e.name==="NotAllowedError")return new Error("Passkey prompt was cancelled or timed out. Try again, or sign in with your password.");if(e&&e.name==="InvalidStateError")return new Error("This device already has a passkey for this account.");return e instanceof Error?e:new Error("Passkey failed.");}
  async function login(apiBase,staffId){
    if(!supported())throw new Error("This device or browser does not support passkeys. Sign in with your password.");
    var data=await postJson(apiBase+"/v1/staff/auth/passkey/login/options",{staffId:staffId});
    var options=data.options;options.challenge=b64urlToBuffer(options.challenge);
    options.allowCredentials=(options.allowCredentials||[]).map(function(c){return{type:c.type,id:b64urlToBuffer(c.id),transports:c.transports};});
    var cred;try{cred=await navigator.credentials.get({publicKey:options});}catch(e){throw friendly(e);}
    if(!cred)throw new Error("Passkey sign-in was cancelled.");
    return postJson(apiBase+"/v1/staff/auth/passkey/login/verify",{staffId:staffId,credential:{id:cred.id,rawId:bufferToB64url(cred.rawId),type:cred.type,response:{authenticatorData:bufferToB64url(cred.response.authenticatorData),clientDataJSON:bufferToB64url(cred.response.clientDataJSON),signature:bufferToB64url(cred.response.signature),userHandle:bufferToB64url(cred.response.userHandle)}}});
  }
  async function register(apiBase,token){
    if(!supported())throw new Error("This device or browser does not support passkeys. Your password sign-in still works.");
    var data=await postJson(apiBase+"/v1/staff/auth/passkey/register/options",{},token);
    var options=data.options;options.challenge=b64urlToBuffer(options.challenge);options.user.id=b64urlToBuffer(options.user.id);
    options.excludeCredentials=(options.excludeCredentials||[]).map(function(c){return{type:c.type,id:b64urlToBuffer(c.id),transports:c.transports};});
    var cred;try{cred=await navigator.credentials.create({publicKey:options});}catch(e){throw friendly(e);}
    if(!cred)throw new Error("Passkey creation was cancelled.");
    var transports=typeof cred.response.getTransports==="function"?(cred.response.getTransports()||[]):[];
    return postJson(apiBase+"/v1/staff/auth/passkey/register/verify",{label:"Passkey",credential:{id:cred.id,rawId:bufferToB64url(cred.rawId),type:cred.type,response:{attestationObject:bufferToB64url(cred.response.attestationObject),clientDataJSON:bufferToB64url(cred.response.clientDataJSON),transports:transports}}},token);
  }
  window.CuraviaPasskey={supported:supported,login:login,register:register};
})();
