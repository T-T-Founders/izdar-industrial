"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Icon } from "@/components/Icon";
import { LanguageLinks } from "@/components/ui";
import { Wordmark } from "@/components/Wordmark";
import { normalizeTenant } from "@/lib/auth";
import { ApiError, describeError } from "@/lib/errors";
import { useI18n } from "@/lib/i18n";
import { useSession } from "@/lib/session";

export default function LoginPage() {
  const { user, login, mfaPending, verifyMfa, cancelMfa } = useSession();
  const { t } = useI18n();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [tenant, setTenant] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [touched, setTouched] = useState(false);
  const [code, setCode] = useState("");
  const [codeTouched, setCodeTouched] = useState(false);
  const [errorContext, setErrorContext] = useState<"login" | "mfa">("login");

  useEffect(() => { if (user) router.replace("/workspace"); }, [user, router]);

  const emailValid = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim());
  const passwordValid = password.length > 0;
  const tenantSlug = normalizeTenant(tenant);
  const tenantValid = tenantSlug !== null;
  // Поле организации видно всегда, а подсказка — при любом 401 без организации:
  // API не сообщает, что email есть в нескольких организациях, и UI тоже не может.
  const showTenantHint = errorContext === "login" && error instanceof ApiError && error.kind === "unauthorized" && tenantSlug === undefined;
  // API принимает 6–64 символа: TOTP или recovery-код.
  const codeValid = code.trim().length >= 6 && code.trim().length <= 64;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (!emailValid || !passwordValid || tenantSlug === null) return;
    setBusy(true);
    setError(null);
    setErrorContext("login");
    try {
      if (await login(email.trim(), password, tenantSlug) === "mfa") {
        setPassword(""); setShowPassword(false); setTouched(false);
        setCode(""); setCodeTouched(false);
      }
    }
    catch (err) { setError(err); }
    finally { setBusy(false); }
  }

  async function submitCode(e: FormEvent) {
    e.preventDefault();
    setCodeTouched(true);
    if (!codeValid) return;
    setBusy(true);
    setError(null);
    setErrorContext("mfa");
    try { await verifyMfa(code.trim()); }
    catch (err) { setError(err); setCode(""); }
    finally { setBusy(false); }
  }

  // Keep the forms distinct. Otherwise React can reuse the clicked Back
  // button as the password submit button before the click's default action.
  function back() {
    cancelMfa();
    setCode("");
    setError(null);
  }

  if (mfaPending) {
    return (
      <div className="login-page">
        <form key="challenge" className="login-form" onSubmit={submitCode} noValidate>
          <Wordmark />
          <h1>{t("login.mfaTitle")}</h1>
          <p className="muted">{t("login.mfaHint")}</p>
          {error !== null && <div role="alert" className="banner error"><Icon name="triangle-alert" /><span>{describeError(error, "mfa", t)}</span></div>}
          <label className="field">
            <span>{t("login.mfaCode")}</span>
            <input type="text" name="code" className="code-input" inputMode="text" autoComplete="one-time-code" autoCapitalize="off" spellCheck={false} maxLength={64} autoFocus value={code} onChange={e => setCode(e.target.value)} aria-invalid={codeTouched && !codeValid} aria-describedby={codeTouched && !codeValid ? "code-error" : undefined} disabled={busy} />
            {codeTouched && !codeValid && <div className="field-error" id="code-error"><Icon name="triangle-alert" size={16} /><span>{t("login.mfaRequired")}</span></div>}
          </label>
          <button type="submit" className="btn primary block" disabled={busy}>{busy ? t("login.submitting") : t("login.mfaSubmit")}</button>
          <button type="button" className="btn block" onClick={event => { event.preventDefault(); back(); }} disabled={busy}>{t("login.mfaBack")}</button>
          <LanguageLinks />
        </form>
      </div>
    );
  }

  return (
    <div className="login-page">
      <form key="credentials" className="login-form" onSubmit={submit} noValidate>
        <Wordmark />
        <h1>{t("login.title")}</h1>
        {error !== null && <div role="alert" className="banner error"><Icon name="triangle-alert" /><span>{describeError(error, errorContext, t)}{showTenantHint && <> {t("login.tenantHint")}</>}</span></div>}
        <label className="field">
          <span>{t("login.email")}</span>
          <input type="email" name="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} aria-invalid={touched && !emailValid} aria-describedby={touched && !emailValid ? "email-error" : undefined} disabled={busy} />
          {touched && !emailValid && <div className="field-error" id="email-error"><Icon name="triangle-alert" size={16} /><span>{t("login.emailInvalid")}</span></div>}
        </label>
        <label className="field">
          <span>{t("login.password")}</span>
          <span className="password-field">
            <input type={showPassword ? "text" : "password"} name="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} aria-invalid={touched && !passwordValid} aria-describedby={touched && !passwordValid ? "password-error" : undefined} disabled={busy} />
            <button type="button" className="link-button" aria-pressed={showPassword} onClick={() => setShowPassword(v => !v)}>{t(showPassword ? "login.hidePassword" : "login.showPassword")}</button>
          </span>
          {touched && !passwordValid && <div className="field-error" id="password-error"><Icon name="triangle-alert" size={16} /><span>{t("login.passwordRequired")}</span></div>}
        </label>
        <label className="field">
          <span>{t("login.tenant")}</span>
          <input type="text" name="organization" autoComplete="organization" autoCapitalize="off" spellCheck={false} maxLength={64} value={tenant} onChange={e => setTenant(e.target.value)} aria-invalid={touched && !tenantValid} aria-describedby={touched && !tenantValid ? "organization-error" : undefined} disabled={busy} />
          {touched && !tenantValid && <div className="field-error" id="organization-error"><Icon name="triangle-alert" size={16} /><span>{t("login.tenantInvalid")}</span></div>}
        </label>
        <button type="submit" className="btn primary block btn-lg" disabled={busy}>{busy ? t("login.submitting") : t("login.submit")}</button>
        <LanguageLinks />
      </form>
    </div>
  );
}
