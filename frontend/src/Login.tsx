import { useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, apiMessage, login } from './backend'
import type { Session } from './backend'

export function Login({ onLogin, expired }: { onLogin: (session: Session) => void; expired: boolean }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setError('')
    setBusy(true)
    try {
      onLogin(await login(String(form.get('login')).trim(), String(form.get('password'))))
    } catch (problem) {
      setError(problem instanceof ApiError && problem.status === 401 ? 'Неверный логин или пароль.' : apiMessage(problem))
    } finally {
      setBusy(false)
    }
  }

  return <main className="login-page">
    <form className="panel login-form form" onSubmit={submit}>
      <div className="brand"><img src="/mark.svg" alt="" width="32" height="32" />Почта.Энерго</div>
      <h1>Вход в систему</h1>
      {expired && <p role="status">Срок действия сеанса истёк. Войдите снова.</p>}
      <label>Логин<input name="login" autoComplete="username" maxLength={80} required /></label>
      <label>Пароль<input name="password" type="password" autoComplete="current-password" maxLength={256} required /></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="button button-primary" disabled={busy}>{busy ? 'Выполняется вход…' : 'Войти'}</button>
    </form>
  </main>
}
