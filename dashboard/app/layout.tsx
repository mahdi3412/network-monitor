import TopbarTools from "./components/topbar-tools";
import ThemeToggle from "./components/theme-toggle";
import "./globals.css";

export const metadata = {
  title: "Network Monitor | مرکز عملیات شبکه",
  description: "سامانه یکپارچه پایش، کشف و مدیریت دارایی‌های شبکه"
};

const navigation = [
  { section: "نمایش و پایش", items: [
    { label: "نمای کلی", href: "/", icon: "◫", enabled: true },
    { label: "نقشه شبکه", href: "/topology", icon: "⌘", enabled: true },
    { label: "اسکن شبکه", href: "/scan", icon: "⌁", enabled: true },
    { label: "هشدارها و رخدادها", href: "/events", icon: "◉", enabled: true },
    { label: "قوانین هشدار", href: "/alert-rules", icon: "⚑", enabled: true },
    { label: "پایش زنده", href: "/monitoring", icon: "◌", enabled: true }
  ]},
  { section: "دارایی‌ها", items: [
    { label: "دفتر مرکزی دارایی‌ها", href: "/assets", icon: "▣", enabled: true },
    { label: "سیستم‌ها و کلاینت‌ها", href: "/clients", icon: "▣", enabled: true },
    { label: "موجودی نرم‌افزار", href: "/software", icon: "▤", enabled: true },
    { label: "نرم‌افزارهای مشترک", href: "/software/common", icon: "▥", enabled: true },
    { label: "کاتالوگ نسخه نرم‌افزار", href: "/software/catalog", icon: "▧", enabled: true },
    { label: "موجودی سخت‌افزار", href: "/hardware", icon: "▥", enabled: true },
    { label: "تاریخچه تغییر دارایی", href: "/asset-history", icon: "◷", enabled: true },
    { label: "تجهیزات جانبی", href: "/clients", icon: "⌨", enabled: true },
    { label: "دستگاه‌های بدون Agent", href: "/inventory/unmanaged", icon: "⌁", enabled: true },
    { label: "سرورها و سرویس‌ها", href: "/services", icon: "▦", enabled: true }
  ]},
  { section: "مدیریت", items: [
    { label: "کاربران و Active Directory", href: "/?view=network#directory", icon: "◎", enabled: true },
    { label: "گزارش‌ها", href: "/reports", icon: "▥", enabled: true },
    { label: "تنظیمات", href: "/settings", icon: "⚙", enabled: true },
    { label: "مدیریت کاربران", href: "/admin-users", icon: "♙", enabled: true },
    { label: "تاریخچه عملیات مدیریتی", href: "/admin-audit", icon: "◷", enabled: true }
  ]}
];

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fa" dir="rtl">
      <body>
        <div className="app-frame">
          <aside className="app-sidebar">
            <a className="app-brand" href="/" aria-label="Network Monitor - نمای کلی">
              <span className="app-brand-mark">N</span>
              <span className="app-brand-copy">
                <strong>NETWORK MONITOR</strong>
                <small>مرکز عملیات شبکه</small>
              </span>
            </a>
            <div className="sidebar-caption">WORKSPACE</div>
            <nav className="primary-nav" aria-label="منوی اصلی">
              {navigation.map((group) => (
                <div className="nav-group" key={group.section}>
                  <div className="nav-section-title">{group.section}</div>
                  {group.items.map((item) => item.enabled ? (
                    <a className="nav-link" href={item.href} key={item.label}>
                      <span className="nav-icon" aria-hidden="true">{item.icon}</span>
                      <span>{item.label}</span>
                    </a>
                  ) : (
                    <span className="nav-link nav-disabled" aria-disabled="true" key={item.label}>
                      <span className="nav-icon" aria-hidden="true">{item.icon}</span>
                      <span>{item.label}</span>
                      <small>به‌زودی</small>
                    </span>
                  ))}
                </div>
              ))}
            </nav>
            <div className="sidebar-footer">
              <span className="sidebar-status-dot" />
              <span>هسته پایش فعال</span>
              <small>Network Monitor</small>
            </div>
          </aside>
          <div className="app-main">
            <header className="app-topbar">
              <div>
                <div className="topbar-eyebrow">NETWORK OPERATIONS CENTER</div>
                <div className="topbar-title">مدیریت و پایش زیرساخت شبکه</div>
              </div>
              <div className="topbar-actions">
                <TopbarTools />
                <ThemeToggle />
                <a className="topbar-action" href="/clients">مدیریت کلاینت‌ها</a>
                <a className="topbar-action topbar-action-primary" href="/inventory">مشاهده دارایی‌ها</a>
              </div>
            </header>
            <div className="app-content">{children}</div>
          </div>
        </div>
      </body>
    </html>
  );
}
