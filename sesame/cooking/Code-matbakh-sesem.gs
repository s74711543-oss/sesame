/*****************************************************************
*  نظام قناة «مطبخ سمسم» — النسخة المستقلة المجانية للأبد
*  --------------------------------------------------------------
*  بيشتغل على Google Apps Script على حسابك: مفيش سيرفر، مفيش اشتراك.
*
*  طريقة التشغيل (مرة واحدة بس):
*   1) الصق الكود ده في مشروع جديد على script.google.com
*   2) فعّل خدمتَي YouTube Data API v3 و YouTube Analytics API من قائمة «الخدمات»
*   3) شغّل دالة  setup  مرة واحدة ووافق على الصلاحيات
*   4) افتح شيت «مطبخ سمسم - التحكم» اللي اتعمل، حط مفتاح Gemini المجاني
*   5) زرار التشغيل/الإيقاف = خانة الاختيار في الشيت. علّمها يشتغل، شيلها يقف.
*
*  ده نسخة لوحدها لقناة الطبخ: شيت لوحده وفولدرات لوحدها، ومش بتلمس نظام عالم سمسم.
*
*  السيستم بيعمل إيه كل يوم لوحده:
*   - يقرا فيديوهات القناة ويعرف إيه اللي نزل
*   - يكتب حلقة وصفة جديدة بالعامية المصرية (مكونات، خطوات، سكريبت، نصيحة)
*   - يكتب العنوان والوصف والهاشتاجات والهوك
*   - يحلل إحصائيات الفيديوهات اللي فاتت ويطلع قائمة «صلّح إيه»
*   - يلاقي فيديو جاهز في فولدر درايف يرفعه ويجدوله قبل النشر بـ 5-6 ساعات
*   - يبعتلك تقرير أسبوعي على الإيميل كل جمعة
*   - لو الحصة المجانية خلصت: يقف ويستنى التجديد، من غير ما يبوظ حاجة
*****************************************************************/

const CFG = {
  CONTROL_SHEET_NAME: 'مطبخ سمسم - التحكم',
  TAB_CONTROL: 'التحكم',
  TAB_NEXT:    'الحلقة الجاية',
  TAB_LEARN:   'إصلاحات من التحليلات',
  TAB_LOG:     'السجل',
  READY_FOLDER: 'مطبخ سمسم - جاهز للنشر',
  DONE_FOLDER:  'مطبخ سمسم - تم النشر',

  GEMINI_MODELS: ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash-latest'],
  GEMINI_DAILY_LIMIT: 200,        // حد أمان تحت حد جوجل المجاني
  YT_QUOTA_BUDGET: 9000,          // نوقف قبل حد يوتيوب اليومي (10000 وحدة)
  UPLOAD_COST: 1600,              // تكلفة رفع الفيديو الواحد
  MIN_HOURS_BEFORE_PUBLISH: 5,    // الرفع قبل النشر بـ 5-6 ساعات
  MAX_VIDEOS_CONTEXT: 15,
  DEFAULT_PUBLISH_HOUR: 11,       // 11 صباحًا بتوقيت القاهرة — قبل الغدا

  // هوية المحتوى: القناة وأسلوب الحلقة
  SERIES_BIBLE: [
    'القناة: «مطبخ سمسم» — أكل بيت مصري بسيط بالعامية المصرية، للست اللي بتطبخ كل يوم (٢٥-٤٥ سنة).',
    'الوعد: وصفة مضمونة بمقادير مظبوطة وتكلفة على قد الإيد، تطلع مظبوطة من أول مرة.',
    'الأسلوب: زي أختك الكبيرة اللي بتطبخ حلو، مش شيف على التلفزيون. جمل قصيرة، صوت هادي، من غير مبالغة.',
    'كل حلقة: طبق واحد + مقادير بالمكيال اللي في البيت + بدائل للمكونات + تكلفة تقريبية بالجنيه + سبب كل خطوة.',
    'ممنوع: أي كلام عن فوايد صحية أو تخسيس أو علاج، أي مبالغة في العنوان، أي مكون غالي أو نادر.',
    'مثال على أسلوب الكلام:',
    'المقدمة: النهاردة بنعمل بشاميل المكرونة، والطريقة دي مش بتكتل خالص.',
    'المكونات: نص كيلو مكرونة، لتر لبن، تلات ملاعق دقيق، معلقتين سمنة، ونص كيلو لحمة مفرومة.',
    'الخطوات: الأول بنسيح الدقيق في السمنة على نار واطية، وبعدين بنضيف اللبن بالراحة مع التقليب.',
    'النصيحة: لو الصلصة تقلت، ضيفي شوية لبن سخن مش بارد.',
    'الخاتمة: جربيها وقوليلي في الكومنتات طلعت إزاي.'
  ].join('\n')
};

