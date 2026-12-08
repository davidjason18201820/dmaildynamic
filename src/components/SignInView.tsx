import React, { useEffect, useState } from 'react';
import {
  getRedirectResult,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
} from 'firebase/auth';
import { ArrowRight, Loader2, Lock, Sparkles } from 'lucide-react';
import { useOutreach } from '../context/OutreachContext';
import { auth, googleProvider, setInMemorySheetsAccessToken } from '../firebase';
import signInHero from '../assets/images/signin_console_hero_1796555936651.jpg';

const SIGNIN_HERO_URL =
  'https://assets.lovable.dev/chat-visuals/photos/1600/1423784346385-c1d4dac9893a.jpg';

function GoogleLogoIcon() {
  return (
    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.3 0 6.08-1.09 8.11-2.96l-3.88-3.05c-1.08.72-2.46 1.15-4.23 1.15-3.25 0-6.01-2.19-7-5.14H1.01v3.14C3.05 21.2 7.21 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5 14c-.25-.72-.39-1.49-.39-2.29s.14-1.57.39-2.29V6.28H1.01A11.97 11.97 0 0 0 0 11.71c0 1.93.46 3.76 1.01 5.43L5 14Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.8 0 3.41.62 4.68 1.84l3.51-3.51C18.07 1.19 15.3 0 12 0 7.21 0 3.05 2.8 1.01 6.28L5 9.42c.99-2.95 3.75-4.67 7-4.67Z"
      />
    </svg>
  );
}

