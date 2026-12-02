# TEST-REPORT — Round 17 section (DRAFT — fill the placeholders after the runs)

Append the EN section to `TEST-REPORT.md` and the AR section to
`TEST-REPORT-AR.md` (root + in-project copies, in sync), replacing every
`[FILL AFTER RUN]` placeholder with the measured value. Do NOT append
until the build + tests have actually run.

## EN

## Round 17 (2026-12-01) — upload resilience + token diagnostic

Cause (proven 2026-12-01 ~22:47 CET): the user retried the 236-file Azr
upload and EVERY file failed with "Failed to fetch". That is a NETWORK
failure (fetch threw, no HTTP response) — NOT a token failure (token
errors are 401/404 and show ONE line naming the repo). The batch is 236
files / ~35 MB total (Azr-0.1.10: 274 files, incl. 7.8 MB PNGs → ~10 MB
base64 blob POSTs), all-or-nothing with NO retry — one network hiccup on
the phone killed everything — and the UploadCentre catch then stamped
the one batch-level failure onto all 236 lines.

Changes (`src/github.js`, `src/components/UploadCentre.jsx`,
`src/App.jsx`, `src/components/Account.jsx`, `src/i18n.js`):

1. **Per-request retry with backoff**: transient failures only —
   network errors (`fetch` threw / `TypeError`), 429, 5xx. 3 attempts
   per request (700ms, 1400ms, 2800ms). Only the FAILED request is
   retried, never the whole batch. 401/403/404/409/422 are final and
   still fail fast (401 aborts before any blob, as in round 14).
   Pre-flight reads are retried too.
2. **Resume**: blob SHAs already created are reused; a retried blob
   POST is just that one file again.
3. **Per-file failure reporting**: a file fails only if ITS OWN request
   fails after retries. A batch-level failure (pre-flight auth, commit,
   ref move) is ONE line naming the repo, with the message naming the
   request that died (method + path + payload size, attempts).
4. **Smaller blast radius**: tree-batch payload cap 10 MiB → 5 MiB;
   binaries over 1 MiB upload ONE AT A TIME, largest first; a single
   file over 25 MiB fails ALONE with a line naming it and its size, and
   the rest publish. Partial success: published files leave the review,
   failed files stay staged for a retry of just them.
5. **One commit + one ref move** for the successful set, unchanged.
6. **Token diagnostic**: the Account screen shows the stored token's
   last 4 characters only (e.g. `ghp_…10zM`), real mode only; the full
   token is never rendered, logged, or stored anywhere. `doLogin`
   re-reads localStorage after saving and refuses the login if the
   saved value differs from what was pasted.
7. **i18n**: 5 new keys, EN + AR (`tokenInUse`, `tokenSaveFailed`,
   `networkFailed`, `fileTooLarge`, `publishPartial`); EN/AR key sets
   identical (checked by test17 T10).
8. **ROOT CAUSE FIX — stale session-restore clobbering a fresh login
   (`src/App.jsx`)**: the mount effect's `getUser(oldToken)` promise
   had no staleness guard. If it resolved AFTER the user logged out
   and back in with a NEW token, it called `enterApp` with the OLD
   token and silently replaced the fresh login — reads still work
   while every write fails with a misleading "cannot write" error
   (this matches the 2026-12-01 ~23:52 CET live test exactly: a token
   proven write-capable outside the app still 404'd on writes inside
   it). Its `.catch` branch had the same flaw: a stale failure would
   DELETE the fresh login's token from localStorage and kick the user
   back to the login screen. The fix: the restore only honours its
   resolution while localStorage still holds exactly the token it
   validated; otherwise it is ignored. The full token-flow audit found
   no other token source: every write call-site (`commitDelete`,
   `publishFilesBulk`, `putFile`, `deleteRepo`, `patchVisibility`,
   `getDeletePlan`, `classifyPending`) uses the state token prop, and
   no code reads the token from storage except `doLogin`/restore.
   Proven by new headless Scenario D in verify17 (6 checks): with the
   fix reverted, D fails exactly as predicted (Account shows the OLD
   last-4; the stale reject wipes localStorage and kicks to login);
   with the fix, D passes 6/6.

Verification (mocked GitHub only — no real token, no live deploy):

| Check | Result |
| --- | --- |
| `npm run build` (Vite production build) | PASS — bundle index-D8kitr1N.js, 53 modules, 468.52 kB |
| `node test17.mjs` (mocked GitHub) | 37 PASS, 0 FAIL — blob retry, tree 500 retry, oversized-alone, 401 fail-fast with 0 blobs, blob-exhausted per-file line, batch isolation, no re-upload of succeeded blobs, 429 retry, commit 502 retry, i18n parity, helper behaviour |
| `node verify17.mjs` (headless, mocked GitHub) | 25 PASS, 0 FAIL — retry in the real UI, Account last-4 only + full token absent, oversized-alone in the UI, bundle strings, plus 6 new Scenario D checks (stale session-restore resolving or rejecting late cannot clobber a fresh login or wipe its token) |
| Emoji scan | 0 pictographic emoji in src/ (typographic arrows →/← only) |
| ZIP rebuilt (`github-manager.zip`, 46 files) | 231,284 bytes, bundle index-D8kitr1N.js |

