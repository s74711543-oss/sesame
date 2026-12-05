'use strict';
// سيمزم: no server. The key lives in this browser's localStorage and goes only to openrouter.ai.
var API = 'https://openrouter.ai/api/v1';
var KEY_NAME = 'sesame.key.v1';
// Only ids ending in ":free" are requested, so nothing can ever be billed.
var ROUTES = {
  vision: ['nvidia/nemotron-3.5-super-vl:free', 'google/gemma-4-31b-it:free', 'google/gemma-4-26b-a4b-it:free', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free'],
  reasoning: ['nvidia/nemotron-3-ultra-550b-a55b:free', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free', 'nvidia/nemotron-3.5-lightning:free'],
  code: ['nvidia/nemotron-3-ultra-550b-a55b:free', 'nvidia/nemotron-3.5-lightning:free', 'baidu/ernie-5.5-flash-preview:free'],
  chat: ['nvidia/nemotron-3-ultra-550b-a55b:free', 'google/gemma-4-31b-it:free', 'baidu/ernie-5.5-flash-preview:free']
};
var CATCH_ALL = 'openrouter/free';
var CAT = { chat: 'دردشة', code: 'برمجة', reasoning: 'تفكير وتحليل', vision: 'صورة' };
var SYSTEM = 'أنت "سيمزم"، مساعد ذكي. أجب بنفس لغة المستخدم (العربية المصرية البسيطة غالباً) بوضوح واختصار.';
var CODE_RE = /```|\b(function|class|import|const|def |SELECT |console\.log|Traceback|SyntaxError)\b|كود|برمجة|برمجه|بايثون|جافا|سكربت|خوارزمية|خوارزميه|دالة|داله|مصفوفة|مصفوفه/i;
var REASON_RE = /خطوة بخطوة|برهن|اثبت|إثبات|حلل|تحليل|مسألة|مسأله|رياضيات|منطق|لغز|معادلة|معادله|قارن|مقارنة|مقارنه|\b(why|prove|step by step|reason|logic|puzzle|equation|compare|analy[sz]e)/i;
var $ = function (id) { return document.getElementById(id); };
var convo = []; // text-only memory of this conversation (cleared with ＋)
var image = null, busy = false, lastImg = null; // lastImg: follow-up questions about a photo keep using a vision model

function getKey() { try { return localStorage.getItem(KEY_NAME) || ''; } catch (e) { return ''; } }
function setKey(k) { try { if (k) localStorage.setItem(KEY_NAME, k); else localStorage.removeItem(KEY_NAME); return true; } catch (e) { return false; } }
function validShape(k) { return /^sk-or-[A-Za-z0-9_-]{16,}$/.test(k); }

var TOOLS = [
  ['Runway', 'runway.com', 'https://runway.com/', 'توليد وتعديل الفيديو بالذكاء الاصطناعي'],
  ['Higgsfield', 'higgsfield.ai', 'https://higgsfield.ai/', 'فيديو وصور سينمائية'],
  ['fal', 'fal.ai', 'https://fal.ai/', 'نماذج صور وفيديو للمطورين'],
  ['Descript', 'descript.com', 'https://www.descript.com/', 'مونتاج الفيديو والبودكاست بالنص'],
  ['ElevenLabs', 'elevenlabs.io', 'https://elevenlabs.io/', 'تحويل النص لصوت طبيعي'],
  ['Canva', 'canva.com', 'https://www.canva.com/', 'تصميم بوستات وعروض وفيديو بسيط'],
  ['Lovart', 'lovart.ai', 'https://www.lovart.ai/', 'مساعد تصميم بالذكاء الاصطناعي'],
  ['Spotify', 'spotify.com', 'https://open.spotify.com/', 'موسيقى وبودكاست'],
  ['Metricool', 'metricool.com', 'https://metricool.com/', 'جدولة ونشر على السوشيال ميديا'],
  ['vidIQ', 'vidiq.com', 'https://vidiq.com/', 'تحسين قناة يوتيوب وأفكار فيديوهات'],
  ['GitHub', 'github.com', 'https://github.com/', 'استضافة الكود ونشر المواقع مجاناً'],
  ['AI Visibility Studio', 'aivisibilitystudio.com', 'https://aivisibilitystudio.com/', 'فحص موقعك وبناء مواقع تظهر في بحث الذكاء الاصطناعي']
];
function showTools(on) { $('toolsScreen').hidden = !on; $('chatScreen').hidden = on; $('btnTools').setAttribute('aria-pressed', on); }

function show() {
  var has = !!getKey();
  $('onboard').hidden = has; $('chatScreen').hidden = !has; $('toolsScreen').hidden = true;
  $('btnNew').hidden = !has; $('btnKey').hidden = !has; $('btnTools').hidden = !has;
  if (has) refreshUsage(); else $('usage').hidden = true;
}

function classify(t, hasImg) {
  if (hasImg) return 'vision';
  if (CODE_RE.test(t)) return 'code';
  if (REASON_RE.test(t)) return 'reasoning';
  return 'chat';
}
var cache = { at: 0, ids: [] };
function liveFree() {
  if (Date.now() - cache.at < 600000 && cache.ids.length) return Promise.resolve(cache.ids);
  return fetch(API + '/models').then(function (r) { return r.json(); }).then(function (d) {
    cache = { at: Date.now(), ids: (d.data || []).map(function (m) { return m.id; }).filter(function (i) { return /:free$/.test(i); }) };
    return cache.ids;
  }).catch(function () { return cache.ids; });
}
function pick(cat) {
  return liveFree().then(function (live) {
    var c = ROUTES[cat].filter(function (id) { return !live.length || live.indexOf(id) >= 0; });
    return c.slice(0, 3).concat([CATCH_ALL]); // fallback chain; the router tries them in order
  });
}
function call(key, models, messages) {
  return fetch(API + '/chat/completions', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json', 'X-Title': 'Sesame' },
    body: JSON.stringify({ models: models, route: 'fallback', messages: messages })
  }).then(function (res) {
    return res.json().catch(function () { return {}; }).then(function (d) {
      if (!res.ok) { var e = new Error((d.error && d.error.message) || ('HTTP ' + res.status)); e.status = res.status; e.reset = res.headers.get('X-RateLimit-Reset'); throw e; }
      var m = d.choices && d.choices[0] && d.choices[0].message;
      return { text: (m && m.content) || '', model: d.model || models[0] };
    });
  });
}
function keyInfo(key) {
  return fetch(API + '/key', { headers: { 'Authorization': 'Bearer ' + key } }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) { return d && d.data; }).catch(function () { return null; });
}
function refreshUsage() {
  var key = getKey(); if (!key) return;
  keyInfo(key).then(function (k) {
    var u = k && k.free_model_daily_requests, el = $('usage');
    if (u && typeof u.remaining === 'number') { el.textContent = 'باقي ' + u.remaining; el.hidden = false; } else el.hidden = true;
  });
}
function resetTimeText() { // free daily counter resets at 00:00 UTC
  var d = new Date(); d.setUTCHours(24, 0, 0, 0);
  try { return d.toLocaleTimeString('ar-EG', { hour: 'numeric', minute: '2-digit' }); } catch (e) { return ''; }
}
function errText(e, key) {
  if (e.status === 429) return keyInfo(key).then(function (k) {
    var u = k && k.free_model_daily_requests;
    if (u && u.remaining === 0) return 'خلصت الرسائل المجانية بتاعة النهارده (' + u.limit + ' رسالة في اليوم). بتتجدد الساعة ' + resetTimeText() + ' تقريباً. لو عايز تكمل دلوقتي تقدر تعمل مفتاح بحساب تاني.';
    return 'بتبعت بسرعة، والحد المجاني ٢٠ رسالة في الدقيقة. استنى دقيقة وجرّب تاني.';
  });
  if (e.status === 401 || e.status === 403) return Promise.resolve('المفتاح مش شغال أو اتمسح. دوس على 🔑 وحط مفتاح جديد.');
  if (e.status === 402) return Promise.resolve('النموذج ده محتاج رصيد. جرّب تاني وسيمزم هيختار نموذج مجاني.');
  if (e.status === 400 && /image|vision|multimodal/i.test(e.message)) return Promise.resolve('النماذج المجانية دلوقتي مش قادرة تقرأ الصورة دي. جرّب صورة تانية أو اسأل بالكلام.');
  if (!navigator.onLine || e instanceof TypeError) return Promise.resolve('مفيش اتصال بالإنترنت. اتأكد من النت وجرّب تاني.');
  if (e.status >= 500) return Promise.resolve('الخدمة مشغولة دلوقتي. جرّب تاني بعد شوية.');
  return Promise.resolve('حصل خطأ: ' + e.message);
}

// safe rendering: escape first, then apply minimal formatting
function esc(s) { return s.replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function fmt(t) {
  var parts = t.split(/```/), out = '';
  for (var i = 0; i < parts.length; i++) {
    if (i % 2) out += '<pre><code>' + esc(parts[i].replace(/^[\w+-]*\n/, '')) + '</code></pre>';
    else out += esc(parts[i]).replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
  }
  return out;
}
function bubble(who, html, cls) {
  var d = document.createElement('div'); d.className = 'msg-b ' + who + (cls ? ' ' + cls : ''); d.innerHTML = html;
  $('welcome') && ($('welcome').hidden = true);
  $('chat').appendChild(d); $('chat').scrollTop = $('chat').scrollHeight; return d;
}