/* ================== التثبيت والمفاتيح ================== */

/** شغّلها مرة واحدة. بتعمل الشيت والفولدرات والمؤقتات. */
function setup() {
  const props = PropertiesService.getScriptProperties();
  const email = Session.getEffectiveUser().getEmail();
  if (email) props.setProperty('OWNER_EMAIL', email);

  const ss = getOrCreateControlSheet_();
  getOrCreateFolder_(CFG.READY_FOLDER);
  getOrCreateFolder_(CFG.DONE_FOLDER);

  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('dailyMain').timeBased().everyDays(1).atHour(9).nearMinute(15).create();
  ScriptApp.newTrigger('weeklyReport').timeBased().onWeekDay(ScriptApp.WeekDay.FRIDAY).atHour(10).nearMinute(0).create();

  setStatus_('اتثبت بنجاح. حط مفتاح Gemini في الشيت وفعّل خانة التشغيل.');
  log_('SETUP', 'تم التثبيت: الشيت والفولدرات والمؤقتات اليومية والأسبوعية جاهزة.');
  SpreadsheetApp.openById(ss.getId());
}

/** تشغيل السيستم من المحرر (أو من الشيت بالخانة). */
function شغل_السيستم() { setSwitch_(true); }
/** إيقاف السيستم. */
function وقف_السيستم() { setSwitch_(false); }

/** زرار التشغيل/الإيقاف */
function setSwitch_(on) {
  const ss = getControlSheet_();
  if (!ss) throw new Error('شغّل setup الأول');
  ss.getSheetByName(CFG.TAB_CONTROL).getRange('B2').setValue(on);
  setStatus_(on ? 'شغال' : 'واقف');
  log_('SWITCH', on ? 'اتشغّل' : 'اتوقف');
}

/* ================== التشغيل اليومي ================== */

function dailyMain() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  try {
    const ctx = getContext_();
    if (!ctx) return; // الشيت مش موجود أو السويتش مقفول — سكوت
    resetCountersIfNewDay_();

    // ١) التعلم من تحليلات الفيديوهات اللي فاتت
    let learnText = getProp_('LAST_LEARN', '');
    try {
      learnText = learnFromAnalytics_(ctx) || learnText;
    } catch (e) { handleStepError_('التحليلات', e); }

    // ٢) كتابة الحلقة الجاية (سكريبت + عنوان + وصف + هاشتاجات + هوك)
    try {
      writeNextEpisode_(ctx, learnText);
    } catch (e) { handleStepError_('كتابة الحلقة', e); }

    // ٣) رفع وجدولة أي فيديو جاهز في فولدر درايف
    try {
      uploadReadyVideos_(ctx);
    } catch (e) { handleStepError_('الرفع', e); }

    setStatus_('آخر تشغيل تمام: ' + new Date().toLocaleString('ar-EG'));
  } finally {
    lock.releaseLock();
  }
}

/* ================== ١) التعلم من التحليلات ================== */

