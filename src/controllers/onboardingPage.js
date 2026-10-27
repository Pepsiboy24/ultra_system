module.exports = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Register your restaurant | Relay</title>
<style>
:root{--bg:#f5f5f7;--card:#fff;--tx:#1d1d1f;--mu:#6e6e73;--ln:#d2d2d7;--g:#25d366;--gd:#128c4a;--er:#d70015}
@media(prefers-color-scheme:dark){:root{--bg:#000;--card:#1c1c1e;--tx:#f5f5f7;--mu:#98989d;--ln:#38383a}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--tx);font:16px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
main{max-width:640px;margin:0 auto;padding:28px 16px 80px}h1{font-size:28px;margin:8px 0 4px}p.s{color:var(--mu);margin:0 0 20px}
fieldset{border:0;background:var(--card);border-radius:14px;padding:16px;margin:0 0 16px}legend{font-weight:600;padding:0;margin-bottom:10px;float:left;width:100%}
fieldset>*:not(legend){clear:both}label{display:block;font-size:14px;color:var(--mu);margin:12px 0 4px}
input,textarea,select{width:100%;padding:11px 12px;border:1px solid var(--ln);border-radius:10px;background:transparent;color:var(--tx);font:inherit}
textarea{min-height:140px;resize:vertical}input:focus,textarea:focus,select:focus{outline:2px solid var(--g);outline-offset:0}
.row{display:grid;grid-template-columns:1fr 1fr;gap:12px}.chk{display:flex;gap:10px;align-items:flex-start;margin:10px 0;color:var(--tx);font-size:15px}.chk input{width:auto;margin-top:4px}
.warn{background:rgba(255,159,10,.12);border:1px solid rgba(255,159,10,.5);border-radius:12px;padding:12px;font-size:14px;margin-bottom:16px}
button{width:100%;padding:14px;border:0;border-radius:12px;background:var(--g);color:#06260f;font:600 17px inherit;cursor:pointer}button:disabled{opacity:.6}
#err{color:var(--er);margin:10px 0;min-height:20px}.hp{position:absolute;left:-9999px}small{color:var(--mu)}
#done{display:none;text-align:center}#done .code{font:700 34px ui-monospace,monospace;letter-spacing:4px;margin:10px 0}
a.btn{display:block;padding:14px;border-radius:12px;background:var(--g);color:#06260f;font-weight:600;text-decoration:none;margin:16px 0}
</style></head><body><main>
<h1>Register your restaurant</h1><p class="s">Takes about 5 minutes. Customers will order on WhatsApp and your kitchen gets a ticket with one-tap Mark ready.</p>
<div id="form">
<div class="warn"><b>Before you start:</b> use the owner's own WhatsApp number. Customers will message Relay's number, so your existing WhatsApp stays untouched. Do not connect your number to other bot or automation tools: using the wrong kind of account can get a number restricted by WhatsApp.</div>
<fieldset><legend>You</legend>
<label>Full name</label><input id="owner_name" autocomplete="name">
<div class="row"><div><label>Owner WhatsApp number</label><input id="owner_phone" inputmode="tel" placeholder="0803 123 4567"></div><div><label>Email</label><input id="email" type="email" autocomplete="email"></div></div>
<small>This number becomes your dashboard login and receives order tickets. You will verify it on WhatsApp in the last step.</small></fieldset>
<fieldset><legend>Your business</legend>
<label>Business name</label><input id="business_name">
<label>Address</label><input id="address" placeholder="Street, area, city">
<div class="row"><div><label>Opens</label><input id="opens_at" type="time"></div><div><label>Closes</label><input id="closes_at" type="time"></div></div>
<label>Short description (optional)</label><input id="description" maxlength="300" placeholder="e.g. Home-style Nigerian food, Wuse 2">
<label>Instagram, Facebook or Google Maps link (optional)</label><input id="link" inputmode="url"></fieldset>
<fieldset><legend>Orders</legend>
<div class="chk"><input type="checkbox" id="pickup" checked><span>Pickup</span></div><div class="chk"><input type="checkbox" id="delivery" checked><span>Delivery</span></div>
<label>Delivery areas and fee (optional)</label><input id="delivery_areas" placeholder="Wuse, Garki, Maitama. Fee N1,000">
<div class="row"><div><label>Minimum order (optional)</label><input id="min_order" placeholder="N3,000"></div><div><label>Usual prep time, minutes</label><input id="prep_minutes" inputmode="numeric" placeholder="20"></div></div>
<label>Payment</label><input id="payment" value="Pay on pickup or delivery">
<label>Kitchen phone (optional)</label><input id="kitchen_phone" inputmode="tel" placeholder="Leave empty to use the owner number"><small>Must be a different number from the one customers message.</small>
<label>Anything else customers should know (optional)</label><input id="policies" maxlength="200" placeholder="e.g. No refunds once cooking has started"></fieldset>
<fieldset><legend>Your menu</legend>
<label>One item per line, with the price. A line without a price becomes a heading.</label>
<textarea id="menu_text" placeholder="Mains&#10;Jollof rice - 2500&#10;Fried rice - 2500&#10;Drinks&#10;Zobo (large) - 800"></textarea><small id="mcount"></small></fieldset>
<fieldset><legend>Extra (optional)</legend>
<label>Do you already have a WhatsApp number for customers? Which app?</label>
<div class="row"><input id="existing_number" inputmode="tel" placeholder="Number"><select id="existing_number_type"><option value="">Not sure / none</option><option value="business">WhatsApp Business app</option><option value="personal">Personal WhatsApp</option></select></div>
<label>Sales rep or notes</label><input id="sales_rep" maxlength="80"></fieldset>
<div class="chk"><input type="checkbox" id="consent"><span>I am authorised to register this business, I accept the terms, and I agree that Relay may process my business and order data (<a href="/privacy-policy" target="_blank">privacy policy</a>).</span></div>
<input class="hp" id="website" tabindex="-1" autocomplete="off" aria-hidden="true">
<div id="err" role="alert"></div><button id="go">Register</button></div>
<div id="done"><fieldset><legend style="text-align:center">Last step: verify on WhatsApp</legend>
<p>Send this code from the owner number you entered.</p><div class="code" id="code"></div>
<a class="btn" id="join" target="_blank" rel="noopener">Open WhatsApp and send the code</a>
<p class="s">You will get your customer link and dashboard right after. Your restaurant is not live until you send the code.</p></fieldset></div>
</main><script>
var $=function(i){return document.getElementById(i)};
function menuCount(){var n=0;$('menu_text').value.split(/\\n/).forEach(function(l){if(/\\d{2,}\\s*$/.test(l.trim()))n++});$('mcount').textContent=n?n+' items detected':''}
$('menu_text').addEventListener('input',menuCount);
$('go').onclick=function(){
 var b={};['owner_name','owner_phone','email','business_name','address','opens_at','closes_at','description','link','delivery_areas','min_order','prep_minutes','payment','kitchen_phone','policies','menu_text','existing_number','existing_number_type','sales_rep','website'].forEach(function(k){b[k]=$(k).value});
 b.pickup=$('pickup').checked;b.delivery=$('delivery').checked;b.consent=$('consent').checked;
 $('err').textContent='';$('go').disabled=true;
 fetch('/api/onboarding',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)}).then(function(r){return r.json()}).then(function(j){
  $('go').disabled=false;
  if(!j.success){$('err').textContent=j.error||'Please check the form.';return}
  $('code').textContent=j.code;$('join').href=j.joinUrl;$('form').style.display='none';$('done').style.display='block';window.scrollTo(0,0);
 }).catch(function(){$('go').disabled=false;$('err').textContent='Network problem. Please try again.'});
};
</script></body></html>`;
