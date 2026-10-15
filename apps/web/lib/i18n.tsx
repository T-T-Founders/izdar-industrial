"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { setFormatLocale } from "./format";
import { en } from "./locales/en";
import { issueMessages } from "./locales/issues";
import { kk } from "./locales/kk";
import { ru, type Dict, type Key } from "./locales/ru";

export type Lang = "ru" | "kk" | "en";
export type Theme = "system" | "light" | "dark";
export type Translate = (key: Key, vars?: Record<string, string | number>) => string;

export const LANGS: Lang[] = ["ru", "kk", "en"];
export const THEMES: Theme[] = ["system", "light", "dark"];
const DICTS: Record<Lang, Dict> = { ru, kk, en };
const LOCALES: Record<Lang, string> = { ru: "ru-RU", kk: "kk-KZ", en: "en-GB" };
// Preferences only; the session token never touches storage.
export const LANG_KEY = "izdar.lang";
export const THEME_KEY = "izdar.theme";

export function translate(lang: Lang, key: Key, vars?: Record<string, string | number>): string {
  const text: string = DICTS[lang][key] ?? ru[key] ?? key;
  return vars ? text.replace(/\{(\w+)\}/g, (match, name) => (name in vars ? String(vars[name]) : match)) : text;
}

interface I18nApi {
  lang: Lang;
  theme: Theme;
  setLang(lang: Lang): void;
  setTheme(theme: Theme): void;
  t: Translate;
  /** Finding text by contract code; Russian falls back to the server message. */
  issueText(code: string, fallback: string): string;
}

const I18nContext = createContext<I18nApi | null>(null);

function stored<T extends string>(key: string, allowed: T[]): T | null {
  try { const value = localStorage.getItem(key) as T | null; return value && allowed.includes(value) ? value : null; } catch { return null; }
}
function store(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* storage unavailable: keep in memory */ }
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>("ru");
  const [theme, setThemeState] = useState<Theme>("system");
  setFormatLocale(LOCALES[lang]);

  useEffect(() => {
    setLangState(stored(LANG_KEY, LANGS) || "ru");
    setThemeState(stored(THEME_KEY, THEMES) || "system");
  }, []);
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => { document.documentElement.dataset.theme = theme === "system" ? (media.matches ? "dark" : "light") : theme; };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);

  const setLang = useCallback((next: Lang) => { setLangState(next); store(LANG_KEY, next); }, []);
  const setTheme = useCallback((next: Theme) => {
    const root = document.documentElement;
    root.classList.add("theme-fade");
    window.setTimeout(() => root.classList.remove("theme-fade"), 250);
    setThemeState(next); store(THEME_KEY, next);
  }, []);
  const value = useMemo<I18nApi>(() => ({
    lang, theme, setLang, setTheme,
    t: (key, vars) => translate(lang, key, vars),
    issueText: (code, fallback) => (lang === "ru" ? fallback : issueMessages[lang][code]) || fallback,
  }), [lang, theme, setLang, setTheme]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nApi {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error("useI18n outside I18nProvider");
  return ctx;
}
