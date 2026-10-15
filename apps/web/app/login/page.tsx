"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Preferences } from "@/components/ui";
import { Wordmark } from "@/components/Wordmark";
import { describeError } from "@/lib/errors";
import { useI18n } from "@/lib/i18n";
import { useSession } from "@/lib/session";

export default function LoginPage() {
  const { user, login } = useSession();
  const { t } = useI18n();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [touched, setTouched] = useState(false);

  useEffect(() => { if (user) router.replace("/workspace"); }, [user, router]);

  const emailValid = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim());
  const passwordValid = password.length > 0;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (!emailValid || !passwordValid) return;
    setBusy(true);
    setError(null);
    try { await login(email.trim(), password); }
    catch (err) { setError(err); }
    finally { setBusy(false); }
  }

  return (
    <div className="login-page">
      <form className="login-form" onSubmit={submit} noValidate>
        <Wordmark />
        <h1>{t("login.title")}</h1>
        {error !== null && <div role="alert" className="banner error"><span>{describeError(error, "login", t)}</span></div>}
        <label className="field">
          <span>{t("login.email")}</span>
          <input type="email" name="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} aria-invalid={touched && !emailValid} disabled={busy} />
          {touched && !emailValid && <div className="field-error">{t("login.emailInvalid")}</div>}
        </label>
        <label className="field">
          <span>{t("login.password")}</span>
          <input type="password" name="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} aria-invalid={touched && !passwordValid} disabled={busy} />
          {touched && !passwordValid && <div className="field-error">{t("login.passwordRequired")}</div>}
        </label>
        <button type="submit" className="btn primary block" disabled={busy}>{busy ? <><span className="spinner" /> {t("login.submitting")}</> : t("login.submit")}</button>
        <Preferences />
      </form>
    </div>
  );
}
