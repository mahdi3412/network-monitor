# استقرار سازمانی، امنیت و گزارش‌گیری

## پیش‌نیازهای محیط عملیاتی

- Node.js مطابق مقدار `engines` در `package.json` و build موفق نسخه جاری.
- یک سرور مرکزی با فضای پایدار برای `data/network-monitor.db` و پوشه بکاپ.
- TLS termination روی reverse proxy (IIS/ARR، nginx یا load balancer سازمانی). برنامه Next.js پشت پراکسی روی شبکه loopback اجرا شود؛ پورت برنامه مستقیماً از اینترنت منتشر نشود.
- ساعت سرور، Agentها و تجهیزات شبکه با NTP همگام باشد.

## HTTPS و پراکسی

در `dashboard/.env.local`:

```dotenv
NODE_ENV=production
REQUIRE_HTTPS=true
TRUST_PROXY_HEADERS=true
```

پراکسی باید:
- گواهی TLS معتبر و نسخه‌های TLS مورد تأیید سازمان را ارائه کند.
- HTTP را به HTTPS redirect کند یا رد کند.
- مقدار `X-Forwarded-Proto` را خودش روی `https` تنظیم کند و مقدار دریافتی از client را overwrite کند.
- مقدار `X-Forwarded-For` را بر اساس اتصال واقعی بسازد و overwrite کند.
- درخواست به `127.0.0.1:3000` یا آدرس خصوصی برنامه را از بیرون قابل دسترسی نکند.

اگر `TRUST_PROXY_HEADERS=true` را بدون reverse proxy قابل اعتماد فعال کنید، امکان جعل هدرهای پراکسی وجود دارد. در این حالت rate limit و تشخیص HTTPS قابل اتکا نیستند.

## نقش‌ها و حساب‌ها

حساب‌های محیطی `ADMIN_USERNAME` و `ADMIN_PASSWORD` برای bootstrap و سازگاری عقب‌رو حفظ شده‌اند. پس از ورود با حساب bootstrap، مدیر می‌تواند از صفحه `/admin-users` حساب‌های دیتابیسی با نقش Admin/Operator/Viewer بسازد، غیرفعال کند، نقش را تغییر دهد یا رمز را reset کند. رمز حساب‌های دیتابیسی با scrypt و salt تصادفی ذخیره می‌شود؛ کاربر در ورود اولیه باید رمز خود را تغییر دهد. نشست امضاشده حداکثر یک ساعت اعتبار دارد. غیرفعال‌سازی یا تغییر نقش، نشست قبلی را پس از انقضای آن بی‌اعتبار می‌کند؛ برای قطع فوری همه نشست‌ها، `ADMIN_SESSION_SECRET` را rotate کنید. رمزها و secretها را در Git یا issue ثبت نکنید. روی Windows نصب‌کننده ACL فایل `dashboard/.env.local` را به SYSTEM و Administrators محدود می‌کند. در Linux، فایل env را با مجوز `0600` نگه دارید یا از secret manager سرویس استفاده کنید؛ در نسخه فعلی Vault/KMS اختصاصی وجود ندارد. با `ADMIN_ALLOWED_CIDRS=192.168.10.0/24,10.20.1.15/32` می‌توان دسترسی مدیریتی را به فهرست IPv4 CIDR محدود کرد؛ این قابلیت به `TRUST_PROXY_HEADERS=true` و reverse proxyای نیاز دارد که `X-Forwarded-For` را overwrite کند. در صورت نبود IP معتبر، درخواست رد می‌شود. برای ادامه کار زمان‌بند داخلی در این حالت، `ADMIN_INTERNAL_API_TOKEN` تصادفی با حداقل ۳۲ نویسه تنظیم کنید؛ این secret را در Git یا log قرار ندهید. رمز حساب bootstrap باید حداقل ۲۰ نویسه و رمز حساب‌های دیتابیسی حداقل ۱۴ نویسه و برای هر حساب یکتا باشد. برای ورود حساب‌های دیتابیسی، `ADMIN_SESSION_SECRET` را با حداقل ۳۲ نویسه تصادفی در `.env.local` تنظیم کنید؛ نمونه آن در `.env.example` آمده است. روی PowerShell می‌توانید مقدار تصادفی را با `[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(48))` بسازید؛ در Linux از `openssl rand -base64 48` استفاده کنید. بعد از تغییر secret، سرویس Dashboard را restart کنید.

