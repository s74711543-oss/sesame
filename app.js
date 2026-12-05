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


var PROV = {
  openrouter: { name: 'OpenRouter', base: 'https://openrouter.ai/api/v1', prefix: /^sk-or-[A-Za-z0-9_-]{16,}$/ },
  gemini: { name: 'Gemini', base: 'https://generativelanguage.googleapis.com/v1beta', prefix: /^AIza[A-Za-z0-9_-]{20,}$/ },
  groq: { name: 'Groq', base: 'https://api.groq.com/openai/v1', prefix: /^gsk_[A-Za-z0-9]{20,}$/ }
};
var ORDER = ['openrouter', 'gemini', 'groq'];
var KEYS_NAME = 'sesame.keys.v2', COOL_NAME = 'sesame.cool.v2', LAST_NAME = 'sesame.last.v2';
function jget(n, d) { try { return JSON.parse(localStorage.getItem(n)) || d; } catch (e) { return d; } }
function jset(n, v) { try { localStorage.setItem(n, JSON.stringify(v)); return true; } catch (e) { return false; } }
function getKeys() { var k = jget(KEYS_NAME, {}); try { var old = localStorage.getItem(KEY_NAME); if (old && !k.openrouter) { k.openrouter = old; jset(KEYS_NAME, k); } } catch (e) {} return k; }
function hasAnyKey() { var k = getKeys(); return ORDER.some(function (p) { return !!k[p]; }); }
function setProvKey(p, v) { var k = getKeys(); if (v) k[p] = v; else delete k[p]; var ok = jset(KEYS_NAME, k); if (!v && p === 'openrouter') try { localStorage.removeItem(KEY_NAME); } catch (e) {} return ok; }
function detect(k) { return ORDER.filter(function (p) { return PROV[p].prefix.test(k); })[0] || null; }
function getCool() { var c = jget(COOL_NAME, {}), now = Date.now(); Object.keys(c).forEach(function (p) { if (c[p].until <= now) delete c[p]; }); return c; }
function setCool(p, until, kind) { var c = getCool(); c[p] = { until: until, kind: kind }; jset(COOL_NAME, c); }
function when(ts) { try { return new Date(ts).toLocaleString('ar-EG', { weekday: 'short', hour: 'numeric', minute: '2-digit' }); } catch (e) { return ''; } }
function nextUtcMidnight() { var d = new Date(); d.setUTCHours(24, 0, 0, 0); return d.getTime(); }
function nextPacificMidnight() { // Gemini free daily quota resets at midnight Pacific time
  var now = new Date(), f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour12: false, hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(now), g = {};
  f.forEach(function (x) { g[x.type] = parseInt(x.value, 10); });
  var secs = ((g.hour % 24) * 3600) + g.minute * 60 + g.second; return now.getTime() + (86400 - secs) * 1000;
}
function waitFromText(t) { // "try again in 1h2m3.5s" / "retry in 25s"
  var m = /(?:(\d+)h)?(?:(\d+)m(?!s))?(?:(\d+(?:\.\d+)?)s)?/.exec((/in ([0-9hms. ]+)/.exec(t) || [])[1] || ''); if (!m) return 0;
  return ((+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0)) * 1000;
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
  return fetch(PROV.openrouter.base + '/models').then(function (r) { return r.json(); }).then(function (d) {
    cache = { at: Date.now(), ids: (d.data || []).map(function (m) { return m.id; }).filter(function (i) { return /:free$/.test(i); }) };
    return cache.ids;
  }).catch(function () { return cache.ids; });
}
function pickOR(cat) {
  return liveFree().then(function (live) {
    var c = ROUTES[cat].filter(function (id) { return !live.length || live.indexOf(id) >= 0; });
    return c.slice(0, 3).concat([CATCH_ALL]);
  });
}
function httpErr(res, d) {
  var e = new Error((d && d.error && (d.error.message || (typeof d.error === 'string' && d.error))) || ('HTTP ' + res.status));
  e.status = res.status; e.body = JSON.stringify(d || {}); e.retryAfter = parseFloat(res.headers.get('retry-after')) || 0; return e;
}
function postJSON(url, key, body) {
  return fetch(url, { method: 'POST', headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(function (res) {
    return res.json().catch(function () { return {}; }).then(function (d) { if (!res.ok) throw httpErr(res, Array.isArray(d) ? d[0] : d); return d; });
  });
}
function getJSON(url, headers) {
  return fetch(url, { headers: headers || {} }).then(function (res) { return res.json().catch(function () { return {}; }).then(function (d) { if (!res.ok) throw httpErr(res, d); return d; }); });
}
function textOf(d) { var m = d.choices && d.choices[0] && d.choices[0].message; return (m && m.content) || ''; }
// live model pick for Gemini / Groq so retired model ids never break the app
var liveCache = {};
function liveModels(p, key) {
  if (liveCache[p] && Date.now() - liveCache[p].at < 600000) return Promise.resolve(liveCache[p].ids);
  var req = p === 'gemini' ? getJSON(PROV.gemini.base + '/models?pageSize=200', { 'x-goog-api-key': key }).then(function (d) { return (d.models || []).filter(function (m) { return (m.supportedGenerationMethods || []).indexOf('generateContent') >= 0; }).map(function (m) { return m.name.replace(/^models\//, ''); }); })
    : getJSON(PROV.groq.base + '/models', { 'Authorization': 'Bearer ' + key }).then(function (d) { return (d.data || []).map(function (m) { return m.id; }); });
  return req.then(function (ids) { liveCache[p] = { at: Date.now(), ids: ids }; return ids; });
}
function pickGemini(ids) { // newest stable flash-lite, then flash; skip image/audio/live/tts/preview-only variants
  var ok = ids.filter(function (i) { return /^gemini-/.test(i) && !/image|tts|live|audio|embedding|thinking|robotics|computer|customtools|omni|deep|learn|native|exp/.test(i); });
  function ver(i) { var m = /gemini-(\d+(?:\.\d+)?)/.exec(i); return m ? parseFloat(m[1]) : 0; }
  var fl = ok.filter(function (i) { return /flash-lite/.test(i); }), f = ok.filter(function (i) { return /flash/.test(i) && !/lite/.test(i); });
  function sort(a) { return a.slice().sort(function (x, y) { return (/preview/.test(x) - /preview/.test(y)) || (ver(y) - ver(x)); }); }
  return sort(fl).slice(0, 2).concat(sort(f).slice(0, 2));
}
function pickGroq(ids) {
  var want = ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b', 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant'];
  var ok = want.filter(function (w) { return ids.indexOf(w) >= 0; });
  if (!ok.length) ok = ids.filter(function (i) { return !/whisper|orpheus|guard|tts|safeguard|compound|embed/.test(i); }).slice(0, 3);
  return ok.slice(0, 3);
}
// one provider attempt: returns {text, model}; throws an error with .status
function attempt(p, key, cat, userContent, msgs, hasImg) {
  if (p === 'openrouter') return pickOR(cat).then(function (models) {
    return postJSON(PROV.openrouter.base + '/chat/completions', key, { models: models, route: 'fallback', messages: msgs }).then(function (d) { return { text: textOf(d), model: d.model || models[0] }; });
  });
  if (hasImg && p === 'groq') { var e = new Error('no vision'); e.status = 'skip'; return Promise.reject(e); }
  return liveModels(p, key).then(function (ids) {
    var models = p === 'gemini' ? pickGemini(ids) : pickGroq(ids);
    if (!models.length) { var e2 = new Error('no model'); e2.status = 404; throw e2; }
    var url = (p === 'gemini' ? PROV.gemini.base + '/openai' : PROV.groq.base) + '/chat/completions';
    var i = 0;
    function next() { var m = models[i++]; return postJSON(url, key, { model: m, messages: msgs }).then(function (d) { return { text: textOf(d), model: m }; }).catch(function (er) { if (i < models.length && (er.status === 404 || er.status === 400 || er.status === 429 && !/day/i.test(er.body || ''))) return next(); throw er; }); }
    return next();
  });
}
// a failed attempt becomes a cool-down: which limit ran out and when it renews
function coolFrom(p, e) {
  var body = (e.message || '') + ' ' + (e.body || ''), now = Date.now();
  if (e.status === 401 || e.status === 403) return { until: now + 864e5, kind: 'key' };
  if (e.status === 402) return { until: now + 3600e3, kind: 'credit' };
  if (e.status === 429) {
    var day = /per ?day|daily|RPD|TPD|free-models-per-day/i.test(body);
    if (p === 'openrouter') { var d = /per-day|per day|daily/i.test(body) || e.dayOut; return d ? { until: nextUtcMidnight(), kind: 'day' } : { until: now + 65e3, kind: 'minute' }; }
    if (p === 'gemini') return day ? { until: nextPacificMidnight(), kind: 'day' } : { until: now + Math.max(65e3, (e.retryAfter || 0) * 1000), kind: 'minute' };
    var w = Math.max(waitFromText(body), (e.retryAfter || 0) * 1000, 30e3); return { until: now + w, kind: day || w > 3600e3 ? 'day' : 'minute' };
  }
  if (e.status === 'skip') return null;
  return { until: now + 60e3, kind: 'down' };
}
function keyInfo(key) { return getJSON(PROV.openrouter.base + '/key', { 'Authorization': 'Bearer ' + key }).then(function (d) { return d && d.data; }).catch(function () { return null; }); }
function validate(p, key) {
  if (p === 'openrouter') return keyInfo(key).then(function (k) { return !!k; });
  return liveModels(p, key).then(function () { return true; }).catch(function () { return false; });
}
function refreshUsage() {
  var k = getKeys().openrouter, el = $('usage'); if (!k) { el.hidden = true; return; }
  keyInfo(k).then(function (i) { var u = i && i.free_model_daily_requests; if (u && typeof u.remaining === 'number') { el.textContent = 'OpenRouter باقي ' + u.remaining; el.hidden = false; } else el.hidden = true; });
}
var KIND_AR = { day: 'خلص الحد اليومي', minute: 'وصل لحد الدقيقة', key: 'المفتاح مش شغال', credit: 'محتاج رصيد', down: 'الخدمة مش متاحة دلوقتي' };
function allDownText(res) {
  var lines = res.map(function (r) { var k = r.kind;
    return '• ' + PROV[r.p].name + ': ' + KIND_AR[k] + (k === 'key' ? '. غيّر المفتاح من 🔑.' : (k === 'credit' ? '.' : ' وبيتجدد حوالي ' + when(r.until) + '.')); });
  var soonest = res.filter(function (r) { return r.kind !== 'key'; }).sort(function (a, b) { return a.until - b.until; })[0];
  return 'كل الحدود المجانية اللي عندك خلصت:\n' + lines.join('\n') + (soonest ? '\n\nأقرب تجديد: ' + PROV[soonest.p].name + ' حوالي ' + when(soonest.until) + '. وتقدر تضيف مفتاح من مزود تاني من 🔑 وتكمل.' : '');
}
// try providers in rotation (starting after the last one that worked), skip cooled-down ones
function route(cat, content, msgs, hasImg) {
  var keys = getKeys(), have = ORDER.filter(function (p) { return keys[p]; });
  var last = ORDER.indexOf(jget(LAST_NAME, '')), order = have.slice().sort(function (a, b) { return ((ORDER.indexOf(a) - last - 1 + 9) % 3) - ((ORDER.indexOf(b) - last - 1 + 9) % 3); });
  var cool = getCool(), failed = [], i = 0;
  function go() {
    if (i >= order.length) {
      if (!failed.length) return Promise.reject(Object.assign(new Error('x'), { status: 'none' }));
      var e = new Error('all'); e.status = 'all'; e.report = failed; return Promise.reject(e);
    }
    var p = order[i++];
    if (cool[p]) { failed.push({ p: p, kind: cool[p].kind, until: cool[p].until }); return go(); }
    return attempt(p, keys[p], cat, content, msgs, hasImg).then(function (a) { a.p = p; jset(LAST_NAME, p); return a; }).catch(function (er) {
      var c = coolFrom(p, er);
      if (er.status === 429 && p === 'openrouter') return keyInfo(keys[p]).then(function (k) { var u = k && k.free_model_daily_requests; if (u && u.remaining === 0) er.dayOut = true; return er; }, function () { return er; }).then(function (er2) { var c2 = coolFrom(p, er2); setCool(p, c2.until, c2.kind); failed.push({ p: p, kind: c2.kind, until: c2.until }); return go(); });
      if (c) { setCool(p, c.until, c.kind); failed.push({ p: p, kind: c.kind, until: c.until }); }
      return go();
    });
  }
  return go();
}
function errText(e) {
  if (e.status === 'all') return allDownText(e.report);
  if (!navigator.onLine || e instanceof TypeError) return 'مفيش اتصال بالإنترنت. اتأكد من النت وجرّب تاني.';
  return 'حصل خطأ: ' + e.message;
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
  if (!hasAnyKey()) { show(); return; }
  busy = true; $('btnSend').disabled = true;
  var ub = bubble('user', esc(text)); if (img) { var im = document.createElement('img'); im.src = img; im.alt = ''; ub.appendChild(im); }
  $('q').value = ''; autosize(); clearImage();
  var wait = bubble('bot', '<span class="dots"><span></span><span></span><span></span></span>');
  var cat = classify(text, !!img || lastImg);
  if (img) lastImg = img;
  var content = img ? [{ type: 'text', text: text || 'ما الموجود في هذه الصورة؟' }, { type: 'image_url', image_url: { url: img } }] : text;
  var msgs = [{ role: 'system', content: SYSTEM }].concat(convo.slice(-8), [{ role: 'user', content: content }]);
  route(cat, content, msgs, cat === 'vision').then(function (a) {
    convo.push({ role: 'user', content: img ? content : (text || '') }, { role: 'assistant', content: a.text });
    var seen = false; for (var h = convo.length - 1; h >= 0; h--) { if (Array.isArray(convo[h].content)) { if (seen) convo[h] = { role: convo[h].role, content: convo[h].content[0].text }; seen = true; } }
    wait.innerHTML = '<span class="tag">' + esc(CAT[cat]) + ' · ' + esc(PROV[a.p].name) + ' · ' + esc(a.model.replace(/:free$/, '')) + '</span>' + fmt(a.text || 'ما جاش رد. جرّب تاني.');
    refreshUsage();
  }).catch(function (e) { wait.className = 'msg-b bot err'; wait.textContent = errText(e); refreshUsage(); })
    .then(function () { busy = false; $('btnSend').disabled = false; $('chat').scrollTop = $('chat').scrollHeight; });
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


var screens = ['onboard', 'chatScreen', 'toolsScreen', 'keysScreen'];
function go(name) { screens.forEach(function (s) { $(s).hidden = s !== name; }); }
function show() {
  var has = hasAnyKey();
  go(has ? 'chatScreen' : 'onboard');
  $('btnNew').hidden = !has; $('btnKey').hidden = !has; $('btnTools').hidden = !has;
  if (has) refreshUsage(); else $('usage').hidden = true;
}
function showTools(on) { go(on ? 'toolsScreen' : 'chatScreen'); }
var GUIDE = {
  openrouter: { url: 'https://openrouter.ai/keys', host: 'openrouter.ai/keys', limit: '٥٠ رسالة في اليوم و٢٠ في الدقيقة', steps: 'سجّل بجوجل، دوس Create Key، وانسخ المفتاح (بيبدأ بـ sk-or-v1-).' },
  gemini: { url: 'https://aistudio.google.com/apikey', host: 'aistudio.google.com/apikey', limit: 'حد يومي ودقيقة حسب النموذج، بيتجدد منتصف الليل بتوقيت المحيط الهادي', steps: 'سجّل بحساب جوجل، دوس Create API key، وانسخه (بيبدأ بـ AIza).' },
  groq: { url: 'https://console.groq.com/keys', host: 'console.groq.com/keys', limit: 'حدود مجانية لكل نموذج في الدقيقة واليوم، سريع جداً. نص بس، من غير صور', steps: 'سجّل، دوس Create API Key، وانسخه (بيبدأ بـ gsk_).' }
};
function status(p) { var c = getCool()[p], k = getKeys()[p];
  if (!k) return 'مش متصل'; if (!c) return 'شغال ✓';
  return KIND_AR[c.kind] + (c.kind === 'key' ? '' : ' · بيتجدد ' + when(c.until)); }
function renderKeys() {
  var box = $('keyCards'); box.textContent = '';
  ORDER.forEach(function (p) {
    var g = GUIDE[p], k = getKeys()[p], card = document.createElement('div'); card.className = 'kcard';
    var h = document.createElement('div'); h.className = 'khead'; var n = document.createElement('b'); n.textContent = PROV[p].name; var st = document.createElement('span'); st.className = 'kst' + (k ? ' on' : ''); st.textContent = status(p); h.appendChild(n); h.appendChild(st);
    var d = document.createElement('p'); d.className = 'fine'; d.textContent = g.steps + ' الحد المجاني: ' + g.limit + '.';
    var a = document.createElement('a'); a.href = g.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = 'افتح ' + g.host; a.className = 'btn ghost sm';
    var inp = document.createElement('input'); inp.type = 'password'; inp.className = 'field ltr'; inp.placeholder = k ? 'مفتاح محفوظ (الصق جديد للتغيير)' : 'الصق المفتاح هنا'; inp.autocomplete = 'off'; inp.autocapitalize = 'off'; inp.spellcheck = false;
    var m = document.createElement('div'); m.className = 'msg'; m.setAttribute('role', 'status');
    var row = document.createElement('div'); row.className = 'row';
    var sv = document.createElement('button'); sv.type = 'button'; sv.className = 'btn sm'; sv.textContent = 'حفظ';
    sv.onclick = function () { saveKey(p, inp.value.trim(), m, function () { renderKeys(); refreshUsage(); }); };
    row.appendChild(sv);
    if (k) { var rm = document.createElement('button'); rm.type = 'button'; rm.className = 'btn sm ghost danger'; rm.textContent = 'امسح';
      rm.onclick = function () { if (rm.dataset.sure) { setProvKey(p, ''); if (!hasAnyKey()) { show(); } else { renderKeys(); } } else { rm.dataset.sure = 1; rm.textContent = 'أكيد؟ دوس تاني'; } }; row.appendChild(rm); }
    card.appendChild(h); card.appendChild(d); card.appendChild(a); card.appendChild(inp); card.appendChild(m); card.appendChild(row); box.appendChild(card);
  });
}
function saveKey(p, k, msgEl, done) {
  msgEl.className = 'msg';
  var det = detect(k);
  if (!det) { msgEl.textContent = 'المفتاح شكله مش صح. انسخه كامل من صفحة المزود.'; return; }
  if (p && det !== p) { msgEl.textContent = 'ده مفتاح ' + PROV[det].name + ' مش ' + PROV[p].name + '.'; return; }
  p = det; msgEl.textContent = 'بنتأكد من المفتاح…';
  validate(p, k).then(function (ok) {
    if (!ok) { msgEl.textContent = PROV[p].name + ' مارضيش المفتاح. اتأكد إنك نسخته كامل أو اعمل واحد جديد.'; return; }
    if (!setProvKey(p, k)) { msgEl.textContent = 'المتصفح مش مخلّيني أحفظ المفتاح. اقفل التصفح الخاص (Private) وجرّب تاني.'; return; }
    var c = getCool(); delete c[p]; jset(COOL_NAME, c);
    msgEl.className = 'msg ok'; msgEl.textContent = 'اتحفظ ✓'; done && done(); setTimeout(show, 500);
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
  $('keySave').onclick = function () { saveKey(null, $('keyInput').value.trim(), $('keyMsg')); };
  $('keyInput').onkeydown = function (e) { if (e.key === 'Enter') $('keySave').click(); };
  $('btnKey').onclick = function () { renderKeys(); go('keysScreen'); };
  $('keysBack').onclick = function () { show(); };
  var chips = ['اشرحلي الذكاء الاصطناعي ببساطة', 'اكتبلي رسالة اعتذار لصاحبي', 'ازاي أذاكر بفعالية؟'];
  chips.forEach(function (c) { var b = document.createElement('button'); b.type = 'button'; b.className = 'chip'; b.textContent = c; b.onclick = function () { $('q').value = c; send(); }; $('chips').appendChild(b); });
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
