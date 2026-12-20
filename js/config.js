export const APP_CONFIG = {
  SUPABASE_URL: "https://cathdvrzzamgzivtjula.supabase.co/rest/v1/",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_KQsOYe4Yj-KJrdsH8rUgxw_NMN7FtDW",

  APP_VERSION: "2.0.0",
  DEFAULT_CURRENCY: "TWD",
  SUPPORTED_CURRENCIES: [
    { code: "TWD", symbol: "NT$", name: "新台幣" },
    { code: "JPY", symbol: "¥", name: "日圓" },
    { code: "USD", symbol: "$", name: "美元" },
    { code: "KRW", symbol: "₩", name: "韓元" },
    { code: "EUR", symbol: "€", name: "歐元" },
    { code: "HKD", symbol: "HK$", name: "港幣" },
    { code: "THB", symbol: "฿", name: "泰銖" },
    { code: "GBP", symbol: "£", name: "英鎊" },
    { code: "SGD", symbol: "S$", name: "新加坡幣" }
  ],

  WEATHER_MAX_FORECAST_DAYS: 16
};

export function isSupabaseConfigured() {
  return (
    Boolean(APP_CONFIG.SUPABASE_URL) &&
    Boolean(APP_CONFIG.SUPABASE_PUBLISHABLE_KEY) &&
    !APP_CONFIG.SUPABASE_URL.includes("貼上複製的") &&
    !APP_CONFIG.SUPABASE_PUBLISHABLE_KEY.includes("貼上複製的")
  );
}
