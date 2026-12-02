// برای اجرای تست‌ها با Node 22+ (--experimental-strip-types): importهای بدون پسوند در کد (./throttle) را به فایل .ts وصل می‌کند.
import { register } from "node:module";

register("./resolve-ts.mjs", import.meta.url);
