import { useState, type FormEvent } from 'react';
import { api, type User } from './api.ts';

export function Login({ needsSetup, onDone }: { needsSetup: boolean; onDone: (user: User) => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const { repeat, ...data } = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    data.username = data.username!.trim();
    if (needsSetup && repeat !== data.password) return setError('As senhas não são iguais.');
    setBusy(true);
    setError('');
    try {
      const { user } = await api<{ user: User }>('POST', needsSetup ? '/api/auth/setup' : '/api/auth/login', data);
      onDone(user);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <form onSubmit={submit}>
        <img src="/icon.svg" alt="" width={56} height={56} />
        <h1>{needsSetup ? 'Criar seu usuário' : 'Leitor PDF'}</h1>
        {needsSetup && (
          <>
            <p>
              O código de criação aparece nos logs do servidor: <code>docker compose logs leitor</code>
            </p>
            <label className="field">
              Código de criação
              <input name="code" inputMode="numeric" autoComplete="one-time-code" required autoFocus />
            </label>
          </>
        )}
        <label className="field">
          Usuário
          <input name="username" autoComplete="username" autoCapitalize="none" maxLength={60} required autoFocus={!needsSetup} />
        </label>
        <label className="field">
          {needsSetup ? 'Senha (mínimo de 8 caracteres)' : 'Senha'}
          <input
            name="password"
            type="password"
            autoComplete={needsSetup ? 'new-password' : 'current-password'}
            minLength={needsSetup ? 8 : undefined}
            maxLength={200}
            required
          />
        </label>
        {needsSetup && (
          <label className="field">
            Repita a senha
            <input name="repeat" type="password" autoComplete="new-password" required />
          </label>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button className="button primary" disabled={busy}>
          {needsSetup ? 'Criar usuário' : 'Entrar'}
        </button>
      </form>
    </main>
  );
}