| متغیرها | نقش | مجوز |
|---|---|---|
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | Admin | همه عملیات |
| `ADMIN_OPERATOR_USERNAME`, `ADMIN_OPERATOR_PASSWORD` | Operator | خواندن، شروع/توقف اسکن، تغییر وضعیت رخداد |
| `ADMIN_VIEWER_USERNAME`, `ADMIN_VIEWER_PASSWORD` | Viewer | فقط GET/HEAD |

حساب مدیر اصلی الزامی است. حساب‌های Operator و Viewer اختیاری‌اند. تغییر نقش‌ها با ویرایش env و restart سرویس انجام می‌شود. مدیریت چرخه عمر حساب‌ها، بازیابی رمز، MFA و SSO/LDAP هنوز در فهرست توسعه‌های بعدی است؛ Basic Auth جایگزین سامانه هویت سازمانی کامل نیست.

## Rate limiting

برای اجرای چند replica، محدودکننده درون‌پردازه‌ای کافی نیست. متغیرهای `UPSTASH_REDIS_REST_URL` و `UPSTASH_REDIS_REST_TOKEN` را از Secret Store محیط عملیاتی تنظیم کنید تا شمارنده اتمیک مشترک Redis فعال شود. هر دو مقدار باید تنظیم شوند؛ در صورت پیکربندی ناقص یا خطای Redis، درخواست‌های API مدیریتی با پاسخ 503 متوقف می‌شوند و به محدودکننده محلیِ غیرمشترک برنمی‌گردند. اگر این متغیرها تنظیم نشوند، محدودکننده محلی برای نصب تک‌نمونه‌ای فعال می‌ماند.

 و Audit

- APIهای مدیریتی به‌صورت پیش‌فرض حداکثر ۱۲۰ درخواست در دقیقه برای هر آدرس کلاینت (قابل تنظیم با `API_RATE_LIMIT_PER_MINUTE`) می‌پذیرند؛ بازه محدود ۳۰ تا ۶۰۰ است.
- اسکن شبکه سقف ۶ درخواست در دقیقه دارد؛ احراز هویت ۱۰ تلاش در ۱۵ دقیقه.
- شمارنده فعلی در حافظه هر process است. فقط پشت پراکسی مورد اعتماد با `TRUST_PROXY_HEADERS=true` بر اساس IP کلاینت جدا می‌شود؛ در اجرای مستقیم، همه درخواست‌ها در یک bucket مشترک قرار می‌گیرند. در استقرار چند replica، rate limiting توزیع‌شده باید روی پراکسی/WAF یا یک store مشترک اضافه شود.
- allow-list فعلی برای IPv4 CIDR است؛ برای محیط IPv6 باید سیاست شبکه روی reverse proxy/firewall اعمال شود.
- عملیات اسکن، تغییر تنظیمات اسکن، قوانین هشدار و تغییر وضعیت رخدادها در `admin_audit_log` ثبت می‌شوند. مسیر `/admin-audit` برای مشاهده آن‌هاست.
- Audit در حال حاضر برای مجموعه عملیات مدیریتی حساس ذکرشده پوشش دارد؛ این هنوز به معنی audit کامل تمام درخواست‌ها یا دسترسی read-only نیست.

## Retention و پاک‌سازی

پاک‌سازی روزانه توسط scheduler برنامه اجرا می‌شود. سیاست‌ها با روز قابل تنظیم‌اند (حداقل ۱ و حداکثر ۳۶۵۰):

| متغیر | پیش‌فرض |
|---|---:|
| `RETENTION_TELEMETRY_DAYS` | 7 |
| `RETENTION_HEARTBEATS_DAYS` | 30 |
| `RETENTION_PROBE_RESULTS_DAYS` | 90 |
| `RETENTION_SCAN_HISTORY_DAYS` | 90 |
| `RETENTION_RESOLVED_EVENTS_DAYS` | 365 |
| `RETENTION_ASSET_HISTORY_DAYS` | 730 |
| `RETENTION_ADMIN_AUDIT_DAYS` | 365 |
| `RETENTION_INTERVAL_HOURS` | 24 |

رخدادهای باز حذف نمی‌شوند. Snapshotهای فعلی موجودی سخت‌افزار/نرم‌افزار و رکوردهای جاری دارایی پاک نمی‌شوند. سیاست را با الزامات حقوقی و امنیتی سازمان تطبیق دهید؛ مقدار پیش‌فرض الزام قانونی یا توصیه حقوقی نیست.