Test-harness fixes (not app behaviour): test17's binary fixtures now
use invalid-UTF-8 bytes — plain-ASCII "binary" fixtures are classified
as text (inline) by design and never exercised the blob path; verify17's
mock no longer lets the commit-list handler swallow POST /git/commits
(it now matches GET only) and uses the correct Playwright header API
(`request().headers()`).

NOT live-tested: no live Heroku deploy, no real phone test, no real
token upload, no real 236-file upload from the phone. The user must
still log out and log in with the tested token INSIDE the Telegram Mini
App itself — the Account screen's last-4 display will then confirm
which token the app actually holds.

## AR

## الجولة 17 (2026-12-01) — مرونة الرفع + تشخيص التوكن

السبب (مثبت 2026-12-01 ~22:47 CET): أعادت المستخدمة محاولة رفع 236
ملفاً من Azr وفشل كل ملف برسالة "Failed to fetch". هذا فشل في الشبكة
(طلب fetch رمى خطأ، بلا أي رد HTTP) — وليس فشل توكن (أخطاء التوكن هي
401/404 وتظهر في سطر واحد يسمّي المستودع). الدفعة 236 ملفاً / ~35 م.ب.
إجمالاً (Azr-0.1.10: 274 ملفاً، منها صور PNG بحجم 7.8 م.ب. ← طلبات blob
بحجم ~10 م.ب. بصيغة base64)، كل شيء أو لا شيء وبلا إعادة محاولة — أي
تعثّر واحد في شبكة الهاتف يقتل كل شيء — ثم قام معالج الأخطاء في
UploadCentre بختم فشل الدفعة الواحد على كل الأسطر الـ236.

التغييرات (`src/github.js`، `src/components/UploadCentre.jsx`،
`src/App.jsx`، `src/components/Account.jsx`، `src/i18n.js`):

1. **إعادة المحاولة لكل طلب مع تأخير متزايد**: للأخطاء العابرة فقط —
   أخطاء الشبكة (`fetch` رمى خطأ / `TypeError`)، 429، 5xx. 3 محاولات
   لكل طلب (700ms، 1400ms، 2800ms). يُعاد فقط الطلب الذي فشل، وليس
   الدفعة كلها. أخطاء 401/403/404/409/422 نهائية وتفشل فوراً (401 يوقف
   كل شيء قبل أي blob، كما في الجولة 14). قراءات ما قبل النشر تُعاد
   أيضاً.
2. **الاستئناف**: يُعاد استخدام SHAs للـ blobs التي أُنشئت بالفعل؛
   إعادة إرسال blob هي لذلك الملف وحده.
3. **الإبلاغ عن الفشل لكل ملف**: لا يفشل ملف إلا إذا فشل طلبه الخاص
   بعد إعادة المحاولات. فشل مستوى الدفعة (مصادقة ما قبل النشر،
   الالتزام، نقل المرجع) سطر واحد يسمّي المستودع، ورسالته تسمّي الطلب
   الذي مات (الطريقة + المسار + حجم الحمولة، عدد المحاولات).
4. **تصغير نطاق الضرر**: حد حمولة دفعة الشجرة 10 م.ب. ← 5 م.ب.؛
   الملفات الثنائية فوق 1 م.ب. تُرفع واحداً تلو الآخر، الأكبر أولاً؛
   ملف واحد فوق 25 م.ب. يفشل وحده مع سطر يسمّيه وحجمه، والباقي يُنشر.
   النجاح الجزئي: الملفات المنشورة تغادر المراجعة، والفاشلة تبقى
   جاهزة لإعادة محاولة وحدها.
5. **التزام واحد + نقل مرجع واحد** للمجموعة الناجحة، بلا تغيير.
6. **تشخيص التوكن**: شاشة الحساب تعرض آخر 4 أحرف فقط من التوكن
   المحفوظ (مثلاً `ghp_…10zM`)، في الوضع الحقيقي فقط؛ لا يُعرض التوكن
   الكامل ولا يُسجَّل ولا يُحفظ في أي مكان. `doLogin` يعيد قراءة
   localStorage بعد الحفظ ويرفض الدخول إذا اختلفت القيمة المحفوظة
   عما أُدخل.