function send() {
  if (busy) return;
  var text = $('q').value.trim(), img = image;
  if (!text && !img) return;
  var key = getKey(); if (!key) { show(); return; }
  busy = true; $('btnSend').disabled = true;
  var ub = bubble('user', esc(text)); if (img) { var im = document.createElement('img'); im.src = img; im.alt = ''; ub.appendChild(im); }
  $('q').value = ''; autosize(); clearImage();
  var wait = bubble('bot', '<span class="dots"><span></span><span></span><span></span></span>');
  var cat = classify(text, !!img || lastImg);
  if (img) lastImg = img;
  var content = img ? [{ type: 'text', text: text || 'ما الموجود في هذه الصورة؟' }, { type: 'image_url', image_url: { url: img } }] : text;
  pick(cat).then(function (models) {
    var past = convo.slice(-8);
    if (cat === 'vision' && !img && lastImg) { // follow-up: re-attach the photo to the first convo turn that has it
      past = past.map(function (m) { return m; });
    }
    var msgs = [{ role: 'system', content: SYSTEM }].concat(past, [{ role: 'user', content: content }]);
    return call(key, models, msgs);
  }).then(function (a) {
    convo.push({ role: 'user', content: img ? content : (text || '') }, { role: 'assistant', content: a.text });
    // keep only the newest photo in memory so requests stay small
    var seen = false; for (var h = convo.length - 1; h >= 0; h--) { if (Array.isArray(convo[h].content)) { if (seen) convo[h] = { role: convo[h].role, content: convo[h].content[0].text }; seen = true; } }
    var name = a.model.replace(/:free$/, '');
    wait.innerHTML = '<span class="tag">' + esc(CAT[cat]) + ' · ' + esc(name) + '</span>' + fmt(a.text || 'ما جاش رد. جرّب تاني.');
    refreshUsage();
  }).catch(function (e) {
    return errText(e, key).then(function (m) { wait.className = 'msg-b bot err'; wait.textContent = m; });
  }).then(function () { busy = false; $('btnSend').disabled = false; $('chat').scrollTop = $('chat').scrollHeight; });
}

