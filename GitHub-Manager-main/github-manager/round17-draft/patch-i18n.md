# Patch — `src/i18n.js` (round 17)

5 new keys, EN + AR. Insert after the `branchNotFound` line in each
block. After applying, EN and AR must have identical key sets (checked
by test17 T10).

## EN — insert after:
```js
    branchNotFound: 'Branch {branch} was not found in {repo}.',
```

NEW lines:
```js
    tokenInUse: 'Token in use',
    tokenSaveFailed: 'The token could not be saved on this device. Try logging in again, or check the browser storage settings.',
    networkFailed: 'Network error — {request} (after {attempts} attempts). Check the connection and try again.',
    fileTooLarge: '{name} is too large to upload ({size}). A single file can be at most 25 MB.',
    publishPartial: 'Published {done} of {total} files — {failed} failed (see below).',
```

## AR — insert after:
```js
    branchNotFound: 'الفرع {branch} غير موجود في {repo}.',
```

NEW lines:
```js
    tokenInUse: 'التوكن المستخدم',
    tokenSaveFailed: 'تعذّر حفظ التوكن على هذا الجهاز. حاول تسجيل الدخول مرة أخرى، أو تحقق من إعدادات تخزين المتصفح.',
    networkFailed: 'خطأ في الشبكة — {request} (بعد {attempts} محاولات). تحقق من الاتصال وحاول مرة أخرى.',
    fileTooLarge: 'الملف {name} كبير جداً للرفع ({size}). الحد الأقصى للملف الواحد 25 م.ب.',
    publishPartial: 'تم نشر {done} من أصل {total} ملفات — فشل {failed} (انظر أدناه).',
```