7. **الترجمة**: 5 مفاتيح جديدة، إنجليزي + عربي (`tokenInUse`،
   `tokenSaveFailed`، `networkFailed`، `fileTooLarge`،
   `publishPartial`)؛ مجموعتا المفاتيح متطابقتان (يفحصها test17 T10).
8. **إصلاح السبب الجذري — استعادة جلسة قديمة تستبدل دخولاً جديداً
   (`src/App.jsx`)**: وعد `getUser(التوكن القديم)` في تأثير التحميل
   لم يكن عليه أي حارس ضد القدم. إذا حُلّ بعد أن خرجت المستخدمة
   ودخلت بتوكن جديد، كان يستدعي `enterApp` بالتوكن القديم ويستبدل
   الدخول الجديد بصمت — القراءة تستمر بينما كل كتابة تفشل بخطأ
   "لا يمكن الكتابة" المضلل (وهذا يطابق تماماً اختبار 2026-12-01
   ~23:52 CET الحي: توكن ثبتت قدرته على الكتابة خارج التطبيق ما زال
   يعطي 404 على الكتابة داخله). فرع `.catch` فيه كان به نفس العيب:
   فشل قديم كان يحذف توكن الدخول الجديد من localStorage ويعيد
   المستخدمة إلى شاشة الدخول. الإصلاح: لا تُحترم نتيجة الاستعادة إلا
   ما دام localStorage يحمل بالضبط التوكن الذي تم التحقق منه، وإلا
   تُتجاهل. تدقيق مسار التوكن الكامل لم يجد أي مصدر توكن آخر: كل
   مواقع الكتابة (`commitDelete`، `publishFilesBulk`، `putFile`،
   `deleteRepo`، `patchVisibility`، `getDeletePlan`،
   `classifyPending`) تستعمل توكن الحالة، ولا يقرأ أي كود التوكن من
   التخزين إلا `doLogin`/الاستعادة. أثبته السيناريو D الجديد في
   verify17 (6 فحوصات): مع التراجع عن الإصلاح يفشل D كما هو متوقع
   تماماً (الحساب يعرض آخر 4 أحرف للتوكن القديم؛ والرفض القديم يمسح
   localStorage ويعيد إلى الدخول)؛ ومع الإصلاح ينجح D 6/6.

التحقق (GitHub وهمي فقط — بلا توكن حقيقي، بلا نشر حي):

| الفحص | النتيجة |
| --- | --- |
| `npm run build` (بناء Vite للإنتاج) | ناجح — الحزمة index-D8kitr1N.js، 53 وحدة، 468.52 ك.ب. |
| `node test17.mjs` (GitHub وهمي) | 37 ناجح، 0 فاشل — إعادة blob، إعادة الشجرة 500، الملف الضخم وحده، فشل 401 السريع مع 0 blobs، سطر الملف الفاشل، عزل الدفعات، عدم إعادة رفع blobs الناجحة، إعادة 429، إعادة الالتزام 502، تطابق الترجمة، سلوك الدوال المساعدة |
| `node verify17.mjs` (بلا واجهة، GitHub وهمي) | 25 ناجح، 0 فاشل — إعادة المحاولة في الواجهة الحقيقية، آخر 4 أحرف في الحساب + غياب التوكن الكامل، الملف الضخم وحده في الواجهة، نصوص الحزمة، إضافة 6 فحوصات جديدة في السيناريو D (استعادة جلسة قديمة — تحل أو ترفض متأخرة — لا تستبدل دخولاً جديداً ولا تمسح توكنه) |
| فحص الإيموجي | 0 إيموجي تصويري في src/ (أسهم طباعية →/← فقط) |
| إعادة بناء ZIP (`github-manager.zip`، 46 ملفاً) | 231,284 بايت، الحزمة index-D8kitr1N.js |

إصلاحات في أدوات الاختبار (ليست سلوك التطبيق): ملفات test17
الثنائية تستعمل الآن بايتات UTF-8 غير صالحة — ملفات "ثنائية"
بنص ASCII عادي تُصنف كنص (مضمن) حسب التصميم ولا تختبر مسار blob
أبداً؛ ومعالج القائمة في mock الخاص بـ verify17 لم يعد يبتلع POST
/git/commits (أصبح يطابق GET فقط) ويستعمل واجهة Playwright الصحيحة
للترويسات (`request().headers()`).

لم يُختبر حياً: بلا نشر حي على Heroku، بلا اختبار هاتف حقيقي، بلا رفع
بتوكن حقيقي، بلا رفع 236 ملفاً من الهاتف. يجب على المستخدمة أن تسجّل
الخروج والدخول بالتوكن المُختبَر داخل تطبيق تيليغرام المصغّر نفسه —
عرض آخر 4 أحرف في شاشة الحساب سيؤكد بعدها أي توكن يحمله التطبيق فعلاً.