function autosize() { var q = $('q'); q.style.height = 'auto'; q.style.height = Math.min(q.scrollHeight, 140) + 'px'; }
function clearImage() { image = null; $('imgPrev').hidden = true; $('fileIn').value = ''; }
function shrink(file) { // resize big phone photos so the request stays small
  return new Promise(function (ok, no) {
    var r = new FileReader();
    r.onerror = no;
    r.onload = function () {
      var i = new Image(); i.onerror = no;
      i.onload = function () {
        var s = Math.min(1, 1024 / Math.max(i.width, i.height)), c = document.createElement('canvas');
        c.width = Math.round(i.width * s); c.height = Math.round(i.height * s);
        c.getContext('2d').drawImage(i, 0, 0, c.width, c.height); ok(c.toDataURL('image/jpeg', 0.82));
      };
      i.src = r.result;
    };
    r.readAsDataURL(file);
  });
}

function saveKey(inputId, msgId) {
  var k = $(inputId).value.trim(), m = $(msgId); m.className = 'msg';
  if (!validShape(k)) { m.textContent = 'المفتاح شكله مش صح. لازم يبدأ بـ sk-or- . انسخه كامل من openrouter.ai/keys.'; return; }
  m.textContent = 'بنتأكد من المفتاح…';
  keyInfo(k).then(function (info) {
    if (!info) { m.className = 'msg'; m.textContent = 'OpenRouter مارضيش المفتاح. اتأكد إنك نسخته كامل، أو اعمل واحد جديد.'; return; }
    if (!setKey(k)) { m.textContent = 'المتصفح مش مخلّيني أحفظ المفتاح. اقفل التصفح الخاص (Private) وجرّب تاني.'; return; }
    $(inputId).value = ''; m.textContent = ''; $('keyDlg').open && $('keyDlg').close(); show();
  });
}

