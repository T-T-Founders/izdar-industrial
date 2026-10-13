"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Wordmark } from "@/components/Wordmark";
import { API_MODE } from "@/lib/data-source";
import { describeError } from "@/lib/errors";
import { useSession } from "@/lib/session";

export default function LoginPage() {
  const { user, login } = useSession();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [touched, setTouched] = useState(false);

  useEffect(() => { if (user) router.replace("/workspace"); }, [user, router]);

  const emailValid = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim());
  const passwordValid = password.length > 0;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (!emailValid || !passwordValid) return;
    setBusy(true);
    setError("");
    try { await login(email.trim(), password); }
    catch (err) { setError(describeError(err, "login")); }
    finally { setBusy(false); }
  }

  return (
    <div className="login-page">
      <aside className="login-side">
        <Wordmark />
        <div>
          <h2>Контроль качества промышленных CSV-данных</h2>
          <p>Загрузка файлов измерений, проверка формата и журнал ошибок по каждой строке.</p>
          <ul>
            <li>Схема demo-observations-v0.1</li>
            <li>UTF-8, до 2 МиБ, до 5000 строк</li>
            <li>Только чтение: без связи с АСУ ТП и ERP</li>
          </ul>
        </div>
        <footer>IZDAR INDUSTRIAL · V0.3 ALPHA</footer>
      </aside>
      <main className="login-main">
        <form className="login-form" onSubmit={submit} noValidate>
          <h1>Вход</h1>
          <p>Учётная запись предприятия</p>
          {error && <div role="alert" className="banner error"><span>{error}</span></div>}
          <label className="field">
            <span>Email</span>
            <input type="email" name="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} aria-invalid={touched && !emailValid} disabled={busy} />
            {touched && !emailValid && <div className="field-error">Укажите корректный email</div>}
          </label>
          <label className="field">
            <span>Пароль</span>
            <input type="password" name="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} aria-invalid={touched && !passwordValid} disabled={busy} />
            {touched && !passwordValid && <div className="field-error">Введите пароль</div>}
          </label>
          <button type="submit" className="btn primary block" disabled={busy}>{busy ? <><span className="spinner" /> Вход…</> : "Войти"}</button>
          <div className="login-meta">
            <span>Сессия 2 часа, токен в памяти</span>
            <span className="badge mode">{API_MODE === "mock" ? "MOCK API" : "LIVE API"}</span>
          </div>
        </form>
      </main>
    </div>
  );
}