function learnFromAnalytics_(ctx) {
  const videos = getRecentVideos_(ctx);
  if (!videos.length) {
    const msg = 'القناة لسه مفيهاش فيديوهات. هنشتغل بأسلوب السلسلة لحد ما تنزل أول فيديوهات.';
    writeLearnTab_(msg, '');
    return msg;
  }

  let table = [];
  let retentionNote = '';
  if (ytQuotaOk_(50)) {
    try {
      const end = todayStr_();
      const start = daysAgoStr_(28);
      const res = YouTubeAnalytics.Reports.query('channel==MINE', start, end,
        'views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,likes,comments,shares',
        { dimensions: 'video', sort: '-views', maxResults: CFG.MAX_VIDEOS_CONTEXT });
      addYtUnits_(10);
      table = res.rows || [];

      // منحنى الاحتفاظ بالمشاهدين لأنجح فيديو: فين بيسيبوه؟
      if (table.length) {
        const topId = String(table[0][0]);
        const ret = YouTubeAnalytics.Reports.query('channel==MINE', start, end,
          'audienceWatchRatio,relativeRetentionPerformance',
          { dimensions: 'elapsedVideoTimeRatio', filters: 'video==' + topId, sort: 'elapsedVideoTimeRatio' });
        addYtUnits_(10);
        retentionNote = describeRetention_(ret.rows || []);
      }
    } catch (e) {
      if (isQuotaError_(e)) { stopForQuota_('حصة يوتيوب المجانية خلصت النهارده — هنكمّل بكرة.'); throw e; }
      retentionNote = '(التحليلات مش متاحة بعد — طبيعي لو القناة جديدة)';
    }
  }

  const numbered = videos.map((v, i) => (i + 1) + '. ' + v.title).join('\n');
  const statsText = table.length
    ? table.map(r => 'فيديو ' + r[0] + ': مشاهدات=' + r[1] + '، دقائق مشاهدة=' + r[2] +
        '، متوسط مدة المشاهدة=' + Math.round(r[3]) + ' ثانية، نسبة إكمال=' + Math.round(r[4]) +
        '%، لايكات=' + r[5] + '، تعليقات=' + r[6]).join('\n')
    : '(مفيش بيانات كفاية بعد)';

  const prompt = [
    'أنت مدير محتوى قناة طبخ مصرية. دي قائمة أحدث فيديوهات القناة:',
    numbered,
    '',
    'ودي إحصائيات آخر ٢٨ يوم لكل فيديو:',
    statsText,
    '',
    retentionNote ? 'ملاحظة عن الاحتفاظ بالمشاهدين: ' + retentionNote : '',
    '',
    'اكتب بالعامية المصرية قائمة قصيرة (٣-٥ نقاط) اسمها «صلّح إيه في الحلقة الجاية»:',
    'فين المشاهدين بيسيبوا الفيديو، إيه اللي مسكهم لحد الآخر، إمتى اللايكات بتيجي، وإيه القرار العملي الواحد في كل نقطة.',
    'لو مفيش بيانات، اكتب إننا لسه بنجمع بيانات وهنطبق قواعد قنوات الطبخ الأساسية (هوك في أول ٣ ثواني، الطبق النهائي يبان بدري، اسم الطبق في العنوان، الشورت ٣٠-٤٥ ثانية).'
  ].join('\n');

  const out = gemini_(ctx, prompt, false);
  if (!out) return null;
  writeLearnTab_(out, retentionNote);
  setProp_('LAST_LEARN', out);
  return out;
}

function describeRetention_(rows) {
  if (!rows || rows.length < 3) return '';
  let worstDrop = 0, worstAt = 0;
  for (let i = 1; i < rows.length; i++) {
    const drop = Number(rows[i - 1][1]) - Number(rows[i][1]);
    if (drop > worstDrop) { worstDrop = drop; worstAt = Number(rows[i][0]); }
  }
  const pct = Math.round(worstAt * 100);
  const avgRatio = rows.reduce((s, r) => s + Number(r[1]), 0) / rows.length;
  return 'أكبر نزول في المشاهدة عند ' + pct + '% من الفيديو (نزل ' + Math.round(worstDrop * 100) +
    ' نقطة). متوسط الاحتفاظ على طول الفيديو ' + Math.round(avgRatio * 100) + '%.';
}

/* ================== ٢) كتابة الحلقة الجاية ================== */

