"use client";
import { ChevronDown } from "lucide-react";
import { switchLanguage } from "@/lib/locale";
import { useI18n } from "./locale-provider";
export function HeaderLanguage() {
  const { locale: currentLocale } = useI18n();
  const en = currentLocale === "en";
  return (
    <label className="header-language" title={en ? "Language" : "语言"}>
      <span aria-hidden="true">{en ? "EN" : "中"}</span>
      <ChevronDown size={12} aria-hidden="true" />
      <select
        aria-label={en ? "Language" : "语言"}
        value={en ? "en" : "zh"}
        onChange={(event) => {
          const locale = event.target.value === "en" ? "en" : "zh";
          switchLanguage(locale);
        }}
      >
        <option value="zh">简体中文</option>
        <option value="en">English</option>
      </select>
    </label>
  );
}