## Backup و Restore

- در Windows، `deploy/install-server.ps1` یک Scheduled Task برای بکاپ روزانه ایجاد می‌کند.
- برای محیط‌های غیر Windows، دستور `npm run backup` را با cron یا Task Scheduler سیستم‌عامل روزانه اجرا کنید؛ مسیر بکاپ را روی volume مستقل و پایدار قرار دهید.
- `BACKUP_DIR` و `BACKUP_KEEP` مسیر و تعداد نسخه‌های نگهداری‌شده را کنترل می‌کنند.
- اسکریپت پس از ساخت با `VACUUM INTO`، `PRAGMA integrity_check` را روی فایل جدید اجرا می‌کند و تنها پس از تأیید، نسخه‌های قدیمی‌تر را prune می‌کند.
- تست CI بازیابی فایل بکاپ و `integrity_check=ok` را بررسی می‌کند. این تست، آزمون بازیابی نسخه پشتیبان واقعی سازمان نیست.
- حداقل ماهانه یک restore drill در محیط staging انجام دهید: سرور را از دیتابیس staging جدا کنید، بکاپ رمزگذاری‌شده را بازیابی کنید، شمار رکوردها و سلامت برنامه را بررسی کنید و زمان RPO/RTO را ثبت کنید.
- بکاپ را در volume جداگانه، با ACL محدود و در صورت امکان رمزگذاری در حالت سکون نگه دارید. بکاپ روی همان دیسک دیتابیس در برابر خرابی دیسک محافظت کافی ندارد.

## گزارش‌های مدیریتی

صفحه `/reports` داده‌ها را در سرور و SQLite تجمیع می‌کند:
- شمار کلاینت‌های Agentدار، آنلاین/آفلاین و دستگاه‌های بدون Agent.
- توزیع نوع دستگاه و سیستم‌عامل.
- سازندگان/مدل‌های سخت‌افزار.
- نرم‌افزارهای پرکاربرد و نسخه‌های منسوخ طبق کاتالوگ نسخه.
- تغییرات دارایی و روند کشف شبکه.
- دسترس‌پذیری سرویس‌ها بر اساس Probeهای ثبت‌شده و شاخص‌های آخرین Telemetry.

بازه‌های ۷، ۳۰ و ۹۰ روز و دوره‌بندی روزانه، هفتگی و ماهانه در دسترس‌اند. خروجی Excel چندبرگه‌ای و CSV از API گزارش تولید می‌شود. برای PDF از Print مرورگر و گزینه Save as PDF استفاده کنید. اگر در یک بازه داده Probe/Telemetry وجود نداشته باشد، مقدار availability/health به‌صورت ناموجود نمایش داده می‌شود و صفر یا سالم فرض نمی‌شود.

## مقیاس‌پذیری و مرزهای معماری

- SQLite با WAL برای یک نصب مرکزی سبک و یک process برنامه مناسب است. قفل‌های ارزیابی هشدار در حافظه هر process هستند و SQLite به‌تنهایی هماهنگی چند replica را حل نمی‌کند.
- برای چند replica یا چند Site، پیش از افزایش بار، دیتابیس را به PostgreSQL منتقل کنید و قفل توزیع‌شده/صف job و cache مشترک را طراحی کنید.
- مدل فعلی Agent و device discovery از نظر جریان داده جدا هستند؛ اما تکمیل کامل Device Identity به مدل canonical asset مستقل، شناسه‌های پایدار، منابع شواهد و قواعد ادغام/تفکیک نیاز دارد.
- ماژول‌های منطقی پیشنهادی برای تکامل: Agent Manager، Endpoint Inventory، Discovery Engine، Device Identity، Network Topology، Monitoring Engine، Alert Engine، Reporting، Directory Integration و Administration.
- این سند اعلام نمی‌کند که چندسایتی، PostgreSQL، SSO، MFA یا مدیریت متمرکز به‌روزرسانی Agent در نسخه جاری تکمیل شده‌اند.

## پذیرش پیش از انتشار