function writeNextEpisode_(ctx, learnText) {
  const videos = getRecentVideos_(ctx);
  const epNum = Number(getProp_('EPISODE_NUM', '1'));
  const prevTitles = videos.length
    ? videos.map(v => '- ' + v.title).join('\n')
    : '(لسه مفيش فيديوهات منشورة — دي أول حلقة)';

  const prompt = [
    'أنت كاتب سكريبت لقناة طبخ مصرية. هوية القناة والأسلوب:',
    CFG.SERIES_BIBLE,
    '',
    'الحلقات المنشورة (ماتكررش نفس الطبق):',
    prevTitles,
    '',
    'دروس متعلمة من التحليلات لازم تراعيها:',
    learnText || '(لسه مفيش)',
    '',
    'المطلوب: اكتب حلقة جديدة رقم ' + epNum + ' — وصفة مصرية بيتية واحدة.',
    'ارجع JSON بالشكل ده بالظبط (من غير أي كلام زيادة):',
    '{',
    '  "episode_title": "اسم الحلقة/الطبق",',
    '  "video_title": "عنوان يوتيوب طبيعي فيه فايدة واضحة",',
    '  "hook": "جملة أول ٣ ثواني",',
    '  "serves": "لكام شخص",',
    '  "time": "الوقت التقريبي للتحضير",',
    '  "ingredients": ["المكون بالكمية", "..."],',
    '  "steps": ["الخطوة بالترتيب", "..."],',
    '  "tip": "النصيحة اللي بتفرق",',
    '  "description": "وصف الفيديو: سطرين عن الطبق + الوصفة مختصرة + جملة اشتراك",',
    '  "hashtags": ["#مطبخ_سمسم", "..."],',
    '  "script": [{"speaker": "الهوك", "line": "..."}, {"speaker": "المقدمة", "line": "..."}, {"speaker": "المكونات", "line": "..."}, {"speaker": "الخطوات", "line": "..."}, {"speaker": "النصيحة", "line": "..."}, {"speaker": "الخاتمة", "line": "..."}]',
    '}',
    'السكريبت بالعامية المصرية، جمل قصيرة زي الكلام الطبيعي، وأجزاؤه الستة بالترتيب.',
    'المكونات بالكميات (كوب، معلقة، جرام، كيلو) على قد ٤ أشخاص.',
    'ممنوع: أي كلام عن فوايد صحية أو تخسيس أو علاج، أي مبالغة، أي مكون غالي أو نادر.'
  ].join('\n');

  const data = gemini_(ctx, prompt, true);
  if (!data) return;

  const ss = ctx.ss;
  const tab = ss.getSheetByName(CFG.TAB_NEXT);
  tab.clear();
  tab.getRange('A1').setValue('الحلقة ' + epNum + ': ' + (data.episode_title || '')).setFontWeight('bold').setFontSize(13);
  tab.getRange('A2').setValue('اتكتبت: ' + new Date().toLocaleString('ar-EG') + ' — ' + (data.serves || '') + ' — ' + (data.time || ''));
  const rows = [
    ['عنوان الفيديو', data.video_title || ''],
    ['الهوك (أول ٣ ثواني)', data.hook || ''],
    ['الوصف', data.description || ''],
    ['الهاشتاجات', (data.hashtags || []).join(' ')],
    ['النصيحة اللي بتفرق', data.tip || ''],
    ['', ''],
    ['المكونات', ''],
    ['', '']
  ];
  (data.ingredients || []).forEach(i => rows.push(['-', i]));
  rows.push(['', '']);
  rows.push(['الخطوات', '']);
  (data.steps || []).forEach((s, idx) => rows.push([String(idx + 1) + '.', s]));
  rows.push(['', '']);
  rows.push(['السكريبت', '']);
  (data.script || []).forEach(l => rows.push([l.speaker + ':', l.line]));
  rows.push(['', '']);
  rows.push(['اترفع؟', 'لا']);
  tab.getRange(3, 1, rows.length, 2).setValues(rows);
  tab.setColumnWidth(1, 140);
  tab.setColumnWidth(2, 600);

  setProp_('EPISODE_NUM', String(epNum + 1));
  setProp_('PENDING_META', JSON.stringify({
    episode: epNum,
    title: data.video_title || data.episode_title || ('حلقة ' + epNum),
    description: (data.description || '') + '\n\n' + (data.hashtags || []).join(' '),
    tags: (data.hashtags || []).map(h => String(h).replace(/^#/, ''))
  }));
  log_('EPISODE', 'اتكتبت الحلقة ' + epNum + ': ' + (data.episode_title || ''));
}

/* ================== ٣) الرفع والجدولة ================== */

function uploadReadyVideos_(ctx) {
  const folder = getFolder_(CFG.READY_FOLDER);
  if (!folder) return;
  const files = folder.getFiles();
  let target = null;
  while (files.hasNext()) {
    const f = files.next();
    const mt = String(f.getMimeType());
    if (mt.indexOf('video/') === 0 || /\.(mp4|mov|webm|mkv)$/i.test(f.getName())) {
      if (!target || f.getDateCreated() < target.getDateCreated()) target = f;
    }
  }
  if (!target) return; // مفيش فيديو جاهز — عادي

  if (!ytQuotaOk_(CFG.UPLOAD_COST)) {
    stopForQuota_('حصة يوتيوب اليومية مش كفاية للرفع — الفيديو هيتنرفع أول ما تتجدد.');
    return;
  }

  // الميتاداتا: من آخر حلقة اتكتبت، أو نولّدها من اسم الملف
  let meta = null;
  const pending = getProp_('PENDING_META', '');
  if (pending) { try { meta = JSON.parse(pending); } catch (e) { meta = null; } }
  if (!meta) {
    meta = gemini_(ctx, [
      'اكتب ميتاداتا يوتيوب لفيديو طبخ من قناة «مطبخ سمسم». اسم الملف: ' + target.getName(),
      CFG.SERIES_BIBLE,
      'ارجع JSON: {"title":"...","description":"...","tags":["..."]} بالعامية المصرية، من غير أي كلام زيادة.'
    ].join('\n'), true) || { title: target.getName().replace(/\.[^.]+$/, ''), description: '', tags: ['مطبخ سمسم', 'طبخ', 'وصفات'] };
  }

  const mine = YouTube.Channels.list('snippet', { mine: true });
  addYtUnits_(1);
  if (!channelOk_(ctx, (mine.items || [])[0])) {
    setStatus_('واقف: الفيديو مستني في فولدر «جاهز للنشر»، والقناة مش مطابقة — مش هرفع حاجة.');
    return;
  }

  const publishAt = computePublishAt_(ctx.publishHour);
  const resource = {
    snippet: {
      title: meta.title,
      description: meta.description,
      tags: meta.tags,
      categoryId: '26',
      defaultLanguage: 'ar',
      defaultAudioLanguage: 'ar'
    },
    status: {
      privacyStatus: 'private',
      publishAt: publishAt.toISOString(),
      selfDeclaredMadeForKids: false
    }
  };

  const video = YouTube.Videos.insert(resource, 'snippet,status', target.getBlob());
  addYtUnits_(CFG.UPLOAD_COST);

  const done = getOrCreateFolder_(CFG.DONE_FOLDER);
  target.moveTo(done);
  setProp_('PENDING_META', '');

  const link = 'https://www.youtube.com/watch?v=' + video.id;
  log_('UPLOAD', 'اترفع «' + meta.title + '» وهينزل ' + publishAt.toLocaleString('ar-EG') + ' — ' + link);
  setStatus_('اترفع فيديو وهينزل ' + publishAt.toLocaleString('ar-EG'));
  sendMail_(ctx, '✅ فيديو جديد على مطبخ سمسم',
    'الفيديو «' + meta.title + '» اترفع على القناة وهينزل لوحده الساعة ' +
    publishAt.toLocaleString('ar-EG') + '.\n\nاللينك: ' + link +
    '\n\nلو عايز تغير حاجة قبل النشر: تقدر تعدله من تطبيق YouTube Studio.');
}

function computePublishAt_(hour) {
  const now = new Date();
  const candidate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, 0, 0, 0);
  const minGap = CFG.MIN_HOURS_BEFORE_PUBLISH * 3600 * 1000;
  if (candidate.getTime() - now.getTime() < minGap) {
    candidate.setDate(candidate.getDate() + 1);
  }
  return candidate;
}

/* ================== التقرير الأسبوعي ================== */

function weeklyReport() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  try {
    const ctx = getContext_(true);
    if (!ctx) return;

    let stats = null;
    if (ytQuotaOk_(20)) {
      try {
        const res = YouTubeAnalytics.Reports.query('channel==MINE', daysAgoStr_(7), todayStr_(),
          'views,estimatedMinutesWatched,averageViewDuration,likes,comments,shares,subscribersGained,subscribersLost', {});
        addYtUnits_(10);
        stats = (res.rows && res.rows[0]) || null;
      } catch (e) { stats = null; }
    }

    const videos = getRecentVideos_(ctx).slice(0, 5);
    const prompt = [
      'اكتب تقرير أسبوعي ودود بالعامية المصرية لصاحب قناة طبخ مصرية اسمها «مطبخ سمسم» (أكل بيت للستات).',
      stats
        ? 'إحصائيات آخر ٧ أيام: مشاهدات=' + stats[0] + '، دقائق مشاهدة=' + stats[1] +
          '، متوسط مدة المشاهدة=' + Math.round(stats[2]) + ' ثانية، لايكات=' + stats[3] +
          '، تعليقات=' + stats[4] + '، مشاركات=' + stats[5] + '، مشتركين جداد=' + stats[6] + '، خسرنا=' + stats[7]
        : '(القناة لسه جديدة ومفيش أرقام كفاية — طمّنه إن ده طبيعي في الأول).',
      'أحدث الفيديوهات: ' + (videos.map(v => v.title).join(' | ') || 'لسه مفيش'),
      '',
      'التقرير: ٣ جمل حصل إيه، ٣ نقط نعمل إيه الأسبوع الجاي، وجملة تشجيع في الآخر.'
    ].join('\n');

    const body = gemini_(ctx, prompt, false) || 'التقرير الأسبوعي: القناة شغالة، والتفاصيل في الشيت.';
    sendMail_(ctx, '📊 تقرير مطبخ سمسم الأسبوعي', body);
    log_('WEEKLY', 'اتبعت التقرير الأسبوعي.');
  } finally {
    lock.releaseLock();
  }
}