export function SignInView() {
  const { loginAccount, registerAccount, loginWithFirebaseToken } = useOutreach();
  const [heroSrc, setHeroSrc] = useState<string>(SIGNIN_HERO_URL);
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    try {
      const url = new URL(window.location.href);
      const oauthError = url.searchParams.get('oauth_error');
      if (oauthError) {
        setError(oauthError);
        url.searchParams.delete('oauth_error');
        window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
      }
    } catch {
      // ignore URL error
    }

    // Complete mobile PWA redirect sign-in if returning from Google redirect
    let active = true;
    void (async () => {
      try {
        const redirectCred = await getRedirectResult(auth);
        if (!active || !redirectCred?.user) return;
        setGoogleBusy(true);
        const oauthCred = GoogleAuthProvider.credentialFromResult(redirectCred);
        if (oauthCred?.accessToken) {
          setInMemorySheetsAccessToken(oauthCred.accessToken);
        }
        const idToken = await redirectCred.user.getIdToken();
        await loginWithFirebaseToken(idToken);
      } catch (err: unknown) {
        if (active && err instanceof Error && err.message) {
          setError(err.message);
        }
      } finally {
        if (active) setGoogleBusy(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [loginWithFirebaseToken]);

  const handleGoogleSignIn = async () => {
    setError('');
    setGoogleBusy(true);
    try {
      const credential = await signInWithPopup(auth, googleProvider);
      const oauthCred = GoogleAuthProvider.credentialFromResult(credential);
      if (oauthCred?.accessToken) {
        setInMemorySheetsAccessToken(oauthCred.accessToken);
      }
      const idToken = await credential.user.getIdToken();
      await loginWithFirebaseToken(idToken);
    } catch (err: unknown) {
      const code =
        typeof err === 'object' && err && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (
        code === 'auth/popup-blocked' ||
        code === 'auth/operation-not-supported-in-this-environment'
      ) {
        // Standalone mobile PWAs often block popups; fall back seamlessly to redirect flow
        try {
          await signInWithRedirect(auth, googleProvider);
          return;
        } catch (redirErr: unknown) {
          setError(
            redirErr instanceof Error
              ? redirErr.message
              : 'Sign-in popup was blocked by your browser.',
          );
        }
      } else if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setError('Google sign-in popup was closed before completing.');
      } else if (code === 'auth/unauthorized-domain') {
        setError(`Domain "${window.location.hostname}" must be authorized in Firebase Authentication.`);
      } else {
        setError(err instanceof Error ? err.message : 'Unable to sign in with Google.');
      }
    } finally {
      setGoogleBusy(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (mode === 'register') {
        await registerAccount({ email, password, name });
      } else {
        await loginAccount({ email, password });
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0b0c0e] text-[#e8e9eb] grid lg:grid-cols-2">
      {/* Left: Auth Form */}
      <div className="flex flex-col justify-between gap-8 px-5 py-6 sm:px-10 sm:py-10 lg:px-14 lg:py-12 max-w-xl w-full mx-auto">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="pulse" />
            <span className="text-lg font-semibold tracking-tight text-[#e8e9eb]">Dmail</span>
            <span className="mono text-[11px] text-[#5b6068] ml-0.5">console</span>
          </div>
          <span className="inline-flex items-center gap-1.5 text-[11px] text-[#8a8f98] mono shrink-0">
            <Lock className="w-3 h-3 text-[#c6f432]" />
            AES-256 vault
          </span>
        </div>

        <div className="my-auto py-4 space-y-5">
          <div className="space-y-2.5">
            <h1 className="text-3xl sm:text-4xl font-semibold tracking-tight leading-[1.08] text-[#e8e9eb] text-balance">
              Your outbound, running while you sleep.
            </h1>
            <p className="text-sm text-[#8a8f98] leading-relaxed max-w-md">
              Multi-sender rotation, DNS deliverability checks, 24/7 server execution, and buyer reply triage in one quiet workspace.
            </p>
          </div>

          <button
            type="button"
            onClick={() => void handleGoogleSignIn()}
            disabled={googleBusy || busy}
            className="w-full flex items-center justify-center gap-2.5 px-4 py-2.5 min-h-[44px] rounded-lg bg-[#17191d] hover:bg-[#1e2126] border border-[#2c2f35] text-[#e8e9eb] text-sm font-medium transition-colors disabled:opacity-50"
          >
            {googleBusy ? (
              <Loader2 className="w-4 h-4 animate-spin text-[#c6f432]" />
            ) : (
              <GoogleLogoIcon />
            )}
            <span>{googleBusy ? 'Connecting with Google…' : 'Continue with Google'}</span>
          </button>

          <div className="flex items-center gap-3 text-[11px] text-[#5b6068] uppercase tracking-[0.12em]">
            <span className="flex-1 h-px bg-[#23262b]" />
            <span>or use email</span>
            <span className="flex-1 h-px bg-[#23262b]" />
          </div>

          <form onSubmit={handleSubmit} className="space-y-3.5">
            {mode === 'register' && (
              <div>
                <label className="block text-xs text-[#8a8f98] mb-1.5">Your name</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Alex Rivera"
                  className="w-full px-3.5 py-2.5 min-h-[42px] rounded-lg bg-[#121316] border border-[#23262b] focus:border-[#c6f432] focus:outline-none text-sm text-[#e8e9eb] placeholder-[#5b6068]"
                />
              </div>
            )}

            <div>
              <label className="block text-xs text-[#8a8f98] mb-1.5">Work email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="alex@company.com"
                className="w-full px-3.5 py-2.5 min-h-[42px] rounded-lg bg-[#121316] border border-[#23262b] focus:border-[#c6f432] focus:outline-none text-sm text-[#e8e9eb] placeholder-[#5b6068]"
              />
            </div>

            <div>
              <label className="block text-xs text-[#8a8f98] mb-1.5">Password</label>
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 6 characters"
                className="w-full px-3.5 py-2.5 min-h-[42px] rounded-lg bg-[#121316] border border-[#23262b] focus:border-[#c6f432] focus:outline-none text-sm text-[#e8e9eb] placeholder-[#5b6068]"
              />
            </div>

            {error && (
              <div className="px-3 py-2 rounded-lg bg-[#f16b6b]/10 border border-[#f16b6b]/30 text-xs text-[#f16b6b]">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={busy || googleBusy}
              className="w-full flex items-center justify-center gap-2 px-4 py-2.5 min-h-[44px] rounded-lg bg-[#c6f432] hover:brightness-105 text-[#0b0c0e] text-sm font-semibold transition-all disabled:opacity-50"
            >
              {busy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <>
                  <span>{mode === 'login' ? 'Sign in to console' : 'Create workspace'}</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </form>

          <p className="text-xs text-[#8a8f98]">
            {mode === 'login' ? 'New to Dmail?' : 'Already have an account?'}{' '}
            <button
              type="button"
              onClick={() => {
                setMode(mode === 'login' ? 'register' : 'login');
                setError('');
              }}
              className="text-[#e8e9eb] hover:text-[#c6f432] font-medium underline underline-offset-4"
            >
              {mode === 'login' ? 'Create an account' : 'Sign in instead'}
            </button>
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-[11px] text-[#5b6068] mono">
          <span>Zero tracking pixels · Reply-rate first</span>
          <span>24/7 background engine</span>
        </div>
      </div>

      {/* Right / Responsive: Architectural Obsidian & Lime Brand Panel */}
      <div className="flex relative overflow-hidden border-t lg:border-t-0 lg:border-l border-[#23262b] bg-[#0e1013] items-end p-5 sm:p-8 lg:p-12 min-h-[260px] sm:min-h-[320px] lg:min-h-screen">
        <img
          src={heroSrc}
          alt="Dmail dark console workspace"
          onError={() => {
            if (heroSrc !== signInHero) {
              setHeroSrc(signInHero);
            }
          }}
          className="absolute inset-0 w-full h-full object-cover object-center opacity-95"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#0b0c0e]/90 via-[#0b0c0e]/25 to-transparent" />

        <div className="relative z-10 w-full max-w-md rounded-xl bg-[#121316]/90 backdrop-blur-md border border-[#23262b] p-4 sm:p-5 space-y-2.5 sm:space-y-3 shadow-2xl">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 text-xs font-medium text-[#e8e9eb]">
              <span className="pulse" />
              Replied by Dmail
            </span>
            <span className="mono text-[11px] text-[#c6f432]">94% confidence</span>
          </div>
          <p className="text-xs text-[#8a8f98] leading-relaxed">
            “Happy to walk through the rollout. Does Tuesday at 10:30 AM or Thursday at 2:00 PM work better for your team?”
          </p>
          <div className="pt-2 border-t border-[#23262b] flex items-center justify-between text-[11px] text-[#5b6068] mono">
            <span className="inline-flex items-center gap-1.5">
              <Sparkles className="w-3 h-3 text-[#c6f432]" />
              Auto-closer handled while away
            </span>
            <span>Booked slot</span>
          </div>
        </div>
      </div>
    </div>
  );
}
