# معماری دامنه و مرزبندی ماژول‌ها

## هدف

قابلیت‌ها باید حول دامنه‌های مستقل توسعه پیدا کنند، نه صفحه‌ها یا endpointهای پراکنده. این سند قرارداد معماری هدف را تعریف می‌کند و بین بخش‌های پیاده‌سازی‌شده و بخش‌های برنامه‌ریزی‌شده تفاوت می‌گذارد.

## ماژول‌ها و مالکیت داده

| ماژول | مسئولیت | داده/منبع اصلی |
|---|---|---|
| Agent Manager | ثبت Agent، کلید، heartbeat، نسخه و وضعیت | `clients` و ثبت Agent |
| Endpoint Inventory | Snapshot سخت‌افزار، نرم‌افزار و تجهیزات جانبی | `hardware_inventory`, `software_inventory` و تاریخچه |
| Discovery Engine | اسکن چندمرحله‌ای، شواهد ARP/ICMP/TCP/DNS/SNMP/DHCP/mDNS/SSDP | `network_hosts`, scan runs و observations |
| Device Identity | تطبیق Agent، MAC، IP، DNS، AD و شواهد شبکه به یک دارایی | **نیازمند canonical asset registry کامل** |
| Network Topology | یال‌ها و اتصال فیزیکی/منطقی با منبع و اطمینان | SNMP FDB، VLAN، LLDP/CDP و topology API |
| Monitoring Engine | جمع‌آوری Telemetry و Probeهای زیرساخت | `telemetry_samples`, `monitoring_probe_results` |
| Alert Engine | Rule، dedupe، lifecycle، suppression و audit رخداد | `alert_rules`, `network_events` |
| Reporting | گزارش‌های تجمیعی و خروجی‌ها | query/read model از دامنه‌های بالا |
| Directory Integration | AD/LDAP و نگاشت کاربران/کامپیوترها | در فاز توسعه بعدی |
| Administration | نقش‌ها، تنظیمات، secrets و audit | `admin_audit_log` و تنظیمات محیطی |

## اصل بنیادی: Asset مستقل از Agent

Agent یک **عامل جمع‌آوری** است؛ Asset یک **دستگاه/دارایی واقعی** است. این دو نباید یک مفهوم یا یک جدول واحد باشند.

- دستگاه می‌تواند بدون Agent باشد؛ مانند Printer، Switch، Router، Firewall، AP، Camera و NAS.
- یک Asset ممکن است چند منبع مشاهده داشته باشد: Agent، SNMP، DHCP، DNS، AD، LLDP/CDP یا اسکن.
- یک Agent می‌تواند در طول عمر خود به یک Asset متصل شود؛ تعویض Agent یا reinstall نباید به‌صورت خودکار Asset فیزیکی جدید بسازد.
- IP، hostname و MAC می‌توانند تغییر کنند و نباید به‌تنهایی کلید اصلی دائمی Asset باشند.
- Agent ID برای هویت Agent مناسب است، نه کلید عمومی همه دستگاه‌ها.

### مدل canonical پیشنهادی

این مدل هدف است؛ جدول‌ها هنوز به‌طور کامل جایگزین مدل فعلی نشده‌اند:

```text
assets
  asset_id (stable UUID)
  display_name
  device_type
  lifecycle_status
  confidence
  first_seen_at
  last_seen_at

asset_agent_links
  asset_id -> assets.asset_id
  agent_id -> Agent Manager
  linked_at, unlinked_at, link_reason, confidence

asset_identifiers
  asset_id
  identifier_type (mac, serial, uuid, hostname, ip, ad_guid)
  identifier_value
  valid_from, valid_to
  source, confidence

asset_observations
  asset_id (nullable until resolved)
  source_type (agent, snmp, dhcp, dns, ad, scan, lldp, cdp)
  source_ref
  observed_at
  evidence_json
  confidence

topology_edges
  source_asset_id
  target_asset_id
  edge_type
  source_evidence
  observed_at
  confidence
  verified
```

## قواعد ادغام هویت

1. تطبیق بر اساس شناسه پایدار و یکتا مانند serial/BIOS UUID یا شناسه Agent تأییدشده، با کنترل منبع.
2. MAC همراه VLAN، زمان مشاهده و پورت سوئیچ شواهد قوی‌تری از IP تنهاست؛ MAC می‌تواند spoof یا تغییر کند.
3. hostname و IP تنها برای پیشنهاد match استفاده شوند، نه merge قطعی.
4. چند شواهد متناقض باید یک دارایی را به حالت review ببرد، نه اینکه اطلاعات قبلی را overwrite کند.
5. هر merge/unmerge باید actor، زمان، شواهد و علت داشته باشد و قابل بازگشت باشد.
6. داده ناقص/قدیمی نباید snapshot معتبر قبلی را پاک کند.
7. هر مشاهده باید منبع، timestamp و confidence را نگه دارد.

## جریان داده

```text
Agent Manager ----> Endpoint Inventory ----+
                                           |
Discovery Engine --------------------------+--> Device Identity --> Canonical Assets
                                           |                         |
Directory Integration --------------------+                         +--> Network Topology
                                                                     +--> Monitoring
                                                                     +--> Reporting
Monitoring Engine --> Alert Engine ---------------------------------+--> Reporting
Administration ---------------------------> Audit / Policy / Access
```

## وضعیت پیاده‌سازی

- Agent Manager، Endpoint Inventory، Discovery Engine، Topology، Monitoring، Alerting و Reporting هر کدام جریان داده و APIهای جداگانه دارند.
- `clients` و `network_hosts` فعلاً دو جریان متمایز برای Agentها و میزبان‌های کشف‌شده هستند.
- نگاشت برخی هویت‌ها در queryهای unmanaged انجام می‌شود؛ این هنوز معادل canonical asset registry با merge/unmerge، شناسه پایدار و provenance کامل نیست.
- ساخت `assets`, `asset_agent_links`, `asset_identifiers` و `asset_observations` باید در migration مستقل و با backfill قابل اعتبارسنجی انجام شود؛ مهاجرت بدون تست تطبیق و rollback نباید روی دیتابیس عملیاتی اجرا شود.

## SQLite و مسیر PostgreSQL

- SQLite فعلی با WAL برای یک نصب مرکزی سبک حفظ می‌شود.
- لایه DB باید queryها و transactionهای دامنه را از صفحات UI جدا نگه دارد.
- از SQLهای اختصاصی SQLite در منطق دامنه تا حد امکان پرهیز شود؛ تفاوت FTS5، locking و JSON در migration به PostgreSQL باید در نظر گرفته شود.
- قبل از چند replica/site: PostgreSQL، صف job مشترک، distributed locks، rate-limit store مشترک، migration runner و tenant/site scoping لازم‌اند.
- انتقال DB فقط وقتی انجام شود که حجم داده، تعداد Siteها یا concurrency نیاز واقعی ایجاد کند؛ اکنون تعویض فوری DB ضروری نیست.