/* ================== حماية: نتأكد إننا على القناة الصح ================== */

function normAr_(s) {
  return String(s || '')
    .replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627')
    .replace(/\u0649/g, '\u064A')
    .replace(/\u0629/g, '\u0647')
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[\u00AB\u00BB"']/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

/** بترجع true بس لو القناة اللي الحساب شايفها هي قناة الطبخ. لو مش مطابقة، بنقف ومش بنرفع حاجة. */
function channelOk_(ctx, item) {
  if (!item) {
    log_('CHANNEL', 'مش قادر أقرا بيانات القناة.');
    setStatus_('واقف: مش قادر أقرا القناة.');
    return false;
  }
  const name = (item.snippet && item.snippet.title) || '';
  const want = normAr_((ctx && ctx.expectedChannel) || 'مطبخ سمسم');
  const ok = normAr_(name).indexOf(want) >= 0;
  if (!ok) {
    log_('CHANNEL', 'القناة اللي شايفها: «' + name + '» (' + item.id + ') — مش مطابقة.');
    setStatus_('واقف: السيستم شايف قناة «' + name + '» مش مطبخ سمسم — مش هرفع حاجة.');
  } else {
    setProp_('SEEN_CHANNEL', name + ' (' + item.id + ')');
  }
  return ok;
}

/* ================== يوتيوب ================== */

function getRecentVideos_(ctx) {
  try {
    if (!ytQuotaOk_(10)) return [];
    const ch = YouTube.Channels.list('snippet,contentDetails', { mine: true });
    addYtUnits_(1);
    if (!ch.items || !ch.items.length) return [];
    if (!channelOk_(ctx, ch.items[0])) return [];
    const uploads = ch.items[0].contentDetails.relatedPlaylists.uploads;
    const pl = YouTube.PlaylistItems.list('snippet', { playlistId: uploads, maxResults: CFG.MAX_VIDEOS_CONTEXT });
    addYtUnits_(1);
    return (pl.items || []).map(it => ({
      id: it.snippet.resourceId.videoId,
      title: it.snippet.title,
      published: it.snippet.publishedAt
    }));
  } catch (e) {
    log_('ERROR', 'قراءة الفيديوهات: ' + e);
    return [];
  }
}

/* ================== Gemini (مجاني) ================== */

function gemini_(ctx, prompt, asJson) {
  let count = Number(getProp_('GEMINI_COUNT', '0'));
  if (count >= CFG.GEMINI_DAILY_LIMIT) {
    stopForQuota_('حصة Gemini المجانية خلصت النهارده — السيستم مستني تجديد بكرة.');
    return null;
  }
  if (!ctx.apiKey) {
    stopForQuota_('مفتاح Gemini مش موجود في الشيت. هاته مجانًا من aistudio.google.com');
    return null;
  }

  for (let m = 0; m < CFG.GEMINI_MODELS.length; m++) {
    const model = CFG.GEMINI_MODELS[m];
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent?key=' + ctx.apiKey;
    const payload = {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.9, maxOutputTokens: 4096 }
    };
    if (asJson) payload.generationConfig.responseMimeType = 'application/json';

    let resp;
    try {
      resp = UrlFetchApp.fetch(url, {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify(payload),
        muteHttpExceptions: true
      });
    } catch (e) { continue; }

    const code = resp.getResponseCode();
    setProp_('GEMINI_COUNT', String(++count));

    if (code === 200) {
      const body = JSON.parse(resp.getContentText());
      const text = (((body.candidates || [])[0] || {}).content || {}).parts
        .map(p => p.text || '').join('').trim();
      if (!text) return null;
      if (asJson) {
        try { return JSON.parse(extractJson_(text)); }
        catch (e) { log_('ERROR', 'JSON من Gemini مش مفهوم'); return null; }
      }
      return text;
    }
    if (code === 429) {
      setProp_('GEMINI_COUNT', String(CFG.GEMINI_DAILY_LIMIT));
      stopForQuota_('Gemini قال الحد المجاني خلص النهارده — هنكمّل بكرة.');
      return null;
    }
    // 400/404: جرّب الموديل اللي بعده
  }
  stopForQuota_('مفيش موديل Gemini مجاني رد — هنحاول بكرة.');
  return null;
}

function extractJson_(text) {
  const s = text.indexOf('{');
  const e = text.lastIndexOf('}');
  if (s === -1 || e === -1 || e <= s) throw new Error('no json');
  return text.substring(s, e + 1);
}

/* ================== الشيت والفولدرات ================== */

function getContext_(ignoreSwitch) {
  const ss = getControlSheet_();
  if (!ss) { log_('ERROR', 'شيت التحكم مش موجود — شغّل setup'); return null; }
  const tab = ss.getSheetByName(CFG.TAB_CONTROL);
  const on = tab.getRange('B2').getValue() === true || tab.getRange('B2').getValue() === 'TRUE';
  if (!on && !ignoreSwitch) { setStatus_('واقف'); return null; }
  return {
    ss: ss,
    apiKey: String(tab.getRange('B3').getValue() || '').trim(),
    publishHour: Number(tab.getRange('B4').getValue()) || CFG.DEFAULT_PUBLISH_HOUR,
    email: String(tab.getRange('B5').getValue() || '').trim() || getProp_('OWNER_EMAIL', ''),
    expectedChannel: String(tab.getRange('B6').getValue() || '').trim() || 'مطبخ سمسم'
  };
}

function getOrCreateControlSheet_() {
  const props = PropertiesService.getScriptProperties();
  const saved = props.getProperty('SHEET_ID');
  if (saved) { try { return SpreadsheetApp.openById(saved); } catch (e) {} }

  const it = DriveApp.getFilesByName(CFG.CONTROL_SHEET_NAME);
  let ss = null;
  while (it.hasNext()) {
    const f = it.next();
    if (f.getMimeType() === MimeType.GOOGLE_SHEETS) { ss = SpreadsheetApp.openById(f.getId()); break; }
  }
  if (!ss) {
    ss = SpreadsheetApp.create(CFG.CONTROL_SHEET_NAME);
    const c = ss.getSheets()[0].setName(CFG.TAB_CONTROL);
    c.getRange('A1').setValue('لوحة تحكم مطبخ سمسم').setFontWeight('bold').setFontSize(14);
    const rows = [
      ['التشغيل (علّم = شغال)', true],
      ['مفتاح Gemini المجاني', ''],
      ['ساعة النشر (بتوقيت القاهرة)', CFG.DEFAULT_PUBLISH_HOUR],
      ['الإيميل اللي توصله التقارير', Session.getEffectiveUser().getEmail()],
      ['اسم القناة المطلوب', 'مطبخ سمسم'],
      ['الحالة', 'لسه متثبت']
    ];
    c.getRange(2, 1, rows.length, 2).setValues(rows);
    c.getRange('B2').insertCheckboxes();
    c.setColumnWidth(1, 220);
    c.setColumnWidth(2, 420);
    ss.insertSheet(CFG.TAB_NEXT);
    ss.insertSheet(CFG.TAB_LEARN);
    ss.insertSheet(CFG.TAB_LOG).getRange('A1:C1').setValues([['الوقت', 'النوع', 'التفاصيل']]).setFontWeight('bold');
  }
  props.setProperty('SHEET_ID', ss.getId());
  return ss;
}

function getControlSheet_() {
  try { return getOrCreateControlSheet_(); } catch (e) { return null; }
}

function getFolder_(name) {
  const it = DriveApp.getFoldersByName(name);
  return it.hasNext() ? it.next() : null;
}

function getOrCreateFolder_(name) {
  return getFolder_(name) || DriveApp.createFolder(name);
}

function writeLearnTab_(text, retentionNote) {
  const ss = getControlSheet_();
  if (!ss) return;
  const tab = ss.getSheetByName(CFG.TAB_LEARN);
  tab.clear();
  tab.getRange('A1').setValue('صلّح إيه في الحلقة الجاية — ' + new Date().toLocaleString('ar-EG')).setFontWeight('bold').setFontSize(13);
  tab.getRange('A2').setValue(text);
  tab.getRange('A2').setWrap(true);
  tab.setColumnWidth(1, 700);
  if (retentionNote) tab.getRange('A4').setValue('تفاصيل الاحتفاظ: ' + retentionNote);
}

/* ================== عدادات الحصة المجانية ================== */

function resetCountersIfNewDay_() {
  const today = todayStr_();
  if (getProp_('GEMINI_DAY', '') !== today) { setProp_('GEMINI_DAY', today); setProp_('GEMINI_COUNT', '0'); }
  if (getProp_('YT_DAY', '') !== today) { setProp_('YT_DAY', today); setProp_('YT_COUNT', '0'); }
}

function ytQuotaOk_(needed) {
  return Number(getProp_('YT_COUNT', '0')) + needed <= CFG.YT_QUOTA_BUDGET;
}

function addYtUnits_(n) {
  setProp_('YT_COUNT', String(Number(getProp_('YT_COUNT', '0')) + n));
}

function isQuotaError_(e) {
  return /quota|limit exceeded|403|429/i.test(String(e));
}

function stopForQuota_(msg) {
  setStatus_('واقف مؤقتًا: ' + msg);
  log_('QUOTA', msg);
}

function handleStepError_(step, e) {
  const msg = String(e);
  log_('ERROR', step + ': ' + msg);
  if (isQuotaError_(msg)) stopForQuota_(step + ': الحصة خلصت — هنحاول بكرة.');
  else setStatus_(step + ': في مشكلة، هنحاول تاني بكرة.');
}

/* ================== أدوات صغيرة ================== */

function setStatus_(msg) {
  const ss = getControlSheet_();
  if (ss) ss.getSheetByName(CFG.TAB_CONTROL).getRange('B7').setValue(msg);
}

function log_(type, details) {
  const ss = getControlSheet_();
  if (!ss) return;
  const tab = ss.getSheetByName(CFG.TAB_LOG);
  if (tab) tab.appendRow([new Date().toLocaleString('ar-EG'), type, details]);
}

function sendMail_(ctx, subject, body) {
  const to = ctx.email || getProp_('OWNER_EMAIL', '');
  if (to) GmailApp.sendEmail(to, subject, body);
}

function todayStr_() {
  return Utilities.formatDate(new Date(), 'Africa/Cairo', 'yyyy-MM-dd');
}

function daysAgoStr_(n) {
  return Utilities.formatDate(new Date(Date.now() - n * 86400000), 'Africa/Cairo', 'yyyy-MM-dd');
}

function getProp_(k, d) {
  const v = PropertiesService.getScriptProperties().getProperty(k);
  return v === null ? d : v;
}

function setProp_(k, v) {
  PropertiesService.getScriptProperties().setProperty(k, v);
}