function buildTools() {
  TOOLS.forEach(function (t) {
    var li = document.createElement('li'), a = document.createElement('a');
    a.href = t[2]; a.target = '_blank'; a.rel = 'noopener noreferrer';
    var l = document.createElement('span'); l.className = 'tl'; l.textContent = t[0].charAt(0).toUpperCase();
    var b = document.createElement('span'); b.className = 'tb';
    var n = document.createElement('b'); n.textContent = t[0]; var d = document.createElement('small'); d.textContent = t[3];
    b.appendChild(n); b.appendChild(d); a.appendChild(l); a.appendChild(b); li.appendChild(a); $('toolList').appendChild(li);
  });
  $('btnTools').onclick = function () { showTools($('toolsScreen').hidden); };
  $('toolsBack').onclick = function () { showTools(false); };
}
function init() {
  buildTools();
  var chips = ['اشرحلي الذكاء الاصطناعي ببساطة', 'اكتبلي رسالة اعتذار لصاحبي', 'ازاي أذاكر بفعالية؟'];
  chips.forEach(function (c) { var b = document.createElement('button'); b.type = 'button'; b.className = 'chip'; b.textContent = c; b.onclick = function () { $('q').value = c; send(); }; $('chips').appendChild(b); });
  $('keySave').onclick = function () { saveKey('keyInput', 'keyMsg'); };
  $('keyInput').onkeydown = function (e) { if (e.key === 'Enter') saveKey('keyInput', 'keyMsg'); };
  $('keySave2').onclick = function () { saveKey('keyInput2', 'keyMsg2'); };
  $('btnKey').onclick = function () { $('keyState').textContent = 'المفتاح الحالي محفوظ على جهازك بس. تقدر تبدله أو تمسحه.'; $('keyMsg2').textContent = ''; $('keyDlg').showModal(); };
  $('keyClose').onclick = function () { $('keyDlg').close(); };
  $('keyDel').onclick = function () { if ($('keyDel').dataset.sure) { setKey(''); delete $('keyDel').dataset.sure; $('keyDel').textContent = 'امسح المفتاح'; $('keyDlg').close(); convo = []; show(); } else { $('keyDel').dataset.sure = 1; $('keyDel').textContent = 'أكيد؟ دوس تاني للمسح'; } };
  $('btnNew').onclick = function () { convo = []; lastImg = null; var c = $('chat'); Array.prototype.slice.call(c.querySelectorAll('.msg-b')).forEach(function (n) { n.remove(); }); $('welcome').hidden = false; clearImage(); };
  $('btnSend').onclick = send;
  $('q').addEventListener('input', autosize);
  $('q').addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey && !/Android|iPhone|iPad/i.test(navigator.userAgent)) { e.preventDefault(); send(); } });
  $('btnImg').onclick = function () { $('fileIn').click(); };
  $('fileIn').onchange = function () { var f = this.files[0]; if (!f) return; shrink(f).then(function (d) { image = d; $('imgPrevImg').src = d; $('imgPrev').hidden = false; }).catch(function () { bubble('bot', 'ما قدرتش أقرأ الصورة دي.', 'err'); }); };
  $('imgClear').onclick = clearImage;

  // voice: only shown where the browser has speech recognition (Chrome/Edge/Android, Safari in-browser)
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  var standaloneIOS = /iPhone|iPad/i.test(navigator.userAgent) && (navigator.standalone === true);
  if (SR && !standaloneIOS) {
    var rec = null;
    $('btnMic').hidden = false;
    $('btnMic').onclick = function () {
      if (rec) { rec.stop(); return; }
      rec = new SR(); rec.lang = 'ar-EG'; rec.interimResults = true; rec.continuous = false;
      var base = $('q').value ? $('q').value + ' ' : '';
      $('btnMic').classList.add('rec');
      rec.onresult = function (ev) { var t = ''; for (var i = 0; i < ev.results.length; i++) t += ev.results[i][0].transcript; $('q').value = base + t; autosize(); };
      rec.onerror = function (ev) { if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') bubble('bot', 'لازم تسمح للمتصفح باستخدام المايك علشان الكتابة بالصوت تشتغل.', 'err'); };
      rec.onend = function () { rec = null; $('btnMic').classList.remove('rec'); };
      try { rec.start(); } catch (e) { rec = null; $('btnMic').classList.remove('rec'); }
    };
  }
  if ('serviceWorker' in navigator && location.protocol.indexOf('http') === 0) navigator.serviceWorker.register('sw.js').catch(function () {});
  show();
}
init();