1. TLS از مرورگر تا پراکسی و از Agent تا سرور بررسی شود.
2. Viewer نتواند POST/PATCH/DELETE انجام دهد؛ Operator فقط اسکن و رخدادها را مدیریت کند.
3. نرخ API و پاسخ 429/Retry-After تست شود.
4. عملیات مدیریتی در audit log با actor و زمان ثبت شود.
5. retention روی دیتابیس staging با داده ساختگی اجرا و شمار حذف‌ها کنترل شود.
6. بکاپ خارج از سرور ساخته و در محیط staging restore شود.
7. گزارش‌های Excel و CSV با داده واقعی نمونه و فارسی در Excel بازبینی شوند.
8. خروجی PDF چاپی در مرورگر و فونت RTL بازبینی شود.

## ابطال فوری نشست کاربران دیتابیسی

احراز هویت کاربران دیتابیسی از نسخه دارای ابطال نشست به Redis مشترک نیاز دارد. متغیرهای `UPSTASH_REDIS_REST_URL` و `UPSTASH_REDIS_REST_TOKEN` باید هر دو تنظیم شوند. نسخه نشست هر نام کاربری در کلید `network-monitor:session-version:<username>` نگهداری می‌شود؛ ورود نسخه را داخل توکن امضاشده قرار می‌دهد و middleware در هر درخواست نسخه فعلی را از Redis بررسی می‌کند. تغییر نقش، غیرفعال‌سازی حساب و بازنشانی رمز نسخه را اتمیک افزایش داده و تمام نشست‌های قبلی را فوراً بی‌اعتبار می‌کند. اگر Redis پیکربندی نشده یا در دسترس نباشد، ورود دیتابیسی و عملیات حساس ابطال نشست با خطای 503 متوقف می‌شوند؛ احراز هویت Basic محیطی مستقل می‌ماند.

### IPv4 و IPv6 در allow-list

`ADMIN_ALLOWED_CIDRS` از IPv4 و IPv6 CIDR پشتیبانی می‌کند؛ برای نمونه `192.0.2.0/24,2001:db8:1234::/48`. آدرس کلاینت فقط وقتی از `X-Forwarded-For` خوانده می‌شود که `TRUST_PROXY_HEADERS=true` و برنامه پشت reverse proxy مورد اعتماد باشد. ورودی نامعتبر یا خارج از محدوده رد می‌شود.

## احراز هویت دومرحله‌ای (TOTP)

برای فعال‌کردن MFA کاربران دیتابیسی، یک کلید رمزنگاری مستقل ۳۲ بایتی بسازید و مقدار hex شصت‌وچهاررقمی آن را در Secret Store با نام `ADMIN_MFA_ENCRYPTION_KEY` قرار دهید. این کلید باید در همه replicaها یکسان و پایدار باشد؛ در صورت گم‌شدن یا تغییر بدون برنامه مهاجرت، Secretهای MFA و کدهای بازیابی قبلی قابل رمزگشایی/اعتبارسنجی نخواهند بود. کلید را هرگز در Git، فایل نمونه یا لاگ قرار ندهید.

کاربر از صفحه «حساب کاربری و امنیت» می‌تواند با رمز فعلی، TOTP را راه‌اندازی کند، URI یا کلید را در برنامه Authenticator ثبت کند و کد شش‌رقمی را برای فعال‌سازی وارد کند. پس از فعال‌سازی، ده کد بازیابی یک‌بارمصرف فقط یک مرتبه نمایش داده می‌شوند. کد بازیابی مصرف‌شده دوباره پذیرفته نمی‌شود. ورود بعدی ابتدا نام کاربری/رمز و سپس TOTP یا کد بازیابی را می‌خواهد. چالش MFA امضاشده، پنج دقیقه اعتبار و در Redis مشترک فقط یک بار قابل مصرف است.

فعال‌سازی یا غیرفعال‌سازی MFA تمام نشست‌های قبلی حساب را باطل می‌کند؛ کاربر باید دوباره وارد شود. این قابلیت برای حساب‌های دیتابیسی است و حساب‌های Basic Auth محیطی را تغییر نمی‌دهد. برای ورود دیتابیسی، MFA و ابطال نشست به تنظیمات Redis مشترک نیز نیاز دارند.

### Distributed scheduled-job locking
When UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are configured, scheduled alert evaluation and network probes use atomic Redis locks with random ownership tokens, compare-and-delete release, and a bounded 15-minute TTL. Replicas that do not acquire a lock skip that execution. Partial configuration or Redis failure fails closed; no unlocked distributed fallback is attempted. Without Redis, single-process behavior is retained and does not coordinate multiple replicas.
